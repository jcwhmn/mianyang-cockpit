/**
 * Auto model selection with quota fallback: picks by time window, rotates on
 * quota errors, never auto-selects the pay-per-use model.
 *
 * Defaults (configurable via ~/.pi/agent/auto-model-config.json or
 * AUTO_MODEL_CONFIG_FILE, see README):
 * - 00:00-08:00  qianfan (0.2x) -> z.ai -> agent-plan
 * - otherwise    z.ai -> agent-plan -> qianfan
 * deepseek is pay-per-use: never auto-selected; when every chain entry is in
 * cooldown the extension notifies instead, so the user can /model manually.
 *
 * Quota handling: the last provider HTTP status of a run decides. A run that
 * settles with 429/402 marks its provider cooling for 5h (a second hit while
 * already cooling escalates to 24h), switches to the next available candidate
 * and resends the failed user prompt. Manual /model choices (any model_select
 * not issued by this extension) disable auto selection for the session.
 */

import fs from "node:fs";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const HOME = process.env.USERPROFILE ?? process.env.HOME;
const STATE_FILE = process.env.AUTO_MODEL_STATE_FILE ?? `${HOME}/.pi/agent/auto-model-state.json`;
const CONFIG_FILE = process.env.AUTO_MODEL_CONFIG_FILE ?? `${HOME}/.pi/agent/auto-model-config.json`;

export type TimeWindow = { from: number; to: number; chain: string[] };

export type AutoModelConfig = {
	chain: string[];
	timeWindows: TimeWindow[];
	models: Record<string, string>;
	cooldownMs: number;
	cooldownEscalatedMs: number;
	neverAutoSelect: string[];
};

export const DEFAULT_CONFIG: AutoModelConfig = {
	chain: ["zai", "agent-plan", "qianfan"],
	timeWindows: [{ from: 0, to: 8, chain: ["qianfan", "zai", "agent-plan"] }],
	models: {
		zai: "glm-5.3-flash",
		"agent-plan": "deepseek-v4.1-flash-economy",
		qianfan: "deepseek-v4.1-flash",
	},
	cooldownMs: 5 * 60 * 60 * 1000,
	cooldownEscalatedMs: 24 * 60 * 60 * 1000,
	neverAutoSelect: ["deepseek"],
};

const isStringArray = (v: unknown): v is string[] =>
	Array.isArray(v) && v.every((x) => typeof x === "string" && x.length > 0);

/** Parse config text; any invalid field makes the whole config fall back to defaults. */
export function parseConfig(raw: string): { config: AutoModelConfig; error?: string } {
	let obj: unknown;
	try {
		obj = JSON.parse(raw);
	} catch (e) {
		return { config: DEFAULT_CONFIG, error: `not valid JSON: ${e instanceof Error ? e.message : e}` };
	}
	if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
		return { config: DEFAULT_CONFIG, error: "config must be a JSON object" };
	}
	const o = obj as Record<string, unknown>;
	const bad = (msg: string) => ({ config: DEFAULT_CONFIG, error: msg });
	const config: AutoModelConfig = {
		chain: [...DEFAULT_CONFIG.chain],
		timeWindows: DEFAULT_CONFIG.timeWindows.map((w) => ({ ...w, chain: [...w.chain] })),
		models: { ...DEFAULT_CONFIG.models },
		cooldownMs: DEFAULT_CONFIG.cooldownMs,
		cooldownEscalatedMs: DEFAULT_CONFIG.cooldownEscalatedMs,
		neverAutoSelect: [...DEFAULT_CONFIG.neverAutoSelect],
	};
	if ("chain" in o) {
		if (!isStringArray(o.chain)) return bad("chain must be an array of non-empty strings");
		config.chain = o.chain;
	}
	if ("timeWindows" in o) {
		if (!Array.isArray(o.timeWindows)) return bad("timeWindows must be an array");
		const windows: TimeWindow[] = [];
		for (const w of o.timeWindows) {
			if (w === null || typeof w !== "object" || Array.isArray(w)) return bad("timeWindows item must be an object");
			const r = w as Record<string, unknown>;
			if (typeof r.from !== "number" || !Number.isInteger(r.from) || r.from < 0 || r.from > 23) {
				return bad("timeWindows.from must be an integer 0-23");
			}
			if (typeof r.to !== "number" || !Number.isInteger(r.to) || r.to < 1 || r.to > 24 || r.to <= r.from) {
				return bad("timeWindows.to must be an integer 1-24 and > from");
			}
			if (!isStringArray(r.chain)) return bad("timeWindows.chain must be an array of non-empty strings");
			windows.push({ from: r.from, to: r.to, chain: r.chain });
		}
		config.timeWindows = windows;
	}
	if ("models" in o) {
		if (o.models === null || typeof o.models !== "object" || Array.isArray(o.models)) return bad("models must be an object");
		const entries = Object.entries(o.models as Record<string, unknown>);
		if (!entries.every(([k, v]) => k.length > 0 && typeof v === "string" && v.length > 0)) {
			return bad("models must map provider to a non-empty model id string");
		}
		config.models = { ...config.models, ...(o.models as Record<string, string>) };
	}
	for (const key of ["cooldownMs", "cooldownEscalatedMs"] as const) {
		if (!(key in o)) continue;
		const v = o[key];
		if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return bad(`${key} must be a positive number`);
		config[key] = v;
	}
	if ("neverAutoSelect" in o) {
		if (!isStringArray(o.neverAutoSelect)) return bad("neverAutoSelect must be an array of non-empty strings");
		config.neverAutoSelect = o.neverAutoSelect;
	}
	return { config };
}

/** Read config on demand; missing file = defaults, invalid file = defaults + error. */
export function loadConfig(file = CONFIG_FILE): { config: AutoModelConfig; error?: string } {
	let raw: string;
	try {
		raw = fs.readFileSync(file, "utf8");
	} catch (e) {
		if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return { config: DEFAULT_CONFIG };
		return { config: DEFAULT_CONFIG, error: `read failed: ${e instanceof Error ? e.message : e}` };
	}
	return parseConfig(raw);
}

/** Candidate providers for a local hour; neverAutoSelect is filtered out. */
export function chainAtHour(config: AutoModelConfig, hour: number): string[] {
	const window = config.timeWindows.find((w) => hour >= w.from && hour < w.to);
	const chain = window ? window.chain : config.chain;
	return chain.filter((login) => !config.neverAutoSelect.includes(login));
}

/**
 * Cooldowns persist across restarts: a 5h quota window survives a closed TUI.
 * Corrupt or missing state means no cooldowns; writes are best-effort.
 */
function loadCooldowns(): Record<string, number> {
	try {
		return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as Record<string, number>;
	} catch {
		return {};
	}
}

function saveCooldowns(cooldowns: Record<string, number>): void {
	try {
		fs.mkdirSync(`${HOME}/.pi/agent`, { recursive: true });
		fs.writeFileSync(STATE_FILE, JSON.stringify(cooldowns), "utf8");
	} catch {
		// state loss only costs one redundant quota hit
	}
}

/** Marks a quota hit: base cooling, escalated on a repeat hit while already cooling. */
function coolDown(
	cooldowns: Record<string, number>,
	provider: string,
	now: number,
	config: AutoModelConfig,
): void {
	cooldowns[provider] = cooldowns[provider] > now ? now + config.cooldownEscalatedMs : now + config.cooldownMs;
	saveCooldowns(cooldowns);
}

/** Last user prompt of a run; the one to resend after a quota failure. */
function lastUserPrompt(messages: ReadonlyArray<{ role?: string; content?: unknown }>): string | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (m.role !== "user") continue;
		if (typeof m.content === "string") return m.content;
		if (
			Array.isArray(m.content) &&
			m.content.every((part) => typeof part === "object" && part !== null && "text" in part)
		) {
			return m.content.map((part) => String(part.text)).join("\n");
		}
		return undefined; // images or unknown shapes: do not resend blindly
	}
	return undefined;
}

export default function (pi: ExtensionAPI) {
	let latest: ExtensionContext | undefined;
	const cooldowns = loadCooldowns();
	let lastStatus: number | undefined;
	let autoSwitching = false;
	let manualOverride = false;
	let startupSelected = false;
	let resending = false;
	let warnedError: string | undefined;

	const notify = (message: string, type: "info" | "warning"): void => {
		latest?.ui.notify(`auto-model:${message}`, type);
	};

	/** Config is re-read on every selection; a bad file warns once per session and falls back to defaults. */
	const readConfig = (): AutoModelConfig => {
		const { config, error } = loadConfig();
		if (!error) {
			warnedError = undefined;
			return config;
		}
		if (error !== warnedError) {
			warnedError = error;
			notify(`配置无效,已回退默认:${error}`, "warning");
		}
		return config;
	};

	/** First chain entry that is not cooling and exists in the model registry. */
	const pickCandidate = (ctx: ExtensionContext, config: AutoModelConfig): { login: string; model: Model<Api> } | undefined => {
		const now = Date.now();
		for (const login of chainAtHour(config, new Date().getHours())) {
			if (cooldowns[login] > now) continue;
			const modelId = config.models[login];
			const model =
				(modelId ? ctx.modelRegistry.find(login, modelId) : undefined) ??
				ctx.modelRegistry.getAll().find((m) => m.provider === login);
			if (model) return { login, model };
		}
		return undefined;
	};

	// Selection runs on session_start and again on the model restore, whichever
	// comes last; both orderings occur depending on how the session started.
	const selectOnStartup = (): void => {
		if (startupSelected || manualOverride) return;
		startupSelected = true;
		void (async () => {
			const ctx = latest;
			if (!ctx) return;
			const candidate = pickCandidate(ctx, readConfig());
			if (!candidate) {
				notify("候选链全部冷却,请手动 /model 兜底", "warning");
				return;
			}
			if (ctx.model?.provider === candidate.login) {
				notify(`启动选型 ${candidate.login} / ${candidate.model.id}`, "info");
				return;
			}
			const ok = await pi.setModel(candidate.model);
			autoSwitching = false;
			notify(`启动选型 ${candidate.login} / ${candidate.model.id}${ok ? "" : "(设置失败,保持当前)"}`, ok ? "info" : "warning");
		})();
	};

	pi.on("session_start", (_event, ctx) => {
		latest = ctx;
		warnedError = undefined;
		selectOnStartup();
	});

	pi.on("model_select", (event) => {
		if (event.source === "restore") {
			selectOnStartup();
			return;
		}
		// "set" covers the user's /model and our own switch; the flag tells them apart.
		if (!autoSwitching) manualOverride = true;
	});

	pi.on("agent_start", () => {
		lastStatus = undefined;
	});

	pi.on("after_provider_response", (event) => {
		lastStatus = event.status;
	});

	pi.on("agent_end", (event) => {
		// A successful run leaves a 2xx as the last status; 429/402 last means the
		// run died on quota (an internal retry that succeeded would end on 2xx).
		if (!lastStatus || (lastStatus !== 429 && lastStatus !== 402)) return;
		const config = readConfig();
		const failedProvider = latest?.model?.provider;
		if (failedProvider) coolDown(cooldowns, failedProvider, Date.now(), config);
		if (manualOverride || (failedProvider !== undefined && config.neverAutoSelect.includes(failedProvider))) return;
		void (async () => {
			const ctx = latest;
			if (!ctx) return;
			const candidate = pickCandidate(ctx, config);
			if (!candidate) {
				notify("候选链全部冷却,请手动 /model 兜底", "warning");
				return;
			}
			autoSwitching = true;
			const ok = await pi.setModel(candidate.model);
			autoSwitching = false;
			if (!ok) {
				notify(`切换 ${candidate.login} 失败,请手动 /model`, "warning");
				return;
			}
			notify(`${failedProvider} 限额,已切换到 ${candidate.login} / ${candidate.model.id}`, "warning");
			// Resend only one recovery per failure; a resending run is not itself recovered.
			if (resending) return;
			resending = true;
			const prompt = lastUserPrompt(event.messages as Array<{ role?: string; content?: unknown }>);
			if (prompt) pi.sendUserMessage(prompt);
		})();
	});
}

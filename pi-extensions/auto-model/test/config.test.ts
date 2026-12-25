import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_CONFIG, chainAtHour, loadConfig, parseConfig } from "../extensions/auto-model.ts";

test("missing config file falls back to defaults", () => {
	const r = loadConfig(path.join(os.tmpdir(), `no-such-auto-model-${process.pid}.json`));
	assert.equal(r.error, undefined);
	assert.deepEqual(r.config.chain, DEFAULT_CONFIG.chain);
	assert.deepEqual(r.config.timeWindows, DEFAULT_CONFIG.timeWindows);
});

test("default chains: night 00-08 qianfan first, day zai first, deepseek excluded", () => {
	assert.deepEqual(chainAtHour(DEFAULT_CONFIG, 3), ["qianfan", "zai", "agent-plan"]);
	assert.deepEqual(chainAtHour(DEFAULT_CONFIG, 10), ["zai", "agent-plan", "qianfan"]);
	assert.deepEqual(chainAtHour(DEFAULT_CONFIG, 8), ["zai", "agent-plan", "qianfan"]);
});

test("user scenario: agent-plan first all day", () => {
	const { config, error } = parseConfig(
		JSON.stringify({ chain: ["agent-plan", "zai", "qianfan"], timeWindows: [] }),
	);
	assert.equal(error, undefined);
	assert.deepEqual(chainAtHour(config, 10), ["agent-plan", "zai", "qianfan"]);
	assert.deepEqual(chainAtHour(config, 3), ["agent-plan", "zai", "qianfan"]);
});

test("omitted fields keep defaults; timeWindows override by hour", () => {
	const { config, error } = parseConfig(JSON.stringify({ chain: ["zai"], timeWindows: [{ from: 0, to: 8, chain: ["qianfan"] }] }));
	assert.equal(error, undefined);
	assert.deepEqual(chainAtHour(config, 3), ["qianfan"]);
	assert.deepEqual(chainAtHour(config, 10), ["zai"]);
	assert.deepEqual(config.models, DEFAULT_CONFIG.models);
	assert.equal(config.cooldownMs, DEFAULT_CONFIG.cooldownMs);
});

test("models merge over defaults; cooldown and neverAutoSelect are configurable", () => {
	const { config, error } = parseConfig(
		JSON.stringify({
			models: { zai: "custom-zai" },
			cooldownMs: 60000,
			cooldownEscalatedMs: 120000,
			neverAutoSelect: ["agent-plan", "deepseek"],
			chain: ["agent-plan", "zai", "deepseek"],
		}),
	);
	assert.equal(error, undefined);
	assert.equal(config.models.zai, "custom-zai");
	assert.equal(config.models["agent-plan"], DEFAULT_CONFIG.models["agent-plan"]);
	assert.equal(config.cooldownMs, 60000);
	assert.equal(config.cooldownEscalatedMs, 120000);
	assert.deepEqual(chainAtHour(config, 10), ["zai"]);
});

test("invalid config falls back to defaults with an error", () => {
	for (const raw of [
		"{not json",
		JSON.stringify({ chain: "zai" }),
		JSON.stringify({ timeWindows: [{ from: 8, to: 8, chain: ["zai"] }] }),
		JSON.stringify({ cooldownMs: -1 }),
	]) {
		const r = parseConfig(raw);
		assert.ok(r.error);
		assert.deepEqual(r.config.chain, DEFAULT_CONFIG.chain);
	}
});

async function loadFreshExtension(configPath: string, statePath: string, tag: string) {
	process.env.AUTO_MODEL_CONFIG_FILE = configPath;
	process.env.AUTO_MODEL_STATE_FILE = statePath;
	const mod = await import(`../extensions/auto-model.ts?${tag}-${Date.now()}`);
	return mod;
}

function fakePi() {
	const handlers = new Map<string, Array<(...args: any[]) => unknown>>();
	const setModelCalls: Array<{ provider?: string; id?: string }> = [];
	const sent: string[] = [];
	const pi = {
		on: (event: string, handler: (...args: any[]) => unknown) => {
			handlers.set(event, [...(handlers.get(event) ?? []), handler]);
		},
		setModel: async (m: { provider?: string; id?: string }) => {
			setModelCalls.push(m);
			return true;
		},
		sendUserMessage: (text: string) => {
			sent.push(text);
		},
	};
	const fire = async (event: string, ...args: unknown[]) => {
		for (const h of handlers.get(event) ?? []) await h(...args);
	};
	return { pi, fire, setModelCalls, sent };
}

function fakeCtx(notes: Array<[string, string]>) {
	const ctx: any = {
		model: { provider: "initial", id: "initial" },
		modelRegistry: {
			find: (provider: string, id: string) => ({ provider, id }),
			getAll: () => [],
		},
		ui: { notify: (message: string, type: string) => notes.push([message, type]) },
	};
	return ctx;
}

test("extension picks first configured chain entry at session_start", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "auto-model-test-"));
	const config = path.join(dir, "config.json");
	const state = path.join(dir, "state.json");
	fs.writeFileSync(config, JSON.stringify({ chain: ["agent-plan", "zai"], timeWindows: [] }), "utf8");
	try {
		const mod = await loadFreshExtension(config, state, "pick");
		const { pi, fire, setModelCalls, sent } = fakePi();
		const notes: Array<[string, string]> = [];
		const ctx = fakeCtx(notes);
		mod.default(pi);
		await fire("session_start", {}, ctx);
		await new Promise((r) => setTimeout(r, 0));
		assert.equal(setModelCalls[0]?.provider, "agent-plan");
		assert.equal(setModelCalls[0]?.id, DEFAULT_CONFIG.models["agent-plan"]);
		ctx.model = setModelCalls[0];

		// Quota hit on agent-plan cools it and switches to zai, then resends the user prompt.
		await fire("agent_start");
		await fire("after_provider_response", { status: 429 });
		await fire("agent_end", { messages: [{ role: "user", content: "hello" }] });
		await new Promise((r) => setTimeout(r, 0));
		assert.equal(setModelCalls[1]?.provider, "zai");
		assert.deepEqual(sent, ["hello"]);
		const cooldowns = JSON.parse(fs.readFileSync(state, "utf8"));
		const delta = cooldowns["agent-plan"] - Date.now();
		assert.ok(delta > 4 * 3600 * 1000 && delta <= 5 * 3600 * 1000);
	} finally {
		delete process.env.AUTO_MODEL_CONFIG_FILE;
		delete process.env.AUTO_MODEL_STATE_FILE;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("invalid config falls back to defaults and notifies once", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "auto-model-test-"));
	const config = path.join(dir, "config.json");
	const state = path.join(dir, "state.json");
	fs.writeFileSync(config, "{not json", "utf8");
	try {
		const mod = await loadFreshExtension(config, state, "bad");
		const { pi, fire, setModelCalls } = fakePi();
		const notes: Array<[string, string]> = [];
		const ctx = fakeCtx(notes);
		mod.default(pi);
		await fire("session_start", {}, ctx);
		await new Promise((r) => setTimeout(r, 0));
		const hour = new Date().getHours();
		assert.equal(setModelCalls[0]?.provider, chainAtHour(DEFAULT_CONFIG, hour)[0]);
		assert.equal(notes.filter(([, t]) => t === "warning").length, 1);
	} finally {
		delete process.env.AUTO_MODEL_CONFIG_FILE;
		delete process.env.AUTO_MODEL_STATE_FILE;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("loadConfig reads a real file", () => {
	const file = path.join(os.tmpdir(), `auto-model-config-${process.pid}.json`);
	fs.writeFileSync(file, JSON.stringify({ chain: ["agent-plan", "zai"], timeWindows: [] }), "utf8");
	try {
		const r = loadConfig(file);
		assert.equal(r.error, undefined);
		assert.deepEqual(chainAtHour(r.config, 12), ["agent-plan", "zai"]);
	} finally {
		fs.rmSync(file, { force: true });
	}
});

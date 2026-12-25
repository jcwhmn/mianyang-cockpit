/**
 * `/handoff-cycle` - write a handoff, start a fresh session, continue from it.
 *
 * One command for the换届 loop: the current session runs the handoff skill,
 * the context is cleared with a new session, and the new session is told to
 * resume from the handoff file. The command argument is the focus of the next
 * session and is passed to the skill and to the resume message.
 */

import fs from "node:fs";
import path from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const HANDOFF = path.join(".scratch", "handoff", "CURRENT.md");
const CONSUMED = path.join(".scratch", "handoff", ".resumed");

// 换届要切到的模型:/handoff-cycle --model=<login> 设下,等新会话的 session_start 落地。
let pendingModel: { login: string; model: Model<Api> } | undefined;

// --model=<provider> 按登录账号选模型;不传 flag 则不动模型(落回 pi 默认)。
const MODEL_PER_LOGIN: Record<string, string> = {
	zai: "glm-5.3-flash",
	"agent-plan": "deepseek-v4.1-flash",
	qianfan: "deepseek-v4.1-flash",
};

/** Resolve a login's model from the registry; fall back to that provider's first model when the id is not in the catalogue. */
function resolveLoginModel(ctx: ExtensionContext, login: string): Model<Api> | undefined {
	const modelId = MODEL_PER_LOGIN[login];
	if (!modelId) return undefined;
	return (
		ctx.modelRegistry.find(login, modelId) ??
		ctx.modelRegistry.getAll().find((m) => m.provider === login)
	);
}

/** Modification time of a file, undefined when it does not exist. */
function version(file: string): number | undefined {
	try {
		return fs.statSync(file).mtimeMs;
	} catch {
		return undefined;
	}
}

/**
 * Wait for the run started by pi.sendUserMessage to finish.
 *
 * pi.sendUserMessage is fire-and-forget (its promise is discarded in bindCore), and
 * ctx.waitForIdle() returns immediately when sampled before the background prompt()
 * chain reaches _startRun. So the run is synchronized via the agent_start/agent_end
 * events instead; the start timeout catches the run never launching at all.
 */
function waitRun(pi: ExtensionAPI, timeoutMs = 15000): Promise<void> {
	return new Promise((resolve, reject) => {
		let started = false;
		const offStart = pi.on("agent_start", () => {
			started = true;
			clearTimeout(guard);
		});
		const offEnd = pi.on("agent_end", () => {
			if (!started) return;
			offStart();
			offEnd();
			resolve();
		});
		const guard = setTimeout(() => {
			offStart();
			offEnd();
			reject(new Error("运行 15s 内没有启动(skill 命令未展开或模型不可用)"));
		}, timeoutMs);
	});
}

export default function (pi: ExtensionAPI) {
	// withSession 拿到的 pi 属于旧会话,换届后已 stale(调用即抛 stale);切模型只能落在新会话上。
	// session_start 在新会话上触发,这里的 pi 是新会话的,而且早于 withSession。
	pi.on("session_start", async (_event, sessionCtx) => {
		const wanted = pendingModel;
		pendingModel = undefined;
		if (wanted && !(await pi.setModel(wanted.model))) {
			sessionCtx.ui.notify(`${wanted.login} 未配置登录,继续用默认模型`, "warning");
		}
	});

	pi.registerCommand("handoff-cycle", {
		description: "写 handoff → 开新会话 → 在新会话里接续(参数 = 下一届的焦点)",
		handler: async (args, ctx) => {
			const handoff = path.join(ctx.cwd, HANDOFF);
			const consumed = path.join(ctx.cwd, CONSUMED);
			// --model=<login> 是命令自身的选项,不能混进焦点文本;未知的 login 在换届前就报错。
			const modelFlag = args.match(/--model=(\S+)/);
			const login = modelFlag?.[1];
			if (login !== undefined && !(login in MODEL_PER_LOGIN)) {
				ctx.ui.notify(`未知 login ${login}(可选:${Object.keys(MODEL_PER_LOGIN).join(", ")})`, "error");
				return;
			}
			const nextModel = login === undefined ? undefined : resolveLoginModel(ctx, login);
			if (login !== undefined && nextModel === undefined) {
				ctx.ui.notify(`registry 里找不到 ${login} 的模型(该 login 未登录或无可用模型)`, "error");
				return;
			}
			const focus = args
				.replace(/--model=\S+\s*/, "")
				.trim();

			// Rotating mid-run would cut a task in half; the run also writes the handoff.
			if (!ctx.isIdle()) {
				ctx.ui.notify("当前任务还在跑,等它结束再换届", "warning");
				return;
			}

			const before = version(handoff);
			// pi.sendUserMessage does not return the run's promise; waitRun tracks the
			// run via events, so the handoff is on disk when this resolves.
			const run = waitRun(pi);
			pi.sendUserMessage(focus ? `/skill:handoff ${focus}` : "/skill:handoff", {
				expandPromptTemplates: true,
			});
			await run;

			// No handoff written means the skill did not run or the user aborted:
			// rotating now would drop a context that is not captured anywhere.
			const after = version(handoff);
			if (after === undefined || after === before) {
				ctx.ui.notify(`handoff 未生成,已取消换届(检查 ${HANDOFF})`, "error");
				return;
			}
			// Mark this version as handled so an auto-resume extension stays quiet
			// and the new session gets exactly one resume message.
			fs.mkdirSync(path.dirname(consumed), { recursive: true });
			fs.writeFileSync(consumed, String(after));

			pendingModel = login !== undefined && nextModel !== undefined ? { login, model: nextModel } : undefined;
			const result = await ctx.newSession({
				parentSession: ctx.sessionManager.getSessionFile(),
				withSession: async (next) => {
					await next.sendUserMessage(
						`接续 ${HANDOFF} 的工作:先读它,再按里面的待办继续。${focus ? `本届重点:${focus}。` : ""}`,
					);
				},
			});
			if (result.cancelled) pendingModel = undefined;
		},
	});
}
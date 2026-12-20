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
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const HANDOFF = path.join(".scratch", "handoff", "CURRENT.md");
const CONSUMED = path.join(".scratch", "handoff", ".resumed");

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
	pi.registerCommand("handoff-cycle", {
		description: "写 handoff → 开新会话 → 在新会话里接续(参数 = 下一届的焦点)",
		handler: async (args, ctx) => {
			const handoff = path.join(ctx.cwd, HANDOFF);
			const consumed = path.join(ctx.cwd, CONSUMED);
			const focus = args.trim();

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

			await ctx.newSession({
				parentSession: ctx.sessionManager.getSessionFile(),
				withSession: async (next) =>
					await next.sendUserMessage(
						`接续 ${HANDOFF} 的工作:先读它,再按里面的待办继续。${focus ? `本届重点:${focus}。` : ""}`,
					),
			});
		},
	});
}
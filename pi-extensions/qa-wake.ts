/**
 * 存档,未安装(2026-12-10 用户拍板:QA 不需要智能,按固定规则做成普通应用)。
 * 需要时再启:cp 到 ~/.pi/agent/extensions/ 后 /reload;拆除:删掉那份即可。
 *
 * Wake an idle session when another session asks it to look at its task queue.
 *
 * Active only in a session whose name (set once with `pi --name QA` or `/name`,
 * persisted in the session file) matches QA_SESSION_NAME. A writer, the dev
 * session, signals by writing the signal file; the QA session clears it by
 * emptying it. This extension sends one user message per new non-empty version
 * of the file, and only while the session is idle, so a running session is
 * never interrupted. An unchanged file does not nudge twice.
 *
 * File-level watch on purpose: a directory watch aborts the process on Windows
 * (libuv fs-event assertion), and the file always exists here because clearing
 * empties it instead of deleting it.
 */

import fs from "node:fs";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const signalPath = process.env.QA_WAKE_FILE ?? "E:/handoff/qa.wake";
const qaSessionName = process.env.QA_SESSION_NAME ?? "QA";
const DEBOUNCE_MS = 1500;
const STARTUP_DELAY_MS = 20000;

export default function (pi: ExtensionAPI) {
	let nudgedFor = "";
	let timer: NodeJS.Timeout | undefined;
	let watcher: fs.FSWatcher | undefined;
	let latest: ExtensionContext | undefined;

	// Version of the pending signal; undefined when the file is missing or cleared.
	const pending = (): { version: string; hint: string } | undefined => {
		try {
			const stat = fs.statSync(signalPath);
			if (stat.size === 0) return undefined;
			const hint = fs.readFileSync(signalPath, "utf8").trim();
			if (!hint) return undefined;
			return { version: `${stat.mtimeMs}:${stat.size}`, hint: hint.slice(0, 400) };
		} catch {
			return undefined;
		}
	};

	// Nudges if the signal is new and the session is idle. A busy session keeps
	// the signal for its next idle transition.
	const nudge = (): void => {
		if (!latest) return;
		const signal = pending();
		if (!signal || signal.version === nudgedFor || !latest.isIdle()) return;
		nudgedFor = signal.version;
		pi.sendUserMessage(
			`yangzhou 任务表可能有新的 QA 请求(${signal.hint})。` +
				`按惯例查一次 QA 队列;处理完把信号文件清空:${signalPath}`,
		);
	};

	const schedule = (): void => {
		clearTimeout(timer);
		timer = setTimeout(nudge, DEBOUNCE_MS);
	};

	pi.on("session_start", (_event, ctx) => {
		if (ctx.sessionManager.getSessionName() !== qaSessionName) return;
		latest = ctx;
		try {
			fs.mkdirSync(path.dirname(signalPath), { recursive: true });
			if (!fs.existsSync(signalPath)) fs.writeFileSync(signalPath, "");
			watcher = fs.watch(signalPath, () => schedule());
		} catch {
			return;
		}
		// Signal written while this session was not yet idle or not yet running.
		timer = setTimeout(nudge, STARTUP_DELAY_MS);
	});

	pi.on("agent_settled", (_event, ctx) => {
		if (!watcher) return;
		latest = ctx;
		schedule();
	});

	pi.on("session_shutdown", () => {
		clearTimeout(timer);
		watcher?.close();
		watcher = undefined;
	});
}
/**
 * Cross-session wake: any session can wake a named, idle session, which then
 * decides on its own what to do (no instructions are carried, MIANYANG-17).
 *
 * Role: a session named N (pi --name N, inherited across /new and /fork)
 * watches its own signal file E:/handoff/N.wake. Sessions without a name stay
 * inert and can only wake others.
 *
 * Signal: non-empty file = pending wake; clearing empties the file instead of
 * deleting it, so the file-level watch (a directory watch aborts the process
 * on Windows) never loses its target. One user message per signal version,
 * only while idle; the wake run clears the file once it settles unless a
 * newer version arrived meanwhile. A signal written while Pi was down is
 * picked up 20s after the next start.
 */

import fs from "node:fs";
import path from "node:path";
import { Type } from "typebox";
import { defineTool, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";

const WAKE_DIR = process.env.AGENT_WAKE_DIR ?? "E:/handoff";
const DEBOUNCE_MS = 1500;
const STARTUP_DELAY_MS = 20000;

const signalPathFor = (name: string): string => path.join(WAKE_DIR, `${name}.wake`);

/** Writes the signal file that wakes the named session. */
function sendWake(name: string): void {
	fs.mkdirSync(WAKE_DIR, { recursive: true });
	fs.writeFileSync(signalPathFor(name), new Date().toISOString(), "utf8");
}

export default function (pi: ExtensionAPI) {
	let latest: ExtensionContext | undefined;
	let ownName: string | undefined;
	let nudgedFor = "";
	let timer: NodeJS.Timeout | undefined;
	let watcher: fs.FSWatcher | undefined;

	const wake = defineTool({
		name: "wake",
		label: "Wake a named session",
		description:
			"Wake another Pi session by its session name (pi --name <name>). Only a signal is sent; the woken session decides on its own what to do. Waking yourself is rejected.",
		parameters: Type.Object({
			name: Type.String({ description: "Session name of the session to wake, e.g. 'B'" }),
		}),
		async execute(_toolCallId, params) {
			const name = params.name.trim();
			if (!name) return { content: [{ type: "text", text: "会话名不能为空" }], details: undefined };
			if (name === ownName) return { content: [{ type: "text", text: `不能唤醒自己(${name})` }], details: undefined };
			sendWake(name);
			return { content: [{ type: "text", text: `已发送唤醒信号:${name}` }], details: { signalPath: signalPathFor(name) } };
		},
	});

	// Whether a session file ends with the given name. `/new` and `/fork` leave
	// the new file unnamed, so the role is read from the session it branched off.
	const inheritedName = (file: string | undefined): string | undefined => {
		if (!file) return undefined;
		try {
			let name: string | undefined;
			for (const line of fs.readFileSync(file, "utf8").split("\n")) {
				if (!line.includes('"session_info"')) continue;
				const entry = JSON.parse(line) as { type?: string; name?: string };
				if (entry.type === "session_info") name = entry.name?.trim();
			}
			return name;
		} catch {
			return undefined;
		}
	};

	// Version of the pending signal; undefined when the file is missing or cleared.
	const pending = (): { version: string } | undefined => {
		if (!ownName) return undefined;
		try {
			const stat = fs.statSync(signalPathFor(ownName));
			if (stat.size === 0) return undefined;
			return { version: `${stat.mtimeMs}:${stat.size}` };
		} catch {
			return undefined;
		}
	};

	// Injects the wake message if the signal is new and the session is idle.
	// A busy session keeps the signal for its next idle transition.
	const nudge = (): void => {
		const signal = pending();
		if (!signal || signal.version === nudgedFor || !latest?.isIdle()) return;
		nudgedFor = signal.version;
		// Pure wake, no instructions: the session decides what to do itself.
		pi.sendUserMessage("收到来自另一个会话的唤醒信号。");
	};

	const schedule = (): void => {
		clearTimeout(timer);
		timer = setTimeout(nudge, DEBOUNCE_MS);
	};

	pi.registerCommand("wake", {
		description: "Wake a named session (argument = the session's name)",
		handler: async (args, ctx) => {
			const name = args.trim();
			if (!name) {
				ctx.ui.notify("用法:/wake <会话名>", "error");
				return;
			}
			if (name === ownName) {
				ctx.ui.notify(`不能唤醒自己(${name})`, "warning");
				return;
			}
			try {
				sendWake(name);
				ctx.ui.notify(`已发送唤醒信号:${name}(${signalPathFor(name)})`, "info");
			} catch (e) {
				ctx.ui.notify(`唤醒信号写入失败:${e instanceof Error ? e.message : e}`, "error");
			}
		},
	});

	pi.registerTool(wake);

	pi.on("session_start", (event, ctx) => {
		const named = ctx.sessionManager.getSessionName()?.trim();
		const branched = event.reason === "new" || event.reason === "fork";
		const name = named || (branched ? inheritedName(event.previousSessionFile) : undefined);
		if (!name) return;
		if (!named) pi.setSessionName(name);
		ownName = name;
		latest = ctx;
		try {
			fs.mkdirSync(WAKE_DIR, { recursive: true });
			const signalFile = signalPathFor(name);
			if (!fs.existsSync(signalFile)) fs.writeFileSync(signalFile, "");
			watcher = fs.watch(signalFile, () => schedule());
		} catch {
			return;
		}
		// Signal written while this session was not yet idle or not yet running.
		timer = setTimeout(nudge, STARTUP_DELAY_MS);
	});

	pi.on("agent_settled", (_event, ctx) => {
		if (!watcher || !ownName) return;
		latest = ctx;
		const signal = pending();
		// The session woke up: clear its own wake signal, so a relaunch does not
		// nudge for a wake that was already seen.
		if (signal && signal.version === nudgedFor) {
			fs.writeFileSync(signalPathFor(ownName), "");
			return;
		}
		schedule();
	});

	pi.on("session_shutdown", () => {
		clearTimeout(timer);
		watcher?.close();
		watcher = undefined;
	});
}

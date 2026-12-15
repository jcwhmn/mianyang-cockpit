/**
 * QA request channel between two Pi sessions: the dev session signals, the QA
 * session is woken while idle.
 *
 * Role: a session named QA (QA_SESSION_NAME) attaches a file watcher; other
 * sessions stay inert. The QA session's name survives `/new` and `/fork`
 * because a session branching off a QA session inherits the name.
 *
 * Signal: the file named by QA_WAKE_FILE. Non-empty means "look at the queue"
 * and is written by the qa_request tool, the /qa-request command, or any shell
 * script (`echo "YPJ-58" > E:/handoff/qa.wake`). Empty means already looked at.
 * The QA session does not have to clear it by hand: the wake run clears the
 * file itself once it settles, unless a newer signal arrived meanwhile.
 *
 * Interruption: one user message per new signal version, only while idle. A
 * busy session keeps the signal for its next idle transition.
 *
 * File-level watch on purpose: a directory watch aborts the process on Windows
 * (libuv fs-event assertion), and the file always exists here because clearing
 * empties it instead of deleting it.
 */

import fs from "node:fs";
import path from "node:path";
import { Type } from "@earendil-works/pi-ai";
import { defineTool, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";

const signalPath = process.env.QA_WAKE_FILE ?? "E:/handoff/qa.wake";
const qaSessionName = process.env.QA_SESSION_NAME ?? "QA";
const DEBOUNCE_MS = 1500;
const STARTUP_DELAY_MS = 20000;

/** Writes the signal file that wakes the QA session. */
function requestQa(items: string): void {
	fs.mkdirSync(path.dirname(signalPath), { recursive: true });
	fs.writeFileSync(signalPath, items.trim() || "QA 请求", "utf8");
}

const qaRequestTool = defineTool({
	name: "qa_request",
	label: "Ask QA to check the queue",
	description:
		"Tell the QA session that the task queue may have new work for it. Call after moving a ticket to the QA status; then stop, do not wait for QA.",
	parameters: Type.Object({
		items: Type.String({ description: "Ticket ids or a one-line summary, e.g. 'YPJ-58 YPJ-59'" }),
	}),
	async execute(_toolCallId, params) {
		requestQa(params.items);
		return {
			content: [{ type: "text", text: `QA 已收到请求:${params.items}` }],
			details: { signalPath },
		};
	},
});

export default function (pi: ExtensionAPI) {
	let nudgedFor = "";
	let timer: NodeJS.Timeout | undefined;
	let watcher: fs.FSWatcher | undefined;
	let latest: ExtensionContext | undefined;

	pi.registerTool(qaRequestTool);
	pi.registerCommand("qa-request", {
		description: "Write the QA wake signal (asks the QA session to check the queue)",
		handler: async (args) => {
			requestQa(args);
			pi.appendEntry("qa_request", { signalPath, text: args });
		},
	});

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
			`yangzhou 任务表可能有新的 QA 请求(${signal.hint})。按惯例查一次 QA 队列,没轮到你就继续待命。`,
		);
	};

	const schedule = (): void => {
		clearTimeout(timer);
		timer = setTimeout(nudge, DEBOUNCE_MS);
	};

	// Whether a session file ends with the QA name. `/new` and `/fork` leave the
	// new file unnamed, so the role is read from the session it branched off.
	const inheritedQaName = (file: string | undefined): boolean => {
		if (!file) return false;
		try {
			let name: string | undefined;
			for (const line of fs.readFileSync(file, "utf8").split("\n")) {
				if (!line.includes('"session_info"')) continue;
				const entry = JSON.parse(line) as { type?: string; name?: string };
				if (entry.type === "session_info") name = entry.name?.trim();
			}
			return name === qaSessionName;
		} catch {
			return false;
		}
	};

	pi.on("session_start", (event, ctx) => {
		const named = ctx.sessionManager.getSessionName() === qaSessionName;
		const branched = event.reason === "new" || event.reason === "fork";
		if (!named && !(branched && inheritedQaName(event.previousSessionFile))) return;
		if (!named) pi.setSessionName(qaSessionName);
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
		const signal = pending();
		// The session looked at the queue: clear its own wake signal, so a
		// relaunch does not nudge for work that was already seen.
		if (signal && signal.version === nudgedFor) {
			fs.writeFileSync(signalPath, "");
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
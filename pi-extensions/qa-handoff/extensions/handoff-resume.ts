/**
 * Resume the last handoff in a fresh TUI session, so `/new` or a relaunch
 * continues the previous work without the user pasting the resume prompt.
 *
 * Opt-in by convention: active only when `.scratch/handoff/CURRENT.md` exists
 * in the session cwd, was written in the last HANDOFF_MAX_AGE_H hours, and has
 * not already been resumed (a consumed marker records the resumed version, so
 * a later launch does not hijack the session again).
 */

import fs from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const HANDOFF = path.join(".scratch", "handoff", "CURRENT.md");
const CONSUMED = path.join(".scratch", "handoff", ".resumed");
const MAX_AGE_H = Number(process.env.HANDOFF_MAX_AGE_H ?? "12");
const KICKOFF_DELAY_MS = 3000;

export default function (pi: ExtensionAPI) {
	pi.on("session_start", (event, ctx) => {
		if (ctx.mode !== "tui") return;
		if (event.reason !== "new" && event.reason !== "startup") return;

		const handoff = path.join(ctx.cwd, HANDOFF);
		const consumed = path.join(ctx.cwd, CONSUMED);
		let version: string;
		try {
			const stat = fs.statSync(handoff);
			if (Date.now() - stat.mtimeMs > MAX_AGE_H * 3600_000) return;
			version = String(stat.mtimeMs);
		} catch {
			return;
		}
		try {
			if (fs.readFileSync(consumed, "utf8").trim() === version) return;
		} catch {
			// No marker yet: this handoff has not been resumed.
		}

		setTimeout(() => {
			if (!ctx.isIdle()) return;
			fs.mkdirSync(path.dirname(consumed), { recursive: true });
			fs.writeFileSync(consumed, version);
			pi.sendUserMessage(`接续 ${HANDOFF} 的工作:先读它,再按里面的待办继续。`);
		}, KICKOFF_DELAY_MS);
	});
}
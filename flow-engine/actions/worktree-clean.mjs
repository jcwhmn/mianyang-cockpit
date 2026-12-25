// MIANYANG-24(spec flow-engine-S4-actions.md §2.4):Done 票残留 worktree 清理(非 merged 收口链)。
import path from "node:path";
import { closeChainKey } from "../state.mjs";
import { runStep } from "./step.mjs";

export async function worktreeClean(ctx) {
  const ticket = ctx.snapshot.tickets.find((t) => t.number === ctx.finding.ticket);
  if (!ticket) return { status: "skipped", reason: "no-ticket" };
  const branch = ticket.branch ?? ticket.pr?.headRefName ?? "";
  const key = ticket.pr?.number ? closeChainKey(ticket.pr.number, 5) : `worktree-clean:${ticket.number}`;
  return runStep(ctx, {
    key,
    intent: `worktree remove for ${ticket.number}`,
    ticket: ticket.number,
    action: "worktree-clean",
    run: async () => {
      const wts = (await ctx.adapters.vcs.listWorktrees()) ?? [];
      const suffix = String(ticket.number).split("-").pop();
      const wt = wts.find((w) => (branch && w.branch === branch) || String(w.path ?? "").endsWith(`-${suffix}`));
      if (!wt) return { result: "no-worktree", revert: "" };
      const root = ctx.cfg.agent?.worktreeRoot ?? "";
      if (!root || !path.resolve(wt.path).startsWith(path.resolve(root) + "-")) {
        return { skipped: `worktree 不在 worktreeRoot 下:${wt.path}` };
      }
      await ctx.adapters.vcs.worktreeRemove(wt.path);
      await ctx.adapters.vcs.worktreePrune();
      return { result: `removed ${wt.path}`, revert: `git worktree add ${wt.path} ${branch}`.trim() };
    },
  });
}

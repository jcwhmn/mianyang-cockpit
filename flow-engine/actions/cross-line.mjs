// MIANYANG-46:Done 门禁回灌 —— 票 Done 但关联 PR 未合,巡检报红;ask 同意后报回 In Review 复核。
import { runStep } from "./step.mjs";

export async function crossLineStatus(ctx) {
  const f = ctx.finding ?? {};
  const ticket = ctx.snapshot?.tickets?.find((t) => t.number === f.ticket);
  if (!ticket) return { status: "skipped", reason: "no-ticket" };
  const stages = ctx.cfg?.stages ?? {};
  const doneName = stages.done ?? "Done";
  const review = stages.review ?? "In Review";
  const key = f.key ?? `cross-line:${ticket.number}:${ticket.pr?.number ?? "nopr"}`;
  return runStep(ctx, {
    key,
    intent: `move ${ticket.number} "${review}"(Done 回灌,PR 未合)`,
    ticket: ticket.number,
    action: "cross-line-status",
    tier: ctx.tier ?? "ask",
    run: async () => {
      const fresh = await ctx.adapters.tracker.getItem(ticket.itemId);
      if (fresh?.status !== doneName) {
        return { skipped: "not-done-anymore" };
      }
      // shortcut: 只认 snapshot 的 PR 状态(judge 报红依据);跨仓显式关联字段未拍板前不查第二来源
      if (ticket.pr?.state === "MERGED") {
        return { skipped: "pr-merged-now" };
      }
      await ctx.adapters.tracker.setStatusByName(ticket.itemId, review);
      return {
        result: `ticket ${ticket.number} → ${review}(PR #${ticket.pr?.number ?? "?"} 未合)`,
        revert: `yz items move ${ticket.number} "${doneName}"`,
      };
    },
  });
}

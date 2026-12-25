// MIANYANG-25(spec flow-engine-S5-slack-cards.md §2.1):ask 同意后 move Done + revert(§16)。
import { fallbackDoneKey } from "../state.mjs";
import { runStep } from "./step.mjs";

export async function fallbackDone(ctx) {
  const f = ctx.finding ?? {};
  const ticket = ctx.snapshot?.tickets?.find((t) => t.number === f.ticket);
  if (!ticket) return { status: "skipped", reason: "no-ticket" };
  const key = f.key ?? fallbackDoneKey(ticket.number, ticket.pr?.headSha ?? ticket.headSha ?? "nosha");
  const review = ctx.cfg?.stages?.review ?? "In Review";
  const doneName = ctx.cfg?.stages?.done ?? "Done";
  return runStep(ctx, {
    key,
    intent: `move ${ticket.number} ${doneName}(ask 已同意)`,
    ticket: ticket.number,
    action: "fallback-done",
    tier: ctx.tier ?? "ask",
    run: async () => {
      const fresh = await ctx.adapters.tracker.getItem(ticket.itemId);
      if (fresh?.status === doneName) {
        return { result: "ticket-already-done", revert: `yz items move ${ticket.number} "${review}"` };
      }
      await ctx.adapters.tracker.setStatusByName(ticket.itemId, doneName);
      return { result: `ticket ${ticket.number} → ${doneName}`, revert: `yz items move ${ticket.number} "${review}"` };
    },
  });
}

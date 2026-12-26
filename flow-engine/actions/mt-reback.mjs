// MIANYANG-44:mt-reback —— 手测失败回派开发者:票回 In Progress + 起 dev rework 会话(一个动作两步,幂等键同 finding)。
import { runStep } from "./step.mjs";
import { wakeDev } from "./wake-dev.mjs";

function failReason(detail) {
  const m = /失败[:：]\s*(.+)$/.exec(String(detail ?? ""));
  return m ? m[1].slice(0, 80) : "手测失败项";
}

export async function mtReback(ctx) {
  const f = ctx.finding ?? {};
  const ticket = (ctx.snapshot?.tickets ?? []).find((t) => t.number === f.ticket);
  if (!ticket) return { status: "skipped", reason: "no-ticket" };
  const stages = ctx.cfg?.stages ?? {};
  const wip = stages.wip ?? "In Progress";
  return runStep(ctx, {
    key: f.key ?? `mt-reback:${ticket.number}:nosha`,
    intent: `move ${ticket.number} "${wip}" + wake dev(rework)`,
    ticket: ticket.number,
    action: "mt-reback",
    tier: ctx.tier ?? "ask",
    run: async () => {
      const fresh = await ctx.adapters.tracker.getItem(ticket.itemId);
      if (fresh?.status !== (stages.manual ?? "Manual Test")) {
        return { skipped: "not-in-manual-anymore" };
      }
      await ctx.adapters.tracker.setStatusByName(ticket.itemId, wip);
      // 起 dev 修(rework 边界复用 STAGE_BOUNDARY);失败会话未起不阻断回派本身
      let dev = "dev 会话未起(无 worktree/agent)";
      try {
        const r = await wakeDev({ ...ctx, finding: { ...f, key: `wake-dev:${ticket.number}:rework:mt:${String(ticket.headSha ?? "nosha").slice(0, 8)}`, stage: "rework", detail: failReason(f.detail) }, tier: "auto" });
        if (r?.result) dev = String(r.result);
      } catch (e) {
        dev = `dev 会话失败:${String(e.message ?? e).slice(0, 80)}`;
      }
      return {
        result: `${ticket.number} → ${wip};${dev}`,
        revert: `yz items move ${ticket.number} "${stages.manual ?? "Manual Test"}"`,
      };
    },
  });
}

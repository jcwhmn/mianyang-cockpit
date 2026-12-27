// MIANYANG-83:QA 环境故障告警 —— ops 频道 + 票面 comment 双路;不改状态、不派回(修好环境可重跑)。
import { runStep } from "./step.mjs";

export async function alertEnvCard(ctx) {
  const f = ctx.finding ?? {};
  const text = `[alert-env] ${f.ticket} QA 环境故障\n${f.detail ?? ""}\nkey: ${f.key}`;
  return runStep(ctx, {
    key: f.key,
    intent: `环境告警 ${f.ticket}:${f.detail}`,
    ticket: f.ticket,
    action: "alert-env",
    run: async () => {
      const routes = [];
      if (ctx.adapters?.notifier?.send) {
        routes.push(["slack", ctx.adapters.notifier.send({ ticket: f.ticket, category: "alert", text, state: ctx.state })]);
      }
      const item = (ctx.snapshot?.tickets ?? []).find((t) => t.number === f.ticket);
      if (ctx.adapters?.tracker?.comment && item?.itemId) {
        routes.push(["comment", ctx.adapters.tracker.comment(item.itemId, `[flow] 环境故障(非代码问题)\n${f.detail ?? ""}`)]);
      }
      if (!routes.length) {
        ctx.log?.("[alert-env] 无 notifier/tracker,只记台账");
        return { result: "no-channel", revert: "" };
      }
      const settled = await Promise.allSettled(routes.map(([, p]) => p));
      const failed = settled
        .map((r, i) => (r.status === "rejected" ? `${routes[i][0]}:${r.reason?.message ?? r.reason}` : null))
        .filter(Boolean);
      // 两路全挂才落 failed,单路失败只告警(与 mt-notice 同口径:防单通道抖动挡住主告警)
      if (failed.length === routes.length) throw new Error(`环境告警全部失败:${failed.join(" / ")}`);
      if (failed.length) ctx.log?.(`[warn] alert-env 部分失败:${failed.join(" / ")}`);
      return { result: `alerted ${routes.length - failed.length}/${routes.length}`, revert: "" };
    },
  });
}
// MIANYANG-68(G16):respawn 用尽不许静默 —— 一条动作管三件:Slack 告警 + 票面 comment + 进 state.failed。
import { alertCategory } from "../adapters/notify-slack.mjs";
import { recordFailure } from "../state.mjs";
import { runStep } from "./step.mjs";

export async function escalateSession(ctx) {
  const f = ctx.finding ?? {};
  const ticket = (ctx.snapshot?.tickets ?? []).find((t) => t.number === f.ticket) ?? null;
  const text = `[escalate] ${f.ticket} 会话重派用尽,需人介入\n${f.detail ?? ""}`;
  return runStep(ctx, {
    key: f.key,
    intent: `会话升级 ${f.ticket}`,
    ticket: f.ticket,
    action: "session-escalate",
    run: async () => {
      const tracker = ctx.adapters?.tracker;
      const notifier = ctx.adapters?.notifier;
      const done = [];
      const failed = [];
      if (tracker?.comment && ticket?.itemId) {
        try {
          await tracker.comment(ticket.itemId, `${f.detail ?? ""}\n(引擎已停止自动重派;处理后可 boss reset ${f.key} 重试)`);
          done.push("comment");
        } catch (e) {
          failed.push(`comment:${e.message ?? e}`);
        }
      }
      if (notifier?.send) {
        try {
          await notifier.send({ ticket: f.ticket, category: alertCategory(ctx.cfg, f.substate ?? "session-exhausted"), text, state: ctx.state });
          done.push("slack");
        } catch (e) {
          failed.push(`slack:${e.message ?? e}`);
        }
      }
      if (failed.length) ctx.log?.(`[warn] session-escalate ${f.ticket} 部分失败:${failed.join(" / ")}`);
      if (!done.length) throw new Error(`会话升级全部失败(票面 comment + Slack):${failed.join(" / ") || "无适配器"}`);
      // 指人的失败态:独立键,不复用动作键(动作成功会收敛 failed)
      recordFailure(ctx.state, `escalate:${f.key}`, {
        error: f.detail ?? "会话重派用尽",
        ticket: f.ticket,
        action: "session-escalate",
        intent: `会话升级 ${f.ticket}`,
      });
      return { result: `escalated ${done.join("+")}`, revert: "无需回退(纯告警+票面说明)" };
    },
  });
}
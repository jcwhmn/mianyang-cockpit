// MIANYANG-53(spec flow-engine-S11-idle-alerts.md §2.1):全局告警动作 —— 一条 finding 一条 Slack(ops 频道),幂等键防重发。
import { alertCategory } from "../adapters/notify-slack.mjs";
import { runStep } from "./step.mjs";

export async function sendAlert(ctx) {
  const f = ctx.finding ?? {};
  const text = `[alert] ${f.substate}\n${f.detail}\nkey: ${f.key}`;
  return runStep(ctx, {
    key: f.key,
    intent: `告警 ${f.substate}:${f.detail}`,
    ticket: null,
    action: "alert",
    run: async () => {
      const notifier = ctx.adapters?.notifier;
      if (!notifier?.send) {
        ctx.log?.(`[alert] ${f.substate} 无 notifier,只记台账`);
        return { result: "no-notifier", revert: "" };
      }
      await notifier.send({ category: alertCategory(ctx.cfg, f.substate), text, state: ctx.state });
      return { result: "sent", revert: "" };
    },
  });
}
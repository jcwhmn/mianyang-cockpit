// MIANYANG-83:PR 被关闭未合并 → 叫人看(judge 判态已有,本动作只负责发)。
import { prNumberOf, prUrl, sendCard } from "./notify-cards.mjs";

export async function prClosedCard(ctx) {
  const f = ctx.finding ?? {};
  const num = prNumberOf(f);
  const url = prUrl(ctx, num);
  const text = `[pr-closed] ${f.ticket} PR #${num || "?"} 已关闭未合并\n${f.detail ?? ""}${url ? `\n${url}` : ""}\n需要时重开或另建 PR。`;
  return sendCard(ctx, { key: f.key, intent: `PR 关闭提醒 ${f.ticket}`, category: "action", ticket: f.ticket, text });
}

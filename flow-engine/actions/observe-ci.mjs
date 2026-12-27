// MIANYANG-83:CI 长 pending → 提醒(key 已按 ciHangMinutes 桶,桶内只一次)。
import { prNumberOf, prUrl, sendCard } from "./notify-cards.mjs";

export async function observeCi(ctx) {
  const f = ctx.finding ?? {};
  const url = prUrl(ctx, prNumberOf(f));
  const text = `[observe-ci] ${f.ticket} ${f.detail ?? "CI 运行中"}\n挂太久可能卡死:${url || "PR 页"}`;
  return sendCard(ctx, { key: f.key, intent: `CI 挂起提醒 ${f.ticket}`, category: "flow", ticket: f.ticket, text });
}

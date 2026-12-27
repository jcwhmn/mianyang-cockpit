// MIANYANG-83:PR 落后 main(无冲突)→ 提示 rebase(key 已按 1h 桶)。
import { prNumberOf, prUrl, sendCard } from "./notify-cards.mjs";

export async function notifyBehind(ctx) {
  const f = ctx.finding ?? {};
  const url = prUrl(ctx, prNumberOf(f));
  const text = `[behind] ${f.ticket} ${f.detail ?? "PR 落后 main"}\nrebase 后再合:${url || "PR 页"}`;
  return sendCard(ctx, { key: f.key, intent: `落后提醒 ${f.ticket}`, category: "flow", ticket: f.ticket, text });
}

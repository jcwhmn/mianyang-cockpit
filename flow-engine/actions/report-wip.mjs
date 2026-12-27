// MIANYANG-83:WIP 已满汇报 → ops 频道(说明为何不再派工),不改票。
import { sendCard } from "./notify-cards.mjs";

export async function reportWip(ctx) {
  const f = ctx.finding ?? {};
  const text = `[report-wip] ${f.ticket} ${f.detail ?? "WIP 已满"}\n在飞票做完前置动作后再派;满员期间不拉新票。`;
  return sendCard(ctx, { key: f.key ?? `report-wip:${f.ticket}`, intent: `WIP 汇报 ${f.ticket}`, category: "alert", ticket: null, text });
}

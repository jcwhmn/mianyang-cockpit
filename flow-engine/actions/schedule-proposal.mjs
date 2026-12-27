// MIANYANG-83:To Do 无 sprint → 排期提案卡(建议挂当前 active sprint)。
import { sendCard } from "./notify-cards.mjs";

export async function scheduleProposal(ctx) {
  const f = ctx.finding ?? {};
  const active = (ctx.snapshot?.sprints ?? []).find((s) => String(s?.status ?? s?.state ?? "") === "active");
  const text =
    `[schedule-proposal] ${f.ticket} 待排期\n${f.detail ?? "To Do 无 sprint"}` +
    (active?.name ? `\n建议挂:${active.name}` : "\n当前无 active sprint");
  return sendCard(ctx, { key: f.key, intent: `排期提案 ${f.ticket}`, category: "action", ticket: f.ticket, text });
}

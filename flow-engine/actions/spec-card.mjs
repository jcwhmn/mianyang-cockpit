// MIANYANG-38:spec 卡「同意」回执 → 与 thread「spec 通过」同一信号:mark spec approved + wake-dev(impl)。
import { specKey, wakeDevKey } from "../state.mjs";
import { markSpecApproved } from "../signals.mjs";
import { wakeDev } from "./wake-dev.mjs";

export async function specCard(ctx) {
  const finding = ctx.finding ?? {};
  const ticket = finding.ticket;
  if (!ticket) return { status: "skipped", reason: "no-ticket" };
  const round = Number(/:v(\d+)$/.exec(String(finding.key ?? ""))?.[1] ?? ctx.state?.signals?.[ticket]?.specRound ?? 1);
  // 与 signals.mjs 同一条收敛路径:actions[spec:<票>:vN] done → judge 不再发 spec-pending-review
  const approved = markSpecApproved(ctx.state, ticket, round, { source: "card", id: `ask:${finding.key}` }, ctx.now ?? Date.now());
  if (approved) ctx.log?.(`[spec] ${ticket} v${round} spec approved(card 回执)`);
  // 幂等键 = wake-dev:<票>:impl:v<round>,重复同意不重复起会话;prompt 边界复用 STAGE_BOUNDARY.impl
  const impl = await wakeDev({
    ...ctx,
    finding: { ...finding, stage: "impl", key: wakeDevKey(ticket, "impl", round), round, detail: finding.detail ?? "" },
  });
  return { status: impl?.status === "done" ? "done" : impl?.status ?? "done", approved, round };
}

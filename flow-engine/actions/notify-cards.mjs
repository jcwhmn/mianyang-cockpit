// MIANYANG-67(控制面通知):proposal / digest / nudge / merge-reminder —— 纯通知,不改任何状态。
// 幂等靠 runStep 的 finding.key(judge 已含日桶/SHA),发送失败照常落 state.failed。
import { runStep } from "./step.mjs";

/** MIANYANG-83:PR 号/链接解析导出给同目录 PR 通知动作复用。 */
export const prNumberOf = (f) => Number(/#(\d+)/.exec(String(f?.detail ?? ""))?.[1] ?? 0);
export const prUrl = (ctx, num) => {
  const repo = ctx.cfg?.vcs?.repo;
  return repo && num ? `https://github.com/${repo}/pull/${num}` : "";
};

/** MIANYANG-83:卡发送外壳导出给同目录动作复用(alert-env/pr-closed-card/...)。 */
export async function sendCard(ctx, { key, intent, category, ticket, text }) {
  return runStep(ctx, {
    key,
    intent,
    ticket,
    action: ctx.finding?.action,
    run: async () => {
      const notifier = ctx.adapters?.notifier;
      if (!notifier?.send) {
        ctx.log?.(`[${ctx.finding?.action}] 无 notifier,只记台账`);
        return { result: "no-notifier", revert: "" };
      }
      await notifier.send({ ticket, category, text, state: ctx.state });
      return { result: "sent", revert: "" };
    },
  });
}

/** proposal:To Do 未派工 → 「票 X 待派工」卡 + 建议人(WIP 最少者;无人在做则不给建议)。 */
export async function proposeAssignment(ctx) {
  const f = ctx.finding ?? {};
  const tickets = ctx.snapshot?.tickets ?? [];
  const wip = ctx.cfg?.stages?.wip ?? "In Progress";
  const load = {};
  for (const t of tickets) if (t.status === wip && t.assignee) load[t.assignee] = (load[t.assignee] ?? 0) + 1;
  const suggest = Object.entries(load).sort((a, b) => a[1] - b[1])[0]?.[0] ?? null;
  const text =
    `[proposal] ${f.ticket} 待派工\n${f.detail ?? ""}` +
    (suggest ? `\n建议:${suggest}(当前 WIP ${load[suggest]})` : "\n建议:无(看板无人在做)");
  return sendCard(ctx, { key: f.key, intent: `派工提醒 ${f.ticket}`, category: "action", ticket: f.ticket, text });
}

/** digest:blocked/overdue 合并摘要 —— 同一天桶一张卡列多票;key 取日桶聚合,先到者发卡,其余 skip。 */
export async function sendDigest(ctx) {
  const f = ctx.finding ?? {};
  const bucket = String(f.key ?? "").split(":")[1] ?? "unknown";
  const peers = (ctx.findings ?? []).filter((x) => x.action === "digest" && String(x.key ?? "").split(":")[1] === bucket);
  const lines = peers.map((x) => `- ${x.ticket}:${x.detail ?? x.substate}`);
  const text = `[digest] blocked/overdue 摘要(${lines.length} 票)\n${lines.join("\n")}`;
  return sendCard(ctx, { key: `digest:card:${bucket}`, intent: "blocked/overdue 日摘要", category: "action", ticket: null, text });
}

/** nudge:In Progress 久无 commit → 催办卡(仅提示;key 含日桶,同日不重发)。 */
export async function sendNudge(ctx) {
  const f = ctx.finding ?? {};
  const text = `[nudge] ${f.ticket} 催办\n${f.detail ?? ""}`;
  return sendCard(ctx, { key: f.key, intent: `催办 ${f.ticket}`, category: "flow", ticket: f.ticket, text });
}

/** merge-reminder:PR 全绿待人工合并(merge-pr 是 never 不执行,通知走这条 auto 路径)。 */
export async function sendMergeReminder(ctx) {
  const f = ctx.finding ?? {};
  const url = prUrl(ctx, prNumberOf(f));
  const text = `[merge-reminder] ${f.detail ?? "PR 全绿待人工合并"}${url ? `\n${url}` : ""}`;
  return sendCard(ctx, { key: f.key, intent: `合并提醒 ${f.ticket}`, category: "action", ticket: f.ticket, text });
}


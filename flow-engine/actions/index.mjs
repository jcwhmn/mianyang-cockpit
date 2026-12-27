// MIANYANG-24/25:执行器 —— auto 按 policy 执行;ask/never 发决策卡、收 Slack 回执、审批后执行。
import { validatePolicy, tierOf } from "../policy.mjs";
import { formatAskCard, parseReceipts, resolveAskTier } from "../ask-cards.mjs";
import { closeChain } from "./close-chain.mjs";
import { specCard } from "./spec-card.mjs";
import { createPr } from "./create-pr.mjs";
import { worktreeClean } from "./worktree-clean.mjs";
import { fallbackDone } from "./fallback-done.mjs";
import { crossLineStatus } from "./cross-line.mjs";
import { mtReback } from "./mt-reback.mjs";
import { wakeDev } from "./wake-dev.mjs";
import { wakeMt } from "./wake-mt.mjs";
import { dispatch } from "./dispatch.mjs";
import { sendAlert } from "./alert.mjs";
import { proposeAssignment, sendDigest, sendNudge, sendMergeReminder } from "./notify-cards.mjs";
import { alertEnvCard } from "./alert-env.mjs";
import { prClosedCard } from "./pr-closed-card.mjs";
import { observeCi } from "./observe-ci.mjs";
import { notifyBehind } from "./notify-behind.mjs";
import { scheduleProposal } from "./schedule-proposal.mjs";
import { reportWip } from "./report-wip.mjs";
import { notifyManualTest } from "./mt-notice.mjs";
import { restartQa } from "./restart-qa.mjs";
import { qaRun } from "./qa-run.mjs";
import { escalateSession } from "./session-escalate.mjs";
import { notifyWake } from "./notify-wake.mjs";
import { rerunCi } from "./rerun-ci.mjs";

const ACTION_MAP = {
  "close-chain": closeChain,
  "create-pr": createPr,
  "worktree-clean": worktreeClean,
  "fallback-done": fallbackDone,
  "cross-line-status": crossLineStatus,
  "mt-exec": wakeMt,
  "mt-reback": mtReback,
  "wake-dev": wakeDev,
  "spec-card": specCard,
  "mt-prep-request": wakeMt,
  "mt-clean": wakeMt,
  dispatch,
  alert: sendAlert,
  proposal: proposeAssignment,
  digest: sendDigest,
  nudge: sendNudge,
  "merge-reminder": sendMergeReminder,
  "mt-notice": notifyManualTest,
  "restart-qa": restartQa,
  "qa-run": qaRun,
  "session-escalate": escalateSession,
  "notify-wake": notifyWake,
  "alert-env": alertEnvCard,
  "pr-closed-card": prClosedCard,
  "observe-ci": observeCi,
  "notify-behind": notifyBehind,
  "schedule-proposal": scheduleProposal,
  "report-wip": reportWip,
  "rerun-ci": rerunCi,
};

const askKeyOf = (f) => f.key ?? `${f.action}:${f.ticket ?? "global"}`;

/** MIANYANG-64:自检 —— policy.auto ∪ ask ∪ judge 声明里无 ACTION_MAP 实现的动作,按档位分组。 */
export function unimplementedActions(policy, declaredActions = []) {
  const miss = (list) => [...new Set(list)].filter((a) => a && !ACTION_MAP[a]);
  const not = (list) => (a) => !list.includes(a);
  return {
    auto: miss(policy.auto),
    ask: miss(policy.ask).filter(not(policy.auto)),
    judgeOnly: miss(declaredActions).filter(not(policy.auto)).filter(not(policy.ask)).filter(not(policy.never)),
  };
}

function nextAskId(state) {
  return Math.max(0, ...Object.values(state.asks ?? {}).map((a) => Number(a.id) || 0)) + 1;
}

/** 动作的可回退命令;写不出 → 返回空串(由 resolveAskTier 升 never)。 */
export function revertForFinding(finding, cfg = {}) {
  if (typeof finding.revert === "string" && finding.revert.trim()) return finding.revert.trim();
  const stages = cfg.stages ?? {};
  const ticket = finding.ticket ?? "?";
  switch (finding.action) {
    case "fallback-done":
      return `yz items move ${ticket} "${stages.review ?? "In Review"}"`;
    case "mt-reback":
      // MIANYANG-44:回派错了可一键退回手测
      return `yz items move ${ticket} "${stages.manual ?? "Manual Test"}"`;
    case "cross-line-status":
      // MIANYANG-46:回灌后若发现 PR 其实已合,可一键恢复 Done
      return `yz items move ${ticket} "${stages.done ?? "Done"}"(确认 PR 已合后)`;
    case "close-duplicate":
      return `yz items move ${ticket} "${stages.todo ?? "To Do"}"`;
    case "rerun-ci":
      return "无需回退(re-run 可重跑)";
    case "wake-dev":
      return `结束 dev-${ticket} 会话`;
    case "mt-prep-request":
      return `结束 mt-${ticket} 会话`;
    case "mt-clean":
      return `重跑 mt-${ticket} 清理段`;
    case "session-escalate":
      // MIANYANG-68:纯告警 + 票面说明,无副作用可回退
      return "无需回退(纯告警)";
    case "mt-notice":
      // MIANYANG-16:纯通知,无副作用可回退;下轮按幂等键重发
      return "无需回退(纯通知)";
    case "spec-card":
      // MIANYANG-38:有显式 revert,tier 不再被降 never
      return `yz items move ${ticket} "${stages.wip ?? "In Progress"}"(spec 打回重写)`;
    case "dispatch":
      return `yz items move ${ticket} "${stages.todo ?? "To Do"}"(并删 worktree)`;
    default:
      return "";
  }
}

export function registerAsk(state, finding, { tier, revert = "", now = Date.now(), timeoutHours = 4 } = {}) {  state.asks ??= {};
  const key = askKeyOf(finding);
  if (state.asks[key]) return { ask: state.asks[key], created: false };
  const finalTier = resolveAskTier(tier, revert);
  const ticket = finding.ticket ?? null;
  const detail = finding.detail || finding.substate || "";
  const target = ticket ? `${ticket}（${detail}）` : detail || finding.action || "?";
  const ask = {
    id: nextAskId(state),
    key,
    ticket,
    action: finding.action,
    substate: finding.substate ?? null,
    tier: finalTier,
    target,
    impact: finding.impact ?? `票当前 ${finding.substate ?? "待处理"}`,
    revert: revert ?? "",
    detail,
    timeoutHours,
    createdAt: new Date(now).toISOString(),
    state: finalTier === "never" ? "never" : "pending",
    messageTs: null,
    channel: null,
    decision: null,
    decidedAt: null,
    remindedAt: null,
    escalatedAt: null,
    executedAt: null,
  };
  state.asks[key] = ask;
  return { ask, created: true };
}

/** MIANYANG-87:spec 就绪待人工的票面 comment(卡片只是瞬时消息,实测被通知流淹没)。 */
export function formatSpecReadyComment(ask = {}) {
  const id = ask.id != null ? `#${ask.id}` : "#?";
  const impact = String(ask.impact ?? "").trim();
  return [
    `[spec 就绪 · 等人工过目] ${ask.ticket ?? ""} ${ask.detail ?? ""}`.trim(),
    `- spec 摘要:${impact ? impact.replace(/\n/g, "\n  ") : "(见分支 spec 文件)"}`,
    "- 回执:本票 comment 回「spec 通过」→ 起 impl;回「spec 打回:<理由>」→ 重新起草",
    `- 或 Slack 卡片 ${id} 同意 / 跳过`,
  ].join("\n");
}

/** 票面写 spec 就绪提醒(失败不阻断卡片发送)。 */
async function notifySpecReadyOnTicket(ctx, ask) {
  const tracker = ctx.adapters?.tracker;
  const item = (ctx.snapshot?.tickets ?? []).find((t) => t.number === ask.ticket);
  if (!tracker?.comment || !item?.itemId) return false;
  try {
    await tracker.comment(item.itemId, formatSpecReadyComment(ask));
    return true;
  } catch (e) {
    ctx.log?.(`[warn] spec 就绪 comment 写入失败:${e.message ?? e}`);
    return false;
  }
}

async function handleAskFindings(findings, ctx) {
  const policy = validatePolicy(ctx.cfg?.policy);
  const planned = [];
  const cards = [];
  const undeclared = [];
  const notifier = ctx.adapters?.notifier;
  const timeoutHours = Number(ctx.cfg?.limits?.askTimeoutHours ?? 4);
  for (const f of findings) {
    if (!f.action) continue;
    const tier = tierOf(f.action, policy);
    if (tier === "auto") continue;
    planned.push({ key: f.key, action: f.action, tier, ticket: f.ticket });
    // 未在 policy.ask/never 显式声明的动作按安全缺省 ask 只列计划,避免给每个低优先级 finding 发卡片
    const explicit = policy.ask.includes(f.action) || policy.never.includes(f.action);
    if (!explicit) {
      // MIANYANG-34:缺省不逐条喷(backlog/提案类刷屏),汇总一行;详情要 --verbose
      if (ctx.opts?.verbose) ctx.log?.(`[ask ] ${f.action}:${f.ticket ?? "global"} 未在 policy.ask/never 显式声明,只列计划不发卡`);
      else undeclared.push(`${f.action}:${f.ticket ?? "global"}`);
      continue;
    }
    if (ctx.dryRun) {
      ctx.log?.(`[${tier === "ask" ? "ask " : "never"}] ${f.action}:${f.ticket ?? "global"} 卡片 planned`);
      continue;
    }
    const revert = revertForFinding(f, ctx.cfg);
    const { ask, created } = registerAsk(ctx.state, f, { tier, revert, now: ctx.now, timeoutHours });
    // MIANYANG-54:上次发送失败的卡片这轮重发,不能当「已发」跳过
    if (!created && !ask.sendFailed) {
      ctx.log?.(`[${ask.tier === "never" ? "never" : "ask "}] ${ask.key} 卡片已发 #${ask.id}(${ask.state}) skip`);
      continue;
    }
    // MIANYANG-87:spec 就绪 → 票面同步落一条(每张卡只写一次),与 Slack 卡片并存
    if (created && ask.action === "spec-card") await notifySpecReadyOnTicket(ctx, ask);
    const text = formatAskCard({
      id: ask.id,
      tier: ask.tier,
      action: ask.action,
      target: ask.target,
      ticket: ask.ticket,
      impact: ask.impact,
      revert: ask.revert,
      detail: ask.detail,
      timeoutHours,
    });
    if (notifier?.send) {
      try {
        const res = await notifier.send({ ticket: ask.ticket, category: "action", text, state: ctx.state });
        ask.messageTs = res?.ts ?? null;
        ask.channel = res?.channel ?? null;
        delete ask.sendFailed;
      } catch (e) {
        // MIANYANG-54:发送失败要留痕并下轮重试;Slack 一挂决策链就断,不能只 warn 后当已发
        ask.sendFailed = true;
        ctx.log?.(`[error] 卡片发送失败(已标记重发) ${ask.key}:${e.message ?? e}`);
      }
    }
    ctx.saveState?.();
    cards.push({ id: ask.id, key: ask.key, tier: ask.tier });
    ctx.log?.(`[${ask.tier === "never" ? "never" : "ask "}] ${ask.key} card #${ask.id} ${ask.tier}`);
  }
  if (undeclared.length && !ctx.opts?.verbose) {
    const kinds = {};
    for (const k of undeclared) {
      const act = k.split(":")[0];
      kinds[act] = (kinds[act] ?? 0) + 1;
    }
    const brief = Object.entries(kinds).map(([k, v]) => `${k}×${v}`).join(" ");
    ctx.log?.(`[ask ] ${undeclared.length} 条未声明动作只列计划不发卡(${brief};--verbose 看逐条)`);
  }
  return { planned, cards };
}

async function remindExpiredAsks(ctx) {
  const timeoutHours = Number(ctx.cfg?.limits?.askTimeoutHours ?? 4);
  const escalateHours = Number(ctx.cfg?.limits?.askEscalateHours ?? timeoutHours);
  const timeoutMs = timeoutHours * 3600_000;
  const escalateMs = escalateHours * 3600_000;
  const notifier = ctx.adapters?.notifier;
  const reminders = [];
  const escalations = [];
  const send = async (ask, text) => {
    if (!notifier?.send) return;
    try {
      await notifier.send({ ticket: ask.ticket, category: "flow", text, state: ctx.state });
    } catch (e) {
      ctx.log?.(`[warn] 提醒发送失败 #${ask.id}:${e.message ?? e}`);
    }
  };
  for (const ask of Object.values(ctx.state.asks ?? {})) {
    if (ask.tier !== "ask" || ask.state !== "pending") continue;
    const created = Date.parse(ask.createdAt ?? "");
    if (!Number.isFinite(created)) continue;
    const blockedH = ((ctx.now - created) / 3600_000).toFixed(1);

    if (!ask.remindedAt) {
      if (ctx.now - created < timeoutMs) continue;
      if (ctx.dryRun) {
        reminders.push({ id: ask.id, dry: true });
        continue;
      }
      await send(
        ask,
        `[#${ask.id}] 提醒  ${ask.action}  ${ask.target}\n` +
          `      超过 ${timeoutHours}h 未回执(已阻塞 ${blockedH}h),默认不执行;回执:#${ask.id} 同意 / #${ask.id} 跳过`,
      );
      ask.remindedAt = new Date(ctx.now).toISOString();
      reminders.push({ id: ask.id, ticket: ask.ticket });
      ctx.log?.(`[ask ] #${ask.id} 超时 ${timeoutHours}h 提醒(已阻塞 ${blockedH}h)`);
      continue;
    }

    // MIANYANG-53(S11 §2.4):提醒后再过 escalateHours 仍无回执 → 升级一条(带阻塞时长)
    if (ask.escalatedAt) continue;
    const reminded = Date.parse(ask.remindedAt);
    if (!Number.isFinite(reminded) || ctx.now - reminded < escalateMs) continue;
    if (ctx.dryRun) {
      escalations.push({ id: ask.id, dry: true });
      continue;
    }
    await send(
      ask,
      `[#${ask.id}] 升级  ${ask.action}  ${ask.target}\n` +
        `      已阻塞 ${blockedH}h(超过 ${timeoutHours}h 提醒 + ${escalateHours}h 升级);超时一律不执行。\n` +
        `      回执:#${ask.id} 同意 / #${ask.id} 跳过`,
    );
    ask.escalatedAt = new Date(ctx.now).toISOString();
    escalations.push({ id: ask.id, ticket: ask.ticket });
    ctx.log?.(`[ask ] #${ask.id} 已阻塞 ${blockedH}h,升级(只发一次)`);
  }
  if ((reminders.length || escalations.length) && !ctx.dryRun) ctx.saveState?.();
  return { reminders, escalations };
}

/** 轮询 Slack thread 回执:同意 → approved;跳过 → skipped;幂等只消费一次。 */
export async function pollAskReceipts(ctx) {
  const { state, adapters, log } = ctx;
  if (ctx.dryRun) return [];
  const notifier = adapters?.notifier;
  const pending = Object.values(state.asks ?? {}).filter((a) => a.tier === "ask" && a.state === "pending");
  if (!pending.length || !notifier?.fetchThread) return [];
  const tickets = [...new Set(pending.map((a) => a.ticket).filter(Boolean))];
  const cardByTs = {};
  for (const a of Object.values(state.asks ?? {})) if (a.messageTs) cardByTs[a.messageTs] = a.id;
  const updated = [];
  for (const ticket of tickets) {
    let messages = [];
    try {
      messages = (await notifier.fetchThread({ ticket, state })) ?? [];
    } catch (e) {
      log?.(`[warn] 读取 Slack thread ${ticket} 失败:${e.message ?? e}`);
      continue;
    }
    for (const ev of parseReceipts(messages, { cardByTs })) {
      const ask = pending.find((a) => a.id === ev.id && a.ticket === ticket && a.state === "pending");
      if (!ask) continue;
      ask.state = ev.verb === "approve" ? "approved" : "skipped";
      ask.decision = ev.verb;
      ask.decidedAt = new Date(ctx.now).toISOString();
      ask.receipt = { source: ev.source, ts: ev.ts, userId: ev.userId ?? null };
      updated.push({ id: ask.id, ticket, verb: ev.verb, source: ev.source });
      log?.(`[ask ] #${ask.id} ${ticket} 回执 ${ev.verb}(${ev.source})`);
    }
  }
  if (updated.length) ctx.saveState?.();
  return updated;
}

/** 已同意的 ask → 调动作实现(台账 tier:"ask",revert 记入);无实现只标 no-impl。 */
export async function executeApprovedAsks(ctx) {
  const executed = [];
  const approved = Object.values(ctx.state.asks ?? {}).filter((a) => a.tier === "ask" && a.state === "approved");
  for (const ask of approved) {
    const fn = ACTION_MAP[ask.action];
    if (!fn) {
      ctx.log?.(`[ask ] #${ask.id} ${ask.action} 无执行实现,跳过`);
      executed.push({ id: ask.id, action: ask.action, status: "no-impl" });
      if (!ctx.dryRun) {
        ask.state = "no-impl";
        ctx.saveState?.();
      }
      continue;
    }
    if (ctx.dryRun) {
      executed.push({ id: ask.id, action: ask.action, status: "dry" });
      continue;
    }
    // MIANYANG-43:非 dryRun 且无 snapshot = 即时执行不可信,显式报错而非静默 skipped。
    // 不改 state(保持 approved),下一轮 boss cycle 会重试;否则 pending 卡不再被回执/执行链拾取,永卡。
    if (!ctx.snapshot) {
      ctx.log?.(`[ask ] #${ask.id} ${ask.action} 无 snapshot,本轮无法即时执行,待下轮重试(仍 approved)`);
      executed.push({ id: ask.id, action: ask.action, status: "skipped", pending: true });
      continue;
    }
    const finding = {
      ticket: ask.ticket,
      action: ask.action,
      key: ask.key,
      substate: ask.substate,
      detail: ask.detail,
      revert: ask.revert,
      tier: "ask",
    };
    try {
      const res = await fn({ ...ctx, finding, tier: "ask" });
      const status = res?.status ?? "done";
      if (status === "done") {
        ask.state = "executed";
        ask.executedAt = new Date(ctx.now).toISOString();
      }
      executed.push({ id: ask.id, action: ask.action, status });
      ctx.saveState?.();
    } catch (e) {
      ask.state = "error";
      ctx.saveState?.();
      log?.(`[ask ] #${ask.id} 执行失败:${e.message ?? e}`);
      executed.push({ id: ask.id, action: ask.action, status: "error", error: String(e.message ?? e) });
    }
  }
  return executed;
}

export async function executeActions(findings, ctx) {
  const policy = validatePolicy(ctx.cfg?.policy);
  ctx.findings = findings; // MIANYANG-67:digest 等聚合动作要看同轮全部 finding
  const executed = [];
  const planned = [];
  for (const f of findings) {
    if (!f.action) continue;
    const tier = tierOf(f.action, policy);
    if (tier !== "auto") continue;
    const fn = ACTION_MAP[f.action];
    if (!fn) {
      planned.push({ key: f.key, action: f.action, tier, ticket: f.ticket, note: "no-auto-impl" });
      continue;
    }
    try {
      const res = await fn({ ...ctx, finding: f, tier });
      executed.push({ key: f.key, action: f.action, ticket: f.ticket, status: res?.status ?? "done" });
    } catch (e) {
      executed.push({ key: f.key, action: f.action, ticket: f.ticket, status: "error", error: String(e.message ?? e) });
    }
  }
  const asks = await handleAskFindings(findings, ctx);
  planned.push(...asks.planned);
  const { reminders, escalations } = await remindExpiredAsks(ctx);
  return { executed, planned, cards: asks.cards, reminders, escalations, note: "MIANYANG-24/25" };
}

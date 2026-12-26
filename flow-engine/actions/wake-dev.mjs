// MIANYANG-27(spec flow-engine-S7-dev-session.md):wake-dev —— 一次性 pi 会话(--session-id dev-<票>,cwd=worktree)。
import { isDone, specKey, wakeDevKey } from "../state.mjs";
import { runStep } from "./step.mjs";
import { recordSession } from "./session-watch.mjs";

const STAGE_BOUNDARY = {
  "spec-draft": "只写 spec,不写实现;写完 commit spec 并退出",
  "revise-spec": (round) => `只按反馈改 spec;不要实现;改完 commit v${round} 并退出`,
  impl: (round) => `spec v${round} 已通过,开始实现;验证绿 → push → move QA 后退出`,
  rework: (_round, detail) => `按 run 日志修 ${detail || "失败项"};修完重新 move QA 后退出`,
  "fix-ci": (_round, detail) => `只修 ${detail || "CI 失败项"};推同分支;票停 In Review`,
  "fix-conflict": (_round, detail) => `只解 ${detail || "与 main 的冲突"};rebase main → push 同分支;票停 In Review`,
};

export function buildStagePrompt(_cfg, { ticket, stage, round = 1, feedback = "", detail = "" } = {}) {
  const template = STAGE_BOUNDARY[stage];
  if (!template) throw new Error(`wake-dev: 未知阶段 ${stage}`);
  const n = Number(round) || 1;
  const boundary = typeof template === "function" ? template(n, detail) : template;
  const prefix = stage === "revise-spec" ? `[${ticket}] 用户反馈(原文):${feedback ?? ""}\n` : `[${ticket}] `;
  return `${prefix}${boundary}`;
}

const SUBSTATE_STAGE = {
  "spec-draft": "spec-draft",
  "spec-revising": "revise-spec",
  "qa-rework": "rework",
  "ci-red": "fix-ci",
  conflict: "fix-conflict",
};

export function stageOfFinding(finding) {
  if (finding?.stage) return finding.stage;
  return SUBSTATE_STAGE[finding?.substate] ?? null;
}

function roundFromKey(key) {
  const m = /:v(\d+)$/.exec(String(key ?? ""));
  return m ? Number(m[1]) : null;
}

/** 按 ticket.branch / 路径后缀匹配真实 worktree;找不到返回 null(不猜路径)。 */export async function resolveTicketWorktree(ctx, ticket) {
  const vcs = ctx?.adapters?.vcs;
  if (!vcs?.listWorktrees) return null;
  let worktrees = [];
  try {
    worktrees = (await vcs.listWorktrees()) ?? [];
  } catch {
    return null;
  }
  const branch =
    ticket?.branch ??
    (ticket?.gitRefs ?? []).find((g) => g.kind === "branch")?.ref ??
    ticket?.pr?.headRefName ??
    "";
  const suffix = String(ticket?.number ?? "").split("-").pop();
  const hit = worktrees.find(
    (w) => (branch && w.branch === branch) || (suffix && String(w.path ?? "").endsWith(`-${suffix}`)),
  );
  return hit?.path ?? null;
}

/** MIANYANG-68(G4):主 checkout 守卫 —— 分支不在 main 就拒绝拉会话/建分支(不自动切,避免与人打架)。 */
export async function assertMainCheckout(ctx) {
  const vcs = ctx?.adapters?.vcs;
  const main = ctx?.cfg?.vcs?.mainBranch ?? "main";
  if (!vcs?.currentBranch) return { ok: true, branch: null };
  let branch = null;
  try {
    branch = await vcs.currentBranch();
  } catch (e) {
    ctx.log?.(`[warn] 读主 checkout 分支失败(放行):${e.message ?? e}`);
    return { ok: true, branch: null };
  }
  if (!branch || branch === main || branch === "HEAD") return { ok: true, branch };
  return { ok: false, branch, main };
}

/** 守卫拒绝时不能默不作声 —— Slack alert 一路(dry-run 不发,dry-run 零外呼;发不出去只记日志)。 */
async function alertOffMain(ctx, guard, ticket) {
  const text = `[guard] ${ticket ?? "?"} 拒绝:主 checkout 在 ${guard.branch},不在 ${guard.main}。不自动切分支,人工处理后再派。`;
  ctx.log?.(text);
  if (ctx.dryRun) return;
  try {
    await ctx.adapters?.notifier?.send?.({ ticket: ticket ?? null, category: "alert", text, state: ctx.state });
  } catch (e) {
    ctx.log?.(`[warn] 守卫告警发送失败:${e.message ?? e}`);
  }
}

export async function wakeDev(ctx) {
  const finding = ctx.finding ?? {};
  const ticket = (ctx.snapshot?.tickets ?? []).find((t) => t.number === finding.ticket);
  if (!ticket) return { status: "skipped", reason: "no-ticket" };
  const stage = finding.stage ?? stageOfFinding(finding);
  if (!stage || !STAGE_BOUNDARY[stage]) return { status: "skipped", reason: "unknown-stage" };
  const sig = ctx.state?.signals?.[ticket.number];
  const explicitRound = finding.round == null ? null : Number(finding.round);
  const round = Number.isFinite(explicitRound)
    ? explicitRound
    : (roundFromKey(finding.key) ?? Number(sig?.specRound ?? 1));
  const cwd = await resolveTicketWorktree(ctx, ticket);
  if (!cwd) {
    ctx.log?.(`[wake] ${ticket.number} ${stage} skip no-worktree`);
    return { status: "skipped", reason: "no-worktree" };
  }
  const agent = ctx.adapters?.agent;
  if (!agent?.spawnSession) throw new Error("wake-dev: 缺 agent 适配器");
  // MIANYANG-68:主 checkout 不在 main → 不拉会话(并行串线实锤:A118)
  const guard = await assertMainCheckout(ctx);
  if (!guard.ok) {
    await alertOffMain(ctx, guard, ticket.number);
    return { status: "skipped", reason: "main-checkout-off-main" };
  }
  const prefix = ctx.cfg?.agent?.devSessionPrefix ?? "dev-";
  const sessionId = `${prefix}${ticket.number}`;
  const prompt =
    buildStagePrompt(ctx.cfg, {
      ticket: ticket.number,
      stage,
      round,
      feedback: finding.feedback ?? sig?.feedback ?? "",
      detail: finding.detail ?? "",
    }) +
    // MIANYANG-42:重派要带上下文 —— 盘上已有未提交实现,接着做别重写
    (finding.redeploy ? "\n注意:盘上已有未提交实现,接着做别重写" : "");
  const specStage = stage === "spec-draft" || stage === "revise-spec" || stage === "impl";
  // MIANYANG-60:重派(respawn: 键)不许被 specStage 折叠覆写,否则与首轮已 done 键撞车 → 永远 skip already-done
  const isRespawn = String(finding.key ?? "").startsWith("respawn:");
  const key = finding.fromNext || (specStage && !isRespawn)
    ? wakeDevKey(ticket.number, stage, round)
    : (finding.key ?? wakeDevKey(ticket.number, stage, round));
  let res;
  try {
    res = await runStep(ctx, {
      key,
      intent: `${sessionId} ${stage}`,
      ticket: ticket.number,
      action: "wake-dev",
      run: async () => {
        const r = await agent.spawnSession({ sessionId, prompt, cwd });
        const pid = r?.pid;
        if (!pid) throw new Error(`${sessionId} spawn 未返回 pid`); // MIANYANG-37:「没起来」不许记 done
        // MIANYANG-42:pid 台账(S7 §2.6),供 session-watch 每轮判活/重派
        recordSession(ctx.state, { sessionId, pid, ticket: ticket.number, stage, cwd, action: "wake-dev" });
        return {
          result: `spawned ${sessionId} ${stage} pid=${pid}`,
          revert: `结束 ${sessionId} 会话(pid=${pid})`,
        };
      },
    });
  } catch (e) {
    // MIANYANG-37:起不来要让人看见 —— 失败态已由 runStep 落盘,这里补一条卡片告警
    const notifier = ctx.adapters?.notifier;
    if (notifier?.send) {
      try {
        await notifier.send({
          ticket: ticket.number,
          category: "flow",
          text: `[${ticket.number}] ${sessionId} ${stage} 起会话失败:${e.message ?? e}\nboss reset ${key} 可重试(失败已落 state.failed)`,
          state: ctx.state,
        });
      } catch (err) {
        ctx.log?.(`[warn] wake-dev 告警发送失败:${err.message ?? err}`);
      }
    }
    throw e;
  }
  if (res?.status === "done" && finding.fromNext) {
    const cur = ctx.state?.signals?.[ticket.number];
    if (cur?.next && (!finding.signalId || cur.next.signalId === finding.signalId)) {
      cur.next = null;
      ctx.saveState?.();
    }
  }
  return res;
}

function specInfo(ticket, state) {
  if (ticket.spec) return ticket.spec;
  const files = ticket.branchFiles ?? [];
  const round = Number(state?.signals?.[ticket.number]?.specRound ?? 1);
  return {
    round,
    approved: state ? isDone(state, specKey(ticket.number, round)) : false,
    hasSpecCommit: files.some((f) => String(f).startsWith("docs/spec/")),
    hasImplCommit: files.some((f) => !/^docs\//.test(String(f)) && !/^\.scratch\//.test(String(f))),
  };
}

/** 把 S6 的 state.signals[ticket].next 与「In Progress 缺 spec 且 worktree 已备」转成 wake-dev findings。 */
export function planWakeFindings({ snapshot, state } = {}) {
  const out = [];
  const seen = new Set();
  const add = (f) => {
    const k = `${f.ticket}|${f.stage}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push(f);
  };
  const ticketNos = new Set((snapshot?.tickets ?? []).map((t) => t.number));
  const nextTickets = new Set();
  for (const [ticket, sig] of Object.entries(state?.signals ?? {})) {
    const next = sig?.next;
    if (!next || next.action !== "wake-dev") continue;
    if (!ticketNos.has(ticket) || !next.stage) continue;
    nextTickets.add(ticket);
    const round = Number(next.round ?? sig.specRound ?? 1);
    add({
      scope: "ticket",
      ticket,
      substate: `signal-next-${next.stage}`,
      priority: "P0",
      owner: "developer",
      action: "wake-dev",
      key: wakeDevKey(ticket, next.stage, round),
      detail: next.feedback ? `信号反馈:${next.feedback}` : `信号通过 → ${next.stage}`,
      stage: next.stage,
      round,
      feedback: next.feedback ?? "",
      signalId: next.signalId ?? null,
      fromNext: true,
    });
  }
  const wipName = snapshot?.stages?.wip ?? "In Progress";
  for (const t of snapshot?.tickets ?? []) {
    if (t.status !== wipName) continue;
    if (nextTickets.has(t.number)) continue;
    const spec = specInfo(t, state);
    if (spec.hasSpecCommit || spec.hasImplCommit || spec.approved) continue;
    if (!t.branch || !t.worktreeResidual) continue;
    const round = Number(spec.round ?? 1);
    add({
      scope: "ticket",
      ticket: t.number,
      substate: "spec-draft",
      priority: "P1",
      owner: "developer",
      action: "wake-dev",
      key: wakeDevKey(t.number, "spec-draft", round),
      detail: `In Progress 缺 spec,起草 v${round}`,
      stage: "spec-draft",
      round,
      feedback: "",
    });
  }
  return out;
}

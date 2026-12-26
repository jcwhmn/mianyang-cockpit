// MIANYANG-33(spec flow-engine-S8-boss-cli.md §2):dispatch 动作 —— 挑票 → 分支 → worktree → 指派 → In Progress。
// 只被 CLI 触发(不进 policy.auto):挑票品味留在人 + agent,引擎只做机械五步。
import { runStep } from "./step.mjs";
import { dispatchKey } from "../state.mjs";
import { resolveTicketWorktree } from "./wake-dev.mjs";
import { assertMainCheckout } from "./wake-dev.mjs";

const toInt = (s) => {
  const m = /(\d+)\s*$/.exec(String(s ?? ""));
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
};

const orderOf = (t) => {
  const v = t?.boardOrder;
  if (v === null || v === undefined || v === "") return Number.MAX_SAFE_INTEGER;
  const n = Number(v);
  return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
};

/** 看板序:boardOrder 升序(缺失视为最后),同序按票号。 */
export function sortByBoard(tickets = []) {
  return [...tickets].sort((a, b) => {
    const ao = orderOf(a);
    const bo = orderOf(b);
    if (ao !== bo) return ao - bo;
    return toInt(a.number) - toInt(b.number);
  });
}

/** 挑票真值表(spec §2):To Do + 未 blocked + 在看板 + 无 worktree/分支 + WIP 有余量。 */
export async function selectDispatchCandidate(snapshot, { cfg, opts = {}, ctx = {} } = {}) {
  const stages = cfg?.stages ?? {};
  const wipName = stages.wip ?? "In Progress";
  const todoName = stages.todo ?? "To Do";
  const worktreeRoot = cfg?.agent?.worktreeRoot;
  const limit = Number(cfg?.agent?.maxSessions ?? 2);
  const tickets = snapshot?.tickets ?? [];
  if (!worktreeRoot) return { skip: "no-worktree-root" };
  const wipCount = tickets.filter((t) => t.status === wipName).length;
  const pool = sortByBoard(
    tickets.filter((t) => {
      if (opts.only) return t.number === opts.only;
      return t.status === todoName;
    }),
  );
  if (!pool.length) return { skip: opts.only ? "not-todo" : "no-candidate" };
  if (!opts.only && wipCount >= limit) return { skip: "wip-full" };
  for (const t of pool) {
    if (t.blocked) continue;
    if ((t.blockedBy ?? []).length) continue;
    // MIANYANG-37:--only 是显式重试(半成品票分支/worktree 已建),不过滤;自动挑票口径不变
    const branch = (t.gitRefs ?? []).find((g) => g.kind === "branch")?.ref ?? t.branch ?? null;
    if (branch && !opts.only) continue;
    const wt = opts.only
      ? null
      : await resolveTicketWorktree({ ...ctx, adapters: { ...(ctx.adapters ?? {}), vcs: ctx.adapters?.vcs } }, t);
    if (wt) continue;
    return { ticket: t };
  }
  return { skip: "no-candidate" };
}

/** 票号 → worktree 路径:`<worktreeRoot>-<数字>`(与 wake-dev 解析规则一致)。 */
export function worktreePathFor(cfg, ticketNumber) {
  const root = cfg?.agent?.worktreeRoot;
  if (!root) return null;
  return `${root}-${toInt(ticketNumber)}`;
}

function branchFor(cfg, ticketNumber) {
  const prefix = cfg?.vcs?.headPrefix ?? "feat/";
  return `${prefix}${ticketNumber}-dev`;
}

export async function dispatchTicket(ctx, { ticket, assign = null, base = null } = {}) {
  const cfg = ctx.cfg ?? {};
  const stages = cfg.stages ?? {};
  const tracker = ctx.adapters?.tracker;
  const vcs = ctx.adapters?.vcs;
  if (!tracker?.createBranch || !vcs?.worktreeAdd) throw new Error("dispatch: 缺 tracker.createBranch / vcs.worktreeAdd");
  const branch = branchFor(cfg, ticket.number);
  const wtPath = worktreePathFor(cfg, ticket.number);
  if (!wtPath) throw new Error("dispatch: 缺 agent.worktreeRoot");
  const baseBranch = base ?? cfg.vcs?.mainBranch ?? "main";
  // MIANYANG-68:主 checkout 不在 main → 不建分支/不挪 worktree,也不 automat 切(避免与人打架)
  const guard = await assertMainCheckout(ctx);
  if (!guard.ok) {
    const text = `[guard] dispatch ${ticket.number} 拒绝:主 checkout 在 ${guard.branch},不在 ${guard.main}。`;
    ctx.log?.(text);
    if (!ctx.dryRun) {
      try {
        await ctx.adapters?.notifier?.send?.({ ticket: ticket.number, category: "alert", text, state: ctx.state });
      } catch (e) {
        ctx.log?.(`[warn] 守卫告警发送失败:${e.message ?? e}`);
      }
    }
    return { status: "skipped", reason: "main-checkout-off-main" };
  }
  const key = dispatchKey(ticket.number);
  return runStep(ctx, {
    key,
    intent: `dispatch ${ticket.number} ${branch} → ${wtPath}`,
    ticket: ticket.number,
    action: "dispatch",
    run: async () => {
      // MIANYANG-37:重试幂等 —— 半成品票的分支/worktree 已建过就放行,不阻断重派
      await tracker.createBranch(ticket.number, branch, baseBranch).catch((e) => {
        if (!/409|已存在|已建|exists/i.test(String(e?.message ?? e))) throw e;
      });
      await vcs.fetchBranch(branch);
      await vcs.worktreeAdd({ path: wtPath, branch }).catch((e) => {
        if (!/already exists|已存在/i.test(String(e?.message ?? e))) throw e;
      });
      if (assign) await tracker.assign(ticket.itemId, assign);
      await tracker.setStatusByName(ticket.itemId, stages.wip ?? "In Progress");
      return {
        result: `dispatch ${ticket.number} ${branch}`,
        revert: `yz items move ${ticket.number} "${stages.todo ?? "To Do"}" && git worktree remove ${wtPath}`,
      };
    },
  });
}

/** CLI / 动作入口:ctx.finding.ticket 指定票,缺省按真值表挑。 */
export async function dispatch(ctx) {
  const snapshot = ctx.snapshot;
  const wanted = ctx.finding?.ticket ?? null;
  let ticket = null;
  if (wanted) {
    ticket = (snapshot?.tickets ?? []).find((t) => t.number === wanted) ?? null;
    if (!ticket) return { status: "skipped", reason: "no-ticket" };
  } else {
    const sel = await selectDispatchCandidate(snapshot, { cfg: ctx.cfg, opts: ctx.opts ?? {}, ctx });
    if (!sel.ticket) {
      ctx.log?.(`[dispatch] skip ${sel.skip}`);
      return { status: "skipped", reason: sel.skip };
    }
    ticket = sel.ticket;
  }
  const res = await dispatchTicket(ctx, { ticket, assign: ctx.opts?.assign ?? null });
  return { ...res, ticket: ticket.number };
}
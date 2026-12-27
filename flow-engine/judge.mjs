// MIANYANG-23(spec flow-engine-S3-skeleton.md §3):票+PR+QA 快照 → 子状态 finding 列表。
// 纯函数:不做任何 IO/写操作,不读时间(now 由快照传入)。
import {
  alertKey,
  ciFlakeKey,
  ciRedKey,
  closeChainKey,
  conflictKey,
  createPrKey,
  envKey,
  fallbackDoneKey,
  hourBucket,
  dayBucket,
  mtCleanKey,
  mtExecKey,
  mtHumanNoticeKey,
  mtNoticeKey,
  mtRebackKey,
  notifyWakeKey,
  qaRunKey,
  dispatchKey,
  reworkKey,
  specKey,
} from "./state.mjs";

const PRIORITIES = { P0: 0, P1: 1, P2: 2, P3: 3, P4: 4 };
/** MIANYANG-76:票面 label 是否含 mt:human(3.2 含 look & feel → 必须人测,不派 agent 执行会话)。 */
export function hasMtHuman(ticket) {
  const labels = ticket?.labels ?? [];
  return labels.some((l) => String(l?.name ?? l).trim() === "mt:human");
}
const DEFAULT_STAGES = {
  todo: "To Do",
  wip: "In Progress",
  verify: "QA",
  manual: "Manual Test",
  review: "In Review",
  done: "Done",
};

function finding({ ticket = null, scope = "ticket", substate, priority, owner, action = null, key = null, detail = "", revert = null, stage = null }) {
  // MIANYANG-64:judge 声明过的动作登记到模块级集合,供启动/每轮自检比对 ACTION_MAP(不写就会静默 no-impl)
  if (action) DECLARED_JUDGE_ACTIONS.add(action);
  return { scope, ticket, substate, priority, owner, action, key, detail, revert, stage, tier: null };
}

// 声明是静态的,随 judge() 调用只增不减;暴露只读视图
const DECLARED_JUDGE_ACTIONS = new Set();
export function judgeDeclaredActions() {
  return [...DECLARED_JUDGE_ACTIONS];
}

const bodyOf = (c) => String(c?.body ?? "");
const lastOf = (arr) => (arr && arr.length ? arr[arr.length - 1] : null);

// MIANYANG-65:与 dispatch.mjs sortByBoard 同口径 —— boardOrder 升序(缺失沉底),同序按票号
const dispatchOrderOf = (t) => {
  const v = t?.boardOrder;
  if (v === null || v === undefined || v === "") return Number.MAX_SAFE_INTEGER;
  const n = Number(v);
  return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
};
const dispatchNumOf = (s) => {
  const m = /(\d+)\s*$/.exec(String(s ?? ""));
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
};

/** MIANYANG-65:自动派活候选 —— To Do + 未 blocked + 无分支/worktree。 */
function dispatchCandidates(ctx, stages) {
  return (ctx.tickets ?? []).filter((t) => {
    if (t.status !== stages.todo) return false;
    if (t.blocked) return false;
    if ((t.blockedBy ?? []).length) return false;
    const branchRef = (t.gitRefs ?? []).find((g) => g.kind === "branch")?.ref ?? t.branch ?? null;
    return !branchRef && !t.worktreeResidual;
  });
}

/** MIANYANG-65:看板序最前的候选才挂 dispatch action(每轮最多派 1 张)。 */
function isDispatchChampion(ticket, candidates) {
  const best = [...candidates].sort(
    (a, b) => dispatchOrderOf(a) - dispatchOrderOf(b) || dispatchNumOf(a.number) - dispatchNumOf(b.number),
  )[0];
  return Boolean(best) && best.number === ticket.number;
}

function commentHas(comments, re) {
  return (comments ?? []).some((c) => re.test(bodyOf(c)));
}

function lastQaComment(comments) {
  const qa = (comments ?? []).filter((c) => bodyOf(c).includes("[QA Runner]"));
  return lastOf(qa);
}

function runIdFromComment(comment, fallback) {
  const m = /\.qa-runs[\\/]([^\s`)]+)/.exec(bodyOf(comment));
  return m?.[1] ?? fallback ?? "unknown";
}

function specFlags(ticket) {
  const spec = ticket.spec ?? {};
  const files = ticket.branchFiles ?? [];
  const hasSpecCommit = spec.hasSpecCommit ?? files.some((f) => String(f).startsWith("docs/spec/"));
  const hasImplCommit =
    spec.hasImplCommit ?? files.some((f) => !/^docs\//.test(String(f)) && !/^\.scratch\//.test(String(f)));
  return { hasSpecCommit, hasImplCommit, approved: Boolean(spec.approved), round: Number(spec.round ?? 1), lastRejected: Boolean(spec.lastRejected) };
}

/** MIANYANG-38:spec 摘要 —— 目的/范围 + 非目标 + ★ 未答项,各截 ≤3 行;读不到内容就明说。 */
export function specSummary(ticket, maxLines = 3) {
  const meta = ticket.specDraft;
  if (!meta?.path) return "摘要:分支上无 docs/spec/*.md";
  const head = `spec:${meta.path}(${meta.branch ?? "?"}@${String(meta.sha ?? "?").slice(0, 7)})`;
  const lines = String(meta.content ?? "").split(/\r?\n/);
  const cap = (arr) => arr.slice(0, maxLines).join(" / ") || "—";
  const section = (re) => {
    const i = lines.findIndex((l) => re.test(l));
    if (i < 0) return [];
    return lines.slice(i + 1).map((l) => l.trim()).filter((l) => l && !/^#+\s/.test(l));
  };
  const stars = lines.map((l) => l.trim()).filter((l) => l.startsWith("★"));
  return [
    head,
    `目的/范围:${cap(section(/目的|范围/))}`,
    `非目标:${cap(section(/非目标/))}`,
    `★ 未答:${cap(stars)}`,
  ].join("\n");
}

function prFinding(num, pr, ctx) {
  const out = [];
  if (!pr) {
    const sha = ctx.headSha ?? "nosha";
    out.push(finding({
      ticket: num, substate: "no-pr", priority: "P1", owner: "aux", action: "create-pr",
      key: createPrKey(num, sha), detail: `票在 ${ctx.stages.review} 且无 PR`,
    }));
    return out;
  }
  if (pr.state === "MERGED") {
    const step = ticketCloseStep(pr);
    out.push(finding({
      ticket: num, substate: "merged-close", priority: "P1", owner: "aux", action: "close-chain",
      key: closeChainKey(pr.number, step), detail: `PR #${pr.number} 已合并,收口第 ${step} 步起`,
    }));
    if (step === 3 && pr.closeSteps?.webhookDelivered === false) {
      out.push(finding({
        ticket: num, substate: "fallback-done", priority: "P1", owner: "me", action: "fallback-done",
        key: fallbackDoneKey(num, pr.headSha ?? "nosha"), detail: "PR 已合并但 webhook 未推 Done(需核对)",
      }));
    }
    return out;
  }
  if (pr.state === "CLOSED") {
    out.push(finding({
      ticket: num, substate: "pr-closed", priority: "P1", owner: "me", action: "pr-closed-card",
      key: `pr-closed:${pr.number}`, detail: `PR #${pr.number} 已关闭未合并`,
    }));
    return out;
  }
  if (pr.isDraft) {
    out.push(finding({ ticket: num, substate: "draft", priority: "P3", owner: "boss", detail: `PR #${pr.number} draft` }));
  }
  if (pr.mergeable === "CONFLICTING") {
    out.push(finding({
      ticket: num, substate: "conflict", priority: "P1", owner: "developer", action: "wake-dev",
      key: conflictKey(pr.number, pr.headSha ?? "nosha"), detail: `PR #${pr.number} 冲突`,
    }));
  }
  if (pr.checksStatus === "pending") {
    out.push(finding({
      ticket: num, substate: "ci-running", priority: "P3", owner: "boss", action: "observe-ci",
      key: alertKey("ci-hang", pr.number, pruneBucket(ctx.now, ctx.limits.ciHangMinutes ?? 30)),
      detail: `PR #${pr.number} CI 运行中`,
    }));
  } else if (pr.checksStatus === "failure") {
    if (pr.checksFailureClass === "infra") {
      out.push(finding({
        ticket: num, substate: "ci-flake", priority: "P1", owner: "boss", action: "rerun-ci",
        key: ciFlakeKey(pr.number, pr.checksRunId ?? pr.headSha ?? "run"), detail: `PR #${pr.number} 基建红(可 rerun)`,
      }));
    } else {
      out.push(finding({
        ticket: num, substate: "ci-red", priority: "P0", owner: "developer", action: "wake-dev",
        key: ciRedKey(pr.number, pr.headSha ?? "nosha"),
        detail: `PR #${pr.number} CI 红${pr.failingChecks?.length ? `: ${pr.failingChecks.join(",")}` : ""}`,
      }));
    }
  }
  if (pr.reviewDecision === "CHANGES_REQUESTED") {
    out.push(finding({ ticket: num, substate: "changes-requested", priority: "P3", owner: "developer", detail: "changes requested" }));
  }
  if (pr.behind || pr.mergeable === "BEHIND") {
    out.push(finding({
      ticket: num, substate: "behind", priority: "P3", owner: "boss", action: "notify-behind",
      key: alertKey("stale", pr.number, pruneBucket(ctx.now, 60)),
      detail: `PR #${pr.number} 落后 main 无冲突`,
    }));
  }
  if (pr.mergeable === "MERGEABLE" && pr.checksStatus === "success" && !pr.isDraft) {
    out.push(finding({
      ticket: num, substate: "green-ready", priority: "P3", owner: "me", action: "merge-pr",
      key: `merge:${pr.number}:${pr.headSha ?? "nosha"}`, detail: `PR #${pr.number} 全绿待人工合并`,
    }));
    // MIANYANG-67:merge-pr 是 never(不自动合),通知走 auto 的 merge-reminder,否则全绿也无人知
    out.push(finding({
      ticket: num, substate: "green-ready", priority: "P3", owner: "me", action: "merge-reminder",
      key: `merge-reminder:${pr.number}:${pr.headSha ?? "nosha"}`, detail: `PR #${pr.number} 全绿待人工合并`,
    }));
  }
  return out;
}

function ticketCloseStep(pr) {
  const flags = pr.closeSteps ?? {};
  if (flags.pulled === false) return 1;
  if (flags.branchDeleted === false) return 2;
  return 3;
}

function pruneBucket(now, minutes) {
  const ms = Math.floor(Number(now || 0) / (minutes * 60_000)) * minutes * 60_000;
  return new Date(ms).toISOString().slice(0, 13);
}

export function judgeTicket(ticket, ctx = {}) {
  const stages = { ...DEFAULT_STAGES, ...(ctx.stages ?? {}) };
  const limits = ctx.limits ?? {};
  const num = ticket.number;
  const status = ticket.status;
  const comments = ticket.comments ?? [];
  const branch = ticket.branch ?? (ticket.gitRefs ?? []).find((g) => g.kind === "branch")?.ref ?? null;
  const headSha = ticket.headSha ?? ticket.pr?.headSha ?? "nosha";
  const out = [];

  if (status === stages.done) {
    if (ticket.pr?.state === "OPEN") {
      // MIANYANG-46:Done 门禁回灌 —— PR 未合不得 Done,报红并给一键报回
      out.push(finding({
        ticket: num, substate: "dual-truth", priority: "P1", owner: "boss", action: "cross-line-status",
        key: `cross-line:${num}:${ticket.pr.number}`, detail: "票 Done 但 PR 仍 OPEN,报回复核",
        revert: `yz items move ${num} "${stages.review ?? "In Review"}"`,
      }));
    }
    // MIANYANG-41:完成度巡检 —— Done+MERGED 但 closeChain 6 步不齐 → 补跑缺步(不依赖 branch/worktree 残留)
    const doneSteps = ctx.closeStepsDone?.[ticket.pr?.number];
    if (ticket.pr?.state === "MERGED" && Array.isArray(doneSteps) && doneSteps.length < 6) {
      const missing = [1, 2, 3, 4, 5, 6].filter((s) => !doneSteps.includes(s));
      out.push(finding({
        ticket: num, substate: "merged-close", priority: "P1", owner: "aux", action: "close-chain",
        key: closeChainKey(ticket.pr.number, missing[0]),
        detail: `PR #${ticket.pr.number} 已合并但收尾缺步 ${missing.join(",")},补跑`,
      }));
      return out;
    }
    if (ticket.pr?.state === "MERGED" && (ticket.branchExists || ticket.worktreeResidual)) {
      const step = ticket.branchExists ? 2 : 5;
      out.push(finding({
        ticket: num, substate: "merged-close", priority: "P1", owner: "aux", action: "close-chain",
        key: closeChainKey(ticket.pr.number, step),
        detail: `PR #${ticket.pr.number} 已合并,残留:${ticket.branchExists ? "远端分支" : "worktree"}`,
      }));
    } else if (ticket.worktreeResidual) {
      out.push(finding({
        ticket: num, substate: "worktree-clean", priority: "P2", owner: "aux", action: "worktree-clean",
        key: ticket.pr?.number ? closeChainKey(ticket.pr.number, 5) : `worktree-clean:${num}`, detail: "票 Done 但 worktree 残留",
      }));
    }
    return out;
  }

  if (status === stages.todo) {
    if (!ticket.assignee) {
      out.push(finding({
        ticket: num, substate: "unassigned", priority: "P2", owner: "boss", action: "proposal",
        key: `proposal:${num}:${dayBucket(ctx.now)}`, detail: "To Do 未派工(提案)",
      }));
    }
    if (!ticket.sprintId) {
      out.push(finding({
        ticket: num, substate: "no-sprint", priority: "P4", owner: "boss", action: "schedule-proposal",
        key: `proposal:${num}:sprint`, detail: "To Do 无 sprint(排期提案)",
      }));
    }
    if (ticket.blocked) {
      out.push(finding({ ticket: num, substate: "blocked", priority: "P4", owner: "boss", action: "digest", key: `digest:${dayBucket(ctx.now)}:${num}`, detail: "blocked" }));
    }
    if (ticket.overdue) {
      out.push(finding({ ticket: num, substate: "overdue", priority: "P4", owner: "boss", action: "digest", key: `digest:${dayBucket(ctx.now)}:${num}`, detail: "overdue" }));
    }
    const wipLimit = ctx.wipLimit;
    const wipFull = Number.isFinite(wipLimit) && ctx.wipCount >= wipLimit;
    if (ticket.assignee && !ticket.blocked && wipFull) {
      out.push(finding({ ticket: num, substate: "wip-full", priority: "P1", owner: "boss", action: "report-wip", detail: `WIP 已满(${ctx.wipCount}/${wipLimit})` }));
    } else if (!ticket.blocked && !(ticket.blockedBy ?? []).length && !wipFull) {
      // MIANYANG-65(G3):自动派活 —— WIP 有余量 + 未 blocked + 无分支/worktree;只有看板序冠军挂 dispatch action(每轮最多 1 张)
      const cands = dispatchCandidates(ctx, stages);
      const me = cands.find((t) => t.number === num);
      if (me && isDispatchChampion(me, cands)) {
        out.push(finding({
          ticket: num, substate: "ready", priority: "P1", owner: "boss", action: "dispatch",
          key: dispatchKey(num), detail: "自动派活:建分支→worktree→In Progress",
        }));
      } else if (me && ticket.assignee) {
        out.push(finding({ ticket: num, substate: "ready", priority: "P1", owner: "developer", detail: "可开工(排队,下轮自动派)" }));
      } else if (!me && ticket.assignee) {
        out.push(finding({ ticket: num, substate: "ready", priority: "P1", owner: "developer", detail: "可开工(建分支→spec)" }));
      }
    }
    return out;
  }

  if (status === stages.wip) {
    const qaComment = lastQaComment(comments);
    if (qaComment && /验证失败/.test(bodyOf(qaComment))) {
      const runId = runIdFromComment(qaComment, ticket.qa?.run);
      out.push(finding({
        ticket: num, substate: "qa-rework", priority: "P0", owner: "developer", action: "wake-dev",
        key: reworkKey(num, runId), detail: `QA 打回返工(${runId})`,
      }));
    }
    const spec = specFlags(ticket);
    const approved = spec.approved || commentHas(comments, /spec\s*通过/);
    const round = spec.round;
    if (spec.lastRejected) {
      out.push(finding({
        ticket: num, substate: "spec-revising", priority: "P1", owner: "developer", action: "wake-dev",
        key: specKey(num, round), detail: `spec 第 ${round} 轮打回修改中`,
      }));
    } else if (spec.hasSpecCommit && !spec.hasImplCommit && !approved) {
      out.push(finding({
        ticket: num, substate: "spec-pending-review", priority: "P0", owner: "me", action: "spec-card",
        key: specKey(num, round), detail: `spec v${round} 待过目(分支无实现 commit)`,
        impact: specSummary(ticket),
      }));
    }
    // MIANYANG-65(G3):In Progress + worktree 已备 + 分支无 spec/实现 commit → 起草 spec(与原 planWakeFindings 同条件,收敛到 judge)
    if (ticket.worktreeResidual && branch && !spec.hasSpecCommit && !spec.hasImplCommit && !spec.lastRejected) {
      out.push(finding({
        ticket: num, substate: "spec-draft", priority: "P1", owner: "developer", action: "wake-dev",
        key: `spec-draft:${num}`, stage: "spec-draft", detail: "worktree 已备,分支无 spec/实现 commit,唤 dev 起草",
      }));
    }
    const staleDays = Number(limits.staleDays ?? 3);
    if (Number.isFinite(Number(ticket.daysSinceCommit)) && Number(ticket.daysSinceCommit) >= staleDays) {
      out.push(finding({
        ticket: num, substate: "stale", priority: "P2", owner: "boss", action: "nudge",
        key: alertKey("stale", num, dayBucket(ctx.now)), detail: `In Progress ${ticket.daysSinceCommit} 天无 commit`,
      }));
    }
    // MIANYANG-68(G4):无活会话(台账 pid 全死/压根没登记)+ 票 1h 无 activity → 会话丢了,重派 dev
    // 与 planWakeFindings 的 spec-draft 互斥:这里只管「分支已有 spec/实现 commit」的票(空白票另有出口)
    const lostMinutes = Number(limits.sessionLostMinutes ?? 60);
    const lastActivityMs = Number(ticket.lastActivityMs ?? 0);
    const idleMin = lastActivityMs > 0 ? (ctx.now - lastActivityMs) / 60_000 : Number.POSITIVE_INFINITY;
    const hasWork = spec.hasSpecCommit || spec.hasImplCommit;
    // sessionHealthy 必须由快照显式给出(undefined = 尚未采集,不猜「丢了」)
    // MIANYANG-88:阶段判据不能只看 commit —— 撑挑子时实现全在未提交状态(YPJ-660 实锤:15 个改动没了 commit),否则重派出去的是 spec-draft(只写 spec),白跑
    const dirty = Number(ticket.uncommitted) > 0;
    if (hasWork && ticket.sessionHealthy === 0 && idleMin >= lostMinutes) {
      out.push(finding({
        ticket: num, substate: "session-lost", priority: "P1", owner: "developer", action: "wake-dev",
        key: `session-lost:${num}:${hourBucket(ctx.now)}`, stage: spec.hasImplCommit || dirty ? "impl" : "spec-draft",
        detail: `In Progress 无活会话且 ${Number.isFinite(idleMin) ? `${Math.floor(idleMin)} 分钟` : "从未"}无 activity${dirty ? `(盘上 ${ticket.uncommitted} 个未提交改动)` : ""}:重派 dev 接着做`,
      }));
    }
    return out;
  }

  if (status === stages.verify) {
    const sha = ticket.headSha ?? ticket.pr?.headSha ?? "nosha";
    out.push(finding({
      ticket: num, substate: "qa-queued", priority: "P2", owner: "QA", action: "qa-run",
      key: qaRunKey(num, sha), detail: `QA 排队(branch=${branch ?? "无"})`,
    }));
    if (ticket.qa?.env === true) {
      out.push(finding({
        ticket: num, substate: "env-fault", priority: "P1", owner: "boss", action: "alert-env",
        key: envKey(num, ticket.qa.run ?? "run"), detail: `QA 环境故障(${ticket.qa.run ?? "?"})`,
      }));
    }
    return out;
  }

  if (status === stages.manual) {
    const passed = comments.some((c) => bodyOf(c).trim() === "通过");
    // MIANYANG-75 契约结论是「通过/不通过」;旧式「失败:...」保留兼容
    const failComment = comments.find((c) => {
      const body = bodyOf(c);
      if (/\[QA Runner\]/.test(body)) return false;
      return /(^|[^:])失败[:：]/.test(body) || body.trim() === "不通过";
    });
    if (passed) {
      out.push(finding({
        ticket: num, substate: "mt-pass", priority: "P1", owner: "aux", action: "create-pr",
        key: createPrKey(num, ticket.headSha ?? ticket.pr?.headSha ?? "nosha"),
        detail: "手测通过 comment:回派原开发者→建 PR",
      }));
      out.push(finding({
        ticket: num, substate: "mt-clean", priority: "P2", owner: "准备会话", action: "mt-clean",
        key: mtCleanKey(num), detail: "手测通过后清理",
      }));
    } else if (failComment) {
      // MIANYANG-44:手测失败走 reback —— 票回派开发者,不让人猜
      out.push(finding({
        ticket: num, substate: "mt-reback", priority: "P1", owner: "developer", action: "mt-reback",
        key: mtRebackKey(num, ticket.headSha ?? ticket.pr?.headSha ?? "nosha"),
        detail: `手测失败:回派开发者 ${bodyOf(failComment).slice(0, 120)}`,
      }));
    } else if (!commentHas(comments, /已准备/) && !commentHas(comments, /mt-prep/)) {
      out.push(finding({
        ticket: num, substate: "mt-triage", priority: "P1", owner: "boss", action: "mt-prep-request",
        key: `mt-triage:${num}`, detail: "Manual Test 待分诊(缺省转 me)",
      }));
      // MIANYANG-16:刚进 Manual Test 就要叫到人 —— 同轮 Slack + 本机 toast(纯通知,不改票)
      out.push(finding({
        ticket: num, substate: "mt-notify", priority: "P2", owner: "me", action: "mt-notice",
        key: mtNoticeKey(num, String(ticket.headSha ?? ticket.pr?.headSha ?? "nosha").slice(0, 8)),
        detail: "票转 Manual Test:呼叫用户手测(Slack + 本机 toast)",
      }));
    } else if (ctx.mtEnv?.commit && (ticket.headSha ?? ticket.pr?.headSha) && ctx.mtEnv.commit !== (ticket.headSha ?? ticket.pr?.headSha)) {
      // MIANYANG-45:环境准入 —— dev 跑的不是票 HEAD,拒测重备
      out.push(finding({
        ticket: num, substate: "mt-stale-env", priority: "P1", owner: "boss", action: "mt-prep-request",
        key: `mt-env:${num}:${ctx.mtEnv.commit.slice(0, 8)}`, detail: `dev 环境 commit ${ctx.mtEnv.commit.slice(0, 8)} ≠ 票 HEAD ${(ticket.headSha ?? ticket.pr?.headSha).slice(0, 8)}:拒测,mt-prep 需 rebase/rebuild`,
      }));
    } else if (hasMtHuman(ticket)) {
      // MIANYANG-76:3.2(含 look & feel)必须人测 → mt-exec 不接管;不哑巴,发幂等 mt-notice 提醒人
      out.push(finding({
        ticket: num, substate: "mt-human-pending", priority: "P2", owner: "me", action: "mt-notice",
        key: mtHumanNoticeKey(num, String(ticket.headSha ?? ticket.pr?.headSha ?? "nosha").slice(0, 8)),
        detail: "3.2 票(mt:human):含 look & feel,必须人测;不派 agent 执行会话",
      }));
    } else {
      // MIANYANG-44:已准备后不再纯等待 —— 派手测执行会话(tier 由 policy 定,auto 即无人值守)
      const sha = String(ticket.headSha ?? ticket.pr?.headSha ?? "nosha").slice(0, 8);
      out.push(finding({
        ticket: num, substate: "mt-pending", priority: "P2", owner: "boss", action: "mt-exec",
        key: mtExecKey(num, sha), detail: `手测卡已发,派执行会话跑验证清单(env sha ${ctx.mtEnv?.commit?.slice(0, 8) ?? "?"})`,
      }));
    }
    return out;
  }

  if (status === stages.review) {
    return prFinding(num, ticket.pr, { stages, limits, now: ctx.now, headSha });
  }

  return out;
}

export function judgeGlobal(snapshot, ctx) {
  const out = [];
  if (snapshot.qa?.stalled) {
    out.push(finding({
      scope: "global", ticket: null, substate: "qa-stalled", priority: "P0", owner: "watchdog",
      action: "restart-qa", key: `qa-restart:${hourBucket(ctx.now)}`,
      detail: `QA Runner 停摆(lockAlive=${snapshot.qa.lockAlive ?? "?"}, idles=${snapshot.qa.idleCount ?? 0})`,
    }));
  }
  out.push(...judgeAlerts(snapshot, ctx));
  return out;
}

const hhmm = (iso) => (iso ? String(iso).slice(11, 16) : "?");

/** 票最多的状态(告警里告诉人「都卡在哪」)。 */
function busiestStatus(tickets) {
  const by = {};
  for (const t of tickets ?? []) by[t.status] = (by[t.status] ?? 0) + 1;
  const top = Object.entries(by).sort((a, b) => b[1] - a[1])[0];
  return top ? `${top[1]} 张卡在 ${top[0]}` : "看板空";
}

/** MIANYANG-53(S11 §2.3):空转/降级/0 票/失败/恢复 —— 全是自动 alert,按小时桶限频。 */
function judgeAlerts(snapshot, ctx) {
  const a = snapshot.alerts;
  if (!a) return [];
  const limits = ctx.limits ?? {};
  const out = [];
  const bucket = hourBucket(ctx.now);

  const idleHours = Number(limits.idleAlertHours ?? 6);
  if (a.idleMs >= idleHours * 3600_000) {
    out.push(finding({
      scope: "global", ticket: null, substate: "pipeline-idle", priority: "P1", owner: "boss",
      action: "alert", key: alertKey("alert", "idle", bucket),
      detail: `流水线 ${(a.idleMs / 3600_000).toFixed(1)}h 无状态迁移/新 commit/执行动作(阈值 ${idleHours}h);${busiestStatus(snapshot.tickets)}`,
    }));
  }

  const warnings = snapshot.warnings ?? [];
  if (warnings.length > 0) {
    const kinds = [...new Set(warnings.map((w) => String(w).split(":")[0]))].join(",");
    out.push(finding({
      scope: "global", ticket: null, substate: "degraded", priority: "P1", owner: "boss",
      action: "alert", key: alertKey("alert", "warn", bucket),
      detail: `采集降级 ${a.warnStreak} 轮(since ${hhmm(a.warnSince)};${kinds}):${String(warnings[0] ?? "").slice(0, 160)}`,
    }));
  }

  const zeroRounds = Number(limits.zeroTicketRounds ?? 3);
  if (a.zeroStreak >= zeroRounds) {
    out.push(finding({
      scope: "global", ticket: null, substate: "zero-tickets", priority: "P1", owner: "boss",
      action: "alert", key: alertKey("alert", "zero", bucket),
      detail: `连续 ${a.zeroStreak} 轮 0 票(since ${hhmm(a.zeroSince)};采集可能已瞎)`,
    }));
  }

  for (const key of a.failedKeys ?? []) {
    const f = snapshot.failed?.[key] ?? {};
    out.push(finding({
      scope: "global", ticket: f.ticket ?? null, substate: "action-failed", priority: "P1", owner: "boss",
      action: "alert", key: alertKey("alert", `failed:${key}`, bucket),
      detail: `${key} 失败 ${f.attempts ?? 1} 次:${String(f.error ?? "").slice(0, 160)}`,
    }));
  }
  // MIANYANG-41:attempts 超限 → stuck,告警里带下一步做法,不再静默停摆
  for (const key of a.stuckKeys ?? []) {
    const f = snapshot.failed?.[key] ?? {};
    out.push(finding({
      scope: "global", ticket: f.ticket ?? null, substate: "action-stuck", priority: "P0", owner: "boss",
      action: "alert", key: alertKey("alert", `stuck:${key}`, bucket),
      detail: `${key} 已失败 ${f.attempts ?? "?"} 次(超限停摆):${String(f.error ?? "").slice(0, 120)} → 下一步:node cli.mjs boss reset ${key}`,
    }));
  }
  for (const key of a.recoveredKeys ?? []) {
    out.push(finding({
      scope: "global", ticket: null, substate: "action-recovered", priority: "P3", owner: "boss",
      action: "alert", key: alertKey("alert", `recovered:${key}`, bucket),
      detail: `${key} 已恢复(不再在失败清单里)`,
    }));
  }
  return out;
}

export function judge(snapshot) {
  const stages = { ...DEFAULT_STAGES, ...(snapshot.stages ?? {}) };
  const now = Date.parse(snapshot.now ?? "") || 0;
  const tickets = snapshot.tickets ?? [];
  const wipCount = snapshot.wipCount ?? tickets.filter((t) => t.status === stages.wip).length;
  const ctx = {
    stages,
    limits: snapshot.limits ?? {},
    wipLimit: snapshot.wipLimit ?? null,
    closeStepsDone: snapshot.closeStepsDone ?? null,
    mtEnv: snapshot.mtEnv ?? null, // MIANYANG-45:dev 环境版本比对
    notifications: snapshot.notifications ?? null, // MIANYANG-77:未读通知唤醒
    wipCount,
    tickets,
    now,
  };
  const out = [];
  for (const t of tickets) out.push(...judgeTicket(t, ctx));
  out.push(...judgeGlobal(snapshot, ctx));
  // MIANYANG-77:未读通知 → 唤醒(原 wake-watcher 唯一独有能力并入);幂等键 notificationId,重复执行由 state.actions 拦
  for (const n of snapshot.notifications ?? []) {
    if (n.read || n.notificationId == null) continue;
    const summary = `${n.number ?? ""} ${n.kind ?? ""}${n.oldValue != null || n.newValue != null ? ` ${n.oldValue ?? ""}→${n.newValue ?? ""}` : ""}`.replace(/\s+/g, " ").trim().slice(0, 200);
    out.push(finding({
      scope: "global", ticket: null, substate: "notify-wake", priority: "P2", owner: "boss",
      action: "notify-wake", key: notifyWakeKey(n.notificationId),
      detail: `未读通知:${summary}`, revert: "无需回退(纯唤醒,重发无副作用)",
    }));
  }
  out.sort((a, b) => {
    const pa = PRIORITIES[a.priority] ?? 9;
    const pb = PRIORITIES[b.priority] ?? 9;
    if (pa !== pb) return pa - pb;
    return String(a.ticket ?? "").localeCompare(String(b.ticket ?? "")) || String(a.substate).localeCompare(String(b.substate));
  });
  return out;
}

export { PRIORITIES };

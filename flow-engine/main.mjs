#!/usr/bin/env node
// MIANYANG-23(spec flow-engine-S3-skeleton.md):流程引擎骨架 —— 采集 + 判态 + 打印,执行层留空。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseYamlSubset } from "./supervise.mjs";
import { checkLockOwner, pidAlive, readLockInfo } from "./pidlock.mjs";
import { withStateLock } from "./filelock.mjs";
import { judge, judgeDeclaredActions } from "./judge.mjs";
import { decorate, validatePolicy } from "./policy.mjs";
import { closeChainKey, isDone, loadState, saveState, specKey, appendCycleLog, trackActivity } from "./state.mjs";
import { executeActions, pollAskReceipts, executeApprovedAsks, unimplementedActions } from "./actions/index.mjs";
import { planWakeFindings } from "./actions/wake-dev.mjs";
import { DEFAULT_MAX_RESPAWNS, DEFAULT_STALL_MINUTES, watchSessions } from "./actions/session-watch.mjs";
import { createTracker, expandHome, fetchNotifications } from "./adapters/tracker-yz.mjs";
import { createVcs } from "./adapters/vcs-github.mjs";
import { createRunner } from "./adapters/runner-qa.mjs";
import { syncRecords } from "./record.mjs";
import { createAgent } from "./adapters/agent-pi.mjs";
import { createNotifier } from "./adapters/notify-slack.mjs";
import { createToastNotifier } from "./adapters/notify-toast.mjs";
import { consumeSignals } from "./signals.mjs";
import { ingestNotifications, markNotifySeen, normalizeNotifyQueue, planNotifyWakeFinding, reconcileWakeExit } from "./notify-queue.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONFIG = path.join(HERE, "project.yangzhou.yaml");
const DEFAULT_INTERVAL_MS = 60_000;

export function parseCliArgs(argv) {
  const opts = { once: false, dryRun: false, only: null, verbose: false, logDetail: "summary", config: DEFAULT_CONFIG, intervalMs: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--once") opts.once = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--verbose") opts.verbose = true;
    else if (a === "--log-detail") {
      const v = argv[++i];
      if (!["summary", "full"].includes(v)) throw new Error("--log-detail 只能是 summary|full");
      opts.logDetail = v;
    }
    else if (a === "--only") {
      opts.only = argv[++i];
      if (!opts.only) throw new Error("--only 需要票号(如 YPJ-214)");
    } else if (a === "--config") {
      opts.config = path.resolve(argv[++i] ?? "");
    } else if (a === "--interval-ms") {
      opts.intervalMs = Number(argv[++i]);
      if (!Number.isFinite(opts.intervalMs) || opts.intervalMs <= 0) throw new Error("--interval-ms 需要正数");
    } else {
      throw new Error(`未知参数:${a}`);
    }
  }
  return opts;
}

export function loadConfig(file = DEFAULT_CONFIG) {
  const root = parseYamlSubset(readFileSync(file, "utf8"));
  if (!root.project) throw new Error("配置缺 project");
  if (root.tracker?.kind !== "yz-rest") throw new Error("tracker.kind 仅支持 yz-rest");
  if (root.vcs?.kind !== "github") throw new Error("vcs.kind 仅支持 github");
  validatePolicy(root.policy);
  return { ...root, configPath: file };
}

export function createLiveAdapters(cfg) {
  return {
    tracker: createTracker(cfg),
    vcs: createVcs(cfg),
    runner: createRunner(cfg),
    agent: createAgent(cfg),
    notifier: createNotifier(cfg),
    toast: createToastNotifier(cfg),
  };
}

async function tryCall(fn, warnings, label) {
  try {
    return await fn();
  } catch (e) {
    warnings.push(`${label}: ${e.message ?? e}`);
    return null;
  }
}

function worktreeResidualFor(worktrees, number, branch) {
  const suffix = String(number ?? "").split("-").pop();
  return worktrees.some((w) => {
    if (w.branch && branch && w.branch === branch) return true;
    return suffix ? String(w.path ?? "").endsWith(`-${suffix}`) : false;
  });
}

/** MIANYANG-88:票的 worktree 路径(同 worktreeResidualFor 匹配规则);没建过返回 null。 */
function worktreePathOf(worktrees, number, branch) {
  const suffix = String(number ?? "").split("-").pop();
  const hit = worktrees.find((w) => {
    if (w.branch && branch && w.branch === branch) return true;
    return suffix ? String(w.path ?? "").endsWith(`-${suffix}`) : false;
  });
  return hit?.path ?? null;
}

/** MIANYANG-64:在配置文本里找 policy 段内某 action 所在行号,报错用;找不到返回 null。 */
export function policyLineOf(configPath, action) {
  try {
    const lines = readFileSync(configPath, "utf8").split(/\r?\n/);
    const pIdx = lines.findIndex((l) => /^\s*policy:/.test(l));
    if (pIdx < 0) return null;
    for (let i = pIdx + 1; i < lines.length; i++) {
      if (/^\S/.test(lines[i])) break;
      if (lines[i].includes(action)) return i + 1;
    }
  } catch {}
  return null;
}

/** MIANYANG-91:票号必须以完整 token 出现(YPJ-6 不得吞掉 YPJ-658);票面 gitRefs 的 PR 引用优先。 */
function prRefPointsAt(pr, item) {
  return (item?.gitRefs ?? []).some(
    (g) => String(g?.kind ?? "") === "pr" && String(g?.ref ?? "").replace(/^#/, "") === String(pr?.number ?? ""),
  );
}
function prTokenMatches(pr, item) {
  const num = String(item?.number ?? "");
  if (!num) return false;
  const re = new RegExp(`(^|[^A-Za-z0-9-])${num.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![0-9A-Za-z])`);
  return re.test(String(pr?.headRefName ?? "")) || re.test(String(pr?.title ?? ""));
}

export async function buildSnapshot({ cfg, tracker, vcs, runner, opts = {}, now = Date.now(), state = null }) {
  const warnings = [];
  const stages = cfg.stages ?? {};
  const doneName = stages.done ?? "Done";
  const wipName = stages.wip ?? "In Progress";
  const manualName = stages.manual ?? "Manual Test";
  const verifyName = stages.verify ?? "QA";

  // MIANYANG-53:yz 挂/令牌失效不能把整轮打断(否则只剩 phase=error,没人知道是「采集瞎了」)
  // MIANYANG-70:五个顶层采集互不依赖,并发跑(各自失败仍各自进 warnings)
  const [allR, sprintsR, prsR, worktreesR, remoteBranchesR, qaR] = await Promise.allSettled([
    (async () => tracker.listTickets())(),
    (async () => tracker.listSprints())(),
    (async () => vcs.listPrs())(),
    (async () => vcs.listWorktrees())(),
    (async () => vcs.listRemoteBranches())(),
    (async () => runner.snapshot(now))(),
  ]);
  const settle = (r, label, fallback) => {
    if (r.status === "fulfilled") return r.value ?? fallback;
    warnings.push(`${label}: ${r.reason?.message ?? r.reason}`);
    return fallback;
  };
  const all = settle(allR, "tracker.listTickets", []) ?? [];
  const sprints = settle(sprintsR, "tracker.listSprints", []) ?? [];
  const activeSprints = new Set(
    sprints
      .filter((g) => String(g.status ?? g.state ?? "") === "active")
      .map((g) => g.groupId),
  );
  const onBoard = (t) => t.onBoard === true || (t.sprintId && activeSprints.has(t.sprintId));
  const nonDone = all.filter((t) => t.status !== doneName);
  const boardNonDone = nonDone.filter((t) => t.status !== stages.todo || onBoard(t));
  const wipCount = nonDone.filter((t) => t.status === wipName).length;
  const queueNonEmpty = nonDone.some((t) => t.status === verifyName);

  const prs = settle(prsR, "vcs.listPrs", []) ?? [];
  const worktrees = settle(worktreesR, "vcs.listWorktrees", []) ?? [];
  const remoteBranches = settle(remoteBranchesR, "vcs.listRemoteBranches", []) ?? [];
  const remoteSet = new Set(remoteBranches.map((b) => b.branch));
  const qa = settle(qaR, "runner.snapshot", { lockAlive: false, lastActivityMs: 0, idleCount: 0, stale: false, latestByTicket: {} });

  const targets = [];
  const seen = new Set();
  const addTarget = (item) => {
    if (!item || seen.has(item.itemId)) return;
    seen.add(item.itemId);
    targets.push(item);
  };
  if (opts.only) {
    for (const t of nonDone) if (t.number === opts.only) addTarget(t);
  } else {
    for (const t of boardNonDone) addTarget(t);
    for (const p of prs) {
      if (p.state !== "MERGED") continue;
      // MIANYANG-91:原先 String(...).includes(i.number) 让 "feat/YPJ-658-dev" 命中 YPJ-6,
      // 真正的 YPJ-658/663/664 永久不进快照 → 收尾第 5 步从不补跑,失败键永久卡死。
      const matched = all.find((i) => prRefPointsAt(p, i)) ?? all.find((i) => prTokenMatches(p, i));
      if (!matched) continue;
      const branch = p.headRefName ?? null;
      const residual = remoteSet.has(branch) || worktreeResidualFor(worktrees, matched.number, branch);
      if (matched.status !== doneName || residual) addTarget(matched);
    }
  }

  const tickets = [];
  // MIANYANG-70:逐票 enrichment 并发化,限并发 4(每票内部仍串行:detail→comments→files);失败照进 warnings
  const LIMIT = 4;
  const enrich = async (item) => {
    const detail = (await tryCall(() => tracker.getItem(item.itemId), warnings, `tracker.getItem ${item.number}`)) ?? {};
    const merged = { ...item, ...detail };
    const gitRefs = merged.gitRefs ?? [];
    const branch = gitRefs.find((g) => g.kind === "branch")?.ref ?? null;
    const refPr = gitRefs.find((g) => g.kind === "pr")?.ref ?? null;
    const comments =
      merged.status === wipName || merged.status === manualName
        ? (await tryCall(() => tracker.listComments(merged.itemId), warnings, `tracker.listComments ${item.number}`)) ?? []
        : [];
    const branchFiles =
      merged.status === wipName && branch
        ? (await tryCall(() => vcs.branchFiles(branch), warnings, `vcs.branchFiles ${item.number}`)) ?? []
        : [];
    // MIANYANG-38:spec 卡正文要摘要+路径 —— best effort 读分支上的 spec 文件(读不到不阻断)
    const specPath = branchFiles.find((f) => /^docs\/spec\/.+\.md$/.test(String(f))) ?? null;
    merged.specDraft = specPath && branch
      ? {
          path: specPath,
          branch,
          sha: merged.headSha ?? null,
          content: await tryCall(() => vcs.branchFileContent(branch, specPath, 4096), warnings, `vcs.branchFileContent ${item.number}`) ?? null,
        }
      : null;
    const sigState = state?.signals?.[merged.number];
    const specRound = Number(sigState?.specRound ?? 1);
    const spec = merged.spec ?? {
      round: specRound,
      approved: state ? isDone(state, specKey(merged.number, specRound)) : false,
      hasSpecCommit: branchFiles.some((f) => String(f).startsWith("docs/spec/")),
      hasImplCommit: branchFiles.some((f) => !/^docs\//.test(String(f)) && !/^\.scratch\//.test(String(f))),
    };
    const rawPr =
      prs.find((p) => String(p.number) === String(refPr)) ??
      (branch ? prs.find((p) => p.headRefName === branch) : null) ??
      null;
    const closeSteps = rawPr && state
      ? Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [n, isDone(state, closeChainKey(rawPr.number, n))]))
      : null;
    const pr = rawPr ? { ...rawPr, closeSteps: rawPr.closeSteps ?? closeSteps } : null;
    const worktreeResidual = worktreeResidualFor(worktrees, merged.number, branch ?? pr?.headRefName);
    // MIANYANG-88:未提交改动数 —— 会话「自行停手」时分支上没有实现 commit,但盘上已有实现(YPJ-660 实锤)
    const wtPath = worktreePathOf(worktrees, merged.number, branch ?? pr?.headRefName);
    const uncommitted = merged.status === wipName && wtPath && vcs.dirtyCount
        ? (await tryCall(() => vcs.dirtyCount(wtPath), warnings, `vcs.dirtyCount ${item.number}`))
        : null;
    const branchExists = Boolean(branch ? remoteSet.has(branch) : pr?.headRefName ? remoteSet.has(pr.headRefName) : false);
    // MIANYANG-68:会话健康度 + 票级 activity —— judge 据此判 session-lost(只对 wip 票算)
    const lastActivityMs = merged.status === wipName
      ? ((await tryCall(() => tracker.listActivity(merged.itemId), warnings, `tracker.listActivity ${item.number}`)) ?? [])
        .reduce((mx, a) => Math.max(mx, Date.parse(a?.createdAt ?? a?.at ?? a?.ts ?? "") || 0), 0)
      : 0;
    const sessionHealthy = Object.values(state?.sessions ?? {}).filter(
      (s) => s?.ticket === merged.number && pidAlive(s.pid),
    ).length;
    tickets.push({
      ...merged,
      branch,
      branchFiles,
      spec,
      comments,
      pr,
      qa: qa.latestByTicket?.[merged.number] ?? null,
      worktreeResidual,
      uncommitted,
      branchExists,
      lastActivityMs,
      sessionHealthy,
      headSha: pr?.headSha ?? null,
    });
  };
  for (let i = 0; i < targets.length; i += LIMIT) {
    await Promise.allSettled(targets.slice(i, i + LIMIT).map((t) => enrich(t)));
  }

  const sup = cfg.automation?.supervise ?? {};
  const staleMinutes = Number(sup.staleMinutes ?? 30);
  const idleRounds = Number(sup.idleRounds ?? 3);
  const stale = qa.lastActivityMs > 0 && now - qa.lastActivityMs >= staleMinutes * 60_000;
  const stalled = Boolean(
    !qa.lockAlive || stale || (queueNonEmpty && (qa.idleCount ?? 0) >= idleRounds),
  );

  // MIANYANG-45:dev 环境版本(best-effort,读不到置 null,不阻断)—— judge 拿它比对手测票 HEAD,cycle 摘要带陈旧度
  const mtEnv = cfg.test?.devApi
    ? (await tryCall(() => fetchVersion(cfg.test.devApi, opts.fetchImpl ?? fetch), warnings, "mtEnv /api/version")) ?? null
    : null;

  // MIANYANG-77:未读通知(best-effort,读不到置 null 不阻断)—— judge 拿它产 notify-wake finding
  const notifications = cfg.tracker?.server
    ? (await tryCall(() => fetchNotifications(cfg.tracker, opts.fetchImpl ?? fetch), warnings, "notifications")) ?? null
    : null;

  return {
    project: cfg.project,
    now: new Date(now).toISOString(),
    stages,
    limits: cfg.limits ?? {},
    mtEnv,
    notifications,
    wipLimit: cfg.agent?.maxSessions ?? null,
    wipCount,
    boardCount: boardNonDone.length,
    backlogCount: nonDone.length - boardNonDone.length,
    activeSprints: [...activeSprints],
    sprints, // MIANYANG-83:schedule-proposal 需 sprint 名/状态(此前只留 groupId,动作拿不到建议挂哪条)
    tickets,
    qa: {
      lockPid: qa.lockPid ?? null,
      lockAlive: Boolean(qa.lockAlive),
      lastActivityMs: qa.lastActivityMs ?? 0,
      idleCount: qa.idleCount ?? 0,
      stale,
      stalled,
      queueNonEmpty,
    },
    warnings,
    failed: state?.failed ?? {},
  };
}

export function formatFindings(snapshot, findings, opts = {}) {
  const lines = [];
  if (!opts.verbose) {
    // MIANYANG-34:缺省只出小结(每票明细要 --verbose),避免 backlog 类提案刷屏。
    const tally = { auto: 0, ask: 0, never: 0 };
    for (const f of findings) if (f.tier in tally) tally[f.tier] += 1;
    const backlog = snapshot.backlogCount ?? 0;
    lines.push(
      `[cycle] 票 ${snapshot.tickets.length}` +
        (backlog ? `(看板 ${snapshot.boardCount ?? snapshot.tickets.length} / backlog ${backlog} 已隐)` : "") +
        ` findings ${findings.length}(auto ${tally.auto} / ask ${tally.ask} / never ${tally.never})`,
    );
    for (const w of snapshot.warnings ?? []) lines.push(`[warn] ${w}`);
    return lines.join("\n");
  }
  if (snapshot.warnings?.length && opts.verbose) {
    for (const w of snapshot.warnings) lines.push(`[warn] ${w}`);
  }
  if (opts.verbose) {
    lines.push(
      `[snapshot] project=${snapshot.project} now=${snapshot.now} tickets=${snapshot.tickets.length} ` +
        `qa.lockAlive=${snapshot.qa?.lockAlive} qa.idleCount=${snapshot.qa?.idleCount} qa.stalled=${snapshot.qa?.stalled}`,
    );
  }
  for (const t of snapshot.tickets) {
    const fs = findings.filter((f) => (f.scope ?? "ticket") === "ticket" && f.ticket === t.number);
    if (fs.length === 0) {
      lines.push(`${t.number} ${t.status} | normal`);
      continue;
    }
    for (const f of fs) {
      lines.push(
        `${t.number} ${t.status} | ${f.substate} ${f.priority} owner=${f.owner} ` +
          `action=${f.action ?? "-"} key=${f.key ?? "-"} tier=${f.tier ?? "-"}` +
          (f.detail ? ` — ${f.detail}` : ""),
      );
    }
  }
  for (const f of findings.filter((x) => (x.scope ?? "ticket") === "global")) {
    lines.push(
      `GLOBAL | ${f.substate} ${f.priority} owner=${f.owner} action=${f.action ?? "-"} ` +
        `key=${f.key ?? "-"} tier=${f.tier ?? "-"}` + (f.detail ? ` — ${f.detail}` : ""),
    );
  }
  return lines.join("\n");
}

export function resolveStateFile(cfg) {
  const configured = cfg.automation?.stateFile;
  return configured
    ? expandHome(configured)
    : path.join("D:/data/mianyang/flow", cfg.project ?? "project", "state.json");
}

export function resolveLedgerFile(cfg, stateFile) {
  const configured = cfg.automation?.ledgerFile;
  return configured ? expandHome(configured) : path.join(path.dirname(stateFile), "actions.jsonl");
}

/** MIANYANG-34:周期日志路径(同目录 cycle.jsonl,驾驶舱摄取)。 */
export function resolveCycleFile(cfg, stateFile) {
  return path.join(path.dirname(stateFile), "cycle.jsonl");
}

/** MIANYANG-49(G3):wake-dev 一轮最多起 agent.maxSessions 个(原先无上限,QA 大面积返工可同时起 6 个)。 */
export function capWakeFindings(list, max = 2) {
  const limit = Number(max) > 0 ? Number(max) : 2;
  let n = 0;
  const kept = [];
  const dropped = [];
  // MIANYANG-68:同一票只允许一条 wake-dev —— signals.next / respawn / session-lost 三源重叠时先到者赢,防 dev-<票> 双开
  // MIANYANG-88:notify-wake 同受并发上限约束(旧码只限 wake-dev,一轮可起 N 个唤醒会话 = 写手打架的源头)
  const wokeTickets = new Set();
  for (const f of list) {
    if (f.action === "wake-dev" || f.action === "notify-wake") {
      if (n >= limit || (f.action === "wake-dev" && wokeTickets.has(f.ticket))) {
        dropped.push(f);
        continue;
      }
      n++;
      if (f.action === "wake-dev") wokeTickets.add(f.ticket);
    }
    kept.push(f);
  }
  return { list: kept, dropped };
}

export async function runOnce(args = {}) {
  const startedMs = Date.now();
  const opts = args.opts ?? {};
  try {
    return await runRound({ ...args, startedMs });
  } catch (e) {
    // MIANYANG-51:失败轮次也必须落一行,否则「心跳断」表现得像进程死了,而进程还活着
    if (!opts.dryRun && args.cfg) {
      writeCycle(resolveCycleFile(args.cfg, resolveStateFile(args.cfg)), {
        ts: new Date(args.now ?? startedMs).toISOString(),
        project: args.cfg.project,
        phase: "error",
        ms: Date.now() - startedMs,
        error: String(e?.message ?? e).slice(0, 300),
      }, args.log ?? console.log);
    }
    throw e;
  }
}

/** MIANYANG-47:快照后的单步外呼失败降级为 warning + 置空,不弃整轮。 */
export async function safeStep(log, warnings, name, fn, fallback) {
  try {
    return await fn();
  } catch (e) {
    const msg = `[warn] ${name} 失败(本轮降级跳过):${String(e?.message ?? e).slice(0, 300)}`;
    log(msg);
    warnings.push(msg);
    return fallback;
  }
}

/** MIANYANG-47:整轮护栏 —— 卡死轮超时即返,主循环补写 phase=timeout 行;迟到轮自己会补 error/done 行,吞掉迟到 reject 防 unhandled。 */
export async function withRoundTimeout(round, timeoutMs) {
  if (!timeoutMs || timeoutMs <= 0) return round;
  let timer;
  const gate = new Promise((_, reject) => {
    timer = setTimeout(() => {
      round.catch(() => {});
      const e = new Error(`整轮超时 ${timeoutMs}ms,疑似卡在外部调用`);
      e.roundTimeout = true;
      reject(e);
    }, timeoutMs);
  });
  try {
    return await Promise.race([round, gate]);
  } finally {
    clearTimeout(timer);
  }
}

function writeCycle(cycleFile, record, log) {
  try {
    appendCycleLog(cycleFile, record);
  } catch (e) {
    log(`[warn] cycle.jsonl 写入失败:${e.message ?? e}`);
  }
}

/** MIANYANG-52(S3 §5.1):从盘加载的读改写全程持 <stateFile>.lock;调用方传入 state(dispatch 复用)时锁归调用方。 */
async function runRound(args) {
  const stateFile = resolveStateFile(args.cfg);
  if (args.opts?.dryRun || args.state) return runRoundUnlocked(args);
  return withStateLock(stateFile, () => runRoundUnlocked(args));
}

async function runRoundUnlocked({ cfg, adapters, opts = {}, now = Date.now(), log = console.log, state, startedMs = Date.now() }) {
  const stateFile = resolveStateFile(cfg);
  const ledgerFile = resolveLedgerFile(cfg, stateFile);
  const cycleFile = resolveCycleFile(cfg, stateFile);
  const st = state ?? loadState(stateFile);
  const snapshot = await buildSnapshot({ cfg, ...adapters, opts, now, state: st });
  // MIANYANG-53(S11):活动信号 + streak + 失败告警标记(就地更新 st,末尾统一落盘)
  const snapshotNow = { ...snapshot, alerts: trackActivity(st, snapshot, now) };
  // MIANYANG-90:通知队列化 —— 首启基线(存量不进队列)→ 未读入队+票态回推+信号识别+标读;dry-run 零副作用
  st.notifyQueue = normalizeNotifyQueue(st.notifyQueue);
  if (!opts.dryRun) {
    if (!st.flags?.notifyBaseline) {
      st.flags ??= {};
      st.flags.notifyBaseline = true;
      let n = 0;
      for (const x of snapshotNow.notifications ?? []) {
        if (x.read || x.notificationId == null) continue;
        markNotifySeen(st.notifyQueue, x.notificationId, now);
        n++;
      }
      saveState(stateFile, st); // 先落 seen 再标读(入队即标读同口径)
      log(`[notify] 首启基线:${n} 条存量未读不进队列(只记 seen 并标读)`);
    }
    try {
      const res = await ingestNotifications({
        queue: st.notifyQueue,
        notifications: snapshotNow.notifications ?? [],
        tracker: adapters?.tracker,
        currentStatus: async (n) => {
          const hit = (snapshotNow.tickets ?? []).find((t) => t.itemId === n.itemId || t.number === n.number);
          return hit?.status ?? null;
        },
        now,
        log,
        save: () => saveState(stateFile, st),
      });
      if (res.added || res.merged || res.duplicates) {
        log(`[notify] 队列:新增 ${res.added} 合并 ${res.merged} 重复 ${res.duplicates} 标读 ${res.markedRead}${res.overflow ? ` 超限 ${res.overflow}` : ""}`);
      }
    } catch (e) {
      log(`[warn] 通知入队失败(不阻断本轮):${e.message ?? e}`);
    }
    snapshotNow.notifications = []; // 通知已交队列,judge 不再逐条消费
  }
  // MIANYANG-41:收尾链完成度巡检 —— Done+MERGED 票缺步时 judge 补发 close-chain finding(不依赖 branch/worktree 残留)
  const doneName = snapshot.stages?.done ?? "Done";
  snapshotNow.closeStepsDone = {};
  for (const t of snapshot.tickets ?? []) {
    const num = t.pr?.number;
    if (t.status === doneName && t.pr?.state === "MERGED" && num) {
      const done = [];
      for (let s = 1; s <= 6; s++) if (st.actions?.[closeChainKey(num, s)]) done.push(s);
      snapshotNow.closeStepsDone[num] = done;
    }
  }
  const findings = decorate(judge(snapshotNow), cfg.policy);
  // MIANYANG-64:无实现动作不静默 —— ask/仅 judge 声明 → 每轮日志 + warnings(auto 缺实现已在启动拒掉)
  const missingImpl = unimplementedActions(validatePolicy(cfg.policy), judgeDeclaredActions());
  const implWarnings = [
    ...missingImpl.ask.map((a) => `ask 动作无实现(卡片是假按钮):${a}`),
    ...missingImpl.judgeOnly.map((a) => `judge 声明动作无实现(静默跳过):${a}`),
  ];
  for (const w of implWarnings) log(`[warn] ${w}`);
  const text = formatFindings(snapshot, findings, opts);
  if (text) log(text);
  const ctx = {
    ...adapters, adapters, cfg, opts, dryRun: Boolean(opts.dryRun), snapshot, state: st, ledgerFile, now, log,
    saveState: () => {
      if (!opts.dryRun) saveState(stateFile, st);
    },
  };
  // MIANYANG-47:三步各自降级为 warning + 置空,轮走到 writeCycle
  const roundWarnings = [];
  const signals = await safeStep(log, roundWarnings, "consumeSignals", () => consumeSignals(ctx), { consumed: [], planned: [] });
  const wakeFindings = planWakeFindings({ snapshot, state: st });
  // MIANYANG-42(S7 §2.6):会话存活看护,dry-run 纯计算不改 state
  // MIANYANG-88:「正常收尾」不等于「干完了」—— 票还在 In Progress 且盘上实现未进 commit = 撑挑子,按死亡重派(YPJ-660 实锤)
  const stageNames = cfg.stages ?? {};
  const delivered = (s) => {
    const t = (snapshot?.tickets ?? []).find((x) => x.number === s?.ticket);
    if (!t) return null; // 票不在快照(backlog/已隐)→ 不判,保持旧行为
    if (t.status !== (stageNames.wip ?? "In Progress")) return true; // 离开 In Progress = 已交付
    if ((s.stage === "impl" || s.stage === "rework") && !t.spec?.hasImplCommit && Number(t.uncommitted) > 0) return false;
    return null;
  };
  const watchFindings = watchSessions({
    state: st,
    now,
    stallMinutes: cfg.agent?.stallMinutes ?? DEFAULT_STALL_MINUTES,
    maxRespawns: cfg.agent?.maxRespawns ?? DEFAULT_MAX_RESPAWNS,
    delivered,
    wakeEnded: (sid, _s, { completed } = {}) => {
      if (opts.dryRun) return;
      const r = reconcileWakeExit(st.notifyQueue, { sessionId: sid, completed: Boolean(completed) });
      if (r.action === "requeued") log(`[notify] 唤醒会话 ${sid} 异常死亡:${r.count} 项回队`);
      else if (r.action === "dequeued") log(`[notify] 唤醒会话 ${sid} 正常收尾:${r.count} 项出队`);
    },
    mutate: !opts.dryRun,
  });
  // MIANYANG-90:批唤醒 —— 队列有 pending、无活在跑的 wake 会话、maxSessions 有余量 → 一轮最多 1 条
  const notifyFinding = planNotifyWakeFinding({
    queue: st.notifyQueue,
    sessions: st.sessions,
    maxSessions: cfg.agent?.maxSessions ?? 2,
  });
  const notifyFindings = notifyFinding ? decorate([notifyFinding], cfg.policy) : [];
  const woke = capWakeFindings(
    [
      // MIANYANG-65:信号驱动的 next 优先 —— 同票有 signal wake 时丢弃 judge 自动 spec-draft,防双起会话
      ...findings.filter((f) => !(f.action === "wake-dev" && wakeFindings.some((w) => w.fromNext && w.ticket === f.ticket))),
      ...wakeFindings,
      ...watchFindings,
      ...notifyFindings,
    ],
    cfg.agent?.maxSessions ?? 2,
  );
  if (woke.dropped.length) {
    log(`[wake] 本轮并发上限 maxSessions=${cfg.agent?.maxSessions ?? 2},暂缓 ${woke.dropped.length} 条(下轮再起):${woke.dropped.map((f) => f.ticket).join(",")}`);
  }
  const receipts = await safeStep(log, roundWarnings, "pollAskReceipts", () => pollAskReceipts(ctx), []);
  const approved = await safeStep(log, roundWarnings, "executeApprovedAsks", () => executeApprovedAsks(ctx), []);
  const execution = await executeActions(woke.list, ctx);
  if (!opts.dryRun) saveState(stateFile, st);
  log(
    `(MIANYANG-26 信号:consumed=${signals.consumed.length} planned=${signals.planned.length} ` +
      `next=${signals.consumed.filter((x) => x.next).length})`,
  );
  log(`(MIANYANG-24 执行:auto=${execution.executed.length} planned=${execution.planned.length})`);
  log(
    `(MIANYANG-25 卡片:cards=${execution.cards?.length ?? 0} receipts=${receipts.length} ` +
      `approved=${approved.length} reminders=${execution.reminders?.length ?? 0} ` +
      `escalations=${execution.escalations?.length ?? 0})`,
  );
  // MIANYANG-22:QA 留痕引擎侧写入 —— 每轮把新完成的 run 目录补一行 index.jsonl(只追加,失败不阻断)。
  if (!opts.dryRun) {
    const runsDir = cfg.automation?.runsDir;
    try {
      const n = syncRecords(runsDir, log);
      if (n > 0) log(`(MIANYANG-22 留痕:补写 ${n} 轮 → index.jsonl)`);
    } catch (e) {
      log(`[warn] QA 留痕同步失败(不阻断):${e.message ?? e}`);
    }
  }
  const conv = (execution.executed ?? []).filter((e) =>
    ["wake-dev", "mt-prep-request", "mt-clean"].includes(e.action),
  );
  const devCount = conv.filter((e) => e.action === "wake-dev").length;
  const mtCount = conv.filter((e) => e.action !== "wake-dev").length;
  log(`(MIANYANG-27 会话:dev=${devCount} mt=${mtCount})`);
  // MIANYANG-34:结构化周期日志 → D:/data/mianyang/flow/<project>/cycle.jsonl(驾驶舱摄取)
  if (!opts.dryRun) {
    const bySubstate = {};
    for (const f of findings) bySubstate[f.substate ?? "?"] = (bySubstate[f.substate ?? "?"] ?? 0) + 1;
    const record = {
      ts: new Date(now).toISOString(),
      project: snapshot.project,
      phase: "done",
      ms: Date.now() - startedMs,
      tickets: snapshot.tickets.length,
      board: snapshot.boardCount ?? snapshot.tickets.length,
      backlog: snapshot.backlogCount ?? 0,
      findings: { total: findings.length, bySubstate },
      executed: execution.executed ?? [],
      planned: (execution.planned ?? []).length,
      cards: execution.cards ?? [],
      receipts,
      approved,
      signals: { consumed: signals.consumed.length, planned: signals.planned.length },
      woken: { dev: devCount, mt: mtCount },
      mtEnv: snapshot.mtEnv ?? null, // MIANYANG-45:dev 环境陈旧度进 cycle 摘要
      warnings: [...(snapshot.warnings ?? []), ...roundWarnings, ...implWarnings],
      ...(opts.logDetail === "full"
        ? { findingsDetail: findings.map((f) => ({ ticket: f.ticket ?? null, substate: f.substate, tier: f.tier, action: f.action ?? null, key: f.key ?? null })) }
        : {}),
    };
    writeCycle(cycleFile, record, log);
  }
  return { snapshot: snapshotNow, findings, wakeFindings, execution, receipts, approved, signals };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** MIANYANG-45:读 dev 环境 /api/version → { commit }。任何异常抛给 tryCall 降级为 warning。 */
export async function fetchVersion(devApi, fetchImpl = fetch) {
  const res = await fetchImpl(`${String(devApi).replace(/\/$/, "")}/api/version`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`/api/version ${res.status}`);
  const body = await res.json();
  const commit = body?.commit ?? body?.version?.commit ?? null;
  return { commit: commit ? String(commit) : null, raw: body };
}

/** MIANYANG-37:常驻进程写 lock(pid+身份),supervise --name boss 靠它判活;--once 不写。 */
function writeBossLock(cfg) {
  const file = cfg.automation?.boss?.lockFile;
  if (!file) return;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const script = path.resolve(cfg.automation?.boss?.script || process.argv[1] || "main.mjs");
    writeFileSync(
      file,
      JSON.stringify({
        pid: process.pid,
        at: new Date().toISOString(),
        startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
        script,
      }),
    );
  } catch (e) {
    console.error(`[flow] 写 boss.lock 失败:${e.message ?? e}`);
  }
}

/** MIANYANG-49(G4):单实例 —— boss.lock 身份判活(pid 复用不误判),活着的不是自己 → 拒启。 */
export function anotherBossAlive(cfg, selfPid = process.pid) {
  const file = cfg.automation?.boss?.lockFile;
  if (!file) return 0;
  const lock = readLockInfo(file);
  if (!Number.isInteger(lock.pid) || lock.pid <= 0 || lock.pid === selfPid) return 0;
  const r = checkLockOwner(lock, { expectedScript: cfg.automation?.boss?.script || "" });
  return r.alive ? lock.pid : 0;
}

/** MIANYANG-64:启动自检 —— 承诺 auto 的动作必须有实现,否则抛错拒启(不许哑巴失败;dry-run 也拒)。 */
export function assertAutoImplemented(cfg) {
  const missAuto = unimplementedActions(validatePolicy(cfg.policy), []).auto;
  if (missAuto.length) {
    const where = missAuto.map((a) => `${a}(${path.basename(cfg.configPath)}:${policyLineOf(cfg.configPath, a) ?? "?"})`).join(", ");
    throw new Error(`policy.auto 含无 ACTION_MAP 实现的动作,拒绝启动:${where}`);
  }
  const missAsk = unimplementedActions(validatePolicy(cfg.policy), judgeDeclaredActions()).ask;
  for (const a of missAsk) console.error(`[flow][warn] ask 动作 ${a} 无实现,决策卡会是假按钮(不拒启,每轮 warnings 记录)`);
}

async function main() {
  const argv = parseCliArgs(process.argv.slice(2));
  const opts = { ...argv, dryRun: argv.dryRun || process.env.FLOW_DRY === "1" };
  const cfg = loadConfig(opts.config);
  assertAutoImplemented(cfg);
  // MIANYANG-54:缺频道/未知 category 以前到发送时才 throw、再被上层 catch 降级成 warning;改为启动时校验,直接拒启
  if (!opts.dryRun && !process.env.FLOW_ENGINE_TEST) {
    const need = { channelActions: ["action", "flow"], channelOps: ["alert"], channelStats: ["stats"] };
    for (const [key, cats] of Object.entries(need)) {
      if (!cfg.notify?.[key]) throw new Error(`notify 配置缺 ${key}(category=${cats.join("/")});发卡/告警会静默丢失,拒绝启动`);
    }
  }
  if (!opts.once) {
    const alive = anotherBossAlive(cfg);
    if (alive) {
      console.error(`[flow] 已有 boss 常驻在跑(pid=${alive}),拒绝启动;先停它或等它退出(lock=${cfg.automation?.boss?.lockFile})`);
      process.exit(1);
    }
  }
  const adapters = createLiveAdapters(cfg);
  if (opts.once) {
    await runOnce({ cfg, adapters, opts });
    return;
  }
  const intervalMs = opts.intervalMs ?? cfg.automation?.supervise?.intervalMs ?? DEFAULT_INTERVAL_MS;
  // MIANYANG-47:整轮超时(默认 5min;正常轮 12-15s,外呼自身超时 ≤2min)
  const roundTimeoutMs = cfg.automation?.boss?.roundTimeoutMs ?? 300_000;
  writeBossLock(cfg);
  for (;;) {
    const startedMs = Date.now();
    try {
      await withRoundTimeout(runOnce({ cfg, adapters, opts }), roundTimeoutMs);
    } catch (e) {
      if (e.roundTimeout && !opts.dryRun) {
        writeCycle(resolveCycleFile(cfg, resolveStateFile(cfg)), {
          ts: new Date().toISOString(),
          project: cfg.project,
          phase: "timeout",
          ms: Date.now() - startedMs,
          error: String(e?.message ?? e).slice(0, 300),
        }, console.log);
      }
      console.error(`[flow] 本轮失败:${e.message ?? e}`);
    }
    await sleep(intervalMs);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => {
    console.error(`[flow] 致命:${e.message ?? e}`);
    process.exit(1);
  });
}

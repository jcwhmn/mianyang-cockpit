// MIANYANG-23(spec flow-engine-S3-skeleton.md §5):幂等键 / 持久状态 / 崩溃一致性 / 台账。
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export const AIRBORNE_TIMEOUT_MS = 10 * 60_000;

export function emptyState() {
  return {
    version: 1, actions: {}, airborne: {}, failed: {}, threads: {}, signals: {}, counters: {}, asks: {},
    seenStatus: {}, seenPrs: {}, streaks: {}, alertedFailed: {}, sessions: {}, stallAlerted: {},
    notifyQueue: { items: [], inflight: null, seq: 0, seen: {} }, // MIANYANG-90
  };
}

function normalizeState(raw) {
  const base = emptyState();
  if (!raw || typeof raw !== "object") return base;
  return {
    ...base,
    ...raw,
    actions: raw.actions ?? {},
    airborne: raw.airborne ?? {},
    failed: raw.failed ?? {},
    threads: raw.threads ?? {},
    signals: raw.signals ?? {},
    counters: raw.counters ?? {},
    asks: raw.asks ?? {},
    sessions: raw.sessions ?? {},
    stallAlerted: raw.stallAlerted ?? {},
    notifyQueue: {
      items: Array.isArray(raw.notifyQueue?.items) ? raw.notifyQueue.items : [],
      inflight: raw.notifyQueue?.inflight ?? null,
      seq: Number.isFinite(Number(raw.notifyQueue?.seq)) ? Number(raw.notifyQueue.seq) : 0,
      seen: raw.notifyQueue?.seen && typeof raw.notifyQueue.seen === "object" ? raw.notifyQueue.seen : {},
    },
  };
}

export function loadState(file) {
  try {
    return normalizeState(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return emptyState();
  }
}

export function saveState(file, state) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 1));
  renameSync(tmp, file);
}

export function hourBucket(ms) {
  return new Date(ms).toISOString().slice(0, 13);
}

export function dayBucket(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export const closeChainKey = (pr, step) => `close:${pr}:${step}`;
export const createPrKey = (ticket, sha) => `pr:${ticket}:${sha}`;
export const qaRunKey = (ticket, sha) => `qa:${ticket}:${sha}`;
export const ciRedKey = (pr, sha) => `ci-red:${pr}:${sha}`;
export const ciFlakeKey = (pr, runId) => `ci-flake:${pr}:${runId}`;
export const conflictKey = (pr, sha) => `conflict:${pr}:${sha}`;
export const reworkKey = (ticket, runId) => `rework:${ticket}:${runId}`;
export const specKey = (ticket, round) => `spec:${ticket}:v${round}`;
export const wakeDevKey = (ticket, stage, round = 1) => `wake-dev:${ticket}:${stage}:v${round}`;
export const mtPrepKey = (ticket) => `mt-prep:${ticket}`;
// MIANYANG-77:未读通知唤醒(原 wake-watcher 独有能力并入 judge);幂等键 = notificationId
export const notifyWakeKey = (notificationId) => `notify-wake:${notificationId}`;
export const mtCleanKey = (ticket) => `mt-clean:${ticket}`;
export const mtExecKey = (ticket, sha) => `mt-exec:${ticket}:${sha}`;
// MIANYANG-16:手测呼叫 —— 同票同 sha 只呼一次,rework 出新 commit 再呼。
export const mtNoticeKey = (ticket, sha) => `mt-notice:${ticket}:${sha}`;
// MIANYANG-76:3.2 准备就绪后的人测提醒独立键 —— 不能复用进列时的 mtNoticeKey(会 already-done 被跳过)
export const mtHumanNoticeKey = (ticket, sha) => `mt-notice-human:${ticket}:${sha}`;
export const mtRebackKey = (ticket, sha) => `mt-reback:${ticket}:${sha}`;
export const dispatchKey = (ticket) => `dispatch:${ticket}`;
export const fallbackDoneKey = (ticket, prSha) => `fallback-done:${ticket}:${prSha}`;
export const alertKey = (category, object, bucket) => `${category}:${object}:${bucket}`;
export const proposalKey = (ticket) => `proposal:${ticket}`;
export const dupKey = (ticket) => `dup:${ticket}`;
export const envKey = (ticket, runId) => `env:${ticket}:${runId}`;

export function isDone(state, key) {
  return state.actions?.[key]?.state === "done";
}

/** §15.3 第 1 步:先写 intent(airborne),已 done 或 airborne 中同键则拒绝重复。 */
export function beginAction(state, key, intent, now = Date.now()) {
  if (state.actions?.[key]) return { ok: false, reason: "already-done", action: state.actions[key] };
  if (state.airborne?.[key]) return { ok: false, reason: "airborne", airborne: state.airborne[key] };
  state.airborne ??= {};
  state.airborne[key] = { at: new Date(now).toISOString(), intent: intent ?? "" };
  return { ok: true, key };
}

/** §15.3 第 2 步:执行成功 → 移入 actions,删 airborne。 */
export function finishAction(state, key, { result = "ok", revert = "", ticket = null, action = null, tier = null, ms = 0 } = {}, now = Date.now()) {
  const air = state.airborne?.[key];
  if (!air) return { ok: false, reason: "no-airborne", key };
  delete state.airborne[key];
  if (state.failed?.[key]) delete state.failed[key]; // 重试成功 → 失败态收敛
  state.actions ??= {};
  state.actions[key] = {
    at: new Date(now).toISOString(),
    state: "done",
    intent: air.intent,
    result,
    revert,
    ticket,
    action,
    tier,
    ms,
  };
  return { ok: true, action: state.actions[key] };
}

/** MIANYANG-37:步骤抛错 → 清 airborne 并落 failed(可看见、可 reset 重试);不再把 airborne 留在原地卡死。 */
export function recordFailure(state, key, { error, ticket = null, action = null, intent = "" } = {}, now = Date.now()) {
  const air = state.airborne?.[key];
  delete state.airborne?.[key];
  state.failed ??= {};
  const attempts = (state.failed[key]?.attempts ?? 0) + 1;
  state.failed[key] = {
    at: new Date(now).toISOString(),
    error: String(error ?? "").slice(0, 300),
    attempts,
    ticket,
    action,
    intent: intent || air?.intent || "",
  };
  return state.failed[key];
}

/** MIANYANG-37:boss reset —— 清该键的 airborne/failed,允许原命令重跑。 */
export function clearFailure(state, key) {
  const hadAirborne = Boolean(state.airborne?.[key]);
  const hadFailed = Boolean(state.failed?.[key]);
  delete state.airborne?.[key];
  delete state.failed?.[key];
  return { ok: hadAirborne || hadFailed, hadAirborne, hadFailed };
}

/** 步骤被条件跳过(非失败):移除 airborne,允许下轮重试或由调用方决定;不写 actions。 */
export function abortAction(state, key) {
  if (!state.airborne?.[key]) return { ok: false, reason: "no-airborne", key };
  delete state.airborne[key];
  return { ok: true, key };
}

/** MIANYANG-53(S11 §2.2):一轮的活动信号 —— 状态迁移/PR headSha 变化/成功动作 + 降级与 0 票 streak + 失败告警标记。
 *  就地更新 state(调用方负责落盘);返回给 judge 用。 */
export function trackActivity(state, snapshot, now = Date.now()) {
  const iso = new Date(now).toISOString();
  const seenStatus = (state.seenStatus ??= {});
  const seenPrs = (state.seenPrs ??= {});
  const streaks = (state.streaks ??= {});
  let last = 0;
  const bump = (ms) => {
    if (Number.isFinite(ms) && ms > last) last = ms;
  };

  const tickets = snapshot?.tickets ?? [];
  for (const t of tickets) {
    if (!t?.number) continue;
    const rec = seenStatus[t.number];
    if (!rec || rec.status !== t.status) seenStatus[t.number] = { status: t.status, at: iso };
    bump(Date.parse(seenStatus[t.number].at));
    const pr = t.pr;
    if (!pr?.number) continue;
    const prRec = seenPrs[pr.number];
    if (!prRec || prRec.sha !== (pr.headSha ?? null) || prRec.state !== (pr.state ?? null)) {
      seenPrs[pr.number] = { sha: pr.headSha ?? null, state: pr.state ?? null, at: iso };
    }
    bump(Date.parse(seenPrs[pr.number].at));
  }
  for (const [key, a] of Object.entries(state.actions ?? {})) {
    // 告警自己也会写 actions —— 不能算「流水线在动」
    if (key.startsWith("alert:")) continue;
    bump(Date.parse(a?.at));
  }

  if ((snapshot?.warnings ?? []).length > 0) {
    streaks.warn = (Number(streaks.warn) || 0) + 1;
    streaks.warnSince ||= iso;
  } else {
    streaks.warn = 0;
    streaks.warnSince = null;
  }
  if (tickets.length === 0) {
    streaks.zero = (Number(streaks.zero) || 0) + 1;
    streaks.zeroSince ||= iso;
  } else {
    streaks.zero = 0;
    streaks.zeroSince = null;
  }

  const failedKeys = Object.keys(state.failed ?? {});
  // MIANYANG-41:attempts 超限 → stuck 清单(阈值 limits.failedAttemptsStuck,默认 3)
  const stuckLimit = Number(snapshot?.limits?.failedAttemptsStuck ?? 3);
  const stuckKeys = failedKeys.filter((k) => Number(state.failed[k]?.attempts ?? 1) >= stuckLimit);
  const alerted = (state.alertedFailed ??= {});
  const recoveredKeys = Object.keys(alerted).filter((k) => !failedKeys.includes(k));
  for (const k of recoveredKeys) delete alerted[k];
  for (const k of failedKeys) alerted[k] ??= iso;

  if (!last) last = now; // 空状态首轮:不误报
  return {
    lastActivityMs: last,
    idleMs: Math.max(0, now - last),
    warnStreak: streaks.warn,
    warnSince: streaks.warnSince ?? null,
    zeroStreak: streaks.zero,
    zeroSince: streaks.zeroSince ?? null,
    failedKeys,
    stuckKeys,
    recoveredKeys,
  };
}

/** 启动扫描:超过 timeoutMs airborne 未完成 → 集合 stale(转 ask,不自动重放)。 */
export function scanAirborne(state, now = Date.now(), timeoutMs = AIRBORNE_TIMEOUT_MS) {
  const stale = [];
  const active = [];
  for (const [key, a] of Object.entries(state.airborne ?? {})) {
    const at = Date.parse(a?.at);
    const item = { key, ...a };
    if (Number.isFinite(at) && now - at > timeoutMs) stale.push(item);
    else active.push(item);
  }
  return { stale, active };
}

export function markAirborneAsk(state, now = Date.now(), timeoutMs = AIRBORNE_TIMEOUT_MS) {
  const { stale } = scanAirborne(state, now, timeoutMs);
  for (const s of stale) {
    if (state.airborne?.[s.key]) state.airborne[s.key].needsAsk = true;
  }
  return stale;
}

export function setThread(state, ticket, ts) {
  state.threads ??= {};
  state.threads[ticket] = ts;
}

export function setSignal(state, ticket, patch) {
  state.signals ??= {};
  state.signals[ticket] = { ...(state.signals[ticket] ?? {}), ...patch };
}

export function bumpCounter(state, name, bucket) {
  state.counters ??= {};
  const map = (state.counters[name] ??= {});
  map[bucket] = (map[bucket] ?? 0) + 1;
  return map[bucket];
}

/** §15.4 动作台账:每动作一行 JSONL。 */
export function appendLedger(file, entry) {
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(entry) + "\n");
}

/** MIANYANG-34:周期日志 —— 每轮一行 JSONL(驾驶舱摄取 `cycle.jsonl`)。 */
export function appendCycleLog(file, record) {
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(record) + "\n");
}

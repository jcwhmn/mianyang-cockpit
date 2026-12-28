// MIANYANG-90:通知消费队列化 —— 批唤醒/背压/票态回推/同签名去重/信号区分。
import { parseCommentSignals } from "./signals.mjs";
import { pidAlive } from "./pidlock.mjs";

export const NOTIFY_QUEUE_MAX = 200;
export const NOTIFY_MERGE_WINDOW_MS = 5 * 60_000;
export const NOTIFY_SUMMARY_MAX = 50;
export const NOTIFY_SEEN_MAX = 2000;

export function emptyNotifyQueue() {
  return { items: [], inflight: null, seq: 0, seen: {} };
}
export function normalizeNotifyQueue(raw) {
  const q = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  if (!Array.isArray(q.items)) q.items = [];
  if (!(q.inflight && typeof q.inflight === "object")) q.inflight = null;
  if (!Number.isFinite(Number(q.seq))) q.seq = 0;
  else q.seq = Number(q.seq);
  if (!(q.seen && typeof q.seen === "object" && !Array.isArray(q.seen))) q.seen = {};
  return q;
}
/** 终态 activity 的 newValue 带 "(理由)" 后缀;票态比较/展示去掉它。 */
export function cleanStatusName(v) {
  if (v == null) return null;
  const s = String(v).replace(/\s*\([^()]*\)\s*$/, "").trim();
  return s || null;
}
/** 用 activity 的 status_changed 时间线回推 atMs 当时的票态;回推不到标 current=true(退回当前票态)。 */
export function ticketStateAt(activity, atMs, currentStatus = null) {
  const changes = (activity ?? [])
    .filter((a) => a?.kind === "status_changed")
    .map((a) => ({
      at: Date.parse(a.createdAt ?? a.at ?? a.ts ?? ""),
      from: cleanStatusName(a.oldValue),
      to: cleanStatusName(a.newValue),
    }))
    .filter((c) => Number.isFinite(c.at))
    .sort((a, b) => a.at - b.at);
  const current = currentStatus ?? null;
  if (!changes.length) return { state: current, current: true };
  let state = null;
  let seen = false;
  for (const c of changes) {
    if (c.at <= atMs) {
      seen = true;
      state = c.to;
    } else break;
  }
  if (seen && state != null) return { state, current: false };
  if (!seen && changes[0].from != null) return { state: changes[0].from, current: false };
  return { state: current, current: true };
}
/** 单条通知的票态:状态变更通知取变更前态(如示例 [To Do] To Do→In Progress);其余回推时间线。 */
export function ticketStateForNotification(activity, notification, currentStatus = null, createdAtMs = null) {
  if (notification?.kind === "status_changed") {
    const from = cleanStatusName(notification.oldValue);
    if (from != null) return { state: from, current: false };
  }
  const at = createdAtMs ?? (Date.parse(notification?.createdAt ?? "") || 0);
  return ticketStateAt(activity, at, currentStatus);
}
/** 评论类通知走 signals.mjs 既有入口(parseCommentSignals)识别信号。 */
export function classifyNotifySignal(kind, newValue, notification = {}) {
  if (!["commented", "mentioned", "comment"].includes(String(kind ?? ""))) return null;
  const parsed = parseCommentSignals([
    {
      commentId: notification.notificationId ?? "notify",
      body: newValue,
      createdAt: notification.createdAt,
    },
  ]);
  return parsed[0]?.kind ?? null;
}
/** 同签名合并条件:number|kind|oldValue|newValue|actor|票态 全同。 */
export function notifySignature(e) {
  return [e?.number ?? "", e?.kind ?? "", e?.oldValue ?? "", e?.newValue ?? "", e?.actor ?? "", e?.ticketState ?? ""].join("|");
}
export function buildNotifyEntry(n, { ticketState = null, stateCurrent = false, now = Date.now() } = {}) {
  const createdAtMs = Date.parse(n?.createdAt ?? "") || now;
  const id = n?.notificationId;
  return {
    id,
    ids: [id],
    number: n?.number ?? "?",
    itemId: n?.itemId ?? null,
    kind: n?.kind ?? "",
    actor: n?.actor ?? null,
    oldValue: n?.oldValue ?? null,
    newValue: n?.newValue ?? null,
    createdAt: new Date(createdAtMs).toISOString(),
    at: createdAtMs,
    lastAt: createdAtMs,
    ticketState,
    stateCurrent: Boolean(stateCurrent),
    signal: classifyNotifySignal(n?.kind, n?.newValue, n),
    count: 1,
  };
}
export function markNotifySeen(queue, id, now = Date.now()) {
  if (!id) return;
  queue.seen ??= {};
  queue.seen[id] = now;
  const keys = Object.keys(queue.seen);
  if (keys.length > NOTIFY_SEEN_MAX) {
    keys.sort((a, b) => Number(queue.seen[a]) - Number(queue.seen[b]));
    for (const k of keys.slice(0, keys.length - NOTIFY_SEEN_MAX)) delete queue.seen[k];
  }
}
export function notifyKnown(queue, id) {
  if (!id) return false;
  if (queue?.seen?.[id] != null) return true;
  const has = (list) => (list ?? []).some((e) => e?.id === id || (e?.ids ?? []).includes(id));
  return has(queue?.items) || has(queue?.inflight?.entries);
}
/** 入队:去重 → 5min 同签名合并 → 满 200 合并同签名(不限窗口)→ 仍无则保留(不丢未投递项)。 */
export function enqueueNotifyEntry(queue, entry, { now = Date.now(), windowMs = NOTIFY_MERGE_WINDOW_MS, max = NOTIFY_QUEUE_MAX } = {}) {
  const q = normalizeNotifyQueue(queue);
  if (!entry?.id) return { action: "skip" };
  if (notifyKnown(q, entry.id)) return { action: "duplicate", id: entry.id };
  const sig = notifySignature(entry);
  const findIdx = (withinWindow) =>
    q.items.findIndex((e) => notifySignature(e) === sig && (!withinWindow || Math.abs((e.lastAt ?? 0) - (entry.lastAt ?? 0)) <= windowMs));
  let idx = findIdx(true);
  if (idx < 0 && q.items.length >= max) idx = findIdx(false); // 满时合并同语义项
  let action = "enqueued";
  if (idx >= 0) {
    const e = q.items[idx];
    e.count = (Number(e.count) || 1) + 1;
    e.ids = [...new Set([...(e.ids ?? [e.id]), ...(entry.ids ?? [entry.id])])];
    e.lastAt = Math.max(e.lastAt ?? 0, entry.lastAt ?? 0);
    action = "merged";
  } else {
    q.items.push(entry);
  }
  for (const id of entry.ids ?? [entry.id]) markNotifySeen(q, id, now);
  return { action, count: action === "merged" ? q.items[idx].count : 1, overflow: action === "enqueued" && q.items.length > max };
}
/**
 * 拉到的未读通知入队:每条做票态回推+信号识别,先落 state 再标读(PUT read),崩在中间不丢。
 * dryRun 零副作用。
 */
export async function ingestNotifications({
  queue,
  notifications = [],
  tracker = null,
  currentStatus = null,
  markRead = null,
  save = null,
  dryRun = false,
  now = Date.now(),
  log = () => {},
  windowMs = NOTIFY_MERGE_WINDOW_MS,
  max = NOTIFY_QUEUE_MAX,
}) {
  const q = normalizeNotifyQueue(queue);
  if (dryRun) return { added: 0, merged: 0, duplicates: 0, markedRead: 0, overflow: 0, skipped: true };
  const unread = (notifications ?? []).filter((n) => n && !n.read && n.notificationId != null);
  const toMark = new Map();
  const activityCache = new Map();
  const currentCache = new Map();
  let added = 0;
  let merged = 0;
  let duplicates = 0;
  let overflow = 0;
  for (const n of unread) {
    const id = n.notificationId;
    if (notifyKnown(q, id)) {
      duplicates++;
      toMark.set(id, true); // 已在队列/已处理但之前标读失败:重试标读
      continue;
    }
    let activity = [];
    if (n.itemId && tracker?.listActivity) {
      if (!activityCache.has(n.itemId)) {
        try {
          activityCache.set(n.itemId, (await tracker.listActivity(n.itemId)) ?? []);
        } catch (e) {
          activityCache.set(n.itemId, []);
          log(`[warn] 读取 activity ${n.number ?? id} 失败:${e.message ?? e}`);
        }
      }
      activity = activityCache.get(n.itemId);
    }
    let current = null;
    if (n.itemId && currentCache.has(n.itemId)) current = currentCache.get(n.itemId);
    else {
      if (currentStatus) {
        try {
          current = await currentStatus(n);
        } catch {
          current = null;
        }
      }
      if (current == null && tracker?.getItem && n.itemId) {
        try {
          current = (await tracker.getItem(n.itemId))?.status ?? null;
        } catch {
          current = null;
        }
      }
      if (n.itemId) currentCache.set(n.itemId, current);
    }
    const createdAtMs = Date.parse(n.createdAt ?? "") || now;
    const stAt = ticketStateForNotification(activity, n, current, createdAtMs);
    const entry = buildNotifyEntry(n, { ticketState: stAt.state, stateCurrent: stAt.current, now });
    const r = enqueueNotifyEntry(q, entry, { now, windowMs, max });
    if (r.action === "duplicate") duplicates++;
    else if (r.action === "merged") {
      merged++;
      toMark.set(id, true);
    } else if (r.action === "enqueued") {
      added++;
      if (r.overflow) {
        overflow++;
        log(`[warn] 通知队列超上限 ${max}(无同签名可合并项),保留未投递项:${id}`);
      }
      toMark.set(id, true);
    }
  }
  if ((added || merged) && save) save(); // 先落盘再标读
  const readFn = markRead ?? (tracker?.markNotificationRead ? (id) => tracker.markNotificationRead(id) : null);
  let markedRead = 0;
  if (readFn) {
    for (const id of toMark.keys()) {
      try {
        await readFn(id);
        markedRead++;
      } catch (e) {
        log(`[warn] 通知标读失败 ${id}:${e.message ?? e}`);
      }
    }
  }
  return { added, merged, duplicates, markedRead, overflow };
}
function fmtClock(at) {
  const d = new Date(Number(at) || 0);
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(11, 16) : "--:--";
}
function trunc(v, n = 80) {
  const s = String(v ?? "");
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}
export function formatNotifyEntry(e) {
  const stateLabel = `${e.ticketState ?? "?"}${e.stateCurrent ? " (当前状态)" : ""}`;
  const who = e.actor ? `(${e.actor})` : "";
  let body;
  if (e.kind === "commented" || e.kind === "mentioned" || e.kind === "comment") body = `${e.kind}${who}:"${trunc(e.newValue, 80)}"`;
  else if (e.kind === "status_changed") body = `status_changed ${e.oldValue ?? "?"}→${e.newValue ?? "?"}`;
  else if (e.kind === "assigned") body = `assigned${who}${e.newValue ? ` ${e.newValue}` : ""}`;
  else body = `${e.kind || "notify"}${who}${e.oldValue != null || e.newValue != null ? ` ${e.oldValue ?? ""}→${e.newValue ?? ""}` : ""}`;
  const sig = e.signal ? `  ← 信号类·已识别 ${e.signal}` : "";
  const cnt = Number(e.count) > 1 ? ` ×${e.count}` : "";
  return `${e.number ?? "?"} [${stateLabel}] ${body} ${fmtClock(e.lastAt ?? e.at ?? Date.parse(e.createdAt ?? ""))}${cnt}${sig}`;
}
/** 按票聚合(组序=首次出现序,组内时间升序)、状态前置、最多 max 行。 */
export function formatNotifySummary(entries = [], { max = NOTIFY_SUMMARY_MAX } = {}) {
  const groups = new Map();
  for (const e of entries ?? []) {
    const key = e.number ?? "?";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  const lines = [];
  for (const list of groups.values()) {
    list.sort((a, b) => (a.lastAt ?? 0) - (b.lastAt ?? 0));
    for (const e of list) lines.push(`- ${formatNotifyEntry(e)}`);
  }
  const cap = Number(max) > 0 ? Number(max) : NOTIFY_SUMMARY_MAX;
  if (lines.length > cap) {
    return [...lines.slice(0, cap), `…(还有 ${lines.length - cap} 条未展开)`].join("\n");
  }
  return lines.join("\n");
}
/** 批唤醒条件:队列有 pending、无活着的 wake 会话、maxSessions 有余量 → 1 条 finding。 */
export function planNotifyWakeFinding({ queue, sessions = {}, maxSessions = 2 } = {}) {
  const q = normalizeNotifyQueue(queue);
  const pending = q.items ?? [];
  if (!pending.length) return null;
  const live = Object.values(sessions ?? {}).filter((s) => s && pidAlive(s.pid));
  if (live.some((s) => s.stage === "notify-wake")) return null;
  const limit = Number(maxSessions) > 0 ? Number(maxSessions) : 1;
  if (live.length >= limit) return null;
  const seq = (q.seq ?? 0) + 1;
  const total = pending.reduce((n, e) => n + (Number(e.count) || 1), 0);
  return {
    scope: "global",
    ticket: null,
    substate: "notify-wake",
    priority: "P2",
    owner: "boss",
    action: "notify-wake",
    key: `notify-wake:batch:${seq}`,
    detail: `未读通知 ${total} 条(按票聚合 ${pending.length} 项)`,
    revert: "无需回退(纯唤醒,重发无副作用)",
  };
}
/** 唤醒会话结束:正常收尾→出队;异常死亡→整批回队(不产 respawn)。 */
export function reconcileWakeExit(queue, { sessionId = null, completed = false } = {}) {
  const q = normalizeNotifyQueue(queue);
  if (!q.inflight) return { action: "none" };
  if (sessionId && q.inflight.sessionId !== sessionId) return { action: "none" };
  const entries = Array.isArray(q.inflight.entries) ? q.inflight.entries : [];
  if (completed) {
    q.inflight = null;
    return { action: "dequeued", count: entries.length };
  }
  q.items = [...entries, ...q.items]; // 回队保持原顺序;下一轮 seq+1 换新键重投
  q.inflight = null;
  return { action: "requeued", count: entries.length };
}

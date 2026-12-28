// MIANYANG-90:通知队列化 —— 入队/去重/标读/背压/票态回推/同签名合并/信号类/批唤醒/回队。
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { emptyState, loadState, saveState } from "./state.mjs";
import {
  NOTIFY_QUEUE_MAX,
  buildNotifyEntry,
  cleanStatusName,
  emptyNotifyQueue,
  enqueueNotifyEntry,
  formatNotifySummary,
  ingestNotifications,
  normalizeNotifyQueue,
  planNotifyWakeFinding,
  reconcileWakeExit,
  ticketStateAt,
  ticketStateForNotification,
} from "./notify-queue.mjs";
import { notifyWake } from "./actions/notify-wake.mjs";
import { watchSessions } from "./actions/session-watch.mjs";

const T0 = Date.parse("2026-12-28T06:12:00Z");
const notif = (p = {}) => ({
  notificationId: p.notificationId ?? "n-1",
  itemId: p.itemId ?? "i-1",
  number: p.number ?? "YPJ-660",
  kind: p.kind ?? "commented",
  actor: p.actor ?? "老大",
  oldValue: p.oldValue ?? null,
  newValue: p.newValue ?? "spec v1 已通过…",
  read: false,
  createdAt: new Date(p.at ?? T0).toISOString(),
  ...p,
});

test("90-queue:同 notificationId 重复拉取只入队一次;入队先落盘再标读", async () => {
  const q = emptyNotifyQueue();
  const events = [];
  const tracker = {
    listActivity: async () => [{ kind: "status_changed", oldValue: "To Do", newValue: "In Progress", createdAt: new Date(T0 - 60_000).toISOString() }],
    markNotificationRead: async (id) => events.push(`read:${id}`),
  };
  const args = {
    queue: q,
    notifications: [notif({ notificationId: "n-1" }), notif({ notificationId: "n-1" })],
    tracker,
    save: () => events.push("save"),
    currentStatus: async () => "In Progress",
    now: T0,
  };
  const r1 = await ingestNotifications(args);
  assert.equal(r1.added, 1);
  assert.equal(r1.duplicates, 1);
  assert.equal(q.items.length, 1);
  assert.equal(q.items[0].ids.length, 1);
  assert.equal(events.indexOf("save") < events.indexOf("read:n-1"), true, "先 saveState 再标读");
  // 下一轮同一未读又拉回来(模拟标读后 API 仍返回):不重复入队
  const r2 = await ingestNotifications(args);
  assert.equal(r2.added, 0);
  assert.equal(q.items.length, 1);
});

test("90-queue:未读/缺 id 不产条目;dry-run 不改 state 不发写请求", async () => {
  const q = emptyNotifyQueue();
  let writes = 0;
  const r = await ingestNotifications({
    queue: q,
    notifications: [notif({ notificationId: "n-read", read: true }), { number: "YPJ-1", read: false }],
    tracker: { markNotificationRead: async () => { writes++; } },
    dryRun: true,
  });
  assert.equal(q.items.length, 0);
  assert.equal(writes, 0);
  assert.equal(r.skipped, true);
});

test("90-queue:上限 200 满时合并同签名(不限时间窗),不丢未投递项", () => {
  const q = emptyNotifyQueue();
  for (let i = 0; i < NOTIFY_QUEUE_MAX; i++) {
    enqueueNotifyEntry(q, buildNotifyEntry(notif({ notificationId: `old-${i}`, number: `YPJ-${i}`, newValue: `body-${i}` }), { ticketState: "To Do", now: T0 }));
  }
  assert.equal(q.items.length, NOTIFY_QUEUE_MAX);
  // 满且超出 5min 窗口:同签名仍合并,长度不变
  const same = buildNotifyEntry(notif({ notificationId: "new-same", number: "YPJ-0", newValue: "body-0", at: T0 + 60 * 60_000 }), { ticketState: "To Do", now: T0 + 60 * 60_000 });
  const rMerge = enqueueNotifyEntry(q, same, { now: T0 + 60 * 60_000 });
  assert.equal(rMerge.action, "merged");
  assert.equal(q.items.length, NOTIFY_QUEUE_MAX);
  assert.equal(q.items[0].count, 2);
  // 满且无可合并同签名项:不抛弃未投递项(允许 transient 超出并标 overflow)
  const diff = buildNotifyEntry(notif({ notificationId: "new-diff", number: "YPJ-NEW", newValue: "unseen" }), { ticketState: "To Do", now: T0 });
  const rNew = enqueueNotifyEntry(q, diff, { now: T0 });
  assert.equal(rNew.action, "enqueued");
  assert.equal(rNew.overflow, true);
  assert.ok(q.items.some((e) => e.id === "new-diff"), "新通知不丢");
});

test("90-merge:同签名 5min 内合并计数;不同评论正文(不同 newValue)不合并", () => {
  const base = { number: "YPJ-660", kind: "commented", actor: "老大", oldValue: null, newValue: "同意", ticketState: "In Progress" };
  const e1 = buildNotifyEntry({ ...notif(), ...base, notificationId: "a", createdAt: new Date(T0).toISOString() }, { ticketState: "In Progress", now: T0 });
  const q = emptyNotifyQueue();
  assert.equal(enqueueNotifyEntry(q, e1, { now: T0 }).action, "enqueued");
  const e2 = buildNotifyEntry({ ...notif({ notificationId: "b", at: T0 + 2 * 60_000 }), ...base }, { ticketState: "In Progress", now: T0 });
  assert.equal(enqueueNotifyEntry(q, e2, { now: T0 }).action, "merged");
  assert.equal(q.items.length, 1);
  assert.equal(q.items[0].count, 2);
  // 超出 5min 不合并
  const e3 = buildNotifyEntry({ ...notif({ notificationId: "c", at: T0 + 8 * 60_000 }), ...base }, { ticketState: "In Progress", now: T0 });
  assert.equal(enqueueNotifyEntry(q, e3, { now: T0 }).action, "enqueued");
  assert.equal(q.items.length, 2);
  // 同票同状态但正文不同:不合并
  const e4 = buildNotifyEntry({ ...notif({ notificationId: "d", at: T0 + 1 * 60_000, newValue: "另一条评论" }), ...base, newValue: "另一条评论" }, { ticketState: "In Progress", now: T0 });
  assert.equal(enqueueNotifyEntry(q, e4, { now: T0 }).action, "enqueued");
  assert.ok(q.items.some((e) => e.newValue === "另一条评论" && e.count === 1));
});

test("90-state:状态时间线回推 createdAt 当时票态;回推不到退回当前票态并标(当前状态)", () => {
  const activity = [
    { kind: "status_changed", oldValue: "In Progress", newValue: "Done(done)", createdAt: new Date(T0 + 5000).toISOString() },
    { kind: "status_changed", oldValue: "To Do", newValue: "In Progress", createdAt: new Date(T0 - 5000).toISOString() },
    { kind: "status_changed", oldValue: "Backlog", newValue: "To Do", createdAt: new Date(T0 - 9000).toISOString() },
  ];
  assert.equal(cleanStatusName("Done(done)"), "Done");
  assert.deepEqual(ticketStateAt(activity, T0, "Done"), { state: "In Progress", current: false });
  assert.deepEqual(ticketStateAt(activity, T0 - 7000, "Done"), { state: "To Do", current: false });
  assert.deepEqual(ticketStateAt(activity, T0 - 10_000, "Done"), { state: "Backlog", current: false });
  assert.deepEqual(ticketStateAt(activity, T0 + 6000, "Done"), { state: "Done", current: false });
  assert.deepEqual(ticketStateAt([], T0, "Manual Test"), { state: "Manual Test", current: true });
  // 状态变更通知:取变更前态(示例 [To Do] status_changed To Do→In Progress)
  assert.deepEqual(
    ticketStateForNotification(activity, { kind: "status_changed", oldValue: "To Do", newValue: "In Progress", createdAt: new Date(T0 - 5000).toISOString() }, "Done"),
    { state: "To Do", current: false },
  );
  const e = buildNotifyEntry(notif(), { ticketState: "Manual Test", stateCurrent: true });
  assert.match(formatNotifySummary([e]), /\[Manual Test \(当前状态\)\]/);
});

test("90-signal:评论正文「通过」「spec 通过」「spec 打回:…」标信号类·已识别,普通评论不标", () => {
  const mk = (id, body) => buildNotifyEntry(notif({ notificationId: id, newValue: body }), { ticketState: "Manual Test", now: T0 });
  const mt = mk("s1", "通过");
  const sp = mk("s2", "spec 通过");
  const rj = mk("s3", "spec 打回:缺验收清单");
  const plain = mk("s4", "辛苦看一下");
  assert.equal(mt.signal, "mt-passed");
  assert.equal(sp.signal, "spec-approved");
  assert.equal(rj.signal, "spec-rejected");
  assert.equal(plain.signal, null);
  const summary = formatNotifySummary([mt, sp, rj, plain]);
  assert.match(summary, /信号类·已识别 mt-passed/);
  assert.match(summary, /信号类·已识别 spec-approved/);
  assert.match(summary, /信号类·已识别 spec-rejected/);
  const plainLine = summary.split("\n").find((l) => l.includes("辛苦看一下"));
  assert.ok(!plainLine.includes("信号类"), "普通评论不标信号类");
});

test("90-summary:按票聚合、状态前置、包含全部待处理项", () => {
  const a = buildNotifyEntry(notif({ notificationId: "1", number: "YPJ-660", at: T0 + 0 }), { ticketState: "In Progress", now: T0 });
  const b = buildNotifyEntry(notif({ notificationId: "2", number: "YPJ-659", kind: "commented", actor: "me", newValue: "通过", at: T0 + 8 * 60_000 }), { ticketState: "Manual Test", now: T0 });
  const c = buildNotifyEntry(notif({ notificationId: "3", number: "YPJ-662", kind: "status_changed", oldValue: "To Do", newValue: "In Progress", at: T0 + 6 * 60_000, actor: null }), { ticketState: "To Do", now: T0 });
  const d = buildNotifyEntry(notif({ notificationId: "4", number: "YPJ-660", kind: "status_changed", oldValue: "To Do", newValue: "In Progress", at: T0 + 2 * 60_000, actor: null }), { ticketState: "To Do", now: T0 });
  const summary = formatNotifySummary([a, b, c, d]);
  const lines = summary.split("\n");
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^- YPJ-660 \[In Progress\] commented\(老大\):"spec v1 已通过…" 06:12/);
  assert.match(lines.find((l) => l.includes("YPJ-662")), /\[To Do\] status_changed To Do→In Progress/);
  // 同票聚合在一起(相邻行)
  assert.ok(lines[1].includes("YPJ-660"));
  // K 上限
  const capped = formatNotifySummary([a, b, c, d], { max: 2 });
  assert.match(capped, /还有 2 条未展开/);
});

test("90-wake:计划批唤醒(1 轮 1 条),无活 wake/有余量;prompt 含整批摘要且不一条一唤", async () => {
  const q = emptyNotifyQueue();
  const e = buildNotifyEntry(notif({ notificationId: "1" }), { ticketState: "In Progress", now: T0 });
  enqueueNotifyEntry(q, e, { now: T0 });
  assert.equal(planNotifyWakeFinding({ queue: q, sessions: {}, maxSessions: 2 })?.key, "notify-wake:batch:1");
  assert.equal(planNotifyWakeFinding({ queue: q, sessions: { "wake-x": { pid: process.pid, stage: "notify-wake" } }, maxSessions: 2 }), null, "有活 wake 会话不再起");
  assert.equal(planNotifyWakeFinding({ queue: q, sessions: { "dev-a": { pid: process.pid, stage: "impl" }, "dev-b": { pid: process.pid, stage: "impl" } }, maxSessions: 2 }), null, "maxSessions 无余量");
  const f = planNotifyWakeFinding({ queue: q, sessions: {}, maxSessions: 2 });
  const state = emptyState();
  state.notifyQueue = q;
  const spawns = [];
  const ctx = {
    state, log: () => {}, dryRun: false, now: T0,
    ledgerFile: path.join(mkdtempSync(path.join(tmpdir(), "flow-notify-")), "ledger.jsonl"),
    saveState: () => {},
    adapters: { agent: { spawnSession: async (o) => { spawns.push(o); return { pid: process.pid }; } } },
    cfg: { vcs: { repoRoot: "D:/r" }, agent: {} },
    finding: f,
  };
  const r1 = await notifyWake(ctx);
  assert.equal(r1.status, "done");
  assert.equal(spawns.length, 1, "整批只起 1 个会话");
  assert.equal(spawns[0].sessionId, "wake-batch-1");
  assert.match(spawns[0].prompt, /YPJ-660 \[In Progress\] commented\(老大\)/);
  assert.equal(q.inflight.sessionId, "wake-batch-1");
  assert.equal(q.items.length, 0);
  assert.equal(q.seq, 1);
  // 同键复跑 cached
  const r2 = await notifyWake(ctx);
  assert.ok(r2.cached);
  assert.equal(spawns.length, 1);
});

test("90-requeue:唤醒会话异常死亡 → 整批回队可重投;正常收尾 → 出队;不产 respawn", () => {
  const q = emptyNotifyQueue();
  const e = buildNotifyEntry(notif({ notificationId: "1" }), { ticketState: "In Progress", now: T0 });
  enqueueNotifyEntry(q, e, { now: T0 });
  q.items = [];
  q.inflight = { sessionId: "wake-batch-1", entries: [e], seq: 1 };
  q.seq = 1;
  // 异常死亡:回队
  const r1 = reconcileWakeExit(q, { sessionId: "wake-batch-1", completed: false });
  assert.equal(r1.action, "requeued");
  assert.equal(q.items.length, 1);
  assert.equal(q.inflight, null);
  // 重投时换新键
  assert.equal(planNotifyWakeFinding({ queue: q, sessions: {}, maxSessions: 2 })?.key, "notify-wake:batch:2");
  // 正常收尾:出队
  q.items = [];
  q.inflight = { sessionId: "wake-batch-2", entries: [e], seq: 2 };
  q.seq = 2;
  const r2 = reconcileWakeExit(q, { sessionId: "wake-batch-2", completed: true });
  assert.equal(r2.action, "dequeued");
  assert.equal(q.items.length, 0);
  assert.equal(q.inflight, null);
  // watchSessions 对 notify-wake 死亡不产 respawn,而是回调 wakeEnded
  const st = emptyState();
  st.sessions["wake-batch-1"] = { pid: 999999, ticket: null, stage: "notify-wake", action: "notify-wake", startedAt: new Date(T0).toISOString() };
  const ended = [];
  const findings = watchSessions({
    state: st, now: T0, check: () => ({ alive: false }), stallMinutes: 0,
    wakeEnded: (sid, _s, info) => ended.push({ sid, info }),
    completed: () => false,
  });
  assert.equal(findings.length, 0, "不产 respawn:<sid>");
  assert.equal(ended.length, 1);
  assert.equal(ended[0].info.completed, false);
  assert.equal(st.sessions["wake-batch-1"], undefined);
});

test("90-state:state.notifyQueue 持久化默认值与旧 state 兼容", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-nq-"));
  const file = path.join(dir, "state.json");
  saveState(file, { version: 1, actions: {}, sessions: {} });
  const st = loadState(file);
  assert.deepEqual(normalizeNotifyQueue(st.notifyQueue), { items: [], inflight: null, seq: 0, seen: {} });
  assert.deepEqual(normalizeNotifyQueue(undefined), { items: [], inflight: null, seq: 0, seen: {} });
});

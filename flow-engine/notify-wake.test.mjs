// MIANYANG-77/90:未读通知不再逐条产 notify-wake finding(改由 notify-queue 批唤醒);旧键只保留兼容导出。
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { notifyWake } from "./actions/notify-wake.mjs";
import { judge } from "./judge.mjs";
import { emptyState } from "./state.mjs";
const notif = (p = {}) => ({ notificationId: "uuid-1", read: false, number: "YPJ-9", kind: "commented", newValue: "x", ...p });

test("90-judge:未读通知不再逐条产 notify-wake finding", () => {
  const snap = { now: "2026-12-27T10:00:00Z", tickets: [], notifications: [notif()] };
  assert.equal(judge(snap).filter((x) => x.action === "notify-wake").length, 0);
});

test("88-exec:已有活着的唤醒会话 → 不 spawn 第二个(单飞);唤醒语里不许写「取票开工」", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-notify88-"));
  const state = emptyState();
  state.notifyQueue.items = [{ id: "n1", ids: ["n1"], number: "YPJ-9", kind: "commented", newValue: "x", at: Date.now(), lastAt: Date.now(), count: 1 }];
  state.sessions = { "wake-live": { pid: process.pid, stage: "notify-wake", ticket: null, action: "notify-wake" } };
  const spawns = [];
  const ctx = () => ({
    state, log: () => {}, dryRun: false, now: Date.now(),
    ledgerFile: path.join(dir, "ledger.jsonl"), saveState: () => {},
    adapters: { agent: { spawnSession: async (o) => { spawns.push(o); return { pid: 123 }; } } },
    cfg: { vcs: { repoRoot: "D:/r" }, agent: {} },
    finding: { key: "notify-wake:uuid-2", action: "notify-wake", detail: "未读通知:YPJ-9 comment" },
  });
  const r = await notifyWake(ctx());
  assert.equal(r.status, "skipped", "活着就 skip(不记 done,下轮再看)");
  assert.equal(spawns.length, 0);

  state.sessions = {}; // 没有活会话 → 正常起
  const r2 = await notifyWake(ctx());
  assert.equal(r2.status, "done");
  assert.equal(spawns.length, 1);
  assert.doesNotMatch(spawns[0].prompt, /或取票开工/, "唤醒会话不许被授权开工");
  assert.match(spawns[0].prompt, /不要自己实现票/, "要写明实现归 dev 会话");
});

// MIANYANG-95:台账 startedAt = 真实 spawn 时刻(不是 cycle 开始时间),否则超 5s 容差 → 活会话被判死 → 回队自激
test("95:notify-wake 记台账用真实 spawn 时刻,不套用 ctx.now(cycle 开始)", async () => {
  const { notifyWake } = await import("./actions/notify-wake.mjs");
  const { emptyState } = await import("./state.mjs");
  const state = emptyState();
  state.notifyQueue.items = [{ id: "n1", ids: ["n1"], number: "YPJ-9", kind: "commented", newValue: "x", at: Date.now(), lastAt: Date.now(), count: 1 }];
  const cycleNow = Date.now() - 60_000; // 模拟「扫描发生在本轮开始前一分钟」
  const ctx = {
    state, log: () => {}, dryRun: false, now: cycleNow, ledgerFile: path.join(tmpdir(), "l95.jsonl"), saveState: () => {},
    adapters: { agent: { spawnSession: async () => ({ pid: process.pid }) } },
    cfg: { vcs: { repoRoot: "D:/r" }, agent: {} },
    finding: { key: "notify-wake:batch:9", action: "notify-wake", detail: "x" },
  };
  const before = Date.now();
  await notifyWake(ctx);
  const rec = Object.values(state.sessions ?? {})[0];
  assert.ok(rec, "会话要进台账");
  const startedMs = Date.parse(rec.startedAt);
  assert.ok(Math.abs(startedMs - before) < 5_000, `startedAt 必须是真实 spawn 时刻({{5e3}})内,实际差 ${Math.abs(startedMs - before)}ms`);
  assert.ok(Math.abs(startedMs - cycleNow) > 30_000, "不许回落到 ctx.now");
});

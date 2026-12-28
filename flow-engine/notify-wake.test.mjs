// MIANYANG-77:未读通知唤醒并入 judge —— finding 产出/幂等键/执行器去重(原 wake-watcher 删除后的接盘测试)。
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { notifyWake } from "./actions/notify-wake.mjs";
import { judge } from "./judge.mjs";
import { emptyState } from "./state.mjs";

const notif = (p) => ({ notificationId: "uuid-1", read: false, number: "YPJ-9", kind: "comment", ...p });

test("77-judge:未读通知 → 一个 notify-wake finding(键=notificationId);read/缺 id 不产;同通知重判同键不翻倍", () => {
  const snap = { now: "2026-12-27T10:00:00Z", tickets: [], notifications: [notif()] };
  const f = judge(snap).filter((x) => x.substate === "notify-wake");
  assert.equal(f.length, 1);
  assert.equal(f[0].key, "notify-wake:uuid-1");
  assert.equal(f[0].action, "notify-wake");
  assert.match(f[0].detail, /YPJ-9 comment/);
  assert.ok(f[0].revert, "必须有 revert(否则降 never)");
  // read / 缺 notificationId 不产
  assert.equal(judge({ ...snap, notifications: [notif({ read: true })] }).filter((x) => x.action === "notify-wake").length, 0);
  assert.equal(judge({ ...snap, notifications: [{ read: false, number: "YPJ-9" }] }).filter((x) => x.action === "notify-wake").length, 0);
  // 同通知再判一轮:同键(执行层靠 state.actions 拦重复,这里验键稳定)
  assert.equal(judge(snap).filter((x) => x.action === "notify-wake")[0].key, "notify-wake:uuid-1");
});

test("77-exec:执行一次后同键复跑 cached,不重复 spawn", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-notify-"));
  const state = emptyState();
  const spawns = [];
  const mkCtx = () => ({
    state, log: () => {}, dryRun: false, now: Date.now(),
    ledgerFile: path.join(dir, "ledger.jsonl"), saveState: () => {},
    adapters: { agent: { spawnSession: async (o) => { spawns.push(o); return { pid: 123 }; } } },
    cfg: { vcs: { repoRoot: "D:/r" }, agent: {} },
    finding: { key: "notify-wake:uuid-1", action: "notify-wake", detail: "未读通知:YPJ-9 comment" },
  });
  const r1 = await notifyWake(mkCtx());
  assert.equal(r1.status, "done");
  assert.equal(spawns.length, 1);
  assert.equal(spawns[0].sessionId, "wake-uuid-1");   // 每条通知一条会话,不共用 "wake"
  assert.match(spawns[0].prompt, /YPJ-9/);
  const r2 = await notifyWake(mkCtx());
  assert.equal(r2.status, "done");
  assert.ok(r2.cached, "同键第二轮必须 cached 不重跑");
  assert.equal(spawns.length, 1, "不重复 spawn");
});

test("88-exec:已有活着的唤醒会话 → 不 spawn 第二个(单飞);唤醒语里不许写「取票开工」", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-notify88-"));
  const state = emptyState();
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

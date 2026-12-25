// MIANYANG-23:state 幂等键/崩溃一致性/存储/台账。
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  AIRBORNE_TIMEOUT_MS, abortAction, alertKey, appendLedger, beginAction, bumpCounter, ciFlakeKey, ciRedKey,
  closeChainKey, conflictKey, createPrKey, dayBucket, dupKey, emptyState, envKey, fallbackDoneKey,
  finishAction, hourBucket, isDone, loadState, markAirborneAsk, mtPrepKey, proposalKey, qaRunKey,
  reworkKey, saveState, scanAirborne, setSignal, setThread, specKey, trackActivity,
} from "./state.mjs";

test("T1:幂等键公式(§15.2)", () => {
  assert.equal(closeChainKey(618, 2), "close:618:2");
  assert.equal(createPrKey("YPJ-214", "12290c2"), "pr:YPJ-214:12290c2");
  assert.equal(qaRunKey("YPJ-214", "12290c2"), "qa:YPJ-214:12290c2");
  assert.equal(ciRedKey(618, "abc"), "ci-red:618:abc");
  assert.equal(ciFlakeKey(618, "run1"), "ci-flake:618:run1");
  assert.equal(conflictKey(618, "abc"), "conflict:618:abc");
  assert.equal(reworkKey("YPJ-214", "run1"), "rework:YPJ-214:run1");
  assert.equal(specKey("YPJ-214", 2), "spec:YPJ-214:v2");
  assert.equal(mtPrepKey("YPJ-214"), "mt-prep:YPJ-214");
  assert.equal(fallbackDoneKey("YPJ-214", "abc"), "fallback-done:YPJ-214:abc");
  assert.equal(alertKey("ci-hang", 618, "2026-12-25T10"), "ci-hang:618:2026-12-25T10");
  assert.equal(proposalKey("YPJ-1"), "proposal:YPJ-1");
  assert.equal(dupKey("YPJ-1"), "dup:YPJ-1");
  assert.equal(envKey("YPJ-1", "r1"), "env:YPJ-1:r1");
  assert.equal(hourBucket(Date.parse("2026-12-25T10:20:00Z")), "2026-12-25T10");
  assert.equal(dayBucket(Date.parse("2026-12-25T10:20:00Z")), "2026-12-25");
});

test("T2:状态读写原子落盘 + 缺文件返回空状态", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-state-"));
  const file = path.join(dir, "state.json");
  assert.deepEqual(loadState(file), emptyState());
  const s = emptyState();
  s.threads["YPJ-1"] = "123.45";
  saveState(file, s);
  assert.equal(loadState(file).threads["YPJ-1"], "123.45");
});

test("T3:begin→finish 崩溃一致性 + 幂等拒绝重复", () => {
  const s = emptyState();
  const key = closeChainKey(618, 2);
  assert.equal(isDone(s, key), false);
  assert.equal(beginAction(s, key, "delete branch", 1000).ok, true);
  assert.equal(isDone(s, key), false);
  assert.equal(beginAction(s, key, "again", 1001).reason, "airborne");
  assert.equal(finishAction(s, key, { result: "deleted", revert: "git push ...", ticket: "YPJ-214", action: "close-chain", tier: "auto", ms: 180 }, 2000).ok, true);
  assert.equal(isDone(s, key), true);
  assert.deepEqual(s.actions[key].state, "done");
  assert.equal(s.actions[key].revert, "git push ...");
  assert.equal(s.airborne[key], undefined);
  assert.equal(beginAction(s, key, "third", 3000).reason, "already-done");
});

test("T3b:abortAction 删除 airborne 不算失败也不算 done,可重试", () => {
  const s = emptyState();
  beginAction(s, "close:1:1", "pull main", 0);
  assert.equal(abortAction(s, "close:1:1").ok, true);
  assert.equal(s.airborne["close:1:1"], undefined);
  assert.equal(s.actions["close:1:1"], undefined);
  assert.equal(beginAction(s, "close:1:1", "pull main", 1).ok, true);
});

test("T4:airborne 超 10min → stale 转 ask,不自动重放", () => {
  const s = emptyState();
  beginAction(s, "pr:YPJ-1:abc", "create pr", 0);
  beginAction(s, "pr:YPJ-2:def", "create pr", 5 * 60_000);
  const at = 10 * 60_000 + 1;
  const scan = scanAirborne(s, at, AIRBORNE_TIMEOUT_MS);
  assert.deepEqual(scan.stale.map((x) => x.key), ["pr:YPJ-1:abc"]);
  assert.deepEqual(scan.active.map((x) => x.key), ["pr:YPJ-2:def"]);
  const stale = markAirborneAsk(s, at);
  assert.equal(stale.length, 1);
  assert.equal(s.airborne["pr:YPJ-1:abc"].needsAsk, true);
  assert.equal(s.airborne["pr:YPJ-2:def"].needsAsk, undefined);
});

test("T5:threads/signals/counters/台账", () => {
  const s = emptyState();
  setThread(s, "YPJ-1", "1735.1");
  setSignal(s, "YPJ-1", { specRound: 2 });
  setSignal(s, "YPJ-1", { lastCommentId: "c1" });
  assert.equal(s.threads["YPJ-1"], "1735.1");
  assert.deepEqual(s.signals["YPJ-1"], { specRound: 2, lastCommentId: "c1" });
  assert.equal(bumpCounter(s, "wakes", "2026-12-25T10"), 1);
  assert.equal(bumpCounter(s, "wakes", "2026-12-25T10"), 2);

  const dir = mkdtempSync(path.join(tmpdir(), "flow-ledger-"));
  const file = path.join(dir, "actions.jsonl");
  appendLedger(file, { ticket: "YPJ-1", action: "close-chain", key: "close:1:2", result: "ok" });
  appendLedger(file, { ticket: "YPJ-2", action: "create-pr", key: "pr:YPJ-2:abc", result: "ok" });
  const lines = readFileSync(file, "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines[1]).key, "pr:YPJ-2:abc");
});

test("T9 MIANYANG-37:失败落 failed(清 airborne)、重试成功收敛、reset 清两条", async () => {
  const { recordFailure, clearFailure } = await import("./state.mjs");
  const s = emptyState();
  assert.deepEqual(s.failed, {});
  const key = "dispatch:YPJ-657";
  assert.equal(beginAction(s, key, "dispatch YPJ-657").ok, true);
  assert.ok(s.airborne[key]);
  recordFailure(s, key, { error: "spawn EINVAL", ticket: "YPJ-657", action: "dispatch", intent: "dispatch YPJ-657" });
  assert.equal(s.airborne[key], undefined);
  assert.equal(s.failed[key].error, "spawn EINVAL");
  assert.equal(s.failed[key].attempts, 1);
  assert.equal(s.failed[key].intent, "dispatch YPJ-657");
  // 再失败一次 → attempts 累加,不会因 failed 挡住重试
  assert.equal(beginAction(s, key, "retry").ok, true);
  recordFailure(s, key, { error: "again" });
  assert.equal(s.failed[key].attempts, 2);
  // 重试成功 → failed 收敛
  assert.equal(beginAction(s, key, "retry2").ok, true);
  finishAction(s, key, { result: "ok", ticket: "YPJ-657", action: "dispatch" });
  assert.equal(s.failed[key], undefined);
  assert.equal(isDone(s, key), true);
  // reset 清 airborne + failed
  beginAction(s, "wake-dev:YPJ-661:spec-draft:v1", "wake");
  recordFailure(s, "x:1", { error: "boom" });
  const r = clearFailure(s, "wake-dev:YPJ-661:spec-draft:v1");
  assert.equal(r.ok, true);
  assert.equal(r.hadAirborne, true);
  assert.equal(clearFailure(s, "nope:1").ok, false);
});

test("T6 MIANYANG-53:trackActivity —— 状态迁移/PR sha/成功动作算活动,告警与降级 streak 分别计", () => {
  const t0 = Date.parse("2026-12-26T08:00:00Z");
  const iso = (ms) => new Date(ms).toISOString();
  const snap = (o = {}) => ({
    tickets: [{ number: "YPJ-1", status: "In Progress", pr: null }],
    warnings: [],
    ...o,
  });
  const s = emptyState();

  // 首轮:记录基线,不算空转
  const r1 = trackActivity(s, snap(), t0);
  assert.equal(r1.lastActivityMs, t0);
  assert.equal(r1.idleMs, 0);
  assert.deepEqual(s.seenStatus["YPJ-1"], { status: "In Progress", at: iso(t0) });

  // 同状态第二轮 → idleMs 增长
  const r2 = trackActivity(s, snap(), t0 + 3 * 3600_000);
  assert.equal(r2.idleMs, 3 * 3600_000);

  // 状态迁移重置活动时间
  const r3 = trackActivity(s, snap({ tickets: [{ number: "YPJ-1", status: "QA", pr: null }] }), t0 + 4 * 3600_000);
  assert.equal(r3.lastActivityMs, t0 + 4 * 3600_000);
  assert.equal(r3.idleMs, 0);

  // 成功动作算活动;告警自身(alert: 前缀)不算
  const s2 = emptyState();
  s2.seenStatus = { "YPJ-1": { status: "In Progress", at: iso(t0) } };
  s2.actions = {
    "alert:idle:2026-12-26T12": { at: iso(t0 + 5 * 3600_000) },
    "create-pr:YPJ-1:abc": { at: iso(t0 + 2 * 3600_000) },
  };
  const r4 = trackActivity(s2, snap(), t0 + 5 * 3600_000);
  assert.equal(r4.lastActivityMs, t0 + 2 * 3600_000, "alert 键不给自己续命");

  // warnings streak:连续 2 轮非空 → 2;空一轮清零
  const s3 = emptyState();
  const w = snap({ warnings: ["vcs.listPrs: HTTP 500"] });
  assert.equal(trackActivity(s3, w, t0).warnStreak, 1);
  const r5 = trackActivity(s3, w, t0 + 60_000);
  assert.equal(r5.warnStreak, 2);
  assert.equal(r5.warnSince, iso(t0));
  assert.equal(trackActivity(s3, snap(), t0 + 120_000).warnStreak, 0);

  // 0 票 streak
  const s4 = emptyState();
  assert.equal(trackActivity(s4, snap({ tickets: [] }), t0).zeroStreak, 1);
  assert.equal(trackActivity(s4, snap({ tickets: [] }), t0 + 60_000).zeroStreak, 2);
  assert.equal(trackActivity(s4, snap(), t0 + 120_000).zeroStreak, 0);

  // 失败 → alertedFailed 记账;清掉后 recovered 只报一次
  const s5 = emptyState();
  s5.failed = { "create-pr:YPJ-1:abc": { error: "boom", attempts: 2 } };
  const f1 = trackActivity(s5, snap(), t0);
  assert.deepEqual(f1.failedKeys, ["create-pr:YPJ-1:abc"]);
  assert.deepEqual(f1.recoveredKeys, []);
  assert.ok(s5.alertedFailed["create-pr:YPJ-1:abc"]);
  delete s5.failed["create-pr:YPJ-1:abc"];
  const f2 = trackActivity(s5, snap(), t0 + 60_000);
  assert.deepEqual(f2.failedKeys, []);
  assert.deepEqual(f2.recoveredKeys, ["create-pr:YPJ-1:abc"]);
  assert.deepEqual(trackActivity(s5, snap(), t0 + 120_000).recoveredKeys, [], "恢复只报一次");

  // 空状态 + 0 票:活动基线取 now,不立刻误报
  assert.equal(trackActivity(emptyState(), snap({ tickets: [] }), t0).idleMs, 0);
});

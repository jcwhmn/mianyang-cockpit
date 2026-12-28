// MIANYANG-66:restart-qa / qa-run —— lock 判活、清 stale、spawn 注入、幂等、失败落 state.failed。
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { restartQa } from "./actions/restart-qa.mjs";
import { qaRun } from "./actions/qa-run.mjs";
import { createRunner } from "./adapters/runner-qa.mjs";
import { emptyState, isDone } from "./state.mjs";

const NOW = Date.parse("2026-12-25T10:00:00Z");

function setup({ lockPid = null, spawnImpl = null } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-restartqa-"));
  const runsDir = path.join(dir, "qa-runs");
  mkdirSync(runsDir, { recursive: true });
  const cfg = {
    project: "YPJ",
    automation: {
      runsDir,
      qaScript: path.join(dir, "qa-runner", "main.mjs"),
      qaCwd: path.join(dir, "qa-cwd"),
      supervise: { logFile: path.join(dir, "qa-runner.log") },
      ledgerFile: path.join(dir, "actions.jsonl"),
    },
    policy: { auto: ["restart-qa", "qa-run"], ask: [], never: [] },
  };
  if (lockPid !== null) {
    writeFileSync(path.join(runsDir, "worker.lock"), JSON.stringify({ pid: lockPid }));
  }
  const spawns = [];
  const alerts = [];
  const logs = [];
  const state = emptyState();
  const ctx = {
    cfg,
    state,
    now: NOW,
    dryRun: false,
    log: (s) => logs.push(s),
    saveState: () => {},
    ledgerFile: cfg.automation.ledgerFile,
    snapshot: { qa: { lockAlive: lockPid !== null, lockPid } },
    adapters: { notifier: { send: async (m) => alerts.push(m) } },
    deps: { spawn: spawnImpl ?? ((cmd, args, opts) => { spawns.push({ cmd, args, opts }); return { pid: 4242, unref() {} }; }) },
    finding: { action: "restart-qa", key: "qa-restart:2026-12-25T10", substate: "qa-stalled" },
  };
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  return { ctx, cfg, state, spawns, alerts, logs, cleanup };
}

test("RQ1:lock 死(无锁文件)→ spawn 注入被调用一次,windowsHide/detached/日志重定向,成功后 alert QA 已自愈", async () => {
  const t = setup({});
  try {
    const res = await restartQa(t.ctx);
    assert.equal(res.status, "done");
    assert.equal(t.spawns.length, 1);
    assert.equal(t.spawns[0].args[0], t.cfg.automation.qaScript);
    assert.equal(t.spawns[0].opts.windowsHide, true, "windowsHide 是硬约束");
    assert.equal(t.spawns[0].opts.detached, true);
    assert.equal(t.spawns[0].opts.cwd, t.cfg.automation.qaCwd);
    assert.ok(t.alerts.some((m) => /QA 自愈/.test(m.text)), "成功后应有「QA 已自愈」告警");
    assert.ok(isDone(t.state, "qa-restart:2026-12-25T10"), "幂等键落 done");
  } finally { t.cleanup(); }
});

test("RQ2:lock 活(pid=当前进程)→ 不 spawn,skipped lock-alive", async () => {
  const t = setup({ lockPid: process.pid });
  try {
    // MIANYANG-92:判活读的就是 worker.lock 本身,不是 ctx.snapshot 注入值
    const snap = await createRunner(t.cfg).snapshot(NOW);
    assert.equal(snap.lockPid, process.pid);
    assert.equal(snap.lockAlive, true);
    const res = await restartQa(t.ctx);
    assert.equal(res.status, "skipped");
    assert.equal(res.reason, "lock-alive");
    assert.equal(t.spawns.length, 0);
    assert.equal(t.alerts.length, 0);
  } finally { t.cleanup(); }
});

test("RQ3:spawn 失败 → 落 state.failed,不写 done", async () => {
  const t = setup({ spawnImpl: () => { throw new Error("spawn EINVAL"); } });
  try {
    await assert.rejects(() => restartQa(t.ctx), /EINVAL/);
    assert.equal(t.spawns.length, 0);
    assert.ok(!isDone(t.state, "qa-restart:2026-12-25T10"));
    assert.ok(t.state.failed["qa-restart:2026-12-25T10"], "失败应落 state.failed");
    assert.equal(t.alerts.length, 0, "失败不发自愈告警");
  } finally { t.cleanup(); }
});

test("RQ4:qa-run —— Runner 活 → skipped;Runner 死 → 转交 restart-qa 拉起", async () => {
  const alive = setup({ lockPid: process.pid });
  try {
    const r1 = await qaRun(alive.ctx);
    assert.equal(r1.status, "skipped");
    assert.equal(r1.reason, "runner-alive");
    assert.equal(alive.spawns.length, 0);
  } finally { alive.cleanup(); }

  const dead = setup({});
  try {
    const r2 = await qaRun(dead.ctx);
    assert.equal(r2.status, "done", "Runner 死 → restart-qa 拉起");
    assert.equal(dead.spawns.length, 1, "不重复起第二个实例(一次 spawn)");
  } finally { dead.cleanup(); }
});

test("RQ6:worker.lock 内 pid 已死 → snapshot 判死、restart-qa 清锁并拉起,一条自愈消息", async () => {
  const t = setup({ lockPid: 999_999 });
  try {
    const lockFile = path.join(t.cfg.automation.runsDir, "worker.lock");
    const snap = await createRunner(t.cfg).snapshot(NOW);
    assert.equal(snap.lockPid, 999_999);
    assert.equal(snap.lockAlive, false);
    const res = await restartQa(t.ctx);
    assert.equal(res.status, "done");
    assert.equal(t.spawns.length, 1);
    assert.equal(t.alerts.filter((m) => /QA 自愈/.test(m.text)).length, 1);
    assert.equal(existsSync(lockFile), false, "死锁被清掉,不残留误导下一轮");
  } finally { t.cleanup(); }
});
test("RQ7:只有 lane 锁 qa-runner.lock(pid 活)→ 仍判死(空闲 ≠ 活着),显式断言", async () => {
  const t = setup({});
  try {
    writeFileSync(path.join(t.cfg.automation.runsDir, "qa-runner.lock"), JSON.stringify({ pid: process.pid }));
    const snap = await createRunner(t.cfg).snapshot(NOW);
    assert.equal(snap.lockPid, 0, "lane 锁不是存活信号");
    assert.equal(snap.lockAlive, false);
    const res = await restartQa(t.ctx);
    assert.equal(res.status, "done");
    assert.equal(t.spawns.length, 1);
  } finally { t.cleanup(); }
});
test("RQ5:幂等 —— 同一 finding key 第二次执行走 runStep already-done,不再 spawn", async () => {
  const t = setup({});
  try {
    await restartQa(t.ctx);
    const res2 = await restartQa(t.ctx);
    assert.equal(res2.status, "done");
    assert.equal(res2.cached, true);
    assert.equal(t.spawns.length, 1);
  } finally { t.cleanup(); }
});

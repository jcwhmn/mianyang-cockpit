import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  formatAlert,
  isStale,
  isStalled,
  loadConfig,
  parseYamlSubset,
  pidAlive,
  pruneRestarts,
  readLockPid,
  restartGate,
  trailingIdleCount,
} from "./supervise.mjs";

test("pidAlive:当前进程活;非法/不存在的 pid 为假", () => {
  assert.equal(pidAlive(process.pid), true);
  assert.equal(pidAlive(0), false);
  assert.equal(pidAlive(-1), false);
  assert.equal(pidAlive("abc"), false);
  assert.equal(pidAlive(NaN), false);
  // 取一个刚退出的子进程 pid 不现实;用一个远大于 pid 上限的值:kill 会 ESRCH
  assert.equal(pidAlive(2_147_483_000), false);
});

test("readLockPid:JSON {pid} / 纯数字 / 缺失损坏", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "supervise-test-"));
  try {
    const json = path.join(dir, "a.lock");
    writeFileSync(json, JSON.stringify({ pid: 44816 }));
    assert.equal(readLockPid(json), 44816);

    const plain = path.join(dir, "b.lock");
    writeFileSync(plain, " 1234 \n");
    assert.equal(readLockPid(plain), 1234);

    const bad = path.join(dir, "c.lock");
    writeFileSync(bad, "{半写");
    assert.equal(readLockPid(bad), 0);

    assert.equal(readLockPid(path.join(dir, "missing.lock")), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("restartGate:3 次/小时上限与窗口滑出", () => {
  const now = 10_000_000;
  assert.deepEqual(restartGate([], now), { allow: true, recent: [] });
  const two = [now - 3000, now - 2000];
  assert.equal(restartGate(two, now).allow, true);
  // 窗口内已有 3 次 → 拒绝
  const three = [now - 3000, now - 2000, now - 1000];
  const g = restartGate(three, now);
  assert.equal(g.allow, false);
  assert.equal(g.recent.length, 3);
  // 1 小时前的旧记录被剪掉 → 允许
  const old = [now - 3_600_001, now - 1000];
  const g2 = restartGate(old, now);
  assert.equal(g2.allow, true);
  assert.equal(g2.recent.length, 1);
  // 自定义上限
  assert.equal(restartGate(two, now, { maxRestartsPerHour: 2 }).allow, false);
});

test("pruneRestarts:只保留 (now-window, now] 内时间戳", () => {
  const now = 10_000_000;
  assert.deepEqual(pruneRestarts([0, now - 3_600_001, now - 1000, now, now + 1], now), [now - 1000, now]);
});

test("isStale:阈值边界与缺失心跳", () => {
  const now = 1_000_000_000;
  assert.equal(isStale(now - 29 * 60_000, now, 30 * 60_000), false);
  assert.equal(isStale(now - 30 * 60_000, now, 30 * 60_000), true);
  assert.equal(isStale(now - 31 * 60_000, now, 30 * 60_000), true);
  assert.equal(isStale(0, now, 30 * 60_000), true);
  assert.equal(isStale(undefined, now, 30 * 60_000), true);
});

test("trailingIdleCount:只数末尾连续 idle 行,遇到非 idle 清零", () => {
  assert.equal(trailingIdleCount("", "idle poll"), 0);
  assert.equal(
    trailingIdleCount("[qa] 1 idle poll…\n[qa] 2 idle poll…\n", "idle poll"),
    2,
  );
  assert.equal(
    trailingIdleCount("[qa] idle poll…\n[qa] 2026 pick YPJ-1\n[qa] idle poll…\n\n", "idle poll"),
    1,
  );
  assert.equal(trailingIdleCount("[qa] picked YPJ-214\n", "idle poll"), 0);
});

test("isStalled:心跳超阈值 或 队列非空且多轮 idle", () => {
  const now = 1_000_000_000;
  const base = { now, staleMs: 30 * 60_000, idleRounds: 3 };
  assert.equal(isStalled({ ...base, lastActivityMs: now - 31 * 60_000 }), true);
  assert.equal(
    isStalled({ ...base, lastActivityMs: now - 1000, queueNonEmpty: true, idleCount: 3 }),
    true,
  );
  assert.equal(
    isStalled({ ...base, lastActivityMs: now - 1000, queueNonEmpty: true, idleCount: 2 }),
    false,
  );
  assert.equal(
    isStalled({ ...base, lastActivityMs: now - 1000, queueNonEmpty: false, idleCount: 9 }),
    false,
  );
});

test("formatAlert:第一行带对象名+结论", () => {
  const text = formatAlert("qa-runner", "停滞", ["原因 1", "", "原因 2"]);
  assert.deepEqual(text.split("\n"), ["[supervise] qa-runner 停滞", "原因 1", "原因 2"]);
});

test("parseYamlSubset:读 project.yangzhou.yaml 的关键配置", () => {
  const cfg = loadConfig({ config: path.join(import.meta.dirname, "project.yangzhou.yaml") });
  assert.equal(parseYamlSubset("a:\n  b: 1\n  c: [x, y]\n# 注释\nd: http://x:8080 # 尾注\n").d, "http://x:8080");
  assert.equal(cfg.name, "qa-runner");
  assert.match(cfg.script, /qa-runner[\\/]main\.mjs$/);
  assert.match(cfg.cwd, /yangzhou-qa$/);
  assert.match(cfg.lockFile, /qa-runner\.lock$/);
  assert.match(cfg.heartbeatFile, /qa-runner\.log$/);
  assert.equal(cfg.staleMinutes, 30);
  assert.equal(cfg.maxRestartsPerHour, 3);
  assert.equal(cfg.idleRounds, 3);
  assert.equal(cfg.queueProbe.status, "QA");
  assert.equal(parseYamlSubset("policy:\n  auto: [a, b]\n").policy.auto.length, 2);
});

test("parseYamlSubset:MIANYANG-37 boss 监护读 automation.boss(心跳=cycle.jsonl,无队列探针)", () => {
  const cfg = loadConfig({ name: "boss", config: path.join(import.meta.dirname, "project.yangzhou.yaml") });
  const qa0 = loadConfig({ config: path.join(import.meta.dirname, "project.yangzhou.yaml") });
  assert.equal(cfg.name, "boss");
  assert.match(cfg.script, /flow-engine[\\/]main\.mjs$/);
  assert.match(cfg.cwd, /flow-engine$/);
  assert.match(cfg.lockFile, /boss\.lock$/);
  assert.match(cfg.heartbeatFile, /cycle\.jsonl$/);
  assert.match(cfg.logFile, /supervise-boss\.log$/);
  // MIANYANG-49:子进程输出落独立文件,不许写进 cycle.jsonl(否则驾驶舱按 JSONL 摄取会炸)
  assert.match(cfg.childLogFile, /boss\.out\.log$/);
  assert.equal(qa0.childLogFile, null);
  assert.equal(cfg.queueProbe, null);
  assert.equal(cfg.staleMinutes, 15);
  // qa-runner 口径不变
  const qa = loadConfig({ config: path.join(import.meta.dirname, "project.yangzhou.yaml") });
  assert.match(qa.heartbeatFile, /qa-runner\.log$/);
  assert.equal(qa.queueProbe.status, "QA");
});

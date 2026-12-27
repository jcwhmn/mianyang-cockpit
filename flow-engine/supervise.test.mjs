import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  checkLockOwner,
  formatAlert,
  isStale,
  isStalled,
  lastSuccessRound,
  loadConfig,
  loadSuperviseState,
  parseCycleLines,
  parseYamlSubset,
  pidAlive,
  pruneRestarts,
  queryProcess,
  readLockInfo,
  readLockPid,
  restartGate,
  runLoop,
  saveSuperviseState,
  stateFileFor,
  tick,
  trailingErrors,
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
  assert.match(cfg.stateFile, /supervise-boss\.state\.json$/);
  assert.equal(cfg.maxConsecutiveFailures, 5);
  // MIANYANG-49:子进程输出落独立文件,不许写进 cycle.jsonl(否则驾驶舱按 JSONL 摄取会炸)
  assert.match(cfg.childLogFile, /boss\.out\.log$/);
  assert.equal(qa0.childLogFile, null);
  assert.equal(cfg.queueProbe, null);
  assert.equal(cfg.staleMinutes, 15);
  // qa-runner 口径不变
  const qa = loadConfig({ config: path.join(import.meta.dirname, "project.yangzhou.yaml") });
  assert.match(qa.heartbeatFile, /qa-runner\.log$/);
  assert.match(qa.stateFile, /supervise-qa-runner\.state\.json$/);
  assert.equal(qa.queueProbe.status, "QA");
});

test("readLockInfo:JSON 带 startedAt/script、旧 {pid}、纯数字、损坏", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "supervise-lockinfo-"));
  try {
    const full = path.join(dir, "full.lock");
    const iso = "2026-12-25T22:40:24.000Z";
    writeFileSync(full, JSON.stringify({ pid: 42, at: iso, startedAt: iso, script: "D:/app/main.mjs" }));
    const info = readLockInfo(full);
    assert.equal(info.pid, 42);
    assert.equal(info.startedAtMs, Date.parse(iso));
    assert.equal(info.script, "D:/app/main.mjs");

    const legacy = path.join(dir, "legacy.lock");
    writeFileSync(legacy, JSON.stringify({ pid: 7, at: iso }));
    assert.deepEqual(readLockInfo(legacy), { pid: 7, startedAtMs: 0, script: "" });

    const plain = path.join(dir, "plain.lock");
    writeFileSync(plain, "88");
    assert.equal(readLockInfo(plain).pid, 88);
    assert.equal(readLockInfo(path.join(dir, "missing.lock")).pid, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("checkLockOwner:pid 存在 ∧ 启动时间 ∧ 命令行匹配", () => {
  const now = 1_000_000_000;
  const startedAtMs = now - 5000;
  const lock = { pid: 1234, startedAtMs, script: "D:/app/main.mjs" };
  const alive = () => true;
  const info = (o = {}) => ({ pid: 1234, createdAtMs: startedAtMs + 120, commandLine: "node.exe D:/app/main.mjs", ...o });

  assert.equal(checkLockOwner(lock, { query: () => info(), alive }).alive, true);
  // pid 复用:进程启动时间晚了一小时 → 不是锁主人
  const reused = checkLockOwner(lock, { query: () => info({ createdAtMs: startedAtMs + 3_600_000 }), alive });
  assert.equal(reused.alive, false);
  assert.equal(reused.reason, "mismatch");
  assert.equal(reused.detail, "startedAt");
  // pid 复用:命令行不是目标脚本
  const otherProc = checkLockOwner(lock, { query: () => info({ commandLine: "node.exe C:/other/foo.mjs" }), alive });
  assert.equal(otherProc.alive, false);
  assert.equal(otherProc.detail, "script");
  // pid 不存在 / 非活
  assert.equal(checkLockOwner(lock, { query: () => null, alive }).reason, "dead");
  assert.equal(checkLockOwner(lock, { query: () => info(), alive: () => false }).reason, "dead");
  assert.equal(checkLockOwner({ pid: 0 }, { query: () => info(), alive }).reason, "no-lock");
  // 举探故障:保守认活,不误杀
  assert.equal(checkLockOwner(lock, { query: () => { throw new Error("ps"); }, alive }).reason, "probe-error");
  // 旧锁只有 pid:用 expectedScript 匹配命令行
  const legacy = { pid: 1234, startedAtMs: 0, script: "" };
  assert.equal(checkLockOwner(legacy, { expectedScript: "D:/code/mianyang/flow-engine/qa-runner/main.mjs", query: () => info({ commandLine: "node.exe D:/code/mianyang/flow-engine/qa-runner/main.mjs" }), alive }).alive, true);
  assert.equal(checkLockOwner(legacy, { expectedScript: "D:/code/mianyang/flow-engine/qa-runner/main.mjs", query: () => info({ commandLine: "node.exe C:/other/foo.mjs" }), alive }).alive, false);
});

test("checkLockOwner:真实 Windows 进程 —— pid 复用场景不得误判存活", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "supervise-reuse-"));
  try {
    const lock = path.join(dir, "reuse.lock");
    // 拿当前活进程的 pid 充当「复用了死 pid 的别的进程」,锁里写 1 小时前的启动时间+别的脚本
    writeFileSync(
      lock,
      JSON.stringify({
        pid: process.pid,
        startedAt: new Date(Date.now() - 3_600_000).toISOString(),
        script: "D:/other/process.mjs",
      }),
    );
    const r = checkLockOwner(lock, { expectedScript: "D:/code/mianyang/flow-engine/main.mjs", query: queryProcess });
    assert.equal(r.alive, false, "pid 复用必须判死");
    assert.equal(r.reason, "mismatch");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("状态落盘:save/load 往返、原子写、损坏回落空态", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "supervise-state-"));
  try {
    const file = path.join(dir, "x.state.json");
    assert.equal(stateFileFor("D:/x/supervise-boss.log"), "D:/x/supervise-boss.state.json");
    const s = { restartTimes: [1000, 2000], spawnPid: 4321, spawnedAt: 1500, stallAlerted: true, limitAlerted: true, stallAlertedAt: 1700, limitAlertedAt: 1800, adoptedAt: 1600 };
    assert.equal(saveSuperviseState(file, s), true);
    const loaded = loadSuperviseState(file);
    assert.deepEqual(loaded, s);
    // dryRun 不写
    const dry = path.join(dir, "dry.state.json");
    assert.equal(saveSuperviseState(dry, s, { dryRun: true }), false);
    assert.equal(existsSync(dry), false);
    // 损坏回落空态
    writeFileSync(file, "{半写");
    assert.deepEqual(loadSuperviseState(file), {
      restartTimes: [],
      spawnPid: 0,
      spawnedAt: 0,
      stallAlerted: false,
      limitAlerted: false,
      stallAlertedAt: 0,
      limitAlertedAt: 0,
      adoptedAt: 0,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runLoop:单次 tick 抛错不退出;连续 5 次失败告警后退出", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "supervise-loop-"));
  try {
    const cfg = { name: "x", intervalMs: 1, once: false, dryRun: false, stateFile: path.join(dir, "x.state.json"), maxConsecutiveFailures: 5 };
    const logs = [];
    const log = (m) => logs.push(m);

    // 1 次失败后恢复正常 → 不退出,failCount 清零
    let calls = 0;
    const cfgOnce = { ...cfg, once: false };
    const r1 = await runLoop(cfgOnce, { restartTimes: [] }, log, {
      tickFn: async () => {
        calls++;
        if (calls === 1) throw new Error("模拟一");
        cfgOnce.once = true;
      },
      sleepMs: async () => {},
      alertFn: async () => assert.fail("不应告警"),
    });
    assert.equal(r1.exited, false);
    assert.equal(calls, 2);
    assert.ok(logs.some((l) => l.includes("tick error #1: 模拟一")));

    // 连续 5 次 → 告警 1 次 + exited
    const alerts = [];
    const r2 = await runLoop({ ...cfg, once: false }, { restartTimes: [] }, log, {
      tickFn: async () => {
        throw new Error("持续失败");
      },
      sleepMs: async () => {},
      alertFn: async (c, d) => alerts.push({ c, d }),
    });
    assert.equal(r2.exited, true);
    assert.equal(r2.failCount, 5);
    assert.equal(alerts.length, 1);
    assert.match(alerts[0].c, /连续失败退出\(>=5次\)/);
    assert.match(alerts[0].d[0], /持续失败/);
    const st = JSON.parse(readFileSync(cfg.stateFile, "utf8"));
    assert.ok(Array.isArray(st.restartTimes));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tick:身份不匹配清僵尸锁;超限不重启", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "supervise-tick-"));
  try {
    const lockFile = path.join(dir, "obj.lock");
    writeFileSync(lockFile, JSON.stringify({ pid: 4321, startedAt: new Date().toISOString(), script: "D:/expected/obj.mjs" }));
    const cfg = {
      name: "obj",
      script: "D:/expected/obj.mjs",
      cwd: dir,
      lockFile,
      heartbeatFile: path.join(dir, "hb.log"),
      logFile: path.join(dir, "sup.log"),
      stateFile: path.join(dir, "sup.state.json"),
      childLogFile: null,
      webhookFile: path.join(dir, "missing-webhook.txt"),
      dryRun: false,
      once: false,
      intervalMs: 1,
      staleMinutes: 15,
      maxRestartsPerHour: 1,
      idleRounds: 3,
      idleMarker: "idle poll",
      queueProbe: null,
    };
    const state = { restartTimes: [Date.now()], spawnPid: 0, spawnedAt: 0, stallAlerted: false, limitAlerted: false, adoptLogged: false, startedAt: Date.now(), adoptedAt: 0 };
    const logs = [];
    await tick(cfg, state, (m) => logs.push(m), {
      alive: () => true,
      query: () => ({ pid: 4321, createdAtMs: Date.now(), commandLine: "node.exe D:/other/obj.mjs" }),
    });
    assert.equal(existsSync(lockFile), false, "僵尸锁自动清");
    assert.ok(logs.some((l) => l.includes("stale lock: pid=4321 reason=mismatch/script")));
    assert.ok(logs.some((l) => l.includes("ALERT 重启超限")));
    assert.equal(state.limitAlerted, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tick:死 pid 的僵尸锁也清", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "supervise-tick-dead-"));
  try {
    const lockFile = path.join(dir, "obj.lock");
    writeFileSync(lockFile, JSON.stringify({ pid: 4321 }));
    const cfg = {
      name: "obj", script: "D:/expected/obj.mjs", cwd: dir, lockFile,
      heartbeatFile: path.join(dir, "hb.log"), logFile: path.join(dir, "sup.log"), stateFile: path.join(dir, "sup.state.json"),
      childLogFile: null, webhookFile: path.join(dir, "missing-webhook.txt"), dryRun: false, once: false,
      intervalMs: 1, staleMinutes: 15, maxRestartsPerHour: 1, idleRounds: 3, idleMarker: "idle poll", queueProbe: null,
    };
    const state = { restartTimes: [Date.now()], spawnPid: 0, spawnedAt: 0, stallAlerted: false, limitAlerted: false, adoptLogged: false, startedAt: Date.now(), adoptedAt: 0 };
    const logs = [];
    await tick(cfg, state, (m) => logs.push(m), { alive: () => false, query: () => null });
    assert.equal(existsSync(lockFile), false, "死 pid 僵尸锁自动清");
    assert.ok(logs.some((l) => l.includes("stale lock: pid=4321 reason=dead")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("MIANYANG-51:JSONL 心跳 —— 最近成功轮次 + 尾部连续失败", () => {
  const done = (ts) => JSON.stringify({ ts, phase: "done" });
  const err = (ts, e) => JSON.stringify({ ts, phase: "error", error: e });
  const t1 = "2026-12-26T00:00:00Z";
  const t2 = "2026-12-26T00:01:00Z";
  const t3 = "2026-12-26T00:02:00Z";
  assert.equal(lastSuccessRound(`${done(t1)}\n`), Date.parse(t1));
  assert.equal(lastSuccessRound(`${done(t1)}\n${err(t2, "E1")}\n${err(t3, "E2")}\n`), Date.parse(t1), "error 行不算成功轮次");
  assert.deepEqual(trailingErrors(`${done(t1)}\n${err(t2, "E1")}\n${err(t3, "E2")}\n`), { count: 2, lastError: "E2" });
  assert.deepEqual(trailingErrors(`${done(t1)}\n`), { count: 0, lastError: "" });
  // 纯文本心跳(qa-runner)/半行截断:返回 0,不误判
  assert.equal(lastSuccessRound("[qa] idle poll…\n"), 0);
  assert.equal(lastSuccessRound('{"ts":"trunc'), 0);
  assert.deepEqual(parseCycleLines(`${done(t1)}\n{"half\n`), [{ ts: t1, phase: "done" }]);
});

test("MIANYANG-51:tick 用最近成功轮次判停滞,告警带连续失败与错误摘要", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "supervise-hb-"));
  try {
    const hb = path.join(dir, "cycle.jsonl");
    const old = new Date(Date.now() - 3_600_000).toISOString();
    const fresh = new Date().toISOString();
    writeFileSync(hb, [
      JSON.stringify({ ts: old, phase: "done" }),
      JSON.stringify({ ts: fresh, phase: "error", error: "tracker.listTickets: HTTP 401" }),
      JSON.stringify({ ts: fresh, phase: "error", error: "tracker.listTickets: HTTP 401" }),
    ].join("\n") + "\n");
    const lockFile = path.join(dir, "obj.lock");
    writeFileSync(lockFile, JSON.stringify({ pid: 4321, startedAt: fresh, script: "/x/obj.mjs" }));
    const cfg = {
      name: "obj", script: "/x/obj.mjs", cwd: dir, lockFile, heartbeatFile: hb,
      logFile: path.join(dir, "sup.log"), stateFile: path.join(dir, "sup.state.json"),
      childLogFile: hb, webhookFile: path.join(dir, "missing-webhook.txt"),
      dryRun: false, once: false, intervalMs: 1, staleMinutes: 15, maxRestartsPerHour: 1,
      idleRounds: 3, idleMarker: "idle poll", queueProbe: null,
    };
    const state = { restartTimes: [], spawnPid: 0, spawnedAt: 0, stallAlerted: false, limitAlerted: false, adoptLogged: false, startedAt: Date.now(), adoptedAt: 0 };
    const logs = [];
    await tick(cfg, state, (m) => logs.push(m), {
      alive: () => true,
      query: () => ({ pid: 4321, createdAtMs: Date.parse(fresh), commandLine: "node.exe /x/obj.mjs" }),
    });
    const stalled = logs.find((l) => l.includes("ALERT 停滞"));
    assert.ok(stalled, "1 小时无成功轮次(只有 error 行)→ 停滞");
    assert.match(stalled, /连续失败 2 轮/);
    assert.match(stalled, /HTTP 401/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("MIANYANG-54:停滞/超限告警每小时复报,不再只发一次", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "supervise-realert-"));
  try {
    const hb = path.join(dir, "cycle.jsonl");
    const old = new Date(Date.now() - 3_600_000).toISOString();
    writeFileSync(hb, `${JSON.stringify({ ts: old, phase: "done" })}\n`);
    const lockFile = path.join(dir, "obj.lock");
    writeFileSync(lockFile, JSON.stringify({ pid: 4321, startedAt: old, script: "/x/obj.mjs" }));
    const cfg = {
      name: "obj", script: "/x/obj.mjs", cwd: dir, lockFile, heartbeatFile: hb,
      logFile: path.join(dir, "sup.log"), stateFile: path.join(dir, "sup.state.json"),
      childLogFile: hb, webhookFile: path.join(dir, "missing-webhook.txt"),
      dryRun: false, once: false, intervalMs: 1, staleMinutes: 15, maxRestartsPerHour: 1,
      idleRounds: 3, idleMarker: "idle poll", queueProbe: null,
    };
    const deps = {
      alive: () => true,
      query: () => ({ pid: 4321, createdAtMs: Date.parse(old), commandLine: "node.exe /x/obj.mjs" }),
    };
    const logs = [];
    const state = { restartTimes: [], spawnPid: 0, spawnedAt: 0, stallAlerted: true, stallAlertedAt: Date.now() - 2 * 3_600_000, limitAlerted: false, adoptLogged: true, startedAt: Date.now(), adoptedAt: 0 };
    await tick(cfg, state, (m) => logs.push(m), deps);
    assert.ok(logs.some((l) => l.includes("ALERT 停滞")), "上次告警已超 1 小时 → 复报");
    assert.ok(state.stallAlertedAt > Date.now() - 60_000, "复报时间戳已刷新");

    logs.length = 0;
    await tick(cfg, state, (m) => logs.push(m), deps);
    assert.ok(!logs.some((l) => l.includes("ALERT 停滞")), "1 小时内不重发");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadConfig:qaArgs 透传成 scriptArgs(--args 逗号串优先),boss 不串 lane 参数", () => {
  const qa = loadConfig({});
  assert.ok(Array.isArray(qa.scriptArgs), "scriptArgs 必须是数组");
  assert.ok(qa.scriptArgs.includes("--mt"), "yaml 里 qaArgs 应含 --mt,否则 MT lane 永远不开");
  assert.deepEqual(loadConfig({ args: "--mt,--once" }).scriptArgs, ["--mt", "--once"]);
  assert.deepEqual(loadConfig({ name: "boss", args: "" }).scriptArgs, []);
});

// —— MIANYANG-79:supervise 分 lane 心跳/锁 ——
test("MIANYANG-79:loadConfig 解析 supervise.lanes(两 lane 锁+心跳);boss 无 lanes", () => {
  const cfg = loadConfig({});
  assert.deepEqual(cfg.lanes.map((l) => l.name), ["qa", "mt"]);
  assert.ok(cfg.lanes[0].lockFile.replace(/\\/g, "/").endsWith(".qa-runs/qa-runner.lock"));
  assert.ok(cfg.lanes[0].heartbeatFile.replace(/\\/g, "/").endsWith(".qa-runs/heartbeat.log"));
  assert.ok(cfg.lanes[1].heartbeatFile.replace(/\\/g, "/").endsWith(".mt/heartbeat.log"));
  assert.deepEqual(loadConfig({ name: "boss" }).lanes, []);
});

function laneTickFixture(dir, { dryRun = false, staleHot = false } = {}) {
  const now = Date.now();
  const mainHb = path.join(dir, "obj-hb.log");
  writeFileSync(mainHb, "[qa] idle poll…\n");
  const lockFile = path.join(dir, "obj.lock");
  writeFileSync(lockFile, JSON.stringify({ pid: 4321, startedAt: new Date(now).toISOString(), script: "/x/obj.mjs" }));
  const mtLock = path.join(dir, "mt.lock");
  const mtHb = path.join(dir, "mt-hb.log");
  const cfg = {
    name: "obj", script: "/x/obj.mjs", cwd: dir, lockFile, heartbeatFile: mainHb,
    logFile: path.join(dir, "sup.log"), stateFile: path.join(dir, "sup.state.json"), childLogFile: mainHb,
    webhookFile: path.join(dir, "missing-webhook.txt"), dryRun, once: false, intervalMs: 1, staleMinutes: 15,
    maxRestartsPerHour: 1, idleRounds: 3, idleMarker: "idle poll", queueProbe: null,
    lanes: [{ name: "mt", lockFile: mtLock, heartbeatFile: mtHb }],
  };
  const state = {
    restartTimes: [], spawnPid: 0, spawnedAt: 0, stallAlerted: false, limitAlerted: false, adoptLogged: true,
    startedAt: staleHot ? now - 2 * 3_600_000 : now, adoptedAt: staleHot ? now - 2 * 3_600_000 : 0,
  };
  const deps = {
    alive: (pid) => pid === 4321,
    query: () => ({ pid: 4321, createdAtMs: now, commandLine: "node.exe /x/obj.mjs" }),
  };
  return { cfg, state, deps, mtLock, mtHb, logs: [] };
}

test("MIANYANG-79:tick 单 lane 心跳过期独立告警(只报一次),心跳恢复复位", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "supervise-lane-hb-"));
  try {
    const { cfg, state, deps, mtHb, logs } = laneTickFixture(dir, { staleHot: true });
    await tick(cfg, state, (m) => logs.push(m), deps);
    assert.ok(logs.some((l) => l.includes("ALERT lane mt 停滞")), "MT 心跳停更 → 独立 lane 告警");
    assert.equal(state.laneStalls.mt.stallAlerted, true);
    const n1 = logs.filter((l) => l.includes("ALERT lane mt 停滞")).length;
    await tick(cfg, state, (m) => logs.push(m), deps);
    assert.equal(logs.filter((l) => l.includes("ALERT lane mt 停滞")).length, n1, "1 小时内不重发");
    writeFileSync(mtHb, "[mt] fresh heartbeat\n");
    await tick(cfg, state, (m) => logs.push(m), deps);
    assert.ok(logs.some((l) => l.includes("lane mt heartbeat recovered")));
    assert.equal(state.laneStalls.mt.stallAlerted, false, "恢复后复位可再报");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("MIANYANG-79:tick 死 PID lane 锁清理;dryRun 只留痕不删锁", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "supervise-lane-lock-"));
  try {
    const { cfg, state, deps, mtLock, logs } = laneTickFixture(dir, { staleHot: false });
    writeFileSync(mtLock, JSON.stringify({ pid: 9999 }));
    await tick(cfg, state, (m) => logs.push(m), deps);
    assert.equal(existsSync(mtLock), false, "死 PID lane 锁被清");
    assert.ok(logs.some((l) => l.includes("stale lane lock:mt pid=9999 reason=dead")));

    writeFileSync(mtLock, JSON.stringify({ pid: 9999 }));
    cfg.dryRun = true;
    logs.length = 0;
    await tick(cfg, state, (m) => logs.push(m), deps);
    assert.equal(existsSync(mtLock), true, "dryRun 不删锁文件");
    assert.ok(logs.some((l) => l.includes("stale lane lock:mt pid=9999 reason=dead")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

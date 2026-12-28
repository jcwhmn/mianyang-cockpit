// MIANYANG-42(S7 §2.6):pid 台账 + 判活/重派/限流/停滞侧写。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { emptyState } from "../state.mjs";
import { DEFAULT_MAX_RESPAWNS, recordSession, sessionCompleted, watchSessions } from "./session-watch.mjs";

const ALIVE = { pid: 111, startedAt: "2026-12-26T00:00:00.000Z" };
const DEAD = { pid: 222, startedAt: "2026-12-26T00:00:00.000Z" };
const liveCheck = ({ pid }) => (pid === ALIVE.pid ? { alive: true } : { alive: false });

test("recordSession:首次登记 gen=0;换代 gen+1、respawns 累计、pending 清除;坏 pid 不入账", () => {
  const st = emptyState();
  assert.equal(recordSession(st, { sessionId: "dev-A", pid: 0, ticket: "A", stage: "impl", action: "wake-dev" }), false);
  assert.ok(!st.sessions?.devA);
  recordSession(st, { sessionId: "dev-A", pid: DEAD.pid, ticket: "A", stage: "impl", action: "wake-dev", now: 1000 });
  assert.equal(st.sessions["dev-A"].gen, 0);
  st.sessions["dev-A"].respawns = 2;
  st.sessions["dev-A"].pendingRespawn = true;
  recordSession(st, { sessionId: "dev-A", pid: ALIVE.pid, ticket: "A", stage: "impl", action: "wake-dev", now: 2000 });
  const s = st.sessions["dev-A"];
  assert.equal(s.gen, 1);
  assert.equal(s.respawns, 3, "重派成功 respawns+1(本次会话是第 3 次重派产物)");
  assert.ok(!s.pendingRespawn);
  assert.equal(s.pid, ALIVE.pid);
});

test("recordSession:startedAt 用 spawn 探到的进程创建时间(引擎时钟落后时不误判死亡)", () => {
  const st = emptyState();
  recordSession(st, { sessionId: "wake-b", pid: ALIVE.pid, ticket: null, stage: "notify-wake", action: "notify-wake", now: 1000, startedAtMs: 25_000 });
  assert.equal(st.sessions["wake-b"].startedAt, new Date(25_000).toISOString());
  recordSession(st, { sessionId: "wake-c", pid: ALIVE.pid, ticket: null, stage: "notify-wake", action: "notify-wake", now: 1000 });
  assert.equal(st.sessions["wake-c"].startedAt, new Date(1000).toISOString(), "探不到创建时间时回退引擎时钟");
});

test("死亡会话 → 重派 finding(带接着做别重写);重复扫描不重发(pending 拦住)", () => {
  const st = emptyState();
  recordSession(st, { sessionId: "dev-A", pid: DEAD.pid, ticket: "MIANYANG-1", stage: "impl", action: "wake-dev" });
  const f1 = watchSessions({ state: st, now: 1000, alive: () => true, check: liveCheck, stallMinutes: 0 });
  assert.equal(f1.length, 1);
  assert.equal(f1[0].key, "respawn:dev-A:gen0");
  assert.equal(f1[0].stage, "impl");
  assert.ok(f1[0].detail.includes("接着做别重写"));
  assert.equal(st.sessions["dev-A"].pendingRespawn, true);
  const f2 = watchSessions({ state: st, now: 2000, alive: () => true, check: liveCheck, stallMinutes: 0 });
  assert.equal(f2.length, 0, "1h 内不重发,防风暴");
});

test("重派窗口过期(>1h)后再发;respawns 达上限 → session-exhausted 升级一次(MIANYANG-68:走 session-escalate 动作)", () => {
  const st = emptyState();
  recordSession(st, { sessionId: "dev-A", pid: DEAD.pid, ticket: "A", stage: "impl", action: "wake-dev" });
  watchSessions({ state: st, now: 1000, check: liveCheck, stallMinutes: 0 });
  const f2 = watchSessions({ state: st, now: 1000 + 61 * 60_000, check: liveCheck, stallMinutes: 0 });
  assert.equal(f2.length, 1, "窗口滑出允许再发");
  // 手动推到上限
  st.sessions["dev-A"].respawns = DEFAULT_MAX_RESPAWNS;
  const f3 = watchSessions({ state: st, now: 2000 * 60_000, check: liveCheck, stallMinutes: 0 });
  assert.equal(f3.length, 1);
  assert.equal(f3[0].action, "session-escalate");
  assert.equal(f3[0].substate, "session-exhausted");
  const f4 = watchSessions({ state: st, now: 3000 * 60_000, check: liveCheck, stallMinutes: 0 });
  assert.equal(f4.length, 0, "exhausted 只报一次");
});

test("停滞:进程活着但 session JSONL 超时无写入 → stall 告警;恢复后可再报", () => {
  const st = emptyState();
  recordSession(st, { sessionId: "dev-B", pid: ALIVE.pid, ticket: "B", stage: "rework", action: "wake-dev" });
  const T0 = 10 * 60_000 * 1000;
  let mtime = T0;
  const args = { state: st, now: T0 + 31 * 60_000, check: liveCheck, stallMinutes: 30, statMtime: () => mtime };
  const f1 = watchSessions(args);
  assert.equal(f1.length, 1);
  assert.equal(f1[0].substate, "session-stall");
  assert.equal(watchSessions({ ...args, now: T0 + 32 * 60_000 }).length, 0, "同一停滞不重复报");
  mtime = T0 + 40 * 60_000; // 恢复有写入
  watchSessions({ ...args, now: T0 + 45 * 60_000 });
  mtime = T0 + 80 * 60_000; // 再次停滞
  const f2 = watchSessions({ ...args, now: T0 + 120 * 60_000 });
  assert.equal(f2.length, 1, "恢复后再停滞可再报");
});

test("mt 会话 finding.action 用登记值;mutate=false(dry-run)不写任何 state 字段", () => {
  const st = emptyState();
  recordSession(st, { sessionId: "mt-A", pid: DEAD.pid, ticket: "A", stage: "prep", action: "mt-prep-request" });
  const snapshot = JSON.stringify(st.sessions);
  const before = JSON.stringify(st);
  const f = watchSessions({ state: st, now: 1000, check: liveCheck, stallMinutes: 0, mutate: false });
  assert.equal(f[0].action, "mt-prep-request");
  assert.equal(JSON.stringify(st), before, "dry-run 不改 state");
  assert.equal(JSON.stringify(st.sessions), snapshot);
});

test("找不到 session JSONL(mtime=0)不误报停滞", () => {
  const st = emptyState();
  recordSession(st, { sessionId: "dev-X", pid: ALIVE.pid, ticket: "X", stage: "impl", action: "wake-dev" });
  const f = watchSessions({ state: st, now: 9999 * 60_000, check: liveCheck, stallMinutes: 30, statMtime: () => 0 });
  assert.equal(f.length, 0);
});

// —— MIANYANG-80:一次性会话正常收尾不重派 ——
test("MIANYANG-80:正常完成的死会话清台账不重派;未完成照旧重派", () => {
  const st = emptyState();
  recordSession(st, { sessionId: "dev-DONE", pid: DEAD.pid, ticket: "T", stage: "impl", action: "wake-dev" });
  const done = watchSessions({ state: st, now: 1000, check: liveCheck, stallMinutes: 0, completed: () => true });
  assert.equal(done.length, 0, "正常完成不产 respawn finding");
  assert.equal(st.sessions["dev-DONE"], undefined, "台账清键");

  recordSession(st, { sessionId: "dev-ABORT", pid: DEAD.pid, ticket: "T", stage: "impl", action: "wake-dev" });
  const abort = watchSessions({ state: st, now: 1000, check: liveCheck, stallMinutes: 0, completed: () => false });
  assert.equal(abort.length, 1);
  assert.equal(abort[0].key, "respawn:dev-ABORT:gen0");
  assert.equal(st.sessions["dev-ABORT"].pendingRespawn, true);
});

test("MIANYANG-88:自行停手但票未交付 → 按死亡重派(不静默清账);判不出/已交付 → 旧行为清账;唤醒会话死了一律不重派", () => {
  const st = emptyState();
  recordSession(st, { sessionId: "dev-QUIT", pid: DEAD.pid, ticket: "T", stage: "impl", action: "wake-dev" });
  const f = watchSessions({
    state: st, now: 1000, check: liveCheck, stallMinutes: 0,
    completed: () => true, delivered: () => false,
  });
  assert.equal(f.length, 1, "停手但未交付必须重派");
  assert.equal(f[0].key, "respawn:dev-QUIT:gen0");
  assert.match(f[0].detail, /未交付/);
  assert.ok(st.sessions["dev-QUIT"], "台账不许清键");

  recordSession(st, { sessionId: "dev-DELIVERED", pid: DEAD.pid, ticket: "T", stage: "impl", action: "wake-dev" });
  const ok = watchSessions({
    state: st, now: 1000, check: liveCheck, stallMinutes: 0,
    completed: () => true, delivered: () => true,
  });
  assert.equal(ok.length, 0, "交付了不重派");
  assert.equal(st.sessions["dev-DELIVERED"], undefined, "交付后清台账");

  // 判不出(null)→ 保持旧行为(清账不重派)
  recordSession(st, { sessionId: "dev-UNKNOWN", pid: DEAD.pid, ticket: "T", stage: "impl", action: "wake-dev" });
  assert.equal(watchSessions({
    state: st, now: 1000, check: liveCheck, stallMinutes: 0,
    completed: () => true, delivered: () => null,
  }).length, 0);

  // 唤醒会话死了/完了:清账不重派(否则 respawn: 键被 notify-wake 截成同一个 wake-respawn: → 自激)
  recordSession(st, { sessionId: "wake-abc", pid: DEAD.pid, ticket: null, stage: "notify-wake", action: "notify-wake" });
  const w = watchSessions({ state: st, now: 1000, check: liveCheck, stallMinutes: 0, completed: () => false });
  assert.equal(w.filter((x) => String(x.key).includes("wake-abc")).length, 0, "唤醒会话不进重派");
  assert.equal(st.sessions["wake-abc"], undefined);
});

test("MIANYANG-80:sessionCompleted 判嵌套 cwd 目录 JSONL 末条 stop;/toolUse/缺文件/空文件均 false", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-complete-"));
  try {
    const sub = path.join(dir, "--D--code-yangzhou--");
    mkdirSync(sub);
    const file = path.join(sub, "2026-12-28T01-00-00-000Z_dev-DONE.jsonl");
    const stopLine = JSON.stringify({ type: "message", message: { role: "assistant", stopReason: "stop", content: [] } });
    const toolLine = JSON.stringify({ type: "message", message: { role: "assistant", stopReason: "toolUse", content: [] } });
    writeFileSync(file, `${JSON.stringify({ type: "session", id: "dev-DONE" })}\n${stopLine}\n`);
    assert.equal(sessionCompleted("dev-DONE", dir), true);
    writeFileSync(file, `${JSON.stringify({ type: "session", id: "dev-DONE" })}\n${toolLine}\n`);
    assert.equal(sessionCompleted("dev-DONE", dir), false);
    writeFileSync(file, "\n");
    assert.equal(sessionCompleted("dev-DONE", dir), false, "空文件不判完成");
    assert.equal(sessionCompleted("dev-MISSING", dir), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("MIANYANG-81:同 sessionId 多个 JSONL → 取 mtime 最新(旧残缺文件不遮蔽新完成文件)", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-newest-"));
  try {
    const sub = path.join(dir, "--D--code-yangzhou-wt-663--");
    mkdirSync(sub);
    const oldFile = path.join(sub, "2026-12-26T01-45-04-782Z_dev-YPJ-663.jsonl");
    const newFile = path.join(sub, "2026-12-26T16-23-26-571Z_dev-YPJ-663.jsonl");
    const toolRes = JSON.stringify({ type: "message", message: { role: "toolResult", content: [] } });
    const stopLine = JSON.stringify({ type: "message", message: { role: "assistant", stopReason: "stop", content: [] } });
    writeFileSync(oldFile, `${toolRes}\n`);
    writeFileSync(newFile, `${stopLine}\n`);
    utimesSync(oldFile, new Date(1000), new Date(1000));
    utimesSync(newFile, new Date(2000), new Date(2000));
    assert.equal(sessionCompleted("dev-YPJ-663", dir), true, "应看较新的 completed 文件");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

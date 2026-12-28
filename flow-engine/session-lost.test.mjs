// MIANYANG-68(G4/G16):会话丢失判态 / 重派用尽升级 / 主 checkout 守卫 / 同票 wake-dev 去重。
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { judge } from "./judge.mjs";
import { capWakeFindings } from "./main.mjs";
import { emptyState } from "./state.mjs";
import { escalateSession } from "./actions/session-escalate.mjs";
import { assertMainCheckout, wakeDev } from "./actions/wake-dev.mjs";
import { dispatchTicket } from "./actions/dispatch.mjs";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const STAGES = { todo: "To Do", wip: "In Progress", verify: "QA", manual: "Manual Test", review: "In Review", done: "Done" };
const base = (tickets, extra = {}) => ({
  now: new Date(NOW).toISOString(),
  stages: STAGES,
  limits: { staleDays: 3, sessionLostMinutes: 60 },
  tickets,
  qa: { lockAlive: true, idleCount: 0, stalled: false, queueNonEmpty: false },
  ...extra,
});
const wipTicket = (p = {}) => ({
  number: "MIANYANG-68", title: "t", status: "In Progress", assignee: "老二",
  branch: "feat/MIANYANG-68-x", comments: [], itemId: "i68",
  lastActivityMs: NOW - 2 * 3600_000, sessionHealthy: 0,
  spec: { round: 1, approved: true, hasSpecCommit: true, hasImplCommit: true },
  ...p,
});
const substates = (fs) => fs.map((f) => f.substate);

test("68-judge:In Progress 无活会话 + 2h 无 activity + 已有实现 → session-lost(重派 dev,stage=impl)", () => {
  const f = judge(base([wipTicket()])).find((x) => x.substate === "session-lost");
  assert.ok(f, "必须判出 session-lost");
  assert.equal(f.action, "wake-dev");
  assert.equal(f.stage, "impl");
  assert.equal(f.priority, "P1");
  assert.match(f.key, /^session-lost:MIANYANG-68:/);
  assert.match(f.detail, /120 分钟/);
});

test("68-judge:有活会话 / 1h 内有 activity / 分支还没有 spec|实现 → 都不判 session-lost(留给 spec-draft)", () => {
  const healthy = judge(base([wipTicket({ sessionHealthy: 1 })]));
  assert.ok(!substates(healthy).includes("session-lost"), "有活会话不许重派");
  const active = judge(base([wipTicket({ lastActivityMs: NOW - 30 * 60_000 })]));
  assert.ok(!substates(active).includes("session-lost"), "1h 内有 activity 不许重派");
  const empty = judge(base([wipTicket({ spec: { round: 1, approved: false, hasSpecCommit: false, hasImplCommit: false } })]));
  assert.ok(!substates(empty).includes("session-lost"), "空白分支交给 planWakeFindings,不许双 spawn");
  const onlySpec = judge(base([wipTicket({ spec: { round: 1, approved: false, hasSpecCommit: true, hasImplCommit: false } })]));
  assert.equal(onlySpec.find((x) => x.substate === "session-lost").stage, "spec-draft");
});

test("68-去重:同票三源(wake-dev)只留第一条,不同票各自保留", () => {
  const list = [
    { ticket: "MIANYANG-68", action: "wake-dev", key: "respawn:x:gen1" },
    { ticket: "MIANYANG-68", action: "wake-dev", key: "session-lost:MIANYANG-68:h1" },
    { ticket: "MIANYANG-1", action: "wake-dev", key: "wake-dev:MIANYANG-1:impl:v1" },
    { ticket: "MIANYANG-68", action: "alert", key: "alert:x" },
  ];
  const { list: kept, dropped } = capWakeFindings(list, 2);
  assert.deepEqual(kept.map((f) => f.key), ["respawn:x:gen1", "wake-dev:MIANYANG-1:impl:v1", "alert:x"]);
  assert.equal(dropped.length, 1, "同票第二条 wake-dev 被丢掉");
  assert.equal(dropped[0].key, "session-lost:MIANYANG-68:h1");
});

function env({ branch = "main", withTracker = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-session68-"));
  const state = emptyState();
  const cfg = {
    project: "yangzhou",
    stages: STAGES,
    vcs: { repo: "o/r", repoRoot: dir, mainBranch: "main" },
    agent: { worktreeRoot: dir, devSessionPrefix: "dev-" },
    policy: { auto: ["wake-dev", "session-escalate"], ask: [], never: ["merge-pr"] },
  };
  const calls = { spawn: [], comment: [], slack: [], status: [] };
  const adapters = {
    vcs: {
      currentBranch: async () => branch,
      listWorktrees: async () => [{ path: `${dir}-68`, branch: "feat/MIANYANG-68-x" }],
      fetchBranch: async () => {},
      worktreeAdd: async () => {},
    },
    agent: {
      spawnSession: async ({ sessionId, cwd }) => {
        calls.spawn.push({ sessionId, cwd });
        return { pid: process.pid };
      },
    },
    tracker: withTracker
      ? {
        comment: async (id, body) => calls.comment.push({ id, body }),
        setStatusByName: async (id, name) => calls.status.push(name),
        assign: async () => {},
        createBranch: async () => {},
      }
      : {},
    notifier: {
      send: async (m) => {
        calls.slack.push(m);
        return { ok: true, via: "slack" };
      },
    },
  };
  return { dir, cfg, state, calls, adapters };
}

test("68-守卫:主 checkout 不在 main → wake-dev 拒绝 spawn + 发一条 alert", async () => {
  const e = env({ branch: "feat/别的票" });
  const guard = await assertMainCheckout({ cfg: e.cfg, adapters: e.adapters, log: () => {} });
  assert.equal(guard.ok, false);
  const res = await wakeDev({
    cfg: e.cfg,
    adapters: e.adapters,
    state: e.state,
    snapshot: { tickets: [wipTicket()], stages: STAGES },
    finding: { ticket: "MIANYANG-68", action: "wake-dev", stage: "impl", key: "wake-dev:MIANYANG-68:impl:v1" },
    now: NOW,
    dryRun: false,
    log: () => {},
    saveState: () => {},
    ledgerFile: path.join(e.dir, "actions.jsonl"),
  });
  assert.equal(res.status, "skipped");
  assert.equal(res.reason, "main-checkout-off-main");
  assert.equal(e.calls.spawn.length, 0, "不许 spawn");
  assert.equal(e.calls.slack.length, 1);
  assert.match(e.calls.slack[0].text, /feat\/别的票/);
  assert.equal(e.calls.slack[0].category, "alert", "守卫拒绝是例行告知,不走私信");

  const d = await dispatchTicket(
    { cfg: e.cfg, adapters: e.adapters, state: e.state, now: NOW, log: () => {}, saveState: () => {}, ledgerFile: path.join(e.dir, "a.jsonl") },
    { ticket: { number: "MIANYANG-68", itemId: "i68" } },
  );
  assert.equal(d.status, "skipped");
  assert.equal(d.reason, "main-checkout-off-main");
  assert.equal(e.calls.status.length, 0, "dispatch 也不许动票状态");
});

test("68-守卫:主 checkout 在 main → 正常 spawn 且台账登记 pid", async () => {
  const e = env({ branch: "main" });
  const res = await wakeDev({
    cfg: e.cfg,
    adapters: e.adapters,
    state: e.state,
    snapshot: { tickets: [wipTicket()], stages: STAGES },
    finding: { ticket: "MIANYANG-68", action: "wake-dev", stage: "impl", key: "wake-dev:MIANYANG-68:impl:v1" },
    now: NOW,
    dryRun: false,
    log: () => {},
    saveState: () => {},
    ledgerFile: path.join(e.dir, "actions.jsonl"),
  });
  assert.equal(res.status, "done");
  assert.equal(e.calls.spawn.length, 1);
  assert.equal(e.state.sessions["dev-MIANYANG-68"].pid, process.pid);
});

test("68-守卫:dry-run 零外呼 —— 只打日志不发 Slack", async () => {
  const e = env({ branch: "feat/别的票" });
  const logs = [];
  const res = await wakeDev({
    cfg: e.cfg,
    adapters: e.adapters,
    state: e.state,
    snapshot: { tickets: [wipTicket()], stages: STAGES },
    finding: { ticket: "MIANYANG-68", action: "wake-dev", stage: "impl", key: "wake-dev:MIANYANG-68:impl:v1" },
    now: NOW,
    dryRun: true,
    log: (s) => logs.push(s),
    saveState: () => {},
    ledgerFile: path.join(e.dir, "actions.jsonl"),
  });
  assert.equal(res.reason, "main-checkout-off-main");
  assert.equal(e.calls.slack.length, 0, "dry-run 不许真发 Slack");
  assert.match(logs.join("\n"), /\[guard\]/);
});

test("68-升级:session-escalate 三件齐(Slack + 票面 comment + state.failed);重复执行不重发", async () => {
  const e = env();
  const finding = { ticket: "MIANYANG-68", action: "session-escalate", key: "session-exhausted:dev-MIANYANG-68", substate: "session-exhausted", detail: "dev 会话 dev-MIANYANG-68 已重派 3 次仍失败,需人介入" };
  const ctx = {
    cfg: e.cfg, adapters: e.adapters, state: e.state, finding,
    snapshot: { tickets: [wipTicket()] }, now: NOW, dryRun: false, log: () => {},
    saveState: () => {}, ledgerFile: path.join(e.dir, "actions.jsonl"),
  };
  const r1 = await escalateSession(ctx);
  assert.equal(r1.status, "done");
  assert.equal(e.calls.slack.length, 1);
  assert.equal(e.calls.slack[0].category, "urgent", "MIANYANG-93:会话升级属必须处理 → 走私信");
  assert.equal(e.calls.comment.length, 1);
  assert.match(e.calls.comment[0].body, /需人介入/);
  assert.ok(e.state.failed[`escalate:${finding.key}`], "要进 state.failed 让人看得见");
  assert.match(e.state.failed[`escalate:${finding.key}`].error, /重派 3 次/);
  const r2 = await escalateSession(ctx);
  assert.equal(r2.cached, true, "幂等键挡住重发");
  assert.equal(e.calls.comment.length, 1);
});

test("68-升级:两路外呼全挂 → 动作失败落 state.failed(下轮重试),不许当已发", async () => {
  const e = env();
  e.adapters.notifier.send = async () => { throw new Error("slack 挂"); };
  e.adapters.tracker.comment = async () => { throw new Error("comment 挂"); };
  const finding = { ticket: "MIANYANG-68", action: "session-escalate", key: "session-exhausted:dev-X", detail: "d" };
  const ctx = {
    cfg: e.cfg, adapters: e.adapters, state: e.state, finding,
    snapshot: { tickets: [wipTicket()] }, now: NOW, dryRun: false, log: () => {},
    saveState: () => {}, ledgerFile: path.join(e.dir, "actions.jsonl"),
  };
  await assert.rejects(escalateSession(ctx), /全部失败/);
  assert.ok(e.state.failed[finding.key], "失败键在 state.failed");
  assert.equal(e.state.actions[finding.key]?.state, undefined, "不许记 done");
});
// —— MIANYANG-88:重派阶段判据要看「未提交实现」,不能只看 commit ——
test("88-judge:分支无实现 commit 但盘点出未提交改动 → session-lost stage=impl(不再误判 spec-draft)", () => {
  const dirty = wipTicket({
    spec: { round: 1, approved: true, hasSpecCommit: true, hasImplCommit: false },
    uncommitted: 15,
  });
  const f = judge(base([dirty])).find((x) => x.substate === "session-lost");
  assert.ok(f, "必须判出 session-lost");
  assert.equal(f.stage, "impl", "盘上有实现就必须按 impl 重派");
  assert.match(f.detail, /15 个未提交改动/);

  const clean = wipTicket({
    spec: { round: 1, approved: true, hasSpecCommit: true, hasImplCommit: false },
    uncommitted: 0,
  });
  assert.equal(judge(base([clean])).find((x) => x.substate === "session-lost")?.stage, "spec-draft", "真空白票仍走 spec-draft");
});

test("88-cap:notify-wake 同受并发上限(旧码只限 wake-dev → 一轮可起 N 个唤醒会话)", () => {
  const list = [1, 2, 3, 4, 5].map((i) => ({ action: "notify-wake", key: `notify-wake:n${i}` }));
  const r = capWakeFindings(list, 2);
  assert.equal(r.list.length, 2, "唤醒会话也计入 maxSessions");
  assert.equal(r.dropped.length, 3);
});

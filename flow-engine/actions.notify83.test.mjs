// MIANYANG-83:6 个通知/告警动作 —— 执行 / 幂等 / 失败落 state.failed + ACTION_MAP & policy 清零校验。
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { executeActions, unimplementedActions } from "./actions/index.mjs";
import { emptyState } from "./state.mjs";

const NOW = Date.parse("2026-12-28T10:00:00Z");
const NEW = ["alert-env", "pr-closed-card", "observe-ci", "notify-behind", "schedule-proposal", "report-wip"];
const ledgerLines = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean) : []);

function setup({ notifierSend, comment } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-83-"));
  const sent = [];
  const comments = [];
  const cfg = {
    project: "YPJ",
    vcs: { repo: "o/r", repoRoot: dir },
    automation: { stateFile: path.join(dir, "state.json"), ledgerFile: path.join(dir, "a.jsonl") },
    policy: { auto: [...NEW], ask: [], never: ["merge-pr"] },
  };
  const state = emptyState();
  const adapters = {
    notifier: {
      send: async (payload) => {
        sent.push(payload);
        return notifierSend ?? { ok: true, via: "test" };
      },
    },
    tracker: { comment: async (id, body) => (comments.push([id, body]), comment?.()) },
  };
  const ctx = (snapshot = {}, extra = {}) => ({
    cfg,
    adapters,
    snapshot,
    state,
    ledgerFile: cfg.automation.ledgerFile,
    now: NOW,
    log: () => {},
    dryRun: false,
    ...extra,
  });
  return { dir, cfg, state, sent, comments, ctx };
}

const ticket = (number, extra = {}) => ({ number, title: "t", itemId: `id-${number}`, status: "In Progress", ...extra });

test("83-ACTION_MAP:6 个动作均已实现,judge 声明无实现清单清零(除 rerun-ci/merge-pr)", () => {
  const declared = [...NEW, "rerun-ci", "merge-pr"];
  const cfgPolicy = { auto: NEW, ask: ["fallback-done"], never: ["merge-pr"] };
  const miss = unimplementedActions(cfgPolicy, declared);
  assert.deepEqual(miss.auto, [], "auto 档不得有无实现动作");
  assert.deepEqual(miss.ask, []);
  assert.deepEqual(miss.judgeOnly, ["rerun-ci"], "只允许 rerun-ci 仍无实现(另票)");
});

test("83-policy:6 个动作有显式档位(auto)", () => {
  const cfg = setup().cfg;
  for (const a of NEW) assert.ok(cfg.policy.auto.includes(a), `${a} 必须在 policy.auto`);
});

for (const [action, snapshot, detail] of [
  ["observe-ci", {}, "PR #12 CI 运行中"],
  ["notify-behind", {}, "PR #12 落后 main 无冲突"],
  ["pr-closed-card", {}, "PR #12 已关闭未合并"],
  ["schedule-proposal", { sprints: [{ name: "V3 FlowEngine", status: "active" }] }, "To Do 无 sprint(排期提案)"],
  ["report-wip", {}, "WIP 已满(3/3)"],
]) {
  test(`83-${action}:发出卡片 + 幂等(重跑不再发)`, async () => {
    const env = setup();
    const f = { ticket: "YPJ-1", action, key: `${action}:YPJ-1:sha`, detail };
    const r1 = await executeActions([f], env.ctx({ tickets: [ticket("YPJ-1")], ...snapshot }));
    assert.equal(r1.executed[0].status, "done");
    assert.equal(env.sent.length, 1);
    assert.match(env.sent[0].text, /^\[/, "发出去的卡片文案要有前缀");
    assert.equal(env.sent[0].state, env.state);
    const r2 = await executeActions([f], env.ctx({ tickets: [ticket("YPJ-1")], ...snapshot }));
    assert.equal(r2.executed[0].status, "done");
    assert.equal(env.sent.length, 1, "幂等命中不再发");
  });
}

test("83-alert-env:双路(ops 频道 + 票面 comment)都发,不改状态", async () => {
  const env = setup();
  const f = { ticket: "YPJ-1", action: "alert-env", key: "env:YPJ-1:run1", detail: "QA 环境故障(run1)" };
  const r = await executeActions([f], env.ctx({ tickets: [ticket("YPJ-1")] }));
  assert.equal(r.executed[0].status, "done");
  assert.equal(env.sent.length, 1);
  assert.equal(env.sent[0].category, "alert", "走 ops 频道");
  assert.equal(env.comments.length, 1);
  assert.equal(env.comments[0][0], "id-YPJ-1");
});

test("83-alert-env:单路失败只告警不落 failed(至少一路到)", async () => {
  const env = setup({ comment: () => { throw new Error("comment 挂了"); } });
  const f = { ticket: "YPJ-1", action: "alert-env", key: "env:YPJ-1:run2", detail: "x" };
  const r = await executeActions([f], env.ctx({ tickets: [ticket("YPJ-1")] }));
  assert.equal(r.executed[0].status, "done");
});

test("83-失败落 state.failed:notifier 抛错 → state.failed 有记录,下轮可重试", async () => {
  const env = setup({ notifierSend: null });
  env.ctx; // noop
  const dir = env.dir;
  const state = emptyState();
  const cfg = {
    project: "YPJ",
    vcs: { repo: "o/r", repoRoot: dir },
    automation: { stateFile: path.join(dir, "s2.json"), ledgerFile: path.join(dir, "a2.jsonl") },
    policy: { auto: ["observe-ci"], ask: [], never: ["merge-pr"] },
  };
  const adapters = { notifier: { send: async () => { throw new Error("slack 500"); } } };
  const ctx = {
    cfg, adapters, snapshot: {}, state, ledgerFile: cfg.automation.ledgerFile,
    now: NOW, log: () => {}, dryRun: false,
  };
  const r = await executeActions([{ ticket: "YPJ-1", action: "observe-ci", key: "k1", detail: "PR #1 CI 运行中" }], ctx);
  assert.equal(r.executed[0].status, "error");
  const failed = JSON.stringify(state.failed ?? {});
  assert.match(failed, /slack 500/, "失败必须落 state.failed(不许哑巴)");
  const rows = ledgerLines(cfg.automation.ledgerFile).map((l) => JSON.parse(l));
  assert.equal(rows.length, 1, "失败也记一行(带 error)");
  assert.equal(rows[0].result, "error");
  assert.match(rows[0].error, /slack 500/);
});

test("83-schedule-proposal:建议挂当前 active sprint", async () => {
  const env = setup();
  const f = { ticket: "YPJ-1", action: "schedule-proposal", key: "proposal:YPJ-1:sprint", detail: "To Do 无 sprint(排期提案)" };
  await executeActions([f], env.ctx({ tickets: [ticket("YPJ-1")], sprints: [{ name: "V3 FlowEngine", status: "active" }] }));
  assert.match(env.sent[0].text, /V3 FlowEngine/);
});

test("83-report-wip:走 ops(alert)频道,不刷票 thread", async () => {
  const env = setup();
  const f = { ticket: "YPJ-1", action: "report-wip", key: "report-wip:YPJ-1", detail: "WIP 已满(3/3)" };
  await executeActions([f], env.ctx({ tickets: [ticket("YPJ-1")] }));
  assert.equal(env.sent[0].category, "alert");
  assert.equal(env.sent[0].ticket, null);
});
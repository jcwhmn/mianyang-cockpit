// MIANYANG-67:控制面通知四动作 —— 发卡/幂等/聚合/无 notifier 降级。
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { executeActions } from "./actions/index.mjs";
import { emptyState } from "./state.mjs";

const NOW = Date.parse("2026-12-25T10:00:00Z");

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-notify-"));
  const cfg = {
    stages: { todo: "To Do", wip: "In Progress", review: "In Review", done: "Done" },
    vcs: { repo: "o/r" },
    automation: { stateFile: path.join(dir, "state.json"), ledgerFile: path.join(dir, "actions.jsonl") },
    policy: { auto: ["proposal", "digest", "nudge", "merge-reminder"], ask: [], never: ["merge-pr"] },
  };
  const state = emptyState();
  const sent = [];
  const notifier = { send: async (m) => { sent.push(m); return { ts: `t${sent.length}`, channel: "c" }; } };
  const ctx = (extra = {}) => ({
    cfg, adapters: { notifier }, snapshot: { tickets: [] }, state,
    ledgerFile: cfg.automation.ledgerFile, now: NOW, log: () => {}, dryRun: false, ...extra,
  });
  return { cfg, state, sent, ctx };
}

test("merge-reminder:auto 发卡,含 PR 链接;重跑幂等不重发", async () => {
  const env = setup();
  const f = { ticket: "YPJ-1", action: "merge-reminder", key: "merge-reminder:7:abc", detail: "PR #7 全绿待人工合并" };
  const r1 = await executeActions([f], env.ctx());
  assert.equal(r1.executed[0].status, "done");
  assert.equal(env.sent.length, 1);
  assert.match(env.sent[0].text, /PR #7/);
  assert.match(env.sent[0].text, /https:\/\/github\.com\/o\/r\/pull\/7/);
  const r2 = await executeActions([f], env.ctx());
  assert.equal(r2.executed[0].status, "done");
  assert.equal(env.sent.length, 1, "同 SHA 不重发");
});

test("digest:同日多票合并一张卡;key 聚合到日桶", async () => {
  const env = setup();
  const fs = [
    { ticket: "YPJ-1", action: "digest", key: "digest:2026-12-25:YPJ-1", detail: "blocked" },
    { ticket: "YPJ-2", action: "digest", key: "digest:2026-12-25:YPJ-2", detail: "overdue" },
  ];
  const r = await executeActions(fs, env.ctx());
  assert.equal(r.executed.length, 2);
  assert.equal(env.sent.length, 1, "一天一张摘要卡");
  assert.match(env.sent[0].text, /YPJ-1:blocked/);
  assert.match(env.sent[0].text, /YPJ-2:overdue/);
});

test("proposal:待派工卡含建议人(WIP 最少);同日幂等", async () => {
  const env = setup();
  const ctx = env.ctx({ snapshot: { tickets: [
    { status: "In Progress", assignee: "甲" }, { status: "In Progress", assignee: "甲" }, { status: "In Progress", assignee: "乙" },
  ] } });
  const f = { ticket: "YPJ-9", action: "proposal", key: "proposal:YPJ-9:2026-12-25", detail: "To Do 未派工(提案)" };
  await executeActions([f], ctx);
  assert.equal(env.sent.length, 1);
  assert.match(env.sent[0].text, /YPJ-9 待派工/);
  assert.match(env.sent[0].text, /建议:乙/);
  await executeActions([{ ...f, key: "proposal:YPJ-9:2026-12-25" }], ctx);
  assert.equal(env.sent.length, 1, "同票同日不重发");
});

test("nudge:催办卡发 flow 类;无 notifier 只记台账不报错", async () => {
  const env = setup();
  const f = { ticket: "YPJ-3", action: "nudge", key: "stale:YPJ-3:2026-12-25", detail: "In Progress 3 天无 commit" };
  const r = await executeActions([f], env.ctx());
  assert.equal(r.executed[0].status, "done");
  assert.equal(env.sent[0].category, "flow");
  const r2 = await executeActions([f], env.ctx({ adapters: { notifier: null } }));
  assert.equal(r2.executed[0].status, "done");
});

test("judge:green-ready 同时产出 merge-reminder;proposal key 含日桶", async () => {
  const { judge } = await import("./judge.mjs");
  const snap = { tickets: [
    { number: "YPJ-5", status: "In Review", pr: { number: 9, state: "OPEN", mergeable: "MERGEABLE", checksStatus: "success", isDraft: false, headSha: "sha1" } },
    { number: "YPJ-6", status: "To Do" },
  ] };
  const findings = judge(snap, { now: NOW, policy: { auto: [], ask: [], never: [] } });
  const acts = findings.filter((f) => f.ticket === "YPJ-5").map((f) => f.action);
  assert.ok(acts.includes("merge-pr") && acts.includes("merge-reminder"), "green-ready 双 finding");
  const prop = findings.find((f) => f.action === "proposal");
  assert.match(prop.key, /proposal:YPJ-6:\d{4}-\d{2}-\d{2}/);
});

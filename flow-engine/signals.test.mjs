// MIANYANG-26:审批信号通道 —— 票面 comment / Slack thread 解析、原开发者判定、幂等、dry-run。
import assert from "node:assert/strict";
import test from "node:test";
import { consumeSignals, parseCommentSignals, parseSlackSignals, resolveOriginalDeveloper } from "./signals.mjs";
import { emptyState } from "./state.mjs";

const NOW = Date.parse("2026-12-25T10:00:00Z");

test("S6-1:票面 comment 只认精确格式,自由文本/无 commentId 忽略", () => {
  const events = parseCommentSignals([
    { commentId: "c1", body: "spec 通过", createdAt: "2026-12-25T01:00:00Z" },
    { commentId: "c2", body: "  spec  打回: 改成按项目分组 ", createdAt: "2026-12-25T01:01:00Z" },
    { commentId: "c3", body: "通过", createdAt: "2026-12-25T01:02:00Z" },
    { commentId: "c4", body: "好的通过", createdAt: "2026-12-25T01:03:00Z" },
    { commentId: "c5", body: "spec 通过 但改一下", createdAt: "2026-12-25T01:04:00Z" },
    { body: "通过", createdAt: "2026-12-25T01:05:00Z" },
  ]);
  assert.deepEqual(
    events.map((e) => [e.kind, e.source, e.id, e.feedback]),
    [
      ["spec-approved", "comment", "c1", ""],
      ["spec-rejected", "comment", "c2", "改成按项目分组"],
      ["mt-passed", "comment", "c3", ""],
    ],
  );
  assert.equal(events[0].at, Date.parse("2026-12-25T01:00:00Z"));
});

test("S6-2:Slack thread 回复/✅❌ reaction;忽略决策卡与无 spec 前缀文本", () => {
  const events = parseSlackSignals([
    { ts: "100.1", text: "YPJ-1 流水" },
    { ts: "100.2", text: "spec 通过", user: "U1" },
    { ts: "100.3", text: "spec 打回:意见A", user: "U1" },
    { ts: "100.4", text: "通过", user: "U1" },
    { ts: "100.5", text: "", reactions: [{ name: "white_check_mark", users: ["U1"] }, { name: "white_check_mark", users: ["U2"] }] },
    { ts: "100.6", text: "", reactions: [{ name: "x", users: ["U1"] }] },
    { ts: "100.7", text: "[#3] ask  fallback-done  YPJ-1", reactions: [{ name: "white_check_mark", users: ["U1"] }] },
  ]);
  assert.deepEqual(
    events.map((e) => [e.kind, e.source, e.id, e.feedback]),
    [
      ["spec-approved", "slack", "slack:100.2", ""],
      ["spec-rejected", "slack", "slack:100.3", "意见A"],
      ["spec-approved", "slack", "slack:100.5:white_check_mark", ""],
      ["spec-rejected", "slack", "slack:100.6:x", ""],
    ],
  );
  assert.equal(events.find((e) => e.id === "slack:100.5:white_check_mark").userId, "U1");
});

test("S6-3:原开发者取进入 In Progress 前最后一次 assigned/reassigned,不看之后回派", () => {
  const activity = [
    // 接口新→旧;含之后回派给 QA/他人的干扰
    { kind: "reassigned", oldValue: "老二", newValue: "me", createdAt: "2026-12-25T03:00:00Z" },
    { kind: "status_changed", oldValue: "In Progress", newValue: "Manual Test", createdAt: "2026-12-25T02:00:00Z" },
    { kind: "status_changed", oldValue: "To Do", newValue: "In Progress", createdAt: "2026-12-25T01:10:00Z" },
    { kind: "reassigned", oldValue: "老大", newValue: "老二", createdAt: "2026-12-25T01:09:00Z" },
    { kind: "assigned", oldValue: null, newValue: "老大", createdAt: "2026-12-25T01:05:00Z" },
  ];
  assert.equal(resolveOriginalDeveloper(activity), "老二");
  assert.equal(resolveOriginalDeveloper(activity.slice().reverse()), "老二", "输入顺序无关");

  // 新一轮 In Progress:取最近一次进入前的最后指派
  const rework = [
    { kind: "assigned", oldValue: null, newValue: "老大", createdAt: "2026-12-25T01:00:00Z" },
    { kind: "status_changed", oldValue: "To Do", newValue: "In Progress", createdAt: "2026-12-25T01:10:00Z" },
    { kind: "status_changed", oldValue: "In Progress", newValue: "QA", createdAt: "2026-12-25T01:20:00Z" },
    { kind: "reassigned", oldValue: "老大", newValue: "老二", createdAt: "2026-12-25T01:30:00Z" },
    { kind: "status_changed", oldValue: "QA", newValue: "In Progress", createdAt: "2026-12-25T01:40:00Z" },
  ];
  assert.equal(resolveOriginalDeveloper(rework), "老二");
  assert.equal(resolveOriginalDeveloper([{ kind: "assigned", newValue: "老大", createdAt: "2026-12-25T01:00:00Z" }]), null);
  assert.equal(resolveOriginalDeveloper([]), null);
});

function makeCtx({ ticket, comments = [], thread = [], activity = [], state = emptyState(), dryRun = false } = {}) {
  const logs = [];
  const writes = { assign: [], save: 0 };
  const adapters = {
    tracker: {
      listTickets: async () => [ticket],
      getItem: async () => ticket,
      listComments: async () => comments,
      listActivity: async () => activity,
      assign: async (itemId, name) => {
        writes.assign.push([itemId, name]);
        return { ok: true };
      },
    },
    notifier: {
      send: async () => ({ ok: true }),
      fetchThread: async () => thread,
    },
  };
  const cfg = {
    project: "YPJ",
    stages: { todo: "To Do", wip: "In Progress", verify: "QA", manual: "Manual Test", review: "In Review", done: "Done" },
  };
  return {
    cfg,
    adapters,
    snapshot: { tickets: [{ ...ticket }] },
    state,
    now: NOW,
    dryRun,
    log: (s) => logs.push(s),
    saveState: () => { writes.save++; },
    logs,
    writes,
  };
}

test("S6-4:spec 通过置 spec:<票>:v1 done+next wake-dev/impl;重跑幂等;打回轮次+1", async () => {
  const ticket = {
    itemId: "i1",
    number: "YPJ-1",
    status: "In Progress",
    comments: [{ commentId: "c1", body: "spec 通过", createdAt: "2026-12-25T01:00:00Z" }],
  };
  const ctx = makeCtx({ ticket });
  const first = await consumeSignals(ctx);
  assert.equal(first.consumed.length, 1);
  assert.equal(first.consumed[0].kind, "spec-approved");
  assert.equal(ctx.state.actions["spec:YPJ-1:v1"].state, "done");
  assert.equal(ctx.state.signals["YPJ-1"].specRound, 1);
  assert.equal(ctx.state.signals["YPJ-1"].next.action, "wake-dev");
  assert.equal(ctx.state.signals["YPJ-1"].next.stage, "impl");
  assert.deepEqual(ctx.state.signals["YPJ-1"].seenComments, ["c1"]);

  // 同一 comment 重跑 → 零触发
  const again = await consumeSignals(ctx);
  assert.equal(again.consumed.length, 0);
  assert.equal(again.planned.length, 0);

  // 打回 comment → v2 revise-spec
  ticket.comments.push({ commentId: "c2", body: "spec 打回:补失败分支", createdAt: "2026-12-25T01:10:00Z" });
  const rejected = await consumeSignals(ctx);
  assert.equal(rejected.consumed.length, 1);
  assert.equal(rejected.consumed[0].kind, "spec-rejected");
  assert.equal(ctx.state.signals["YPJ-1"].specRound, 2);
  assert.equal(ctx.state.signals["YPJ-1"].feedback, "补失败分支");
  assert.equal(ctx.state.signals["YPJ-1"].next.stage, "revise-spec");
  assert.equal(ctx.state.signals["YPJ-1"].next.round, 2);
  assert.equal((await consumeSignals(ctx)).consumed.length, 0);

  // 同一轮重复通过(票面 + Slack 各一次)只应用一次
  ticket.comments.push({ commentId: "c3", body: "spec 通过", createdAt: "2026-12-25T01:20:00Z" });
  const approved2 = await consumeSignals(makeCtx({
    ticket,
    state: ctx.state,
    thread: [{ ts: "100.9", text: "", reactions: [{ name: "white_check_mark", users: ["U"] }] }],
  }));
  assert.equal(approved2.consumed.filter((x) => x.kind === "spec-approved").length, 1, "同轮第二个通过信号只记录不重复应用");
  assert.equal(approved2.consumed[0].ticket, "YPJ-1");
  assert.equal(approved2.consumed[0].next.stage, "impl");
  assert.equal(ctx.state.actions["spec:YPJ-1:v2"].state, "done");
  assert.equal(ctx.state.signals["YPJ-1"].specRound, 2);
});

test("S6-5:Slack thread ✅ 与票面 comment 同效,重复 reaction 不重复触发", async () => {
  const ticket = { itemId: "i1", number: "YPJ-1", status: "In Progress", comments: [] };
  const thread = [
    { ts: "100.1", text: "YPJ-1 流水" },
    { ts: "100.2", text: "", reactions: [{ name: "white_check_mark", users: ["U1"] }] },
  ];
  const ctx = makeCtx({ ticket, thread });
  const first = await consumeSignals(ctx);
  assert.equal(first.consumed.length, 1);
  assert.equal(first.consumed[0].source, "slack");
  assert.equal(ctx.state.actions["spec:YPJ-1:v1"].state, "done");
  assert.ok(ctx.state.signals["YPJ-1"].seenSlack.includes("slack:100.2:white_check_mark"));
  assert.equal((await consumeSignals(ctx)).consumed.length, 0);
  assert.equal(ctx.writes.assign.length, 0);
});

test("S6-6:手测通过 comment → activity 得原开发者 → assign 回 → 幂等", async () => {
  const ticket = {
    itemId: "i7",
    number: "YPJ-7",
    status: "Manual Test",
    comments: [{ commentId: "m1", body: "通过", createdAt: "2026-12-25T02:05:00Z" }],
  };
  const activity = [
    { kind: "status_changed", oldValue: "In Progress", newValue: "Manual Test", createdAt: "2026-12-25T02:00:00Z" },
    { kind: "reassigned", oldValue: "老二", newValue: "QA", createdAt: "2026-12-25T02:00:00Z" },
    { kind: "status_changed", oldValue: "QA", newValue: "In Progress", createdAt: "2026-12-25T01:30:00Z" },
    { kind: "assigned", oldValue: null, newValue: "老二", createdAt: "2026-12-25T01:05:00Z" },
    { kind: "status_changed", oldValue: "To Do", newValue: "In Progress", createdAt: "2026-12-25T01:10:00Z" },
  ];
  const ctx = makeCtx({ ticket, activity });
  const first = await consumeSignals(ctx);
  assert.equal(first.consumed.length, 1);
  assert.equal(first.consumed[0].kind, "mt-passed");
  assert.deepEqual(ctx.writes.assign, [["i7", "老二"]]);
  assert.equal(ctx.state.signals["YPJ-7"].mtPassed.developer, "老二");
  assert.equal(ctx.state.signals["YPJ-7"].next.action, "create-pr");
  const again = await consumeSignals(ctx);
  assert.equal(again.consumed.length, 0);
  assert.equal(ctx.writes.assign.length, 1, "重复 comment 不重复回派");

  // 找不到原开发者:只告警记录,不 assign
  const orphan = {
    itemId: "i8",
    number: "YPJ-8",
    status: "Manual Test",
    comments: [{ commentId: "m2", body: "通过", createdAt: "2026-12-25T02:05:00Z" }],
  };
  const ctx2 = makeCtx({ ticket: orphan, activity: [] });
  const res = await consumeSignals(ctx2);
  assert.equal(res.consumed.length, 1);
  assert.equal(ctx2.writes.assign.length, 0);
  assert.ok(ctx2.logs.some((l) => l.includes("未找到原开发者")));
});

test("S6-7:dryRun 零写/状态不变,只列 planned", async () => {
  const ticket = {
    itemId: "i1",
    number: "YPJ-1",
    status: "In Progress",
    comments: [{ commentId: "c1", body: "spec 通过", createdAt: "2026-12-25T01:00:00Z" }],
  };
  const ctx = makeCtx({ ticket, dryRun: true });
  const before = JSON.stringify(ctx.state);
  const res = await consumeSignals(ctx);
  assert.equal(res.consumed.length, 0);
  assert.equal(res.planned.length, 1);
  assert.equal(res.planned[0].kind, "spec-approved");
  assert.equal(JSON.stringify(ctx.state), before, "dryRun 不改 state");
  assert.equal(ctx.writes.assign.length, 0);
  assert.equal(ctx.writes.save, 0);
  assert.ok(ctx.logs.some((l) => l.includes("(dry planned)")));
});

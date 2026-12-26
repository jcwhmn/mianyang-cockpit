// 取活扫描纯函数单测(七源分类 + 优先级 + 手测判定)。
import assert from "node:assert/strict";
import test from "node:test";
import {
  branchOf,
  buildFindings,
  checkState,
  formatReport,
  lastStatusChange,
  latestHumanComment,
  manualTestVerdict,
  parseArgs,
  prTicket,
  responsibleAgent,
  SOURCE_ORDER,
  waitingManualTests,
} from "./next-work.mjs";

test("parseArgs:未知开关显式报错(A123 教训),--as 必填", () => {
  assert.deepEqual(parseArgs(["--as", "老大"]), { as: "老大", server: null, json: false, limit: 3, repo: null, help: false });
  assert.throws(() => parseArgs([]), /--as/);
  assert.throws(() => parseArgs(["--as", "老大", "--wat"]), /未知参数/);
  assert.throws(() => parseArgs(["--as"]), /缺少取值/);
});

test("prTicket / branchOf:分支与 activity 两种来源都提得出票号分支", () => {
  assert.equal(prTicket("feat/YPJ-580-detail-aggregate"), "YPJ-580");
  assert.equal(prTicket("main"), null);
  assert.equal(
    branchOf([{ kind: "github_branch_created", newValue: "分支 feat/YPJ-580-x(jcwhmn/yangzhou)" }]),
    "feat/YPJ-580-x",
  );
  assert.equal(branchOf([]), null);
});

test("checkState:CheckRun 失败/未完成,StatusContext 失败,绿不上报", () => {
  const st = checkState([
    { __typename: "CheckRun", name: "backend", status: "COMPLETED", conclusion: "FAILURE" },
    { __typename: "CheckRun", name: "web", status: "IN_PROGRESS", conclusion: "" },
    { __typename: "StatusContext", context: "ci/lint", state: "FAILURE" },
    { __typename: "CheckRun", name: "e2e", status: "COMPLETED", conclusion: "SUCCESS" },
  ]);
  assert.deepEqual(st.failed, ["backend", "ci/lint"]);
  assert.deepEqual(st.pending, ["web"]);
});

test("responsibleAgent:跳过 Runner 把票改派给「用户」,取最后一次落到 agent 的指派", () => {
  const activity = [
    { kind: "assigned", newValue: "老大", createdAt: "2026-12-18T19:10:50Z" },
    { kind: "reassigned", newValue: "老大", createdAt: "2026-12-18T21:36:36Z" },
    { kind: "reassigned", newValue: "me", createdAt: "2026-12-18T22:42:26Z" },
  ];
  assert.equal(responsibleAgent(activity), "老大");
  assert.equal(responsibleAgent([]), null);
});

test("latestHumanComment / manualTestVerdict:Runner 评论不算,进入手测前的旧评论不算", () => {
  const comments = [
    { body: "用户手测打回:xxx", createdAt: "2026-12-18T21:30:00Z" },
    { body: "[QA Runner] 验证通过", createdAt: "2026-12-18T22:42:00Z" },
  ];
  assert.equal(latestHumanComment(comments).body, "用户手测打回:xxx");
  // 进 Manual Test 时刻在打回评论之后 → 旧打回不算
  assert.equal(manualTestVerdict(comments, "2026-12-18T22:42:26Z").verdict, "waiting");
  // 用户之后再回「通过」→ pass
  const withPass = [...comments, { body: "通过", createdAt: "2026-12-18T23:00:00Z" }];
  assert.equal(manualTestVerdict(withPass, "2026-12-18T22:42:26Z").verdict, "pass");
  // 之后又打回 → fail
  const withFail = [...comments, { body: "失败:\n复现步骤…", createdAt: "2026-12-18T23:10:00Z" }];
  assert.equal(manualTestVerdict(withFail, "2026-12-18T22:42:26Z").verdict, "fail");
  assert.equal(manualTestVerdict([], null).verdict, "waiting");
});

test("lastStatusChange:取最新一条状态迁移", () => {
  const activity = [
    { kind: "status_changed", oldValue: "In Progress", newValue: "QA", createdAt: "2026-12-18T22:33:15Z" },
    { kind: "status_changed", oldValue: "QA", newValue: "Manual Test", createdAt: "2026-12-18T22:39:42Z" },
    { kind: "description_changed", oldValue: "a", newValue: "b", createdAt: "2026-12-18T23:00:00Z" },
  ];
  assert.deepEqual(lastStatusChange(activity), activity[1]);
});

/** 最小 fixture:两张票(我的一张 In Progress、一张手测通过)、一个 CI 红 PR、一个已合未收尾 PR。 */
const fixture = () => {
  const items = [
    {
      projectKey: "YPJ",
      itemId: "i-1",
      number: "YPJ-1",
      status: "In Progress",
      assignee: "老大",
      sprintName: "S",
      boardOrder: 1,
      estimateValue: 1,
      estimateUnit: "day",
      onBoard: true,
    },
    {
      projectKey: "YPJ",
      itemId: "i-2",
      number: "YPJ-2",
      status: "Manual Test",
      assignee: "me",
      sprintName: "S",
      boardOrder: 2,
      estimateValue: 2,
      estimateUnit: "hour",
      onBoard: true,
    },
    {
      projectKey: "YPJ",
      itemId: "i-3",
      number: "YPJ-3",
      status: "To Do",
      assignee: "老大",
      sprintName: "S",
      boardOrder: 3,
      estimateValue: 1,
      estimateUnit: "day",
      onBoard: true,
    },
    {
      projectKey: "YPJ",
      itemId: "i-4",
      number: "YPJ-4",
      status: "To Do",
      assignee: null,
      sprintName: "S",
      boardOrder: 4,
      estimateValue: 1,
      estimateUnit: "day",
      onBoard: true,
    },
  ];
  const details = {
    "YPJ-1": {
      activity: [
        { kind: "assigned", newValue: "老大", createdAt: "2026-12-18T10:00:00Z" },
        { kind: "status_changed", oldValue: "QA", newValue: "In Progress", createdAt: "2026-12-18T11:00:00Z" },
      ],
      comments: [{ body: "[QA Runner] 验证失败", createdAt: "2026-12-18T10:59:00Z" }],
    },
    "YPJ-2": {
      activity: [
        { kind: "assigned", newValue: "老大", createdAt: "2026-12-18T10:00:00Z" },
        { kind: "reassigned", newValue: "me", createdAt: "2026-12-18T12:00:00Z" },
        { kind: "status_changed", oldValue: "QA", newValue: "Manual Test", createdAt: "2026-12-18T11:59:00Z" },
        { kind: "github_branch_created", newValue: "分支 feat/YPJ-2-x" },
      ],
      comments: [{ body: "通过", createdAt: "2026-12-18T12:30:00Z" }],
    },
    "YPJ-5": { activity: [], comments: [] },
  };
  const openPrs = [
    {
      number: 9,
      headRefName: "feat/YPJ-9-ci",
      mergeable: "MERGEABLE",
      isDraft: false,
      statusCheckRollup: [{ __typename: "CheckRun", name: "unit", status: "COMPLETED", conclusion: "FAILURE" }],
    },
    { number: 8, headRefName: "feat/YPJ-8-conflict", mergeable: "CONFLICTING", isDraft: false, statusCheckRollup: [] },
  ];
  const mergedPrs = [{ number: 7, headRefName: "feat/YPJ-5-merged", mergedAt: "2026-12-18T09:00:00Z", branchAlive: true }];
  return { member: "老大", items, details, openPrs, mergedPrs, limit: 3 };
};

test("buildFindings:票从 Manual Test 回 In Progress = 用户打回(不是「我家在飞」)", () => {
  const items = [
    { projectKey: "P", itemId: "x", number: "YPJ-7", status: "In Progress", assignee: "老大", onBoard: true },
  ];
  const details = {
    "YPJ-7": {
      activity: [
        { kind: "assigned", newValue: "老大", createdAt: "2026-12-18T10:00:00Z" },
        { kind: "reassigned", newValue: "me", createdAt: "2026-12-18T11:30:00Z" },
        { kind: "status_changed", oldValue: "Manual Test", newValue: "In Progress", createdAt: "2026-12-18T12:00:00Z" },
      ],
      comments: [],
    },
  };
  const f = buildFindings({ member: "老大", items, details, openPrs: [], mergedPrs: [], limit: 3 });
  assert.equal(f[0].source, "manual-test-fail");
  assert.match(f[0].action, /用户手测打回/);
});

test("buildFindings:源按拍板顺序排,同源保持采集序", () => {
  const findings = buildFindings(fixture());
  const order = findings.map((f) => f.source);
  const rank = (s) => SOURCE_ORDER.indexOf(s);
  for (let i = 1; i < order.length; i++) assert.ok(rank(order[i - 1]) <= rank(order[i]), order.join(" > "));
  assert.deepEqual(new Set(order), new Set(["ci-red", "qa-failed", "merged-unclosed", "pr-conflict", "manual-test-pass", "mine-todo", "proposal-unassigned"]));
  assert.deepEqual(
    findings.map((f) => f.rank),
    findings.map((_, i) => i + 1),
  );
});

test("buildFindings:各源的关键字段(action/owner/命令)对得上", () => {
  const findings = buildFindings(fixture());
  const bySource = Object.fromEntries(findings.map((f) => [f.source, f]));
  assert.equal(bySource["ci-red"].ticket, "YPJ-9");
  assert.match(bySource["ci-red"].action, /unit/);
  assert.equal(bySource["qa-failed"].ticket, "YPJ-1");
  assert.match(bySource["qa-failed"].detail, /验证失败/);
  assert.match(bySource["merged-unclosed"].detail, /远端分支未删/);
  assert.equal(bySource["pr-conflict"].ticket, "YPJ-8");
  assert.equal(bySource["manual-test-pass"].ticket, "YPJ-2");
  assert.match(bySource["manual-test-pass"].cmd, /--head feat\/YPJ-2-x/);
  // 我名下 To Do 在板上 → mine-todo(第一项);未指派的进提案
  assert.equal(bySource["mine-todo"].ticket, "YPJ-3");
  assert.equal(bySource["proposal-unassigned"].ticket, "YPJ-4");
});

test("buildFindings:没有直连 PR 的票不会被误判(缺 activity 时 owner 退票面 assignee)", () => {
  const f = buildFindings({
    member: "老大",
    items: [{ projectKey: "P", itemId: "x", number: "YPJ-7", status: "To Do", assignee: "老大", onBoard: true }],
    details: {},
    openPrs: [],
    mergedPrs: [],
    limit: 3,
  });
  assert.equal(f.length, 1);
  assert.equal(f[0].source, "mine-todo");
  assert.equal(f[0].owner, "老大");
});

test("buildFindings:本地 main 落后 → 出一条维护动作,落后 0 条时不出现", () => {
  const base = { member: "老大", items: [], details: {}, openPrs: [], mergedPrs: [], limit: 3 };
  const behind = buildFindings({ ...base, mainBehind: 2 });
  assert.equal(behind.length, 1);
  assert.equal(behind[0].source, "main-behind");
  assert.match(behind[0].cmd, /git switch main && git pull --ff-only/);
  assert.equal(buildFindings({ ...base, mainBehind: 0 }).length, 0);
});

test("formatReport:三段(待处理/提案/无动作)齐全,数字直读", () => {
  const findings = buildFindings(fixture());
  const text = formatReport(findings, { member: "老大", scannedAt: "10:00", qaCount: 2, openPrCount: 2, mainBehind: 1, unread: 4 });
  assert.match(text, /=== 取活扫描\(老大\)/);
  assert.match(text, /--- 提案/);
  assert.match(text, /--- 无动作/);
  assert.match(text, /QA 列 2 张/);
});
test("waitingManualTests:按 activity 认归属(票面 assignee 是「用户」不算),非 agent 名下不计", () => {
  const items = [
    { number: "YPJ-2", status: "Manual Test", assignee: "me", itemId: "i-2" },
    { number: "YPJ-6", status: "Manual Test", assignee: "me", itemId: "i-6" },
    { number: "YPJ-3", status: "To Do", assignee: "老大", itemId: "i-3" },
  ];
  const details = {
    "YPJ-2": { activity: [{ kind: "assigned", newValue: "老大", createdAt: "2026-12-18T10:00:00Z" }], comments: [] },
    // 无 activity → 退票面 assignee(me)≠ 老大 → 不计
    "YPJ-6": { activity: [], comments: [] },
  };
  assert.deepEqual(waitingManualTests(items, details, "老大"), ["YPJ-2"]);
  assert.deepEqual(waitingManualTests(items, details, "老二"), []);
});

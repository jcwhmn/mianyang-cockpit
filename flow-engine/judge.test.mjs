// MIANYANG-23:judge 纯函数映射(§4 子状态)。
import assert from "node:assert/strict";
import test from "node:test";
import { judge } from "./judge.mjs";

const NOW = Date.parse("2026-12-25T10:00:00Z");
const base = (tickets, extra = {}) => ({
  now: new Date(NOW).toISOString(),
  stages: { todo: "To Do", wip: "In Progress", verify: "QA", manual: "Manual Test", review: "In Review", done: "Done" },
  limits: { staleDays: 3, ciHangMinutes: 30 },
  wipLimit: 2,
  tickets,
  qa: { lockAlive: true, idleCount: 0, stalled: false, queueNonEmpty: false },
  ...extra,
});
const ticket = (p) => ({ number: "YPJ-1", title: "t", status: "To Do", comments: [], ...p });
const substates = (f) => f.map((x) => x.substate);

test("J1:To Do 未派工/无 sprint/blocked/overdue/ready", () => {
  const f = judge(base([
    ticket({ number: "YPJ-1" }),
    ticket({ number: "YPJ-2", assignee: "老大", sprintId: "s1", blocked: true, overdue: true }),
    ticket({ number: "YPJ-3", assignee: "老大", sprintId: "s1" }),
  ], { wipCount: 0 }));
  assert.deepEqual(substates(f.filter((x) => x.ticket === "YPJ-1")), ["ready", "unassigned", "no-sprint"]);
  const dispatchF = f.find((x) => x.ticket === "YPJ-1" && x.substate === "ready");
  assert.equal(dispatchF.action, "dispatch", "看板序冠军挂 dispatch(MIANYANG-65)");
  assert.equal(dispatchF.key, "dispatch:YPJ-1");
  assert.equal(f.find((x) => x.ticket === "YPJ-2" && x.substate === "blocked").priority, "P4");
  assert.ok(f.find((x) => x.ticket === "YPJ-2" && x.substate === "overdue"));
  assert.deepEqual(substates(f.filter((x) => x.ticket === "YPJ-3")), ["ready"]);
  assert.equal(f.find((x) => x.ticket === "YPJ-3" && x.substate === "ready").action, null, "非冠军不重复派");
});

test("J1b MIANYANG-65:自动派活守卫 —— blockedBy/boardOrder/有分支/WIP 满", () => {
  // blockedBy 非空不派,冠军落到次序票
  const f1 = judge(base([
    ticket({ number: "YPJ-10", boardOrder: 1, blockedBy: ["MIANYANG-64"] }),
    ticket({ number: "YPJ-11", boardOrder: 2 }),
  ], { wipCount: 0 }));
  assert.equal(f1.find((x) => x.action === "dispatch")?.ticket, "YPJ-11");
  // boardOrder 决定冠军(null 沉底)
  const f2 = judge(base([
    ticket({ number: "YPJ-20" }),
    ticket({ number: "YPJ-21", boardOrder: 5 }),
  ], { wipCount: 0 }));
  assert.equal(f2.find((x) => x.action === "dispatch")?.ticket, "YPJ-21");
  // 有分支/有 worktree 的不进候选
  const f3 = judge(base([
    ticket({ number: "YPJ-30", branch: "feat/YPJ-30-dev" }),
    ticket({ number: "YPJ-31", worktreeResidual: true }),
    ticket({ number: "YPJ-32" }),
  ], { wipCount: 0 }));
  assert.equal(f3.find((x) => x.action === "dispatch")?.ticket, "YPJ-32");
  // WIP 满时不派
  const f4 = judge(base([ticket({ number: "YPJ-40" })], { wipCount: 2 }));
  assert.equal(f4.find((x) => x.action === "dispatch"), undefined);
});

test("J1c MIANYANG-65:spec-draft 只在「有 worktree + 分支无 spec/实现」时出", () => {
  const mk = (extra) => ticket({ status: "In Progress", assignee: "老大", branch: "feat/x", comments: [], spec: { round: 1, approved: false, hasSpecCommit: false, hasImplCommit: false }, ...extra });
  const yes = judge(base([mk({ worktreeResidual: true })]));
  const d = yes.find((x) => x.substate === "spec-draft");
  assert.ok(d, "命中应报 spec-draft");
  assert.equal(d.action, "wake-dev");
  assert.equal(d.stage, "spec-draft");
  assert.equal(judge(base([mk({ worktreeResidual: false })])).find((x) => x.substate === "spec-draft"), undefined, "无 worktree 不报");
  assert.equal(judge(base([mk({ worktreeResidual: true, spec: { round: 1, approved: false, hasSpecCommit: true, hasImplCommit: false } })])).find((x) => x.substate === "spec-draft"), undefined, "已有 spec 走 spec-pending-review 不报");
});

test("J2:To Do WIP 已满 → wip-full", () => {
  const f = judge(base([ticket({ assignee: "老大", sprintId: "s1" })], { wipCount: 2, wipLimit: 2 }));
  assert.deepEqual(substates(f), ["wip-full"]);
});

test("J3:In Progress 分支仅 spec commit 且未通过 → spec-pending-review(P0)", () => {
  const f = judge(base([ticket({
    status: "In Progress", assignee: "老大", branch: "feat/x",
    branchFiles: ["docs/spec/0001-x.md"], comments: [],
  })]));
  assert.deepEqual(substates(f), ["spec-pending-review"]);
  assert.equal(f[0].priority, "P0");
  assert.equal(f[0].key, "spec:YPJ-1:v1");
});

test("J4:In Progress 有「spec 通过」→ 不再 pending;QA 失败 comment → qa-rework", () => {
  const f = judge(base([ticket({
    status: "In Progress", assignee: "老大", branch: "feat/x",
    branchFiles: ["docs/spec/0001-x.md"],
    comments: [{ body: "spec 通过" }, { body: "[QA Runner] 验证失败 e2e 红 .qa-runs/2026-12-25-1" }],
  })]));
  assert.ok(!f.some((x) => x.substate === "spec-pending-review"));
  const rework = f.find((x) => x.substate === "qa-rework");
  assert.equal(rework.key, "rework:YPJ-1:2026-12-25-1");
  assert.equal(rework.priority, "P0");
});

test("J5:In Progress spec 打回 & 空转", () => {
  const f = judge(base([ticket({
    status: "In Progress", assignee: "老大", branch: "feat/x",
    branchFiles: ["docs/spec/0001-x.md"], spec: { round: 2, lastRejected: true }, daysSinceCommit: 4,
  })]));
  assert.deepEqual(substates(f), ["spec-revising", "stale"]);
  assert.equal(f.find((x) => x.substate === "spec-revising").key, "spec:YPJ-1:v2");
});

test("J6:QA 排队 + 最新留痕 env=true → env-fault", () => {
  const f = judge(base([ticket({
    status: "QA", branch: "feat/x", headSha: "sha1", qa: { run: "r1", env: true },
  })]));
  assert.deepEqual(substates(f), ["env-fault", "qa-queued"]);
  assert.equal(f.find((x) => x.substate === "qa-queued").key, "qa:YPJ-1:sha1");
  assert.equal(f.find((x) => x.substate === "env-fault").key, "env:YPJ-1:r1");
});

test("J7:Manual Test 待分诊/通过/已准备", () => {
  const triage = judge(base([ticket({ status: "Manual Test" })]));
  // MIANYANG-16:刚进 Manual Test 同时出「呼叫用户」(Slack + 本机 toast)
  assert.deepEqual(substates(triage), ["mt-triage", "mt-notify"]);
  assert.equal(triage.find((x) => x.substate === "mt-notify").key, "mt-notice:YPJ-1:nosha");
  const pass = judge(base([ticket({ status: "Manual Test", comments: [{ body: "通过" }] })]));
  assert.deepEqual(substates(pass), ["mt-pass", "mt-clean"]);
  const ready = judge(base([ticket({ status: "Manual Test", comments: [{ body: "已准备" }] })]));
  assert.deepEqual(substates(ready), ["mt-pending"]);
});

test("J8:In Review 无 PR → no-pr", () => {
  const f = judge(base([ticket({ status: "In Review", branch: "feat/x", headSha: "abc" })]));
  assert.deepEqual(substates(f), ["no-pr"]);
  assert.equal(f[0].key, "pr:YPJ-1:abc");
});

test("J9:In Review PR 各分支:全绿/CI red/CI infra/冲突/closed/merged", () => {
  const green = judge(base([ticket({ status: "In Review", pr: { number: 9, state: "OPEN", mergeable: "MERGEABLE", checksStatus: "success", headSha: "sha9" } })]));
  assert.deepEqual(substates(green), ["green-ready", "green-ready"]); // MIANYANG-67:merge-pr + merge-reminder 双 finding
  assert.equal(green[0].action, "merge-pr");
  assert.equal(green[1].action, "merge-reminder");
  assert.equal(green[1].key, "merge-reminder:9:sha9");

  const red = judge(base([ticket({ status: "In Review", pr: { number: 9, state: "OPEN", mergeable: "BLOCKED", checksStatus: "failure", headSha: "sha9", failingChecks: ["web"] } })]));
  assert.deepEqual(substates(red), ["ci-red"]);
  assert.equal(red[0].key, "ci-red:9:sha9");

  const infra = judge(base([ticket({ status: "In Review", pr: { number: 9, state: "OPEN", checksStatus: "failure", checksFailureClass: "infra", headSha: "sha9", checksRunId: "run7" } })]));
  assert.deepEqual(substates(infra), ["ci-flake"]);
  assert.equal(infra[0].key, "ci-flake:9:run7");
  assert.equal(infra[0].action, "rerun-ci");

  const conflict = judge(base([ticket({ status: "In Review", pr: { number: 9, state: "OPEN", mergeable: "CONFLICTING", checksStatus: "success", headSha: "sha9" } })]));
  assert.deepEqual(substates(conflict), ["conflict"]);
  assert.equal(conflict[0].key, "conflict:9:sha9");

  const closed = judge(base([ticket({ status: "In Review", pr: { number: 9, state: "CLOSED" } })]));
  assert.deepEqual(substates(closed), ["pr-closed"]);

  const merged = judge(base([ticket({ status: "In Review", pr: { number: 9, state: "MERGED", headSha: "sha9", closeSteps: { webhookDelivered: false } } })]));
  assert.deepEqual(substates(merged).sort(), ["fallback-done", "merged-close"]);
  assert.equal(merged.find((x) => x.substate === "merged-close").key, "close:9:3");
});

test("J10:In Review PR pending/behind/changes-requested/draft", () => {
  const pending = judge(base([ticket({ status: "In Review", pr: { number: 9, state: "OPEN", mergeable: "BLOCKED", checksStatus: "pending", headSha: "sha9", checksRunId: "run8" } })]));
  assert.deepEqual(substates(pending), ["ci-running"]);
  assert.equal(pending[0].tier, null);
  const behind = judge(base([ticket({ status: "In Review", pr: { number: 9, state: "OPEN", mergeable: "BEHIND", checksStatus: "success", headSha: "sha9" } })]));
  assert.deepEqual(substates(behind), ["behind"]);
  const cr = judge(base([ticket({ status: "In Review", pr: { number: 9, state: "OPEN", mergeable: "BLOCKED", checksStatus: "success", reviewDecision: "CHANGES_REQUESTED", headSha: "sha9" } })]));
  assert.deepEqual(substates(cr), ["changes-requested"]);
  const draft = judge(base([ticket({ status: "In Review", pr: { number: 9, state: "OPEN", isDraft: true, mergeable: "BLOCKED", checksStatus: "pending", headSha: "sha9" } })]));
  assert.ok(substates(draft).includes("draft"));
});

test("J11:Done 双真相源错位 + worktree 残留", () => {
  const f = judge(base([ticket({ status: "Done", pr: { number: 9, state: "OPEN" }, worktreeResidual: true })]));
  assert.deepEqual(substates(f), ["dual-truth", "worktree-clean"]);
});

test("MIANYANG-41:Done+MERGED 收尾缺步补跑;全齐不发;stuck 超限告警带下一步", () => {
  const missing = judge(base([ticket({ status: "Done", pr: { number: 9, state: "MERGED" } })], { closeStepsDone: { 9: [1, 2, 3, 5] } }));
  const f = missing.find((x) => x.substate === "merged-close");
  assert.ok(f, "缺步 4,6 → 补跑 finding");
  assert.equal(f.key, "close:9:4");
  assert.match(f.detail, /4,6/);
  const full = judge(base([ticket({ status: "Done", pr: { number: 9, state: "MERGED" } })], { closeStepsDone: { 9: [1, 2, 3, 4, 5, 6] } }));
  assert.deepEqual(substates(full), [], "6 步全齐 → 无 finding");

  const stuck = judge(base([ticket({ number: "YPJ-2", assignee: "老大", sprintId: "s1" })], {
    alerts: { failedKeys: ["close:623:5"], stuckKeys: ["close:623:5"], recoveredKeys: [] },
    failed: { "close:623:5": { attempts: 3, ticket: "YPJ-623", error: "EBUSY: resource busy" } },
  }));
  const s = stuck.find((x) => x.substate === "action-stuck");
  assert.ok(s, "stuck → P0 告警");
  assert.equal(s.priority, "P0");
  assert.match(s.detail, /boss reset close:623:5/);
});

test("J12:全局 QA 停摆 + 排序 P0 在前", () => {
  const f = judge(base([
    ticket({ number: "YPJ-2", assignee: "老大", sprintId: "s1" }),
    ticket({ number: "YPJ-1", status: "QA" }),
  ], { qa: { lockAlive: false, idleCount: 0, stalled: true } }));
  assert.equal(f[0].priority, "P0");
  assert.equal(f[0].substate, "qa-stalled");
  assert.ok(f.some((x) => x.ticket === "YPJ-1" && x.substate === "qa-queued"));
});

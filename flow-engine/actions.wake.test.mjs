// MIANYANG-27:S7 wake-dev / mt-<票> 会话化 —— prompt 边界、spec 轮次、幂等、并发隔离、dry-run。
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildStagePrompt, planWakeFindings, resolveTicketWorktree, stageOfFinding } from "./actions/wake-dev.mjs";
import { buildMtPrompt } from "./actions/wake-mt.mjs";
import { executeActions, executeApprovedAsks } from "./actions/index.mjs";
import { judge } from "./judge.mjs";
import { consumeSignals } from "./signals.mjs";
import { emptyState, mtCleanKey, mtPrepKey, saveState } from "./state.mjs";
import { runOnce } from "./main.mjs";

const NOW = Date.parse("2026-12-25T10:00:00Z");
const STAGES = { todo: "To Do", wip: "In Progress", verify: "QA", manual: "Manual Test", review: "In Review", done: "Done" };

function setup(extra = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-wake-"));
  const cfg = {
    project: "YPJ",
    stages: STAGES,
    limits: { staleDays: 3 },
    vcs: { repo: "o/r", repoRoot: path.join(dir, "repo"), mainBranch: "main" },
    agent: { bin: "pi", devSessionPrefix: "dev-", mtSessionPrefix: "mt-", worktreeRoot: path.join(dir, "wt"), maxSessions: 2 },
    test: { devWeb: "http://localhost:3001", devApi: "http://localhost:8081", infraScript: "D:/script.ps1" },
    automation: { stateFile: path.join(dir, "state.json"), ledgerFile: path.join(dir, "actions.jsonl") },
    policy: {
      auto: ["wake-dev", "mt-clean", "create-pr", "close-chain", "worktree-clean"],
      ask: ["mt-prep-request"],
      never: ["merge-pr"],
    },
    ...extra.cfg,
  };
  const state = extra.state ?? emptyState();
  const spawns = [];
  const logs = [];
  const worktrees = extra.worktrees ?? [];
  const adapters = {
    tracker: {
      listTickets: async () => extra.tickets ?? [],
      getItem: async (id) => extra.getItem?.(id) ?? {},
      listActivity: async () => extra.activities ?? [],
      assign: async () => {},
      listComments: async () => extra.comments ?? [],
      setStatusByName: async () => {},
    },
    vcs: {
      listPrs: async () => [],
      listWorktrees: async () => worktrees,
      listRemoteBranches: async () => [],
      branchFiles: async () => extra.branchFiles ?? [],
    },
    runner: { snapshot: async () => ({ lockAlive: true, lastActivityMs: NOW, idleCount: 0, latestByTicket: {} }) },
    agent: {
      buildCommand: () => ({}),
      spawnSession: async (opts) => {
        spawns.push(opts);
        return { pid: 1000 + spawns.length };
      },
    },
    notifier: { fetchThread: async () => extra.slack ?? [], send: async () => ({ ok: true }) },
  };
  const snapshot = (tickets) => ({
    project: "YPJ",
    now: new Date(NOW).toISOString(),
    stages: STAGES,
    limits: { staleDays: 3 },
    wipCount: tickets.filter((t) => t.status === STAGES.wip).length,
    tickets,
  });
  const ctx = (overrides = {}) => ({
    cfg,
    adapters,
    snapshot: overrides.snapshot ?? snapshot(extra.tickets ?? []),
    state,
    ledgerFile: cfg.automation.ledgerFile,
    now: NOW,
    log: (s) => logs.push(s),
    dryRun: false,
    ...overrides,
  });
  return { dir, cfg, state, spawns, logs, adapters, snapshot, ctx };
}

const wipTicket = (number, extra = {}) => ({
  number,
  itemId: `id-${number}`,
  title: `ticket ${number}`,
  status: "In Progress",
  assignee: "老二",
  branch: `feat/${number}-x`,
  headSha: "sha1",
  comments: [],
  branchFiles: ["docs/spec/0001-x.md"],
  worktreeResidual: true,
  ...extra,
});
const ledgerLines = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean) : []);

test("S7-1 五段 prompt 边界模板 + finding 阶段映射", () => {
  const p = (stage, extra = {}) => buildStagePrompt({}, { ticket: "YPJ-9", stage, round: 2, feedback: "按项目分组", detail: "web", ...extra });
  assert.match(p("spec-draft"), /只写 spec,不写实现;写完 commit spec 并退出/);
  assert.match(p("revise-spec"), /用户反馈\(原文\):按项目分组/);
  assert.match(p("revise-spec"), /只按反馈改 spec;不要实现;改完 commit v2 并退出/);
  assert.match(p("impl"), /spec v2 已通过,开始实现;验证绿 → push → move QA 后退出/);
  assert.match(p("rework"), /按 run 日志修 web;修完重新 move QA 后退出/);
  assert.match(p("fix-ci"), /只修 web;推同分支;票停 In Review/);
  assert.match(p("fix-conflict"), /只解 web;rebase main → push 同分支;票停 In Review/);
  assert.throws(() => p("nope"), /未知阶段/);

  assert.equal(stageOfFinding({ substate: "spec-revising" }), "revise-spec");
  assert.equal(stageOfFinding({ substate: "qa-rework" }), "rework");
  assert.equal(stageOfFinding({ substate: "ci-red" }), "fix-ci");
  assert.equal(stageOfFinding({ substate: "conflict" }), "fix-conflict");
  assert.equal(stageOfFinding({ stage: "impl", substate: "whatever" }), "impl");
  assert.equal(stageOfFinding({ substate: "other" }), null);

  const cfg = { test: { devWeb: "http://x:3001", devApi: "http://x:8081", infraScript: "D:/infra.ps1" } };
  assert.match(buildMtPrompt(cfg, { ticket: "YPJ-9", stage: "prep" }), /起 server/);
  assert.match(buildMtPrompt(cfg, { ticket: "YPJ-9", stage: "prep" }), /造数据\(数据命名带 YPJ-9\)/);
  assert.match(buildMtPrompt(cfg, { ticket: "YPJ-9", stage: "prep" }), /手测卡/);
  assert.match(buildMtPrompt(cfg, { ticket: "YPJ-9", stage: "clean" }), /清掉名称带 YPJ-9 的测试数据/);
  assert.match(buildMtPrompt(cfg, { ticket: "YPJ-9", stage: "clean" }), /回滚 server/);
  assert.match(buildMtPrompt(cfg, { ticket: "YPJ-9", stage: "clean" }), /手测结论/);
});

test("S7-2 spec 多轮:v1 打回→v2 revise-spec→通过→impl,同一 dev session,幂等", async () => {
  const wt = "D:/code/yangzhou-wt-10";
  const env = setup({ worktrees: [{ path: wt, branch: "feat/YPJ-10-x" }] });
  const ticket = wipTicket("YPJ-10", {
    comments: [{ commentId: "c1", body: "spec 打回:改成按项目分组", createdAt: "2026-12-25T09:00:00Z" }],
  });
  const snap = env.snapshot([ticket]);
  const ctx1 = env.ctx({ snapshot: snap });

  const s1 = await consumeSignals(ctx1);
  assert.equal(s1.consumed.length, 1);
  assert.equal(env.state.signals["YPJ-10"].specRound, 2);
  assert.equal(env.state.signals["YPJ-10"].next.stage, "revise-spec");
  const plan1 = planWakeFindings({ snapshot: snap, state: env.state });
  assert.equal(plan1.length, 1);
  assert.equal(plan1[0].stage, "revise-spec");
  assert.equal(plan1[0].key, "wake-dev:YPJ-10:revise-spec:v2");
  await executeActions(plan1, ctx1);
  assert.equal(env.spawns.length, 1);
  assert.equal(env.spawns[0].sessionId, "dev-YPJ-10");
  assert.equal(env.spawns[0].cwd, wt);
  assert.match(env.spawns[0].prompt, /用户反馈\(原文\):改成按项目分组/);
  assert.match(env.spawns[0].prompt, /只按反馈改 spec;不要实现;改完 commit v2 并退出/);
  assert.equal(env.state.actions["wake-dev:YPJ-10:revise-spec:v2"].state, "done");
  assert.equal(env.state.signals["YPJ-10"].next, null, "next 消费后清空");

  ticket.comments.push({ commentId: "c2", body: "spec 通过", createdAt: "2026-12-25T09:30:00Z" });
  const snap2 = env.snapshot([ticket]);
  const ctx2 = env.ctx({ snapshot: snap2 });
  const s2 = await consumeSignals(ctx2);
  assert.equal(s2.consumed.length, 1);
  assert.equal(env.state.actions["spec:YPJ-10:v2"].state, "done");
  assert.equal(env.state.signals["YPJ-10"].next.stage, "impl");
  const plan2 = planWakeFindings({ snapshot: snap2, state: env.state });
  assert.equal(plan2.length, 1);
  assert.equal(plan2[0].stage, "impl");
  await executeActions(plan2, ctx2);
  assert.equal(env.spawns.length, 2);
  assert.equal(env.spawns[1].sessionId, "dev-YPJ-10", "round 续用同一 session");
  assert.match(env.spawns[1].prompt, /spec v2 已通过,开始实现;验证绿 → push → move QA 后退出/);
  assert.equal(env.state.actions["wake-dev:YPJ-10:impl:v2"].state, "done");
  assert.equal(env.state.signals["YPJ-10"].next, null);

  const s3 = await consumeSignals(ctx2);
  assert.equal(s3.consumed.length, 0);
  const plan3 = planWakeFindings({ snapshot: snap2, state: env.state });
  assert.equal(plan3.length, 0);
  await executeActions(plan3, ctx2);
  assert.equal(env.spawns.length, 2, "重跑零新增 spawn");
  assert.equal(ledgerLines(env.cfg.automation.ledgerFile).length, 2);
});

test("S7-3 spec-draft(MIANYANG-65 收敛到 judge):In Progress + worktree 已备 + 无 spec → 1 次;无 worktree/已有 spec 不拉", async () => {
  const wt = "D:/code/yangzhou-wt-11";
  const env = setup({ worktrees: [{ path: wt, branch: "feat/YPJ-11-x" }] });
  const ticket = wipTicket("YPJ-11", { branchFiles: [], spec: { round: 1, approved: false, hasSpecCommit: false, hasImplCommit: false } });
  const snap = () => ({
    ...env.snapshot([ticket]),
    qa: { lockAlive: true, idleCount: 0, stalled: false, queueNonEmpty: false },
  });
  const findings = judge(snap()).filter((f) => f.substate === "spec-draft");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].stage, "spec-draft");
  assert.equal(findings[0].key, "spec-draft:YPJ-11");
  await executeActions(findings, env.ctx({ snapshot: snap() }));
  assert.equal(env.spawns.length, 1);
  assert.equal(env.spawns[0].sessionId, "dev-YPJ-11");
  assert.equal(env.spawns[0].cwd, wt);
  assert.match(env.spawns[0].prompt, /只写 spec,不写实现;写完 commit spec 并退出/);
  await executeActions(findings, env.ctx({ snapshot: snap() }));
  assert.equal(env.spawns.length, 1, "幂等");

  const noWtTicket = wipTicket("YPJ-12", { branchFiles: [], worktreeResidual: false });
  const noWt = judge({ ...env.snapshot([noWtTicket]), qa: { lockAlive: true, idleCount: 0, stalled: false, queueNonEmpty: false } }).filter((f) => f.substate === "spec-draft");
  assert.equal(noWt.length, 0);
  const hasSpecTicket = wipTicket("YPJ-13");
  const hasSpec = judge({ ...env.snapshot([hasSpecTicket]), qa: { lockAlive: true, idleCount: 0, stalled: false, queueNonEmpty: false } }).filter((f) => f.substate === "spec-draft");
  assert.equal(hasSpec.length, 0);
});

test("S7-4 返工/修 CI/冲突 finding → 正确 stage、prompt 与幂等键", async () => {
  const wtR = "D:/code/yangzhou-wt-20";
  const wtC = "D:/code/yangzhou-wt-9";
  const env = setup({ worktrees: [{ path: wtR, branch: "feat/YPJ-20-x" }, { path: wtC, branch: "feat/YPJ-9-x" }] });
  const ticketR = wipTicket("YPJ-20");
  const ticketC = { ...wipTicket("YPJ-9"), status: "In Review" };
  const snap = env.snapshot([ticketR, ticketC]);
  const findings = [
    { ticket: "YPJ-20", action: "wake-dev", substate: "qa-rework", key: "rework:YPJ-20:r1", detail: "QA 打回返工(r1)" },
    { ticket: "YPJ-9", action: "wake-dev", substate: "ci-red", key: "ci-red:9:sha9", detail: "PR #9 CI 红:web" },
  ];
  await executeActions(findings, env.ctx({ snapshot: snap }));
  assert.equal(env.spawns.length, 2);
  assert.equal(env.spawns[0].sessionId, "dev-YPJ-20");
  assert.match(env.spawns[0].prompt, /按 run 日志修 QA 打回返工\(r1\);修完重新 move QA 后退出/);
  assert.equal(env.spawns[1].sessionId, "dev-YPJ-9");
  assert.match(env.spawns[1].prompt, /只修 PR #9 CI 红:web;推同分支;票停 In Review/);
  assert.equal(env.state.actions["rework:YPJ-20:r1"].state, "done");
  assert.equal(env.state.actions["ci-red:9:sha9"].state, "done");
  await executeActions(findings, env.ctx({ snapshot: snap }));
  assert.equal(env.spawns.length, 2, "既有 key 幂等");

  const wtConflict = "D:/code/yangzhou-wt-19";
  const env2 = setup({ worktrees: [{ path: wtConflict, branch: "feat/YPJ-19-x" }] });
  const ticket = { ...wipTicket("YPJ-19"), status: "In Review" };
  const conf = [{ ticket: "YPJ-19", action: "wake-dev", substate: "conflict", key: "conflict:9:sha9", detail: "PR #9 冲突" }];
  await executeActions(conf, env2.ctx({ snapshot: env2.snapshot([ticket]) }));
  assert.equal(env2.spawns.length, 1);
  assert.match(env2.spawns[0].prompt, /只解 PR #9 冲突;rebase main → push 同分支;票停 In Review/);
});

test("S7-5 dry-run 零 spawn/零 next 改动;缺 worktree skipped 且保留 next", async () => {
  const wt = "D:/code/yangzhou-wt-30";
  const env = setup({ worktrees: [{ path: wt, branch: "feat/YPJ-30-x" }] });
  const ticket = wipTicket("YPJ-30");
  env.state.signals["YPJ-30"] = {
    specRound: 1, seenComments: ["x"], seenSlack: [], feedback: "",
    next: { action: "wake-dev", stage: "impl", ticket: "YPJ-30", round: 1, signalId: "c9", feedback: "", requestedAt: new Date(NOW).toISOString() },
  };
  const snap = env.snapshot([ticket]);
  const plan = planWakeFindings({ snapshot: snap, state: env.state });
  await executeActions(plan, env.ctx({ snapshot: snap, dryRun: true }));
  assert.equal(env.spawns.length, 0);
  assert.equal(env.state.signals["YPJ-30"].next.signalId, "c9");
  assert.equal(Object.keys(env.state.actions).length, 0);

  const envNoWt = setup({ worktrees: [] });
  envNoWt.state.signals["YPJ-30"] = env.state.signals["YPJ-30"];
  const plan2 = planWakeFindings({ snapshot: env.snapshot([ticket]), state: envNoWt.state });
  const res = await executeActions(plan2, envNoWt.ctx({ snapshot: env.snapshot([ticket]) }));
  assert.equal(envNoWt.spawns.length, 0);
  assert.equal(res.executed[0].status, "skipped");
  assert.equal(envNoWt.state.signals["YPJ-30"].next.signalId, "c9", "缺 worktree 保留 next 重试");
  assert.equal(await resolveTicketWorktree(envNoWt.ctx(), ticket), null);
});

test("S7-6 并发两票隔离:session/cwd/反馈/状态键互不串线", async () => {
  const env = setup({
    worktrees: [
      { path: "D:/code/yangzhou-wt-31", branch: "feat/YPJ-31-x" },
      { path: "D:/code/yangzhou-wt-32", branch: "feat/YPJ-32-x" },
    ],
  });
  const ticketA = wipTicket("YPJ-31");
  const ticketB = wipTicket("YPJ-32");
  env.state.signals["YPJ-31"] = {
    specRound: 2, seenComments: [], seenSlack: [], feedback: "A 的反馈",
    next: { action: "wake-dev", stage: "revise-spec", ticket: "YPJ-31", round: 2, signalId: "a1", feedback: "A 的反馈", requestedAt: new Date(NOW).toISOString() },
  };
  env.state.signals["YPJ-32"] = {
    specRound: 2, seenComments: [], seenSlack: [], feedback: "B 的反馈",
    next: { action: "wake-dev", stage: "revise-spec", ticket: "YPJ-32", round: 2, signalId: "b1", feedback: "B 的反馈", requestedAt: new Date(NOW).toISOString() },
  };
  const snap = env.snapshot([ticketA, ticketB]);
  const plan = planWakeFindings({ snapshot: snap, state: env.state });
  assert.equal(plan.length, 2);
  await executeActions(plan, env.ctx({ snapshot: snap }));
  assert.equal(env.spawns.length, 2);
  const bySession = Object.fromEntries(env.spawns.map((s) => [s.sessionId, s]));
  assert.equal(bySession["dev-YPJ-31"].cwd, "D:/code/yangzhou-wt-31");
  assert.equal(bySession["dev-YPJ-32"].cwd, "D:/code/yangzhou-wt-32");
  assert.match(bySession["dev-YPJ-31"].prompt, /A 的反馈/);
  assert.doesNotMatch(bySession["dev-YPJ-31"].prompt, /B 的反馈/);
  assert.match(bySession["dev-YPJ-32"].prompt, /B 的反馈/);
  assert.doesNotMatch(bySession["dev-YPJ-32"].prompt, /A 的反馈/);
  assert.equal(env.state.actions["wake-dev:YPJ-31:revise-spec:v2"].state, "done");
  assert.equal(env.state.actions["wake-dev:YPJ-32:revise-spec:v2"].state, "done");
  assert.equal(env.state.signals["YPJ-31"].next, null);
  assert.equal(env.state.signals["YPJ-32"].next, null);
  await executeActions(plan, env.ctx({ snapshot: snap }));
  assert.equal(env.spawns.length, 2, "重跑零新增");
});

test("S7-7 mt-<票>:审批后 prep(起 server/造数据/手测卡),通过后 clean(清数据/回滚/结论)", async () => {
  const wt = "D:/code/yangzhou-wt-40";
  const env = setup({ worktrees: [{ path: wt, branch: "feat/YPJ-40-x" }] });
  const ticket = { ...wipTicket("YPJ-40"), status: "Manual Test", branchFiles: [] };
  const snap = env.snapshot([ticket]);
  env.state.asks["mt-triage:YPJ-40"] = {
    id: 1, key: "mt-triage:YPJ-40", ticket: "YPJ-40", action: "mt-prep-request", substate: "mt-triage",
    tier: "ask", state: "approved", target: "YPJ-40（待分诊）", detail: "mt-triage", revert: "结束 mt-YPJ-40 会话",
  };
  const approved = await executeApprovedAsks(env.ctx({ snapshot: snap }));
  assert.equal(approved.length, 1);
  assert.equal(approved[0].status, "done");
  assert.equal(env.spawns.length, 1);
  assert.equal(env.spawns[0].sessionId, "mt-YPJ-40");
  assert.equal(env.spawns[0].cwd, wt);
  assert.match(env.spawns[0].prompt, /手测准备/);
  // MIANYANG-45:票带分支/sha 时提示词为 pin+版本校验,不再只是「起 server」
  assert.match(env.spawns[0].prompt, /pin 到 origin\/feat\/YPJ-40-x/);
  assert.match(env.spawns[0].prompt, /api\/version/);
  assert.match(env.spawns[0].prompt, /造数据\(数据命名带 YPJ-40\)/);
  assert.match(env.spawns[0].prompt, /手测卡/);
  assert.equal(env.state.actions[mtPrepKey("YPJ-40")].state, "done");
  assert.equal(env.state.asks["mt-triage:YPJ-40"].state, "executed");

  const cleanFinding = [{ ticket: "YPJ-40", action: "mt-clean", substate: "mt-clean", key: mtCleanKey("YPJ-40"), detail: "手测通过后清理" }];
  await executeActions(cleanFinding, env.ctx({ snapshot: env.snapshot([{ ...ticket, comments: [{ body: "通过" }] }]) }));
  assert.equal(env.spawns.length, 2);
  assert.equal(env.spawns[1].sessionId, "mt-YPJ-40", "复用同一 mt session");
  assert.equal(env.spawns[1].cwd, wt);
  assert.match(env.spawns[1].prompt, /手测清理/);
  assert.match(env.spawns[1].prompt, /清掉名称带 YPJ-40 的测试数据/);
  assert.match(env.spawns[1].prompt, /回滚 server/);
  assert.match(env.spawns[1].prompt, /手测结论/);
  assert.equal(env.state.actions[mtCleanKey("YPJ-40")].state, "done");
  await executeActions(cleanFinding, env.ctx({ snapshot: env.snapshot([{ ...ticket, comments: [{ body: "通过" }] }]) }));
  assert.equal(env.spawns.length, 2, "clean 幂等");
});

test("S7-8 runOnce 接线:state.signals.next 经 planWakeFindings 执行并记日志", async () => {
  const wt = "D:/code/yangzhou-wt-50";
  const env = setup({
    worktrees: [{ path: wt, branch: "feat/YPJ-50-x" }],
    tickets: [{ itemId: "i50", number: "YPJ-50", title: "t50", status: "In Progress", assignee: "老二", sprintId: "s1", blocked: false }],
    getItem: (id) => ({ itemId: id, number: "YPJ-50", title: "t50", status: "In Progress", gitRefs: [{ kind: "branch", ref: "feat/YPJ-50-x" }], assignedTo: "老二" }),
  });
  env.state.signals["YPJ-50"] = {
    specRound: 1, seenComments: [], seenSlack: [], lastCommentId: null, lastSignal: null, feedback: null, mtPassed: null,
    next: { action: "wake-dev", stage: "impl", ticket: "YPJ-50", round: 1, signalId: "c50", feedback: "", requestedAt: new Date(NOW).toISOString() },
  };
  saveState(env.cfg.automation.stateFile, env.state);
  const res = await runOnce({ cfg: env.cfg, adapters: env.adapters, opts: { once: true }, now: NOW, log: (s) => env.logs.push(s) });
  assert.equal(env.spawns.length, 1);
  assert.equal(env.spawns[0].sessionId, "dev-YPJ-50");
  assert.match(env.spawns[0].prompt, /spec v1 已通过,开始实现;验证绿 → push → move QA 后退出/);
  assert.ok(res.wakeFindings.some((f) => f.ticket === "YPJ-50" && f.action === "wake-dev"));
  assert.match(env.logs.join("\n"), /MIANYANG-27 会话:dev=1 mt=0/);
  const saved = JSON.parse(readFileSync(env.cfg.automation.stateFile, "utf8"));
  assert.equal(saved.signals["YPJ-50"].next, null);
  assert.equal(saved.actions["wake-dev:YPJ-50:impl:v1"].state, "done");
});

test("S7-9 MIANYANG-37:spawn 起不来 → 落 failed + Slack 告警,不写 done(pid 为空同样算失败)", async () => {
  const env = setup({ tickets: [wipTicket("YPJ-661")], worktrees: [{ path: "D:/wt-661", branch: "feat/YPJ-661-x" }] });
  const alerts = [];
  const failing = {
    ...env.adapters,
    agent: { buildCommand: () => ({}), spawnSession: async () => { throw new Error("spawn EINVAL"); } },
    notifier: { fetchThread: async () => [], send: async (m) => alerts.push(m) },
  };
  const finding = { scope: "ticket", ticket: "YPJ-661", substate: "spec-draft", action: "wake-dev", key: "wake-dev:YPJ-661:spec-draft:v1", stage: "spec-draft", round: 1, tier: "auto" };
  const ctx = env.ctx({ adapters: failing, dryRun: false });
  const r = await executeActions([finding], ctx);
  assert.equal(r.executed[0].status, "error");
  assert.match(r.executed[0].error, /EINVAL/);
  const key = "wake-dev:YPJ-661:spec-draft:v1";
  assert.equal(env.state.actions[key], undefined, "失败不许写 done");
  assert.equal(env.state.failed[key].attempts, 1);
  assert.match(env.state.failed[key].error, /EINVAL/);
  assert.equal(env.state.airborne[key], undefined);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].text, /YPJ-661/);
  assert.match(alerts[0].text, /boss reset wake-dev:YPJ-661:spec-draft:v1/);

  // 空 pid 也算失败
  const env2 = setup({ tickets: [wipTicket("YPJ-662")], worktrees: [{ path: "D:/wt-662", branch: "feat/YPJ-662-x" }] });
  const nullPid = { ...env2.adapters, agent: { buildCommand: () => ({}), spawnSession: async () => ({ pid: null }) } };
  const ctx2 = env2.ctx({ adapters: nullPid, dryRun: false });
  const r2 = await executeActions([{ ...finding, ticket: "YPJ-662", key: "wake-dev:YPJ-662:spec-draft:v1" }], ctx2);
  assert.equal(r2.executed[0].status, "error");
  assert.match(env2.state.failed["wake-dev:YPJ-662:spec-draft:v1"].error, /未返回 pid/);

  // 修好后重试:清 failed 并落 done
  const fixed = { ...env.adapters, notifier: failing.notifier };
  const ctx3 = env.ctx({ adapters: fixed, dryRun: false });
  const r3 = await executeActions([finding], ctx3);
  assert.equal(r3.executed[0].status, "done");
  assert.equal(env.state.failed[key], undefined);
  assert.ok(env.state.actions[key]);
});

// MIANYANG-60:重派(respawn: 键)不被 specStage 折叠 —— 原 wakeDevKey 已 done 也要能再 spawn
test("MIANYANG-60:respawn finding(stage=spec-draft)原键已 done 仍重派,pid 换代", async () => {
  const env = setup({
    tickets: [wipTicket(663, { branchFiles: ["docs/spec/0001-x.md"] })],
    worktrees: [{ path: `D:/code/yangzhou-wt-663`, branch: `feat/663-x` }],
    state: (() => {
      const s = emptyState();
      s.actions["wake-dev:663:spec-draft:v2"] = { at: NOW, result: "spawned 旧" };
      return s;
    })(),
  });
  const { wakeDev } = await import("./actions/wake-dev.mjs");
  const finding = {
    ticket: 663, action: "wake-dev", stage: "spec-draft",
    key: "respawn:dev-663:gen1", redeploy: true, detail: "会话已死亡",
  };
  const res = await wakeDev(env.ctx({ finding }));
  assert.equal(res.status, "done");
  assert.equal(env.spawns.length, 1, "respawn 不被 already-done 挡");
  assert.ok(env.spawns[0].prompt.includes("接着做别重写"));
  // 台账落了新 pid,且 done 键是 respawn 自身键
  assert.ok(env.state.sessions["dev-663"], "台账换代");
  const rows = ledgerLines(env.cfg.automation.ledgerFile).map((l) => JSON.parse(l));
  assert.ok(rows.some((r) => String(r.key).startsWith("respawn:dev-663")), "done 落 respawn 键");
});

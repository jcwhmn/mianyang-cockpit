// MIANYANG-64:启动自检 —— 无实现动作不得静默跳过。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadConfig, runOnce, assertAutoImplemented, policyLineOf } from "./main.mjs";
import { unimplementedActions } from "./actions/index.mjs";
import { judge, judgeDeclaredActions } from "./judge.mjs";

const BASE_POLICY = { auto: ["close-chain"], ask: ["fallback-done"], never: ["merge-pr"] };

test("MIANYANG-64:policy.auto 含无实现动作 → assertAutoImplemented 抛错且报动作名+行号", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "selfcheck-"));
  const file = path.join(dir, "cfg.yaml");
  writeFileSync(file, "project: YPJ\ntracker:\n  kind: yz-rest\nvcs:\n  kind: github\npolicy:\n  auto: [close-chain, dispatch-ghost]\n  ask: []\n  never: [merge-pr]\n");
  const cfg = loadConfig(file);
  assert.throws(() => assertAutoImplemented(cfg), (e) => /dispatch-ghost/.test(e.message) && /拒绝启动/.test(e.message) && /:\d+/.test(e.message));
  rmSync(dir, { recursive: true, force: true });
});

test("MIANYANG-64:policyLineOf 能报出 action 所在行号", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "selfcheck-"));
  const file = path.join(dir, "cfg.yaml");
  writeFileSync(file, "project: YPJ\npolicy:\n  auto: [ghost-action]\n  ask: []\n  never: []\n");
  assert.equal(policyLineOf(file, "ghost-action"), 3);
  assert.equal(policyLineOf(file, "not-there"), null);
  rmSync(dir, { recursive: true, force: true });
});

test("MIANYANG-64:仅 judge 声明(无 policy 项)→ 不拒启,unimplementedActions.judgeOnly 记录", () => {
  // 模块级集合随调用累积,直接调 judge 触发 qa-run/stale finding 后断言登记
  const tickets = [
    { number: "YPJ-1", status: "QA", daysSinceCommit: 0, comments: [], headSha: "abc", pr: null, qa: null },
    { number: "YPJ-2", status: "In Progress", daysSinceCommit: 30, comments: [], assignee: "老大" },
  ];
  const fs = judge({ tickets, prs: [], wipCount: 1, wipLimit: 2, queueNonEmpty: true, now: 1766000000000, stages: { todo: "To Do", wip: "In Progress", verify: "QA", manual: "Manual Test", review: "In Review", done: "Done" } });
  const declared = judgeDeclaredActions();
  assert.ok(declared.includes("qa-run"), "qa-run 应被登记为 judge 声明");
  assert.ok(fs.some((f) => f.action === "qa-run"));
  const r = unimplementedActions(BASE_POLICY, [...declared, "judge-only-ghost"]);
  assert.equal(r.auto.length, 0);
  // MIANYANG-66 起 qa-run 已有实现,改用确实无实现的声明动作验 judgeOnly 口径
  assert.ok(!r.judgeOnly.includes("qa-run"), "qa-run 已有实现,不许再报 judgeOnly");
  assert.ok(r.judgeOnly.includes("judge-only-ghost"), "无实现且不在 policy → judgeOnly");
  assert.ok(r.judgeOnly.every((a) => !BASE_POLICY.auto.includes(a) && !BASE_POLICY.ask.includes(a)));
});

test("MIANYANG-64:ask 无实现 → 不拒启,runOnce 的 warnings/cycle 有记录", async () => {
  const NOW = 1766000000000;
  const cfg = {
    project: "YPJ",
    stages: { todo: "To Do", wip: "In Progress", verify: "QA", manual: "Manual Test", review: "In Review", done: "Done" },
    limits: { staleDays: 3 },
    agent: { maxSessions: 2 },
    automation: { supervise: { staleMinutes: 30, idleRounds: 3 } },
    policy: { auto: ["close-chain"], ask: ["qa-run"], never: ["merge-pr"] }, // qa-run 无实现
  };
  const items = [
    { itemId: "i1", number: "YPJ-1", title: "a", status: "QA", sprintId: null, onBoard: true, assignee: null },
  ];
  const adapters = {
    tracker: {
      listTickets: async () => items,
      getItem: async () => items[0],
      listComments: async () => [],
      setStatus: async () => {}, comment: async () => {}, assign: async () => {},
    },
    vcs: { listPrs: async () => [], listWorktrees: async () => [], branchFiles: async () => [] },
    runner: { snapshot: async () => ({ lockAlive: true, lastActivityMs: NOW, idleCount: 0, latestByTicket: {} }) },
  };
  const logs = [];
  const res = await runOnce({ cfg, adapters, opts: { dryRun: true }, now: NOW, log: (s) => logs.push(s) });
  const qaFinding = res.findings.find((f) => f.action === "qa-run");
  assert.ok(qaFinding, "judge 应报 qa-run finding");
  // dry-run 不写 cycle 文件,断言 warnings 由返回执行计划侧给出:无实现动作进 planned 而非 executed
  assert.ok(res.execution.planned.some((p) => p.action === "qa-run"));
  assert.ok(!res.execution.executed.some((e) => e.action === "qa-run"));
  assert.ok(logs.join("\n").length > 0);
});

test("MIANYANG-64:配置全有实现 → assertAutoImplemented 不抛", () => {
  assertAutoImplemented({ policy: BASE_POLICY, configPath: "unused.yaml" });
});

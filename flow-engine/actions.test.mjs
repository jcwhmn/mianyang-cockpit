// MIANYANG-24:auto 动作三件 + 台账 + 幂等键(注入 stub)。
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { executeActions } from "./actions/index.mjs";
import { emptyState } from "./state.mjs";

const NOW = Date.parse("2026-12-25T10:00:00Z");
const ledgerLines = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean) : []);

function setup(extra = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-actions-"));
  const repoRoot = path.join(dir, "repo");
  const worktreeRoot = path.join(dir, "wt");
  mkdirSync(repoRoot, { recursive: true });
  const cfg = {
    project: "YPJ",
    stages: { todo: "To Do", wip: "In Progress", verify: "QA", manual: "Manual Test", review: "In Review", done: "Done" },
    vcs: { repo: "o/r", repoRoot, mainBranch: "main" },
    agent: { worktreeRoot },
    automation: { stateFile: path.join(dir, "state.json"), ledgerFile: path.join(dir, "actions.jsonl") },
    policy: { auto: ["create-pr", "close-chain", "worktree-clean"], ask: [], never: ["merge-pr"] },
    ...extra.cfg,
  };
  const state = emptyState();
  const logs = [];
  const calls = { worktreeRemove: [], worktreePrune: 0, deleteRemoteBranch: [], createPr: [], setStatus: [], pullMain: 0 };
  const adapters = {
    tracker: {
      listTickets: async () => extra.ticketsList ?? [],
      getItem: async (id) => extra.getItem?.(id) ?? { itemId: id, number: "YPJ-1", status: "Done" },
      listActivity: async () => extra.activities ?? [{ kind: "github_status_changed", newValue: "Done(pr_merged pr #9 url)" }],
      setStatusByName: async (id, name) => { calls.setStatus.push([id, name]); },
      listComments: async () => [],
    },
    vcs: {
      pullMain: async () => { calls.pullMain++; return extra.pullMain ?? { ok: true }; },
      listWorktrees: async () => extra.worktrees ?? [],
      branchRemoteSha: async () => extra.remoteSha ?? "abc123",
      deleteRemoteBranch: async (b) => { calls.deleteRemoteBranch.push(b); },
      worktreeRemove: async (p) => { calls.worktreeRemove.push(p); },
      worktreePrune: async () => { calls.worktreePrune++; },
      findOpenPr: async () => extra.existingPr ?? null,
      createPr: async (opts) => {
        calls.createPr.push(opts);
        assert.ok(existsSync(opts.bodyFile), "body 文件应存在");
        return { number: 77, url: "https://github.com/o/r/pull/77", headRefName: opts.head, headSha: "abc" };
      },
    },
  };
  const ctx = (snapshot, extraCtx = {}) => ({
    cfg,
    adapters: {
      ...adapters,
      ...(extraCtx.adapters ?? {}),
      vcs: {
        ...adapters.vcs,
        ...(extraCtx.worktrees ? { listWorktrees: async () => extraCtx.worktrees } : {}),
        ...(extraCtx.adapters?.vcs ?? {}),
      },
    },
    snapshot,
    state,
    ledgerFile: cfg.automation.ledgerFile,
    now: NOW,
    log: (s) => logs.push(s),
    dryRun: false,
    ...extraCtx,
  });
  return { dir, cfg, state, calls, logs, ctx, repoRoot, worktreeRoot };
}

test("AC1:create-pr 建 PR→回读→台账 revert→重跑幂等零重复", async () => {
  const env = setup();
  const ticket = { number: "YPJ-1", title: "标题", status: "In Review", branch: "feat/YPJ-1-x", headSha: "abc", itemId: "i1" };
  const finding = { ticket: "YPJ-1", action: "create-pr", key: "pr:YPJ-1:abc" };
  const r1 = await executeActions([finding], env.ctx({ tickets: [ticket] }));
  assert.equal(r1.executed[0].status, "done");
  assert.equal(env.calls.createPr.length, 1);
  assert.equal(env.calls.createPr[0].title, "YPJ-1: 标题");
  let lines = ledgerLines(env.cfg.automation.ledgerFile);
  assert.equal(lines.length, 1);
  const row = JSON.parse(lines[0]);
  assert.equal(row.key, "pr:YPJ-1:abc");
  assert.equal(row.result, "created #77 https://github.com/o/r/pull/77");
  assert.equal(row.revert, "gh pr close 77 --repo o/r");
  assert.equal(env.state.actions["pr:YPJ-1:abc"].state, "done");

  const r2 = await executeActions([finding], env.ctx({ tickets: [ticket] }));
  assert.equal(r2.executed[0].status, "done");
  assert.equal(env.calls.createPr.length, 1, "幂等命中不再建 PR");
  assert.equal(ledgerLines(env.cfg.automation.ledgerFile).length, 1, "台账不增行");
});

test("AC2:create-pr 已有 open PR 不重复建", async () => {
  const env = setup({ existingPr: { number: 5, url: "u" } });
  const ticket = { number: "YPJ-1", title: "t", status: "In Review", branch: "feat/YPJ-1-x", headSha: "abc", itemId: "i1" };
  const r = await executeActions([{ ticket: "YPJ-1", action: "create-pr", key: "pr:YPJ-1:abc" }], env.ctx({ tickets: [ticket] }));
  assert.equal(r.executed[0].status, "done");
  assert.equal(env.calls.createPr.length, 0);
  const row = JSON.parse(ledgerLines(env.cfg.automation.ledgerFile)[0]);
  assert.match(row.result, /existing #5/);
});

test("AC3:close-chain 六步全自动 + 台账 6 行 + 重跑幂等零新增", async () => {
  const env = setup();
  const wtPath = `${env.worktreeRoot}-1`;
  mkdirSync(wtPath, { recursive: true });
  const ticket = { number: "YPJ-1", title: "t", itemId: "i1", status: "Done", branch: "feat/YPJ-1-x", parentItemId: null };
  const snapshot = { tickets: [{ ...ticket, pr: { number: 9, state: "MERGED", headRefName: "feat/YPJ-1-x", headSha: "sha9" } }] };
  const finding = { ticket: "YPJ-1", action: "close-chain", key: "close:9:2" };
  const r1 = await executeActions([finding], env.ctx(snapshot, { worktrees: [{ path: wtPath, branch: "feat/YPJ-1-x" }] }));
  assert.equal(r1.executed[0].status, "done");
  const lines = ledgerLines(env.cfg.automation.ledgerFile);
  assert.equal(lines.length, 6);
  const rows = lines.map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((r) => r.key), ["close:9:1", "close:9:2", "close:9:3", "close:9:4", "close:9:5", "close:9:6"]);
  assert.equal(rows[1].result, "deleted feat/YPJ-1-x");
  assert.equal(rows[1].revert, "git push origin abc123:refs/heads/feat/YPJ-1-x");
  assert.equal(rows[2].result, "ticket-done");
  assert.equal(rows[3].result, "no-parent");
  assert.equal(rows[4].result, `removed ${wtPath}`);
  assert.match(rows[4].revert, /git worktree add/);
  assert.equal(rows[5].result, "no-mailbox");
  assert.deepEqual(env.calls.deleteRemoteBranch, ["feat/YPJ-1-x"]);
  assert.deepEqual(env.calls.worktreeRemove, [wtPath]);
  assert.equal(env.calls.worktreePrune, 1);

  const r2 = await executeActions([finding], env.ctx(snapshot, { worktrees: [{ path: wtPath, branch: "feat/YPJ-1-x" }] }));
  assert.equal(r2.executed[0].status, "done");
  assert.equal(ledgerLines(env.cfg.automation.ledgerFile).length, 6, "重跑零新增");
  assert.equal(env.calls.deleteRemoteBranch.length, 1);
});

test("AC4:close-chain 断 webhook(票未 Done)→ ask 不自动 move,台账记 webhook 未推", async () => {
  const env = setup({ getItem: async () => ({ itemId: "i1", number: "YPJ-1", status: "In Review" }), activities: [] });
  const ticket = { number: "YPJ-1", itemId: "i1", status: "In Review", branch: "feat/YPJ-1-x", parentItemId: null };
  const snapshot = { tickets: [{ ...ticket, pr: { number: 9, state: "MERGED", headRefName: "feat/YPJ-1-x", headSha: "sha9" } }] };
  await executeActions([{ ticket: "YPJ-1", action: "close-chain", key: "close:9:3" }], env.ctx(snapshot, { worktrees: [] }));
  const rows = ledgerLines(env.cfg.automation.ledgerFile).map((l) => JSON.parse(l));
  const step3 = rows.find((r) => r.key === "close:9:3");
  assert.equal(step3.result, "ask:webhook 未推");
  assert.equal(step3.revert, 'yz items move YPJ-1 "In Review"');
  assert.equal(env.calls.setStatus.length, 0, "不自动 move 票");
});

test("AC5:close-chain 扫父票:子票全 Done → 父票 Done + revert 原状态", async () => {
  const env = setup({
    ticketsList: [
      { itemId: "p1", number: "YPJ-10", status: "In Progress", parentItemId: null },
      { itemId: "i1", number: "YPJ-1", status: "Done", parentItemId: "p1" },
    ],
  });
  const ticket = { number: "YPJ-1", itemId: "i1", status: "Done", branch: "feat/YPJ-1-x", parentItemId: "p1" };
  const snapshot = { tickets: [{ ...ticket, pr: { number: 9, state: "MERGED", headRefName: "feat/YPJ-1-x", headSha: "sha9" } }] };
  await executeActions([{ ticket: "YPJ-1", action: "close-chain", key: "close:9:4" }], env.ctx(snapshot, { worktrees: [] }));
  const row = ledgerLines(env.cfg.automation.ledgerFile).map((l) => JSON.parse(l)).find((r) => r.key === "close:9:4");
  assert.equal(row.result, "parent YPJ-10 → Done");
  assert.equal(row.revert, 'yz items move YPJ-10 "In Progress"');
  assert.deepEqual(env.calls.setStatus, [["p1", "Done"]]);
});

test("AC6:worktree-clean 清理根目录下 worktree;越界路径跳过;幂等", async () => {
  const env = setup();
  const wtPath = `${env.worktreeRoot}-214`;
  mkdirSync(wtPath, { recursive: true });
  const ticket = { number: "YPJ-214", itemId: "i214", status: "Done", branch: "feat/YPJ-214-x", pr: null };
  const finding = { ticket: "YPJ-214", action: "worktree-clean", key: "worktree-clean:YPJ-214" };
  const r = await executeActions([finding], env.ctx({ tickets: [ticket] }, { worktrees: [{ path: wtPath, branch: "feat/YPJ-214-x" }] }));
  assert.equal(r.executed[0].status, "done");
  const row = JSON.parse(ledgerLines(env.cfg.automation.ledgerFile)[0]);
  assert.equal(row.key, "worktree-clean:YPJ-214");
  assert.equal(row.result, `removed ${wtPath}`);
  assert.equal(env.calls.worktreeRemove.length, 1);

  const outside = path.join(tmpdir(), "not-our-wt");
  const env2 = setup();
  const r2 = await executeActions([finding], env2.ctx({ tickets: [ticket] }, { worktrees: [{ path: outside, branch: "feat/YPJ-214-x" }] }));
  assert.equal(r2.executed[0].status, "skipped");
  assert.equal(env2.calls.worktreeRemove.length, 0);
  assert.equal(ledgerLines(env2.cfg.automation.ledgerFile).length, 0, "跳过不写台账/不标 done");
});

test("AC7:ask/never 只列计划不执行", async () => {
  const env = setup();
  const findings = [
    { ticket: "YPJ-1", action: "merge-pr", key: "merge:1:abc" },
    { ticket: "YPJ-2", action: "rerun-ci", key: "ci-flake:1:r" },
  ];
  const r = await executeActions(findings, env.ctx({ tickets: [] }, { adapters: { vcs: {} }, state: env.state }));
  assert.equal(r.executed.length, 0);
  assert.equal(r.planned.length, 2);
  assert.equal(r.planned.find((p) => p.action === "merge-pr").tier, "never");
  assert.equal(r.planned.find((p) => p.action === "rerun-ci").tier, "ask");
  assert.equal(ledgerLines(env.cfg.automation.ledgerFile).length, 0);
});

test("MIANYANG-41:⑤ worktree 被占用 → 跳过不落 failed,释放后下轮自动完成", async () => {
  const env = setup();
  const wtPath = `${env.worktreeRoot}-1`;
  const ticket = { number: "YPJ-1", title: "t", itemId: "i1", status: "Done", branch: "feat/YPJ-1-x", parentItemId: null };
  const snapshot = { tickets: [{ ...ticket, pr: { number: 9, state: "MERGED", headRefName: "feat/YPJ-1-x", headSha: "sha9" } }] };
  const finding = { ticket: "YPJ-1", action: "close-chain", key: "close:9:5" };
  const busyVcs = null; // 占用 stub 改为就地处 c1.adapters(见下)
  const c1 = env.ctx(snapshot, { worktrees: [{ path: wtPath, branch: "feat/YPJ-1-x" }] });
  // 就地覆盖 vcs(setup 的 ...extraCtx 会整体覆盖 adapters,不能从 extraCtx 传)
  c1.adapters = {
    ...c1.adapters,
    vcs: {
      ...c1.adapters.vcs,
      worktreeRemove: async () => { throw new Error("fatal: 'x' is used by worktree / is being used by another process (EBUSY)"); },
      worktreePrune: async () => { throw new Error("prune 不应在占用时被调"); },
    },
  };
  const r1 = await executeActions([finding], c1);
  assert.equal(r1.executed[0].status, "done", `整体不报 error:${r1.executed[0].error ?? ""}`);
  assert.ok(env.logs.some((l) => l.includes("skip worktree 占用中")), "占用 → 跳过日志");
  assert.equal(Object.keys(env.state.failed).length, 0, "不落 failed(不留僵尸)");
  assert.ok(!ledgerLines(env.cfg.automation.ledgerFile).some((l) => l.includes("close:9:5")), "跳过不写台账(下次重跑)");

  await executeActions([finding], env.ctx(snapshot, { worktrees: [{ path: wtPath, branch: "feat/YPJ-1-x" }] }));
  const rows2 = ledgerLines(env.cfg.automation.ledgerFile).map((l) => JSON.parse(l));
  const step5b = rows2.filter((x) => x.key === "close:9:5").pop();
  assert.equal(step5b.result, `removed ${wtPath}`, "释放后重跑成功");
});

// MIANYANG-87:spec 就绪待人工 → 票面同步写 comment(不只发 Slack 卡片,卡片会被通知流淹没)
test("MIANYANG-87:spec-card ask 首次登记 → 票面写『等人工过目』comment,重跑不重复写", async () => {
  const env = setup({ cfg: { policy: { auto: [], ask: ["spec-card"], never: ["merge-pr"] } } });
  const comments = [];
  const sent = [];
  const ticket = { number: "YPJ-9", itemId: "i9", status: "In Progress", branch: "feat/YPJ-9-dev" };
  const finding = {
    ticket: "YPJ-9", action: "spec-card", key: "spec:YPJ-9:v1", substate: "spec-pending-review",
    detail: "spec v1 待过目(分支无实现 commit)", impact: "0427-x.md(branch@abc123)\n目的:候选排序\n非目标:落笔",
  };
  const adapters = {
    tracker: { comment: async (itemId, body) => { comments.push([itemId, body]); } },
    notifier: { send: async () => { sent.push(1); return { ts: "1.2", channel: "C1" }; } },
  };
  const ctx = env.ctx({ tickets: [ticket] }, { adapters });

  const r1 = await executeActions([finding], ctx);
  assert.equal(r1.cards.length, 1, "应发 1 张卡");
  assert.equal(comments.length, 1, "应写 1 条票面 comment");
  const [itemId, body] = comments[0];
  assert.equal(itemId, "i9");
  assert.match(body, /spec 就绪 · 等人工过目/);
  assert.match(body, /YPJ-9/);
  assert.match(body, /spec 通过/);
  assert.match(body, /spec 打回/);
  assert.match(body, /候选排序/, "应带 spec 摘要");

  // 同 finding 重跑:卡片与 comment 都不重复
  await executeActions([finding], env.ctx({ tickets: [ticket] }, { adapters }));
  assert.equal(comments.length, 1, "重跑不应重复写 comment");
  assert.equal(sent.length, 1, "重跑不应重复发卡");
});

test("MIANYANG-87:非 spec-card 的 ask 不写票面 comment", async () => {
  const env = setup({ cfg: { policy: { auto: [], ask: ["rerun-ci"], never: [] } } });
  const comments = [];
  const adapters = {
    tracker: { comment: async (itemId, body) => { comments.push([itemId, body]); } },
    notifier: { send: async () => ({ ts: "1.3", channel: "C1" }) },
  };
  await executeActions(
    [{ ticket: "YPJ-9", action: "rerun-ci", key: "ci-flake:9:run", substate: "ci-flake", detail: "基建红" }],
    env.ctx({ tickets: [{ number: "YPJ-9", itemId: "i9" }] }, { adapters }),
  );
  assert.deepEqual(comments, []);
});

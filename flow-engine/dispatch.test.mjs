// MIANYANG-33(spec flow-engine-S8-boss-cli.md §2/§4):dispatch 真值表 + CLI 解析 + 幂等。
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { dispatchTicket, selectDispatchCandidate, sortByBoard, worktreePathFor } from "./actions/dispatch.mjs";
import { parseBossArgs } from "./cli.mjs";
import { emptyState, isDone } from "./state.mjs";

const cfg = {
  stages: { todo: "To Do", wip: "In Progress", done: "Done" },
  agent: { worktreeRoot: "D:/code/yangzhou-wt", maxSessions: 2 },
  vcs: { headPrefix: "feat/", mainBranch: "main" },
};

const vcs = (worktrees = []) => ({ listWorktrees: async () => worktrees, fetchBranch: async () => {}, worktreeAdd: async () => {} });
const snapshotOf = (tickets) => ({ tickets });

const ticket = (o = {}) => ({
  number: "YPJ-700", status: "To Do", blocked: false, blockedBy: [], boardOrder: 1, onBoard: true,
  gitRefs: [], itemId: "id-700", ...o,
});

const ctxOf = (extras = {}) => ({
  cfg,
  state: emptyState(),
  log: () => {},
  saveState: () => {},
  // MIANYANG-48:Windows 上 Node 写 "nul" 会真生成文件残留,改用 tmpdir 一次性丢弃
  ledgerFile: mkdtempSync(path.join(tmpdir(), "flow-disp-")) + path.sep + "ignored.jsonl",
  now: Date.now(),
  adapters: { vcs: vcs(), tracker: {} },
  ...extras,
});

test("D1 看板序:boardOrder 升序,null 最后,同序按票号", () => {
  const sorted = sortByBoard([
    ticket({ number: "YPJ-720", boardOrder: null }),
    ticket({ number: "YPJ-702", boardOrder: 5 }),
    ticket({ number: "YPJ-701", boardOrder: 2 }),
    ticket({ number: "YPJ-710", boardOrder: 5 }),
  ]).map((t) => t.number);
  assert.deepEqual(sorted, ["YPJ-701", "YPJ-702", "YPJ-710", "YPJ-720"]);
});

test("D2 挑票:跳过 blocked 与 blockedBy 非空", async () => {
  const sel = await selectDispatchCandidate(
    snapshotOf([
      ticket({ number: "YPJ-701", boardOrder: 1, blocked: true }),
      ticket({ number: "YPJ-702", boardOrder: 2, blockedBy: [{ number: "YPJ-1" }] }),
      ticket({ number: "YPJ-703", boardOrder: 3 }),
    ]),
    { cfg, ctx: { adapters: { vcs: vcs() } } },
  );
  assert.equal(sel.ticket.number, "YPJ-703");
});

test("D3 挑票:跳过已有分支或 worktree 的票", async () => {
  const sel = await selectDispatchCandidate(
    snapshotOf([
      ticket({ number: "YPJ-701", boardOrder: 1, gitRefs: [{ kind: "branch", ref: "feat/YPJ-701-x" }] }),
      ticket({ number: "YPJ-702", boardOrder: 2 }),
    ]),
    { cfg, ctx: { adapters: { vcs: vcs([{ path: "D:/code/yangzhou-wt-702", branch: "whatever" }]) } } },
  );
  assert.equal(sel.skip, "no-candidate");
});

test("D4 挑票:WIP 已满拒绝", async () => {
  const sel = await selectDispatchCandidate(
    snapshotOf([
      ticket({ number: "YPJ-701", status: "In Progress" }),
      ticket({ number: "YPJ-702", status: "In Progress" }),
      ticket({ number: "YPJ-703", status: "To Do", boardOrder: 1 }),
    ]),
    { cfg, ctx: { adapters: { vcs: vcs() } } },
  );
  assert.equal(sel.skip, "wip-full");
});

test("D5 挑票:只考虑 To Do(onBoard=false 不影响);无 worktreeRoot 直接拒绝", async () => {
  const sel = await selectDispatchCandidate(
    snapshotOf([ticket({ number: "YPJ-701", status: "In Review" }), ticket({ number: "YPJ-702", onBoard: false })]),
    { cfg, ctx: { adapters: { vcs: vcs() } } },
  );
  assert.equal(sel.ticket.number, "YPJ-702");
  const none = await selectDispatchCandidate(snapshotOf([ticket({ number: "YPJ-701", status: "In Review" })]), {
    cfg,
    ctx: { adapters: { vcs: vcs() } },
  });
  assert.equal(none.skip, "no-candidate");
  const noRoot = await selectDispatchCandidate(snapshotOf([ticket()]), { cfg: { ...cfg, agent: {} } });
  assert.equal(noRoot.skip, "no-worktree-root");
});

test("D6 dispatchTicket 五步顺序 + 幂等键落 done + revert 文案", async () => {
  const calls = [];
  const ctx = ctxOf({
    adapters: {
      vcs: {
        listWorktrees: async () => [],
        fetchBranch: async (b) => calls.push(`fetch:${b}`),
        worktreeAdd: async ({ path: p, branch }) => calls.push(`add:${p}:${branch}`),
      },
      tracker: {
        createBranch: async (n, b, base) => calls.push(`branch:${n}:${b}:${base}`),
        assign: async (id, name) => calls.push(`assign:${id}:${name}`),
        setStatusByName: async (id, st) => calls.push(`status:${id}:${st}`),
      },
    },
  });
  const t = ticket({ number: "YPJ-703", itemId: "id-703" });
  const res = await dispatchTicket(ctx, { ticket: t, assign: "老二" });
  assert.equal(res.status, "done");
  assert.deepEqual(calls, [
    "branch:YPJ-703:feat/YPJ-703-dev:main",
    "fetch:feat/YPJ-703-dev",
    "add:D:/code/yangzhou-wt-703:feat/YPJ-703-dev",
    "assign:id-703:老二",
    "status:id-703:In Progress",
  ]);
  assert.ok(isDone(ctx.state, "dispatch:YPJ-703"));
  assert.match(res.revert, /yz items move YPJ-703 "To Do"/);
  const again = await dispatchTicket(ctx, { ticket: t });
  assert.equal(again.cached, true);
  assert.equal(calls.length, 5);
});

test("D7 worktreePathFor 用票号尾数", () => {
  assert.equal(worktreePathFor(cfg, "YPJ-703"), "D:/code/yangzhou-wt-703");
  assert.equal(worktreePathFor({ agent: {} }, "YPJ-703"), null);
});

test("C1 parseBossArgs:verb/参数/开关", () => {
  const a = parseBossArgs(["dispatch", "--dry-run", "--only", "YPJ-9", "--assign", "老二", "--config", "x.yaml"]);
  assert.deepEqual(
    { verb: a.verb, dryRun: a.dryRun, only: a.only, assign: a.assign, config: a.config },
    { verb: "dispatch", dryRun: true, only: "YPJ-9", assign: "老二", config: "x.yaml" },
  );
  const b = parseBossArgs(["comment", "YPJ-656", "spec", "通过"]);
  assert.equal(b.verb, "comment");
  assert.deepEqual(b.args, ["YPJ-656", "spec", "通过"]);
  assert.equal(parseBossArgs([]).usage, true);
  assert.equal(parseBossArgs(["nope"]).usage, true);
  assert.equal(parseBossArgs(["--help"]).usage, true);
});
test("D8 MIANYANG-37:--only 显式重试不被已建分支/worktree 挡住;自动挑票口径不变", async () => {
  const withBranch = snapshotOf([ticket({ number: "YPJ-657", gitRefs: [{ kind: "branch", ref: "feat/YPJ-657-dev" }] })]);
  // 自动挑票(无 --only)仍然跳过
  const auto = await selectDispatchCandidate(withBranch, { cfg, opts: {} });
  assert.equal(auto.skip, "no-candidate");
  // --only 放行
  const only = await selectDispatchCandidate(withBranch, { cfg, opts: { only: "YPJ-657" } });
  assert.equal(only.ticket?.number, "YPJ-657");
  // worktree 已存在也不再挡 --only
  const withWt = ctxOf({ adapters: { vcs: vcs([{ path: "D:/code/yangzhou-wt-657", branch: "feat/YPJ-657-dev" }]), tracker: {} } });
  const only2 = await selectDispatchCandidate(snapshotOf([ticket({ number: "YPJ-657" })]), { cfg, opts: { only: "YPJ-657" }, ctx: withWt });
  assert.equal(only2.ticket?.number, "YPJ-657");
});

test("D9 MIANYANG-37:createBranch 409 / worktree already exists 视作已建(幂等放行)", async () => {
  const calls = [];
  const ctx = ctxOf({
    adapters: {
      vcs: {
        listWorktrees: async () => [],
        fetchBranch: async (b) => calls.push(`fetch:${b}`),
        worktreeAdd: async () => {
          throw new Error("fatal: 'D:/code/yangzhou-wt-658' already exists");
        },
      },
      tracker: {
        createBranch: async () => {
          throw new Error("yz items branch YPJ-658 feat/YPJ-658-dev --base main 失败: [POST /api/items/x/branches] 409:分支已存在(server=http://localhost:8080)");
        },
        setStatusByName: async () => calls.push("status"),
      },
    },
  });
  const res = await dispatchTicket(ctx, { ticket: ticket({ number: "YPJ-658", itemId: "id-658" }) });
  assert.equal(res.status, "done");
  assert.deepEqual(calls, ["fetch:feat/YPJ-658-dev", "status"]);
  // 真失败(非 409)仍然抛错并落 failed
  const bad = ctxOf({
    adapters: {
      vcs: vcs(),
      tracker: {
        createBranch: async () => {
          throw new Error("spawn EINVAL");
        },
        setStatusByName: async () => {},
      },
    },
  });
  await assert.rejects(() => dispatchTicket(bad, { ticket: ticket({ number: "YPJ-659" }) }), /EINVAL/);
  assert.equal(bad.state.failed["dispatch:YPJ-659"].attempts, 1);
  assert.equal(bad.state.airborne["dispatch:YPJ-659"], undefined);
});

test("C2 parseBossArgs:reset verb 与 key 参数", () => {
  const a = parseBossArgs(["reset", "dispatch:YPJ-657", "wake-dev:YPJ-661:spec-draft:v1"]);
  assert.equal(a.verb, "reset");
  assert.deepEqual(a.args, ["dispatch:YPJ-657", "wake-dev:YPJ-661:spec-draft:v1"]);
  assert.equal(a.usage, undefined);
});

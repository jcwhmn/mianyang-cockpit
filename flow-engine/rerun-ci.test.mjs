// MIANYANG-84:rerun-ci —— CI 基建红自动重跑(gh run rerun);幂等沿用 ciFlakeKey;失败落 state.failed。
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { rerunCi } from "./actions/rerun-ci.mjs";
import { createVcs } from "./adapters/vcs-github.mjs";
import { ciFlakeKey, emptyState, isDone } from "./state.mjs";

const RUN = "12345";

function setup({ pr = { checksRunId: RUN }, rerunImpl } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-rerunci-"));
  const calls = [];
  const vcs = rerunImpl
    ? { rerunCi: rerunImpl }
    : createVcs(
        { vcs: { repo: "o/r" } },
        {
          exec: async (cmd, args) => {
            calls.push([cmd, ...args]);
            return { stdout: "" };
          },
        },
      );
  const state = emptyState();
  const ctx = {
    cfg: {},
    state,
    now: Date.parse("2026-12-28T10:00:00Z"),
    dryRun: false,
    log: () => {},
    saveState: () => {},
    ledgerFile: path.join(dir, "ledger.jsonl"),
    adapters: { vcs },
    snapshot: { tickets: [{ number: "YPJ-7", pr }] },
    finding: {
      ticket: "YPJ-7",
      action: "rerun-ci",
      key: ciFlakeKey(7, RUN),
      substate: "ci-flake",
      detail: "PR #7 基建红(可 rerun)",
    },
  };
  return { ctx, state, calls };
}

test("84-rerunCi:调 gh run rerun 带 runId+repo;写台账并记 revert", async () => {
  const { ctx, state, calls } = setup();
  const r = await rerunCi(ctx);
  assert.equal(r.status, "done");
  assert.deepEqual(calls[0], ["gh", "run", "rerun", RUN, "--repo", "o/r"]);
  assert.ok(isDone(state, ciFlakeKey(7, RUN)), "幂等键落 done");
  assert.match(state.actions[ciFlakeKey(7, RUN)].revert, /gh run cancel 12345/);
});

test("84-幂等:同键复跑 cached,不重复触发 rerun", async () => {
  const { ctx, calls } = setup();
  await rerunCi(ctx);
  const again = await rerunCi(ctx);
  assert.ok(again.cached);
  assert.equal(calls.length, 1, "不得重跑");
});

test("84-失败:gh 报错 → 抛 + 落 state.failed(不静默)", async () => {
  const { ctx, state } = setup({
    rerunImpl: async () => {
      throw new Error("gh run rerun 失败: run is already running");
    },
  });
  await assert.rejects(() => rerunCi(ctx), /already running/);
  assert.ok(state.failed?.[ciFlakeKey(7, RUN)], "失败必须落 state.failed");
});

test("84-无 runId:skipped 且不调 rerun(不猜)", async () => {
  const { ctx, calls } = setup({ pr: { checksRunId: null } });
  const r = await rerunCi(ctx);
  assert.equal(r.status, "skipped");
  assert.equal(r.reason, "no-run-id");
  assert.equal(calls.length, 0);
});
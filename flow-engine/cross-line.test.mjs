// MIANYANG-46:Done 门禁 —— judge 报红回灌 / fallback-done 机械路径闸门 / cross-line-status 执行器。
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { judge } from "./judge.mjs";
import { crossLineStatus } from "./actions/cross-line.mjs";
import { fallbackDone } from "./actions/fallback-done.mjs";

const NOW = Date.parse("2026-12-25T10:00:00Z");
const base = (tickets, extra = {}) => ({
  now: new Date(NOW).toISOString(),
  stages: { todo: "To Do", wip: "In Progress", verify: "QA", manual: "Manual Test", review: "In Review", done: "Done" },
  limits: { staleDays: 3, ciHangMinutes: 30 },
  tickets,
  qa: { lockAlive: true, idleCount: 0, stalled: false, queueNonEmpty: false },
  ...extra,
});
const ticket = (p) => ({ number: "YPJ-22", title: "t", status: "Done", comments: [], ...p });

function env(ticketOver = {}, freshStatus = "Done") {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-xline-"));
  const statusWrites = [];
  const snapshot = {
    tickets: [{
      number: "YPJ-22", itemId: "item-22", status: "Done",
      pr: { number: 622, state: "OPEN", headSha: "sha622" },
      ...ticketOver,
    }],
  };
  const ctx = (extra = {}) => ({
    cfg: { stages: { todo: "To Do", wip: "In Progress", review: "In Review", done: "Done" } },
    snapshot,
    state: {},
    ledgerFile: path.join(dir, "ledger.jsonl"),
    now: NOW,
    dryRun: false,
    log: () => {},
    saveState: () => {},
    adapters: {
      tracker: {
        getItem: async () => ({ status: freshStatus }),
        setStatusByName: async (id, name) => statusWrites.push([id, name]),
      },
    },
    ...extra,
  });
  return { ctx, statusWrites, snapshot };
}

test("46-judge:Done+PR OPEN → P1 dual-truth 带回灌 revert;MERGED 不报", () => {
  const f = judge(base([ticket({ pr: { number: 622, state: "OPEN" } })]));
  const dual = f.find((x) => x.substate === "dual-truth");
  assert.equal(dual.priority, "P1");
  assert.equal(dual.action, "cross-line-status");
  assert.match(dual.revert, /yz items move YPJ-22 "In Review"/);
  const merged = judge(base([ticket({ pr: { number: 622, state: "MERGED" } })]));
  assert.ok(!merged.some((x) => x.substate === "dual-truth"));
});

test("46-gate:fallback-done 在 snapshot PR 非 MERGED 时跳过,不动状态", async () => {
  const { ctx, statusWrites } = env({ pr: { number: 622, state: "OPEN" } });
  const r = await fallbackDone(ctx({ finding: { ticket: "YPJ-22", key: "k1", action: "fallback-done" }, tier: "ask" }));
  assert.equal(r.status, "skipped");
  assert.equal(r.reason, "pr-not-merged");
  assert.deepEqual(statusWrites, []);
});

test("46-exec:cross-line-status 同意后报回 In Review;PR 已合/not-done 跳过", async () => {
  const a = env();
  const ok = await crossLineStatus(a.ctx({ finding: { ticket: "YPJ-22", action: "cross-line-status", key: "cross-line:22:622" }, tier: "ask" }));
  assert.equal(ok.status, "done");
  assert.match(ok.result, /In Review/);
  assert.match(ok.revert, /"Done"/);
  assert.deepEqual(a.statusWrites, [["item-22", "In Review"]]);

  const b = env({ pr: { number: 622, state: "MERGED" } });
  const merged = await crossLineStatus(b.ctx({ finding: { ticket: "YPJ-22", key: "k2" }, tier: "ask" }));
  assert.equal(merged.status, "skipped");
  assert.equal(merged.reason, "pr-merged-now");

  const c = env({}, "In Review");
  const notDone = await crossLineStatus(c.ctx({ finding: { ticket: "YPJ-22", key: "k3" }, tier: "ask" }));
  assert.equal(notDone.status, "skipped");
  assert.equal(notDone.reason, "not-done-anymore");
});

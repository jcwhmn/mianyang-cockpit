// MIANYANG-38:spec 卡 —— tier 不降 never / 卡片带摘要 / 同意回执 → spec approved + wake-dev(impl) 幂等。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { formatAskCard, resolveAskTier } from "./ask-cards.mjs";
import { specSummary } from "./judge.mjs";
import { revertForFinding } from "./actions/index.mjs";
import { specCard } from "./actions/spec-card.mjs";
import { emptyState, isDone, specKey, wakeDevKey } from "./state.mjs";

const NOW = Date.parse("2026-12-26T10:00:00Z");

test("MIANYANG-38:spec-card 有显式 revert,tier 保持 ask 不降 never;卡片回执两路都写明", () => {
  const revert = revertForFinding({ action: "spec-card", ticket: "YPJ-657" }, { stages: { wip: "In Progress" } });
  assert.match(revert, /yz items move YPJ-657 "In Progress"/);
  assert.equal(resolveAskTier("ask", revert), "ask");
  assert.equal(resolveAskTier("ask", ""), "never", "无 revert 仍升 never(兜底不变)");

  const card = formatAskCard({
    id: 7, tier: "ask", action: "spec-card", target: "YPJ-657", ticket: "YPJ-657",
    impact: "spec:docs/spec/0424-x.md(feat/YPJ-657@abc1234)", revert, timeoutHours: 4,
  });
  assert.match(card, /#7 同意\(=spec 通过,起 impl\)/);
  assert.match(card, /thread 回「spec 通过」/);
  const generic = formatAskCard({ id: 8, tier: "ask", action: "fallback-done", target: "YPJ-1", ticket: "YPJ-1", impact: "i", revert: "r" });
  assert.doesNotMatch(generic, /spec 通过/, "非 spec 卡不改回执文案");
});

test("MIANYANG-38:specSummary 带 spec 号/路径/分支/摘要,读不到内容明说", () => {
  const s = specSummary({
    specDraft: {
      path: "docs/spec/0424-notify.md", branch: "feat/YPJ-657-x", sha: "abcdef1234",
      content: ["# x", "## 目的", "做 A", "做 B", "做 C", "做 D", "## 非目标", "不做 X", "★ 待答:超时?"].join("\n"),
    },
  });
  assert.match(s, /docs\/spec\/0424-notify\.md/);
  assert.match(s, /feat\/YPJ-657-x@abcdef1/);
  assert.ok(s.includes("做 A / 做 B / 做 C"), "目的截 ≤3 行");
  assert.match(s, /★ 待答/);
  assert.equal(specSummary({}), "摘要:分支上无 docs/spec/*.md");
  assert.match(specSummary({ specDraft: { path: "docs/spec/x.md", branch: "b", sha: "s", content: null } }), /读不到|—/);
});

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-speccard-"));
  const spawnCalls = [];
  const state = emptyState();
  const logs = [];
  const ctx = {
    cfg: {
      stages: { wip: "In Progress" },
      vcs: { repo: "o/r", repoRoot: dir, mainBranch: "main" },
      agent: { worktreeRoot: path.join(dir, "wt"), devSessionPrefix: "dev-" },
      automation: { stateFile: path.join(dir, "state.json"), ledgerFile: path.join(dir, "actions.jsonl") },
      policy: { auto: [], ask: ["spec-card"], never: [] },
    },
    adapters: {
      agent: { spawnSession: async ({ sessionId }) => { spawnCalls.push(sessionId); return { pid: 4321 }; } },
      vcs: { listWorktrees: async () => [{ path: path.join(dir, "wt-657"), branch: "feat/YPJ-657-x" }] },
    },
    snapshot: { tickets: [{ number: "YPJ-657", status: "In Progress", branch: "feat/YPJ-657-x" }] },
    state,
    ledgerFile: path.join(dir, "actions.jsonl"),
    now: NOW,
    log: (s) => logs.push(s),
    dryRun: false,
  };
  mkdirSync(path.join(dir, "wt-657"), { recursive: true });
  return { ctx, state, spawnCalls, logs, dir };
}

test("MIANYANG-38:点同意 → spec approved + 起 impl 会话;重复同意不重复起;thread 先通过则 card 回执不重复标记", async () => {
  const { ctx, state, spawnCalls } = setup();
  const finding = { ticket: "YPJ-657", action: "spec-card", key: "spec:YPJ-657:v1", substate: "spec-pending-review", detail: "spec v1 待过目" };

  const r1 = await specCard({ ...ctx, finding });
  assert.equal(r1.status, "done");
  assert.equal(r1.approved, true);
  assert.ok(isDone(state, specKey("YPJ-657", 1)), "spec 标记 approved(judge 不再重发)");
  assert.ok(isDone(state, wakeDevKey("YPJ-657", "impl", 1)), "impl 会话幂等键 done");
  assert.deepEqual(spawnCalls, ["dev-YPJ-657"]);

  const r2 = await specCard({ ...ctx, finding });
  assert.equal(r2.approved, false, "重复同意不重复标记");
  assert.deepEqual(spawnCalls, ["dev-YPJ-657"], "重复同意不重复起会话");

  // thread「spec 通过」先到 → actions[specKey] 已 done;card 再同意只补 impl(幂等,不重复 spawn)
  const env2 = setup();
  const { markSpecApproved } = await import("./signals.mjs");
  markSpecApproved(env2.state, "YPJ-657", 1, { source: "comment", id: "c1" }, NOW);
  const r3 = await specCard({ ...env2.ctx, finding });
  assert.equal(r3.approved, false);
  assert.deepEqual(env2.spawnCalls, ["dev-YPJ-657"]);
});

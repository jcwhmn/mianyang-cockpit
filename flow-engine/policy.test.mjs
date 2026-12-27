// MIANYANG-23:policy 三档与缺省 ask。
import assert from "node:assert/strict";
import test from "node:test";
import { decorate, executable, tierOf, validatePolicy } from "./policy.mjs";

const policy = { auto: ["close-chain"], ask: ["rerun-ci"], never: ["merge-pr"] };

test("P1:缺 policy.never 拒绝启动", () => {
  assert.throws(() => validatePolicy({ auto: [], ask: [] }), /policy\.never/);
  assert.throws(() => validatePolicy(null), /policy\.never/);
});

test("P2:三档映射 + 未知/未配置缺省 ask + never 优先", () => {
  assert.equal(tierOf("close-chain", policy), "auto");
  assert.equal(tierOf("rerun-ci", policy), "ask");
  assert.equal(tierOf("merge-pr", policy), "never");
  assert.equal(tierOf("brand-new-action", policy), "ask");
  assert.equal(tierOf(null, policy), null);
  assert.equal(tierOf("merge-pr", { auto: ["merge-pr"], never: ["merge-pr"] }), "never");
});

test("P3:decorate 填 tier,不改原 finding", () => {
  const findings = [
    { action: "close-chain" },
    { action: "merge-pr" },
    { action: "unknown" },
    { action: null },
  ];
  const out = decorate(findings, policy);
  assert.deepEqual(out.map((x) => x.tier), ["auto", "never", "ask", null]);
  assert.equal(findings[0].tier, undefined);
});

test("P4:executable auto 直接做/ask 需同意/never 永不做", () => {
  assert.equal(executable("auto", false), true);
  assert.equal(executable("ask", false), false);
  assert.equal(executable("ask", true), true);
  assert.equal(executable("never", true), false);
});

test("P9 MIANYANG-49:policy 里声明的动作必须有实现(否则卡片是假按钮)或明确是提示型", async () => {
  const { loadConfig } = await import("./main.mjs");
  const cfg = loadConfig(new URL("./project.yangzhou.yaml", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
  const impl = ["close-chain", "create-pr", "worktree-clean", "fallback-done", "wake-dev", "mt-prep-request", "mt-clean", "dispatch", "alert", "cross-line-status", "mt-exec", "mt-reback", "restart-qa", "qa-run", "proposal", "digest", "nudge", "merge-reminder", "mt-notice", "session-escalate", "notify-wake", "alert-env", "pr-closed-card", "observe-ci", "notify-behind", "schedule-proposal", "report-wip", "rerun-ci"];
  const hintOnly = ["spec-card"]; // undo 空 → 升 never,只作提示
  const bad = [...cfg.policy.auto, ...cfg.policy.ask].filter((a) => !impl.includes(a) && !hintOnly.includes(a));
  assert.deepEqual(bad, [], `policy 声明但无实现:${bad.join(", ")}`);
  // 幽灵条目:声明了但 judge/signals 从不产出的动作没有意义
  const emitted = ["close-chain", "create-pr", "worktree-clean", "fallback-done", "wake-dev", "mt-prep-request", "mt-clean", "mt-exec", "mt-reback", "rerun-ci", "cross-line-status", "spec-card", "proposal", "digest", "schedule-proposal", "report-wip", "nudge", "observe-ci", "qa-run", "restart-qa", "notify-behind", "pr-closed-card", "alert-env", "merge-pr", "merge-reminder", "dispatch", "alert", "mt-notice", "session-escalate", "notify-wake"];
  // never 档是安全锁:允许声明「将来可能出现、永不自动」的动作(如 delete-data),不参与幽灵判定
  const ghosts = [...cfg.policy.auto, ...cfg.policy.ask].filter((a) => !emitted.includes(a));
  assert.deepEqual(ghosts, [], `policy 幽灵条目:${ghosts.join(", ")}`);
});

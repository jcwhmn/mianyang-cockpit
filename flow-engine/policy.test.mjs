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

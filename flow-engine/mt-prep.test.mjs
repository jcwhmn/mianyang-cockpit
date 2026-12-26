// MIANYANG-45:手测环境准入 —— mt-prep 提示词 pin + 版本校验 / judge mt-stale-env / fetchVersion。
import assert from "node:assert/strict";
import test from "node:test";
import { judge } from "./judge.mjs";
import { buildMtPrompt } from "./actions/wake-mt.mjs";
import { fetchVersion } from "./main.mjs";

const NOW = Date.parse("2026-12-28T10:00:00Z");
const base = (tickets, extra = {}) => ({
  now: new Date(NOW).toISOString(),
  stages: { todo: "To Do", wip: "In Progress", verify: "QA", manual: "Manual Test", review: "In Review", done: "Done" },
  limits: { staleDays: 3 },
  tickets,
  qa: { lockAlive: true, idleCount: 0, stalled: false, queueNonEmpty: false },
  ...extra,
});
const mtTicket = (p) => ({
  number: "YPJ-661", title: "t", status: "Manual Test", comments: [{ body: "已准备(commit eef73c44)" }],
  headSha: "eef73c44aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", ...p,
});
const substates = (f) => f.map((x) => x.substate);

test("45-prompt:prep 带分支 pin + 版本校验拒测指令;clean 不受影响;缺分支回落旧文案", () => {
  const p = buildMtPrompt({}, { ticket: "YPJ-661", stage: "prep", branch: "feat/YPJ-661-dev", headSha: "eef73c44", devApi: "http://localhost:8081" });
  assert.match(p, /origin\/feat\/YPJ-661-dev/);
  assert.match(p, /rebuild/);
  assert.match(p, /\/api\/version/);
  assert.match(p, /== eef73c44/);
  assert.match(p, /拒绝测试/);
  const c = buildMtPrompt({}, { ticket: "YPJ-661", stage: "clean" });
  assert.match(c, /清理/);
  assert.doesNotMatch(c, /pin/);
  const legacy = buildMtPrompt({}, { ticket: "YPJ-661", stage: "prep" });
  assert.match(legacy, /起 server/);
  assert.doesNotMatch(legacy, /api\/version/);
});

test("45-judge:已准备 + env commit ≠ 票 HEAD → mt-stale-env(P1,mt-prep-request);相符/无 mtEnv → mt-pending", () => {
  const stale = judge(base([mtTicket()], { mtEnv: { commit: "deadbeef00000000000000000000000000000000" } }));
  const f = stale.find((x) => x.substate === "mt-stale-env");
  assert.ok(f, "旧镜像必须报红");
  assert.equal(f.priority, "P1");
  assert.equal(f.action, "mt-prep-request");
  assert.match(f.key, /^mt-env:YPJ-661:deadbeef/);
  assert.match(f.detail, /rebase\/rebuild/);
  const ok = judge(base([mtTicket()], { mtEnv: { commit: "eef73c44aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" } }));
  assert.deepEqual(substates(ok), ["mt-pending"]);
  const noEnv = judge(base([mtTicket()]));
  assert.deepEqual(substates(noEnv), ["mt-pending"]);
});

test("45-fetchVersion:取 commit;HTTP 非 2xx 抛错(交 tryCall 降级)", async () => {
  const ok = await fetchVersion("http://dev", async () => ({ ok: true, json: async () => ({ commit: "abc123" }) }));
  assert.equal(ok.commit, "abc123");
  const nested = await fetchVersion("http://dev/", async () => ({ ok: true, json: async () => ({ version: { commit: "def456" } }) }));
  assert.equal(nested.commit, "def456");
  await assert.rejects(fetchVersion("http://dev", async () => ({ ok: false, status: 502 })), /502/);
});

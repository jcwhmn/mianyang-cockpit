// YPJ-530(spec 0317):阶段缓存 —— 同 headSha 已绿步骤不重跑,sha 变即作废。
import assert from "node:assert/strict";
import test from "node:test";
import { cachedSteps, markDone, markStep } from "./state.mjs";

test("D1:同 sha 落 install/build → 两步均命中", () => {
  const state = { items: {} };
  markStep(state, "i1", "sha1", "install", true);
  markStep(state, "i1", "sha1", "build", true);
  const steps = cachedSteps(state, "i1", "sha1");
  assert.equal(steps.install, true);
  assert.equal(steps.build, true);
});

test("D2:sha 变化 → 空记录(旧缓存全部作废)", () => {
  const state = { items: {} };
  markStep(state, "i1", "sha1", "build", true);
  assert.deepEqual(cachedSteps(state, "i1", "sha2"), { headSha: "sha2" });
});

test("D3:同 sha 先绿后红(写 null)→ 该阶段不再命中", () => {
  const state = { items: {} };
  markStep(state, "i1", "sha1", "e2e", { ok: true, passed: 1, total: 1 });
  markStep(state, "i1", "sha1", "e2e", null);
  assert.equal(Boolean(cachedSteps(state, "i1", "sha1").e2e), false);
});

test("D4:markDone(回派/建 PR/转人工)后仍保留阶段缓存", () => {
  const state = { items: {} };
  markStep(state, "i1", "sha1", "build", true);
  markDone(state, { itemId: "i1", entryAt: "t1", runDir: "r1", action: "return-dev" });
  assert.equal(cachedSteps(state, "i1", "sha1").build, true);
  assert.equal(state.items.i1.action, "return-dev", "既有记账字段不被覆盖");
});

test("D5:sha 不一致时 markStep → 旧步骤全清,只留新 sha + 本步", () => {
  const state = { items: {} };
  markStep(state, "i1", "sha1", "install", true);
  markStep(state, "i1", "sha1", "build", true);
  markStep(state, "i1", "sha2", "install", true);
  assert.deepEqual(state.items.i1.steps, { headSha: "sha2", install: true });
});
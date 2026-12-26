// YPJ-547(spec 0318):异常计数 —— 同票同类连续 2 次才回派,换类归 1。
import assert from "node:assert/strict";
import test from "node:test";
import { bumpAnomaly } from "./state.mjs";

test("E1:同一 item 同 step 连续两次 → 计数 1 → 2", () => {
  const state = { items: {} };
  assert.equal(bumpAnomaly(state, "i1", "create-pr"), 1);
  assert.equal(bumpAnomaly(state, "i1", "create-pr"), 2);
});

test("E2:同 item 换 step → 计数归 1(不同步骤不算连续)", () => {
  const state = { items: {} };
  bumpAnomaly(state, "i1", "create-pr");
  bumpAnomaly(state, "i1", "create-pr");
  assert.equal(bumpAnomaly(state, "i1", "run"), 1);
  assert.equal(state.anomalies.i1.step, "run");
});

test("E3:不同 item 互不干扰", () => {
  const state = { items: {} };
  bumpAnomaly(state, "i1", "create-pr");
  assert.equal(bumpAnomaly(state, "i2", "create-pr"), 1);
  assert.equal(bumpAnomaly(state, "i1", "create-pr"), 2);
});

test("E4:旧 state 无 anomalies 字段 → 从 1 起算,不抛", () => {
  const state = { items: { i1: { qaEntryAt: "t1" } } };
  assert.equal(bumpAnomaly(state, "i1", "run"), 1);
  assert.deepEqual(Object.keys(state.items), ["i1"], "不污染 items 记账");
});
// YPJ-481:判定真值表 —— spec 0292 §5 F 逐行。
import assert from "node:assert/strict";
import test from "node:test";
import { ACTION, decide, retryDelayMs } from "./verdict.mjs";

const plan = (manual = []) => ({ hasSection: true, e2e: null, apiHttp: false, manualTests: manual, unknown: [] });
const base = { faultClass: "ok", e2eOk: true, apiHttpOk: true, hasOpenPr: false, hasDeveloper: true };

test("F1:全绿 + 无 manual → 建 PR", () => {
  assert.equal(decide({ ...base, plan: plan() }), ACTION.createPr);
});

test("F2:全绿 + 有 manual → 转 Manual Test", () => {
  assert.equal(decide({ ...base, plan: plan(["拖第 3 张 409"]) }), ACTION.manualTest);
});

test("F3:任一测试红 → 回派(即便有 manual)", () => {
  assert.equal(decide({ ...base, plan: plan(["x"]), e2eOk: false }), ACTION.returnDev);
  assert.equal(decide({ ...base, plan: plan(), apiHttpOk: false }), ACTION.returnDev);
});

test("F4:构建故障 → 回派", () => {
  assert.equal(decide({ ...base, plan: plan(), faultClass: "build" }), ACTION.returnDev);
});

test("F5:环境故障优先级最高 → 告警,不派回不改状态", () => {
  assert.equal(decide({ ...base, plan: plan(), faultClass: "env", e2eOk: false }), ACTION.alertEnv);
});

test("B5:全绿但原开发者未知(需要回派时)→ 告警", () => {
  assert.equal(decide({ ...base, plan: plan(), hasDeveloper: false }), ACTION.alertEnv);
  assert.equal(decide({ ...base, plan: plan(), hasDeveloper: false, e2eOk: false }), ACTION.returnDev, "测试红仍先回派判定");
});

test("OD7:环境故障重试退避 1/3/9 分钟,第 4 次不再重试", () => {
  assert.deepEqual([1, 2, 3].map(retryDelayMs), [60_000, 180_000, 540_000]);
  assert.equal(retryDelayMs(4), null);
});
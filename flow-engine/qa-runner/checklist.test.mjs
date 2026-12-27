// YPJ-481:验证清单解析 —— spec 0292 §5 D。
import assert from "node:assert/strict";
import test from "node:test";
import { parseChecklist, planSummary } from "./checklist.mjs";

const doc = (body) => `来源:某日记\n\n## 需求\n- 摘要\n\n## 验证清单\n${body}\n\n## 其它\n- [ ] e2e:不该被读到的段落`;

test("D1:无「## 验证清单」段落 → hasSection=false,不跑任何项", () => {
  const plan = parseChecklist("## 需求\n- [ ] e2e:all");
  assert.equal(plan.hasSection, false);
  assert.deepEqual(planSummary(plan), { runE2e: false, runApiHttp: false, manual: false, nothing: true });
});

test("D2:e2e 全量 / 指定文件两种写法", () => {
  assert.equal(parseChecklist(doc("- [ ] e2e:all")).e2e, "all");
  assert.equal(parseChecklist(doc("- [ ] e2e:全部")).e2e, "all");
  assert.equal(parseChecklist(doc("- [ ] e2e: web/e2e/board.spec.ts")).e2e, "web/e2e/board.spec.ts");
});

test("D3:api.http 条目存在即跑,说明文本不影响判定", () => {
  const plan = parseChecklist(doc("- [ ] api.http:看板段 + 指派段"));
  assert.equal(plan.apiHttp, true);
  assert.equal(plan.e2e, null);
});

test("D6/D7:manual test 条目收集,正文缺失也保留", () => {
  const plan = parseChecklist(doc("- [ ] manual test:李四 assign 5 张,拖第 3 张到 in progress 应 409\n- [ ] manual test:"));
  assert.deepEqual(plan.manualTests, ["李四 assign 5 张,拖第 3 张到 in progress 应 409", "(未写步骤)"]);
  assert.equal(planSummary(plan).manual, true);
});

test("段落边界:遇到下一个 ## 标题即停止(不误读别的小节)", () => {
  const plan = parseChecklist(doc("- [ ] e2e:all"));
  assert.equal(plan.e2e, "all");
  assert.equal(plan.apiHttp, false);
});

test("非勾选行忽略;未知条目进 unknown(便于人工发现)", () => {
  const plan = parseChecklist(doc("说明文字\n- [x] e2e:all\n- [ ] 跑一下单测"));
  assert.equal(plan.e2e, "all");
  assert.deepEqual(plan.unknown, ["跑一下单测"]);
});

test("D4:三类全无 → nothing(直接建 PR)", () => {
  const plan = parseChecklist("## 验证清单\n\n(无)\n");
  assert.equal(plan.hasSection, true);
  assert.equal(planSummary(plan).nothing, true);
});
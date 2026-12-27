// MIANYANG-74:scanBoard 双列扫板 —— 一次扫描,QA/Manual Test 各建各的队;api 抖动由调用方兜。
import assert from "node:assert/strict";
import test from "node:test";
import { scanBoard } from "./main.mjs";

const A = (kind, newValue, at) => ({ kind, oldValue: null, newValue, createdAt: at });

function fakeApi(items) {
  return {
    async listItems() {
      return items;
    },
    async members() {
      return [{ memberId: "m1", displayName: "QA" }];
    },
    async item(itemId) {
      return { itemId, gitRefs: [{ kind: "branch", ref: `feat/${itemId}` }] };
    },
    async activity(itemId) {
      return [A("status_changed", items.find((i) => i.itemId === itemId).status, "2026-12-27T01:00:00Z")];
    },
  };
}

const LANES = [
  { name: "qa", statusName: "QA" },
  { name: "mt", statusName: "Manual Test" },
];

test("scanBoard:QA 票与 MT 票各进各的队,互不串列", async () => {
  const api = fakeApi([
    { itemId: "q1", number: 1, title: "qa 票", status: "QA", assignee: "QA", description: "" },
    { itemId: "t1", number: 2, title: "mt 票", status: "Manual Test", assignee: "QA", description: "" },
    { itemId: "x1", number: 3, title: "无关票", status: "In Review", assignee: "QA", description: "" },
  ]);
  const out = await scanBoard(api, { project: "YPJ" }, LANES, "QA");
  assert.deepEqual(out.qa.map((r) => r.itemId), ["q1"]);
  assert.deepEqual(out.mt.map((r) => r.itemId), ["t1"]);
});

test("scanBoard:两列全空 → 空对象,不炸", async () => {
  const out = await scanBoard(fakeApi([{ itemId: "x", number: 9, title: "t", status: "Done", assignee: "", description: "" }]), { project: "YPJ" }, LANES, "QA");
  assert.deepEqual(out.qa ?? [], []);
  assert.deepEqual(out.mt ?? [], []);
});

test("scanBoard:dry-run 不拾票 —— 只列队,返回的队仍交给调用方调度", async () => {
  // scanBoard 不感知 once/dry-run 之外的行为;这里只钉「返回值就是完整队列」,调度 busy 过滤在主循环
  const api = fakeApi([{ itemId: "q1", number: 1, title: "qa 票", status: "QA", assignee: "QA", description: "" }]);
  const out = await scanBoard(api, { project: "YPJ" }, [LANES[0]], "QA");
  assert.equal(out.qa.length, 1);
  assert.equal(out.mt, undefined); // 未启用的 lane 不产键
});

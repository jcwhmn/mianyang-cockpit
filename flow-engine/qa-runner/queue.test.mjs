// YPJ-481:queue 纯函数 —— spec 0292 §5 A/B。
import assert from "node:assert/strict";
import test from "node:test";
import {
  alreadyDone,
  buildQueue,
  isRunnable,
  pickRunnable,
  qaEntryAt,
  recordEnvFailure,
  resolveDeveloper,
  reworkCount,
} from "./queue.mjs";

const A = (kind, newValue, at, oldValue = null) => ({ kind, oldValue, newValue, createdAt: at });

test("qaEntryAt:取最近一次进入 QA 的时刻", () => {
  const acts = [
    A("status_changed", "QA", "2026-12-14T01:00:00Z"),
    A("status_changed", "QA", "2026-12-14T03:00:00Z"),
    A("status_changed", "In Progress", "2026-12-14T04:00:00Z"),
  ];
  assert.equal(qaEntryAt(acts, "QA"), "2026-12-14T03:00:00Z");
});

test("qaEntryAt:无 QA 历史 → null(不猜,跳过该票)", () => {
  assert.equal(qaEntryAt([A("status_changed", "In Review", "2026-12-14T01:00:00Z")], "QA"), null);
});

test("reworkCount:进入 QA 次数 >=2 即返工", () => {
  assert.equal(reworkCount([A("status_changed", "QA", "a")], "QA"), 1);
  assert.equal(reworkCount([A("status_changed", "QA", "a"), A("status_changed", "QA", "b")], "QA"), 2);
});

test("resolveDeveloper:票仍挂在开发名下 → 就是当前 assignee", () => {
  const members = [{ memberId: "m1", displayName: "老大" }];
  const r = resolveDeveloper({
    item: { assignee: "老大" },
    activities: [],
    members,
    qaMemberName: "QA Agent",
  });
  assert.deepEqual(r, { memberId: "m1", name: "老大" });
});

test("resolveDeveloper:已挂在 QA 名下 → 取最近一次交接的 oldValue", () => {
  const members = [
    { memberId: "m1", displayName: "老大" },
    { memberId: "m2", displayName: "老二" },
    { memberId: "qa", displayName: "QA Agent" },
  ];
  const acts = [
    A("reassigned", "QA Agent", "2026-12-14T01:00:00Z", "老大"),
    A("reassigned", "QA Agent", "2026-12-14T02:00:00Z", "老二"),
  ];
  const r = resolveDeveloper({ item: { assignee: "QA Agent" }, activities: acts, members, qaMemberName: "QA Agent" });
  assert.deepEqual(r, { memberId: "m2", name: "老二" });
});

test("resolveDeveloper:B5 查不到(无交接记录/显示名歧义)→ null", () => {
  const members = [
    { memberId: "a", displayName: "老王" },
    { memberId: "b", displayName: "老王" },
  ];
  assert.equal(resolveDeveloper({ item: { assignee: "QA Agent" }, activities: [], members, qaMemberName: "QA Agent" }), null);
  assert.equal(
    resolveDeveloper({ item: { assignee: "老王" }, activities: [], members, qaMemberName: "QA Agent" }),
    null,
    "同名多人 → 不猜",
  );
});

test("buildQueue:A4 返工票优先,同批按 QA 入口时刻升序", () => {
  const members = [{ memberId: "m1", displayName: "老大" }];
  const mk = (n, at, times) => ({
    item: { itemId: n, number: n, title: n, assignee: "老大", description: "" },
    detail: { gitRefs: [{ kind: "branch", ref: `feat/${n}` }] },
    activities: Array.from({ length: times }, (_, i) => A("status_changed", "QA", `${at}${i}`)),
  });
  const rows = buildQueue({
    entries: [mk("YPJ-2", "2026-12-14T01:00:0", 1), mk("YPJ-3", "2026-12-14T00:00:0", 2), mk("YPJ-1", "2026-12-14T02:00:0", 1)],
    members,
    qaMemberName: "QA Agent",
  });
  assert.deepEqual(rows.map((r) => r.number), ["YPJ-3", "YPJ-2", "YPJ-1"]);
  assert.equal(rows[0].rework, true);
  assert.equal(rows[1].branch, "feat/YPJ-2");
});

test("alreadyDone:A3 同 (itemId, 入口时刻) 已跑过 → 跳过;返工换时刻 → 重跑", () => {
  const state = { items: { i1: { qaEntryAt: "t1" } } };
  assert.equal(alreadyDone(state, { itemId: "i1", entryAt: "t1" }), true);
  assert.equal(alreadyDone(state, { itemId: "i1", entryAt: "t2" }), false);
  assert.equal(alreadyDone(state, { itemId: "i2", entryAt: "t1" }), false);
});
// YPJ-509(spec 0299):attempted 记账后 pickNext 过滤 —— 环境故障同进程不空转,跨进程仍可重试。
test("pickRunnable:A1 attempted 命中(退避未到期)→ 不返回(同进程不空转)", () => {
  const rows = [{ itemId: "i1", entryAt: "t1" }];
  assert.equal(pickRunnable(rows, {}, new Map([["i1", { attempts: 1, nextAt: 5000 }]]), 0), null);
});

test("pickRunnable:A2 attempted 为空(跨进程重启)→ 返回该票(重试语义)", () => {
  const rows = [{ itemId: "i1", entryAt: "t1" }];
  assert.deepEqual(pickRunnable(rows, {}, new Map()), rows[0]);
});

test("pickRunnable:A3 已 done 且 attempted 空 → null(alreadyDone 优先,行为不变)", () => {
  const state = { items: { i1: { qaEntryAt: "t1" } } };
  const rows = [{ itemId: "i1", entryAt: "t1" }];
  assert.equal(pickRunnable(rows, state, new Map()), null);
});

test("pickRunnable:A4 首票退避中、次票干净 → 返回次票(不误伤队列)", () => {
  const rows = [
    { itemId: "i1", entryAt: "t1" },
    { itemId: "i2", entryAt: "t2" },
  ];
  assert.deepEqual(pickRunnable(rows, {}, new Map([["i1", { attempts: 1, nextAt: 9000 }]]), 0), rows[1]);
});

// YPJ-528(spec 0315):环境故障退避 —— 1/3/9 分钟,第 4 次失败才永久拉黑(与 verdict OD7 同口径)。
test("B1:第 1 次环境故障 → nextAt = now+60s,到时前不拾起、到期后拾起", () => {
  const attempted = new Map();
  const rec = recordEnvFailure(attempted, "i1", 1_000_000);
  assert.deepEqual(rec, { attempts: 1, nextAt: 1_060_000 });
  const row = { itemId: "i1", entryAt: "t1" };
  assert.equal(isRunnable(row, {}, attempted, 1_059_999), false);
  assert.equal(isRunnable(row, {}, attempted, 1_060_000), true);
});

test("B2:连续第 2/3 次 → 退避 3 分钟 / 9 分钟", () => {
  const attempted = new Map();
  const t = 0;
  recordEnvFailure(attempted, "i1", t);
  assert.equal(recordEnvFailure(attempted, "i1", t).nextAt, 180_000);
  assert.equal(recordEnvFailure(attempted, "i1", t).nextAt, 540_000);
});

test("B3:第 4 次失败 → nextAt=null 永久拉黑(任意未来时刻都不拾起)", () => {
  const attempted = new Map();
  for (let i = 0; i < 4; i++) recordEnvFailure(attempted, "i1", 0);
  assert.deepEqual(attempted.get("i1"), { attempts: 4, nextAt: null });
  const row = { itemId: "i1", entryAt: "t1" };
  assert.equal(isRunnable(row, {}, attempted, Number.MAX_SAFE_INTEGER), false);
});

test("B4:退避记录只影响本票,其他票照跑", () => {
  const attempted = new Map([["i1", { attempts: 2, nextAt: 9_999 }]]);
  const rows = [
    { itemId: "i1", entryAt: "t1" },
    { itemId: "i2", entryAt: "t2" },
  ];
  assert.deepEqual(pickRunnable(rows, {}, attempted, 1_000), rows[1]);
});

// MIANYANG-74:双列取票 —— 同一 buildQueue 按 lane 状态列名各取各的,互不串列。
test("buildQueue:Manual Test 列的票走 mt lane,不进 QA 队列", () => {
  const entries = [
    {
      item: { itemId: "i1", number: 1, title: "MT 票", assignee: "QA" },
      detail: { gitRefs: [{ kind: "branch", ref: "feat/x" }] },
      activities: [A("status_changed", "Manual Test", "2026-12-20T01:00:00Z")],
    },
  ];
  const members = [];
  assert.equal(buildQueue({ entries, members, qaMemberName: "QA" }).length, 0);
  const mt = buildQueue({ entries, members, qaMemberName: "QA", qaStatusName: "Manual Test" });
  assert.equal(mt.length, 1);
  assert.equal(mt[0].itemId, "i1");
  assert.equal(mt[0].entryAt, "2026-12-20T01:00:00Z");
});

test("buildQueue:mt lane 返工票(进出 Manual Test 两次)同样优先", () => {
  const mk = (itemId, at1, at2) => ({
    item: { itemId, number: 1, title: itemId, assignee: "QA" },
    detail: { gitRefs: [] },
    activities: [A("status_changed", "Manual Test", at1), A("status_changed", "Manual Test", at2)],
  });
  const entries = [mk("a", "2026-12-20T01:00:00Z", "2026-12-20T05:00:00Z"), mk("b", "2026-12-20T03:00:00Z", null)];
  // b 只进一次但晚于 a 的首次;a 两次 = 返工 → a 先
  entries[1].activities = [A("status_changed", "Manual Test", "2026-12-20T03:00:00Z")];
  const mt = buildQueue({ entries, members: [], qaMemberName: "QA", qaStatusName: "Manual Test" });
  assert.equal(mt[0].itemId, "a");
});

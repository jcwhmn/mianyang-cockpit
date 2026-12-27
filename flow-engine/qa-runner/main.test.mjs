// MIANYANG-74:scanBoard 双列扫板 —— 一次扫描,QA/Manual Test 各建各的队;api 抖动由调用方兜。
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { beatIdleLanes, beatLane, laneHeartbeatFile, runMtLane, scanBoard } from "./main.mjs";
import { alreadyDone } from "./queue.mjs";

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

// —— 票面验收:模拟 QA+MT 并存,两 lane 各跑各的,单 lane 卡死另一 lane 不受影响 ——
const ROW = (itemId) => ({ itemId, number: 1, title: itemId, entryAt: "2026-12-27T01:00:00Z", rework: false, branch: "feat/x", developer: null });
const LANE = (name, busy = false) => ({ name, busy, state: { items: {} }, attempted: new Map() });

test("pickLaneJobs:QA+MT 各有票 → 两 lane 同轮各拾 1 票(并发 1+1)", async () => {
  const { pickLaneJobs } = await import("./main.mjs");
  const qa = LANE("qa");
  const mt = LANE("mt");
  const picked = pickLaneJobs([qa, mt], { qa: [ROW("q1")], mt: [ROW("t1")] });
  assert.deepEqual(picked.map((p) => [p.lane.name, p.row.itemId]), [["qa", "q1"], ["mt", "t1"]]);
});

test("pickLaneJobs:QA lane 卡死(busy)→ MT 仍拾票;MT 卡死 → QA 仍拾票", async () => {
  const { pickLaneJobs } = await import("./main.mjs");
  const scan = { qa: [ROW("q1")], mt: [ROW("t1")] };
  const a = pickLaneJobs([LANE("qa", true), LANE("mt")], scan);
  assert.deepEqual(a.map((p) => p.lane.name), ["mt"]);
  const b = pickLaneJobs([LANE("qa"), LANE("mt", true)], scan);
  assert.deepEqual(b.map((p) => p.lane.name), ["qa"]);
});

test("pickLaneJobs:两 lane 都 busy → 空(不重入同一 lane)", async () => {
  const { pickLaneJobs } = await import("./main.mjs");
  const picked = pickLaneJobs([LANE("qa", true), LANE("mt", true)], { qa: [ROW("q1")], mt: [ROW("t1")] });
  assert.deepEqual(picked, []);
});

test("pickLaneJobs:lane 内严格串行 —— 同 lane 多票只拾 1 张", async () => {
  const { pickLaneJobs } = await import("./main.mjs");
  const picked = pickLaneJobs([LANE("qa")], { qa: [ROW("a"), ROW("b")] });
  assert.equal(picked.length, 1);
  assert.equal(picked[0].row.itemId, "a");
});

// —— MIANYANG-79:per-lane 心跳落各自 runsDir ——
test("beatLane:两 lane 心跳各写自己 runsDir/heartbeat.log(含 lane 与 busy)", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "qa-runner-lane-hb-"));
  try {
    const qa = { name: "qa", runsDir: path.join(dir, "qa"), busy: false };
    const mt = { name: "mt", runsDir: path.join(dir, "mt"), busy: true };
    assert.equal(laneHeartbeatFile(qa), path.join(qa.runsDir, "heartbeat.log"));
    beatLane(qa, { now: 1000, note: "poll" });
    beatLane(mt, { now: 2000, note: "progress" });
    const qaText = readFileSync(laneHeartbeatFile(qa), "utf8");
    const mtText = readFileSync(laneHeartbeatFile(mt), "utf8");
    assert.match(qaText, /\[qa\] .* heartbeat busy=false poll/);
    assert.match(mtText, /\[mt\] .* heartbeat busy=true progress/);
    assert.equal(qaText.includes("[mt]"), false, "两 lane 心跳互不串文件");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// —— MIANYANG-82:MT 通过不回收派(pass 留 Manual Test 等引擎 create-pr)——
function mtApi(comments) {
  const calls = [];
  return {
    calls,
    async comments() {
      return comments;
    },
    async project() {
      return { statuses: [{ name: "In Progress", statusId: "s-wip" }] };
    },
    async setStatus(...a) {
      calls.push(["setStatus", ...a]);
    },
    async assign(...a) {
      calls.push(["assign", ...a]);
    },
    async board() {
      return { items: [] };
    },
    async applyBoardOrder(...a) {
      calls.push(["applyBoardOrder", ...a]);
    },
  };
}
const mtCfg = { project: "YPJ", stages: { manual: "Manual Test", wip: "In Progress" } };
const mtRow = () => ({ itemId: "i1", number: 82, title: "MT 票", branch: "feat/x", developer: { memberId: "m1" }, entryAt: "2026-12-27T00:00:00Z" });
const mtHandoff = () => ({
  body: "```json\n" + JSON.stringify({ v: 1, kind: "qa-handoff", ticket: "YPJ-82", sha: "a".repeat(40), branch: "feat/x" }) + "\n```",
});

test("runMtLane:结论=pass 不 sendBack(不 move/assign,票留 Manual Test)", async () => {
  const api = mtApi([mtHandoff(), { body: "通过" }]);
  const lane = { name: "mt", state: { items: {} } };
  const row = mtRow();
  await runMtLane({ api, cfg: mtCfg, lane, row });
  assert.deepEqual(api.calls, []);
  assert.equal(alreadyDone(lane.state, row), true, "pass 后记 done,MT lane 不再重拾挡住后面的票");
});

test("runMtLane:结论=fail 仍回派 In Progress + 原开发者", async () => {
  const json = JSON.stringify({ v: 1, kind: "mt-result", items: [{ item: "a", expected: "b", actual: "c", repro: "d" }] });
  const api = mtApi([mtHandoff(), { body: "```json\n" + json + "\n```" }, { body: "不通过" }]);
  await runMtLane({ api, cfg: mtCfg, lane: { name: "mt" }, row: mtRow() });
  assert.deepEqual(api.calls[0], ["setStatus", "i1", "s-wip"]);
  assert.deepEqual(api.calls[1], ["assign", "i1", "m1"]);
});

test("beatIdleLanes:只刷 !busy lane;busy lane 卡死不刷新", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "qa-runner-idle-hb-"));
  try {
    const qa = { name: "qa", runsDir: path.join(dir, "qa"), busy: true };
    const mt = { name: "mt", runsDir: path.join(dir, "mt"), busy: false };
    beatIdleLanes([qa, mt], 1000);
    const mtText = readFileSync(laneHeartbeatFile(mt), "utf8");
    assert.match(mtText, /heartbeat busy=false idle/);
    assert.equal(existsSync(laneHeartbeatFile(qa)), false, "busy lane 不被 idle 节拍刷新");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

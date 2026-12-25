// MIANYANG-34(spec flow-engine-S9-board-and-cycle-log.md):看板过滤 + 终端摘要 + cycle.jsonl。
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildSnapshot, formatFindings, runOnce } from "./main.mjs";

const NOW = Date.parse("2026-12-26T00:30:00Z");
const dirOf = () => mkdtempSync(path.join(tmpdir(), "flow-b34-"));

const cfgOf = (dir) => ({
  project: "YPJ",
  stages: { todo: "To Do", wip: "In Progress", verify: "QA", manual: "Manual Test", review: "In Review", done: "Done" },
  limits: { staleDays: 3, askTimeoutHours: 4 },
  agent: { maxSessions: 2 },
  automation: { stateFile: path.join(dir, "state.json"), ledgerFile: path.join(dir, "actions.jsonl"),
    supervise: { staleMinutes: 30, idleRounds: 3, idleMarker: "idle poll" } },
  policy: { auto: ["create-pr"], ask: ["proposal"], never: ["merge-pr"] },
});

const adaptersOf = (items, sprints = []) => ({
  tracker: {
    listTickets: async () => items,
    listSprints: async () => sprints,
    getItem: async (id) => {
      const it = items.find((x) => x.itemId === id) ?? {};
      return { ...it, gitRefs: it.branch ? [{ kind: "branch", ref: it.branch }] : [] };
    },
    listComments: async () => [],
  },
  vcs: { listPrs: async () => [], listWorktrees: async () => [], listRemoteBranches: async () => [], branchFiles: async () => [] },
  runner: { snapshot: async () => ({ lockAlive: true, lastActivityMs: NOW, idleCount: 0, latestByTicket: {} }) },
});

const ticket = (o = {}) => ({
  itemId: "i-" + (o.number ?? "1"), number: "YPJ-1", title: "t", status: "To Do",
  sprintId: null, onBoard: false, assignee: null, blocked: false, blockedBy: [], ...o,
});

test("B1 看板过滤:backlog To Do 剔除,onBoard / active sprint 保留", async () => {
  const items = [
    ticket({ itemId: "i1", number: "YPJ-1", onBoard: false, sprintId: null }), // backlog
    ticket({ itemId: "i2", number: "YPJ-2", onBoard: true }), // 看板
    ticket({ itemId: "i3", number: "YPJ-3", sprintId: "g-active" }), // active sprint
    ticket({ itemId: "i4", number: "YPJ-4", sprintId: "g-planned" }), // planned sprint → 剔除
    ticket({ itemId: "i5", number: "YPJ-5", sprintId: "g-done" }), // completed sprint → 剔除
  ];
  const sprints = [
    { groupId: "g-active", name: "V45", status: "active" },
    { groupId: "g-planned", name: "V46", status: "planned" },
    { groupId: "g-done", name: "V44", status: "completed" },
  ];
  const snapshot = await buildSnapshot({ cfg: cfgOf(dirOf()), ...adaptersOf(items, sprints), opts: {}, now: NOW });
  assert.deepEqual(snapshot.tickets.map((t) => t.number).sort(), ["YPJ-2", "YPJ-3"]);
  assert.equal(snapshot.boardCount, 2);
  assert.equal(snapshot.backlogCount, 3);
});

test("B2 只有 To Do 被过滤:In Progress / In Review 的 backlog 票照旧处理(收口链不受影响)", async () => {
  const items = [
    ticket({ itemId: "i1", number: "YPJ-1", status: "In Progress", sprintId: null, branch: "feat/YPJ-1" }),
    ticket({ itemId: "i2", number: "YPJ-2", status: "In Review", sprintId: null }),
  ];
  const snapshot = await buildSnapshot({ cfg: cfgOf(dirOf()), ...adaptersOf(items), opts: {}, now: NOW });
  assert.deepEqual(snapshot.tickets.map((t) => t.number).sort(), ["YPJ-1", "YPJ-2"]);
  assert.equal(snapshot.backlogCount, 0);
});

test("B3 终端摘要:缺省一行小结,verbose 出每票明细", async () => {
  const snapshot = {
    project: "YPJ", now: new Date(NOW).toISOString(), tickets: [{ number: "YPJ-1", status: "To Do" }],
    boardCount: 1, backlogCount: 25, warnings: [],
  };
  const findings = [
    { ticket: "YPJ-1", substate: "unassigned", priority: "P2", owner: "boss", action: "proposal", key: "proposal:YPJ-1", tier: "ask", detail: "未派工" },
    { ticket: "YPJ-1", substate: "no-sprint", priority: "P4", owner: "boss", action: "schedule-proposal", key: "p2", tier: "ask" },
    { scope: "global", substate: "g", priority: "P1", owner: "boss", action: "digest", key: "g1", tier: "never" },
  ];
  const brief = formatFindings(snapshot, findings, {});
  assert.equal(brief.split("\n").length, 1, "缺省只一行");
  assert.match(brief, /\[cycle\] 票 1\(看板 1 \/ backlog 25 已隐\) findings 3\(auto 0 \/ ask 2 \/ never 1\)/);
  const verbose = formatFindings(snapshot, findings, { verbose: true });
  assert.ok(verbose.split("\n").length >= 4, "verbose 有每票/global 明细");
  assert.match(verbose, /YPJ-1 To Do \| unassigned/);
});

test("B4 cycle.jsonl:每轮一行、字段齐全;dry-run 不写", async () => {
  const dir = dirOf();
  const cfg = cfgOf(dir);
  const items = [ticket({ itemId: "i1", number: "YPJ-1", onBoard: true })];
  await runOnce({ cfg, adapters: adaptersOf(items), opts: { dryRun: true }, now: NOW, log: () => {} });
  assert.equal(existsSync(path.join(dir, "cycle.jsonl")), false, "dry-run 不落盘");

  await runOnce({ cfg, adapters: adaptersOf(items), opts: {}, now: NOW, log: () => {} });
  const lines = readFileSync(path.join(dir, "cycle.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 1);
  const rec = JSON.parse(lines[0]);
  for (const k of ["ts", "project", "ms", "tickets", "board", "backlog", "findings", "executed", "planned", "cards", "signals", "woken", "warnings"]) {
    assert.ok(k in rec, `缺字段 ${k}`);
  }
  assert.equal(rec.tickets, 1);
  assert.equal(typeof rec.findings.total, "number");
  assert.equal(rec.findingsDetail, undefined, "summary 密度不含明细");
});

test("B5 cycle.jsonl --log-detail full 附每票 finding 摘要", async () => {
  const dir = dirOf();
  const cfg = cfgOf(dir);
  const items = [ticket({ itemId: "i1", number: "YPJ-1", onBoard: true })];
  await runOnce({ cfg, adapters: adaptersOf(items), opts: { logDetail: "full" }, now: NOW, log: () => {} });
  const rec = JSON.parse(readFileSync(path.join(dir, "cycle.jsonl"), "utf8").trim());
  assert.ok(Array.isArray(rec.findingsDetail) && rec.findingsDetail.length > 0);
  assert.deepEqual(
    Object.keys(rec.findingsDetail[0]).sort(),
    ["action", "key", "substate", "ticket", "tier"],
  );
});
test("B6 MIANYANG-51:失败轮次落 phase=error 行、成功轮 phase=done,全程合法 JSON", async () => {
  const dir = dirOf();
  const cfg = cfgOf(dir);
  const cycleFile = path.join(dir, "cycle.jsonl");
  const items = [ticket({ itemId: "i1", number: "YPJ-1", onBoard: true })];
  const good = adaptersOf(items);
  // 中途抛错:policy 缺 never → decorate 在 judge 之后抛(采集已完成,不落 state)
  const badPolicy = { ...cfg, policy: { auto: ["create-pr"], ask: [] } };

  await assert.rejects(() => runOnce({ cfg: badPolicy, adapters: good, opts: {}, now: NOW, log: () => {} }), /policy\.never/);
  const errRec = JSON.parse(readFileSync(cycleFile, "utf8").trim());
  assert.equal(errRec.phase, "error");
  assert.match(errRec.error, /policy\.never/);
  assert.equal(errRec.ts, new Date(NOW).toISOString());

  await runOnce({ cfg, adapters: good, opts: {}, now: NOW, log: () => {} });
  const lines = readFileSync(cycleFile, "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  const done = JSON.parse(lines[1]);
  assert.equal(done.phase, "done");
  assert.equal(done.tickets, 1);

  const dryDir = dirOf();
  const dryCfg = { ...cfgOf(dryDir), policy: { auto: ["create-pr"], ask: [] } };
  await assert.rejects(() => runOnce({ cfg: dryCfg, adapters: good, opts: { dryRun: true }, now: NOW, log: () => {} }), /policy\.never/);
  assert.equal(existsSync(path.join(dryDir, "cycle.jsonl")), false, "dry-run 失败轮次也不落盘");
});

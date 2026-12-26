// MIANYANG-70:status 快照缓存 —— 10 分钟内直接复用(热跑 <2s),过期/缺席才真采集。
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

test("statusSnapshot:新鲜缓存直接返回 __cached=true,不调 tracker;过期才真采集并回写", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "status-cache-"));
  const cfg = { project: "TEST", stages: {}, automation: { stateFile: path.join(dir, "state.json") }, policy: { auto: [], ask: [], never: [] } };
  const cli = await import("./cli.mjs");
  const cache = path.join(tmpdir(), `mianyang-status-cache-TEST.json`);
  // 预置新鲜缓存
  writeFileSync(cache, JSON.stringify({ at: new Date().toISOString(), snapshot: { tickets: [{ n: 1 }], now: new Date().toISOString() } }));
  let calls = 0;
  const adapters = { tracker: { listTickets: async () => { calls++; return []; }, listSprints: async () => [] }, vcs: { listPrs: async () => [], listWorktrees: async () => [], listRemoteBranches: async () => [], branchFiles: async () => [] }, runner: { snapshot: async () => ({}) } };
  const s1 = await cli.statusSnapshot(cfg, adapters, {});
  assert.equal(s1.__cached, true);
  assert.equal(calls, 0, "新鲜缓存不触发采集");
  // 过期缓存 → 真采集并回写
  writeFileSync(cache, JSON.stringify({ at: "2000-01-01T00:00:00Z", snapshot: {} }));
  const s2 = await cli.statusSnapshot(cfg, adapters, {});
  assert.equal(s2.__cached, undefined);
  assert.ok(calls >= 1, "过期缓存触发真采集");
  const rewritten = JSON.parse(readFileSync(cache, "utf8"));
  assert.ok(rewritten.snapshot && rewritten.at, "采集后回写缓存");
  // --fresh 绕过缓存
  writeFileSync(cache, JSON.stringify({ at: new Date().toISOString(), snapshot: { tickets: [] } }));
  const s3 = await cli.statusSnapshot(cfg, adapters, { fresh: true });
  assert.equal(s3.__cached, undefined);
  if (existsSync(cache) && cfg.project === "TEST") { /* 留给断言完毕 */ }
});

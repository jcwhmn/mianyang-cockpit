// MIANYANG-22:stats 聚合纯函数(空数据/单条/混合 verdict)。
import assert from "node:assert/strict";
import test from "node:test";
import { formatStats, parseRecords, summarize } from "./stats.mjs";

test("S1:空数据零值,不抛错", () => {
  const s = summarize(parseRecords(""));
  assert.equal(s.total, 0);
  assert.equal(s.passRate, 0);
  assert.equal(s.avgBuildMs, 0);
  assert.deepEqual(s.failures, []);
  assert.deepEqual(s.tickets, []);
  assert.deepEqual(s.flakes, []);
  assert.match(formatStats(s), /样本 0 轮/);
});

test("S2:parseRecords 跳过空行与损坏行", () => {
  const text = '{"ticket":"YPJ-1","verdict":"create-pr"}\n\nnot-json\n{"ticket":"YPJ-2"}\n';
  assert.equal(parseRecords(text).length, 2);
});

test("S3:单条通过记录", () => {
  const rec = {
    ticket: "YPJ-214", headSha: "12290c2", run: "2026-12-24T11-12-29", rework: false,
    checklist: { e2e: "web/e2e/roadmap.spec.ts", apiHttp: false },
    buildMs: 27000, e2eMs: 91000, verdict: "create-pr", failures: [], env: false,
  };
  const s = summarize([rec]);
  assert.equal(s.total, 1);
  assert.equal(s.passed, 1);
  assert.equal(s.passRate, 1);
  assert.equal(s.avgBuildMs, 27000);
  assert.equal(s.avgE2eMs, 91000);
  assert.equal(s.reworkRate, 0);
  assert.equal(s.tickets[0].ticket, "YPJ-214");
  assert.equal(s.tickets[0].lastVerdict, "create-pr");
  const out = formatStats(s);
  assert.match(out, /100\.0% \(1\/1\)/);
  assert.match(out, /27000ms/);
});

test("S4:混合 verdict:通过率/失败分布/返工率/flake 榜", () => {
  const rows = [
    { ticket: "YPJ-1", headSha: "aaa", run: "r1", rework: false, buildMs: 100, e2eMs: 200, verdict: "create-pr", failures: [] },
    { ticket: "YPJ-1", headSha: "aaa", run: "r2", rework: true, buildMs: 200, e2eMs: 400, verdict: "return-dev", failures: ["e2e: a.spec.ts", "api.http: 失败 2/10"] },
    { ticket: "YPJ-2", headSha: "bbb", run: "r3", rework: false, buildMs: 300, e2eMs: 600, verdict: "manual-test", failures: [] },
    { ticket: "YPJ-3", headSha: "ccc", run: "r4", rework: false, buildMs: 400, e2eMs: 800, verdict: "alert-env", failures: ["env: 清测试库失败", "e2e: a.spec.ts"] },
  ];
  const s = summarize(rows);
  assert.equal(s.total, 4);
  assert.equal(s.passed, 2);
  assert.equal(s.passRate, 0.5);
  assert.equal(s.reworkRuns, 1);
  assert.equal(s.reworkRate, 0.25);
  assert.deepEqual(s.failures[0], { reason: "e2e: a.spec.ts", count: 2 });
  assert.equal(s.failures.length, 3);
  assert.equal(s.avgBuildMs, 250);
  assert.equal(s.flakes.length, 1);
  assert.equal(s.flakes[0].ticket, "YPJ-1");
  assert.deepEqual(s.flakes[0].verdicts, ["create-pr", "return-dev"]);
  const out = formatStats(s);
  assert.match(out, /50\.0% \(2\/4\)/);
  assert.match(out, /2× e2e: a\.spec\.ts/);
  assert.match(out, /YPJ-1 @ aaa/);
});

test("S5:同票同 sha 同为通过不算 flake", () => {
  const rows = [
    { ticket: "YPJ-1", headSha: "aaa", run: "r1", verdict: "create-pr", failures: [] },
    { ticket: "YPJ-1", headSha: "aaa", run: "r2", verdict: "manual-test", failures: [] },
  ];
  assert.deepEqual(summarize(rows).flakes, []);
});

// MIANYANG-22(spec flow-engine-S2-record.md):QA 留痕引擎侧写入 —— 四出口 + 只追加 + 失败不阻断。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { appendRecord, newRecord, parseRunLog, recordForRun, syncRecords } from "./record.mjs";

function makeRuns() {
  const runsDir = mkdtempSync(path.join(tmpdir(), "qa-runs-"));
  const mk = (name, files) => {
    const dir = path.join(runsDir, name);
    mkdirSync(dir, { recursive: true });
    for (const [f, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      writeFileSync(path.join(dir, f), content);
    }
    return dir;
  };
  return { runsDir, mk };
}

const verdictJson = (action, extra = {}) =>
  JSON.stringify({ action, plan: { hasSection: true, e2e: null, apiHttp: false, manualTests: [], unknown: [] }, row: { number: "YPJ-214", rework: true } }, null, 1) + (extra.tail ?? "");

const NORMAL_LOG = `2026-12-24T11:12:29.548Z 开始(返工=true branch=feat/YPJ-214-workspace-roadmap)
2026-12-24T11:12:35.965Z 分支就绪 feat/YPJ-214-workspace-roadmap@12290c2c
2026-12-24T11:12:36.181Z app-infra build test(含 bootJar + 镜像)…
2026-12-24T11:13:03.642Z app-infra up test…
2026-12-24T11:13:32.907Z 清单 {"hasSection":true,"e2e":"web/e2e/roadmap.spec.ts","apiHttp":false}
2026-12-24T11:13:32.908Z 跑 e2e(web/e2e/roadmap.spec.ts)
2026-12-24T11:15:03.909Z e2e 绿:通过 16/16
2026-12-24T11:15:03.912Z 判定 create-pr
`;

test("R1:newRecord 骨架字段齐全(契约 §2 顺序)", () => {
  const rec = newRecord({ ticket: "YPJ-214", run: "2026-12-24T11-12-29", rework: true });
  assert.deepEqual(Object.keys(rec), [
    "ticket", "headSha", "run", "rework", "checklist", "buildMs", "e2eMs", "verdict", "failures", "env",
  ]);
});

test("R2:parseRunLog 解析时间戳行,跳过其它行", () => {
  const lines = parseRunLog("垃圾行\n2026-12-24T11:12:29.548Z 开始\n");
  assert.equal(lines.length, 1);
  assert.equal(lines[0].msg, "开始");
});

test("正常出口 create-pr:字段齐全,sha 取 7 位,耗时来自 run.log", () => {
  const { runsDir, mk } = makeRuns();
  mk("2026-12-24T11-12-29-YPJ-214", {
    "run.log": NORMAL_LOG,
    "verdict.json": JSON.stringify({
      action: "create-pr",
      plan: { e2e: "web/e2e/roadmap.spec.ts", apiHttp: false },
      row: { number: "YPJ-214", rework: true },
    }),
  });
  const rec = recordForRun(path.join(runsDir, "2026-12-24T11-12-29-YPJ-214"), "2026-12-24T11-12-29-YPJ-214");
  assert.equal(rec.ticket, "YPJ-214");
  assert.equal(rec.run, "2026-12-24T11-12-29");
  assert.equal(rec.headSha, "12290c2");
  assert.equal(rec.rework, true);
  assert.deepEqual(rec.checklist, { e2e: "web/e2e/roadmap.spec.ts", apiHttp: false });
  assert.ok(Math.abs(rec.buildMs - 27_461) < 5, `buildMs=${rec.buildMs}`);
  assert.ok(Math.abs(rec.e2eMs - 91_001) < 5, `e2eMs=${rec.e2eMs}`);
  assert.equal(rec.verdict, "create-pr");
  assert.deepEqual(rec.failures, []);
  assert.equal(rec.env, false);
});

test("出口2 回派 return-dev:failures 取 report.json 失败用例", () => {
  const { runsDir, mk } = makeRuns();
  mk("2026-12-24T13-14-57-YPJ-215", {
    "run.log": `2026-12-24T13:15:06.275Z 分支就绪 feat/YPJ-215-gantt-export@64f4075e
2026-12-24T13:15:07.200Z app-infra build test…
2026-12-24T13:15:44.818Z app-infra up test…
2026-12-24T13:16:14.270Z 跑 e2e(web/e2e/gantt-export.spec.ts)
2026-12-24T13:18:11.943Z e2e 红:通过 13/14
2026-12-24T13:18:11.946Z 判定 return-dev
`,
    "verdict.json": JSON.stringify({
      action: "return-dev",
      plan: { e2e: "web/e2e/gantt-export.spec.ts", apiHttp: false },
      row: { number: "YPJ-215", rework: false },
    }),
    "e2e/report.json": JSON.stringify({
      suites: [{ specs: [{ file: "gantt.spec.ts", title: "导出 PNG", ok: false }, { file: "gantt.spec.ts", title: "绿用例", ok: true }] }],
    }),
  });
  const rec = recordForRun(path.join(runsDir, "2026-12-24T13-14-57-YPJ-215"), "2026-12-24T13-14-57-YPJ-215");
  assert.equal(rec.verdict, "return-dev");
  assert.equal(rec.env, false);
  assert.deepEqual(rec.failures, ["e2e: gantt.spec.ts › 导出 PNG"]);
});

test("出口3 异常:动作失败进 failures,verdict 沿用判定;无 verdict.json 的轮次跳过", () => {
  const { runsDir, mk } = makeRuns();
  mk("2026-12-16T20-45-00-YPJ-550", {
    "run.log": `2026-12-16T20:45:34.995Z 判定 create-pr
2026-12-16T20:45:37.887Z 动作失败:create-pr gh pr create 失败:HTTP 401: Bad credentials
`,
    "verdict.json": JSON.stringify({ action: "create-pr", plan: {}, row: { number: "YPJ-550", rework: false } }),
  });
  mk("2026-12-16T20-46-00-YPJ-550", { "run.log": "2026-12-16T20:46:00.000Z 开始\n" }); // 轮次未结束
  const rec = recordForRun(path.join(runsDir, "2026-12-16T20-45-00-YPJ-550"), "2026-12-16T20-45-00-YPJ-550");
  assert.equal(rec.verdict, "create-pr");
  assert.deepEqual(rec.failures, ["anomaly: create-pr: gh pr create 失败:HTTP 401: Bad credentials"]);
  assert.equal(recordForRun(path.join(runsDir, "2026-12-16T20-46-00-YPJ-550"), "2026-12-16T20-46-00-YPJ-550"), null);
});

test("出口4 环境故障 alert-env:env=true + failures 记 env", () => {
  const { runsDir, mk } = makeRuns();
  mk("2026-12-16T20-44-28-YPJ-550", {
    "run.log": `2026-12-16T20:44:32.769Z 分支就绪 feat/YPJ-550@db0a6e79
2026-12-16T20:45:34.995Z 判定 alert-env
`,
    "verdict.json": JSON.stringify({ action: "alert-env", plan: {}, row: { number: "YPJ-550", rework: false } }),
  });
  const rec = recordForRun(path.join(runsDir, "2026-12-16T20-44-28-YPJ-550"), "2026-12-16T20-44-28-YPJ-550");
  assert.equal(rec.env, true);
  assert.equal(rec.verdict, "alert-env");
  assert.deepEqual(rec.failures, ["env: 环境故障(详见 run.log)"]);
});

test("R4:syncRecords 只追加不覆盖,已记录的 run 不重写;写失败只记日志不抛", () => {
  const { runsDir, mk } = makeRuns();
  mk("2026-12-24T11-12-29-YPJ-214", {
    "run.log": NORMAL_LOG,
    "verdict.json": JSON.stringify({ action: "create-pr", plan: {}, row: { number: "YPJ-214", rework: true } }),
  });
  const warns = [];
  assert.equal(syncRecords(runsDir, (m) => warns.push(m)), 1);
  appendRecord(runsDir, newRecord({ ticket: "YPJ-1", run: "t1" }));
  assert.equal(syncRecords(runsDir, (m) => warns.push(m)), 0); // 已记录的不再写
  const lines = readFileSync(path.join(runsDir, "index.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines[0]).ticket, "YPJ-214");
  assert.equal(JSON.parse(lines[1]).ticket, "YPJ-1");
  // runsDir 指向普通文件 → 扫描失败,返回 0 且不抛(写失败不阻断本轮)
  const file = path.join(runsDir, "..", path.basename(runsDir) + "-file");
  writeFileSync(file, "not a dir");
  assert.equal(syncRecords(file, (m) => warns.push(m)), 0);
  assert.ok(warns.some((m) => m.includes("QA 留痕")));
});

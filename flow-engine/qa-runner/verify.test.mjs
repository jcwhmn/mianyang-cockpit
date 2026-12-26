// YPJ-481:结果解析 —— spec 0292 §5 E(playwright json / api.http 摘要)。
import assert from "node:assert/strict";
import test from "node:test";
import { parseApiHttpSummary, parsePlaywrightJson } from "./verify.mjs";

test("playwright:全绿 → failed 为空,passed 取 expected", () => {
  const r = parsePlaywrightJson({ stats: { expected: 412, unexpected: 0, flaky: 0, skipped: 2 }, suites: [] });
  assert.deepEqual(r, { total: 414, passed: 412, failed: [], skipped: 2 });
});

test("playwright:嵌套 suites 里的失败用例被逐条收集(带 file/line/首行错误)", () => {
  const json = {
    stats: { expected: 10, unexpected: 1, flaky: 0, skipped: 0 },
    suites: [
      {
        title: "board",
        file: "board.spec.ts",
        suites: [
          {
            title: "拖拽",
            specs: [
              {
                title: "超限回弹",
                ok: false,
                line: 88,
                tests: [
                  {
                    ok: false,
                    results: [{ error: { message: "expect(409).toBe(200)\n  at board.spec.ts:88" } }],
                  },
                ],
              },
              { title: "正常拖动", ok: true, tests: [{ ok: true, results: [{}] }] },
            ],
          },
        ],
      },
    ],
  };
  const r = parsePlaywrightJson(json);
  assert.equal(r.failed.length, 1);
  assert.equal(r.failed[0].file, "board.spec.ts");
  assert.equal(r.failed[0].line, 88);
  assert.match(r.failed[0].title, /拖拽.*超限回弹/);
  assert.match(r.failed[0].error, /409/);
});

test("api.http:解析 run-api-http.mjs 的「报告:」+「汇总:」两行(真实格式)", () => {
  const out = "…逐请求行…\n报告:D:\\r\\reports\\api-http-2026-12-14T10-00-00.md\n汇总:执行 749/静态 749,通过 749,失败 0,跳过 0\n";
  assert.deepEqual(parseApiHttpSummary(out), {
    reportPath: "D:\\r\\reports\\api-http-2026-12-14T10-00-00.md",
    executed: 749,
    total: 749,
    passed: 749,
    failed: 0,
    skipped: 0,
  });
});

test("api.http:失败/跳过也解析出数字(判定交给 ok 标记)", () => {
  const r = parseApiHttpSummary("报告:D:/r/x.md\n汇总:执行 90/静态 96,通过 84,失败 4,跳过 2");
  assert.equal(r.failed, 4);
  assert.equal(r.skipped, 2);
  assert.equal(r.passed, 84);
});

test("api.http:无摘要行 → null(调用方按未产出报告处理)", () => {
  assert.equal(parseApiHttpSummary("error: ijhttp 未启动"), null);
});
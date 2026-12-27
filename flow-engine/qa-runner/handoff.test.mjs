// MIANYANG-75:交接契约纯函数 —— schema v1、结论读取器、mt-result 强制校验、幂等、Slack 截断。
import assert from "node:assert/strict";
import test from "node:test";
import {
  buildHandoff,
  checkMtResult,
  handoffSha,
  isHandoff,
  parseFencedJson,
  readConclusion,
  sameEnv,
  truncateLines,
} from "./handoff.mjs";

const SHA = "a".repeat(40);
const C = (body) => ({ body });

test("buildHandoff:schema v1 字段齐全,sha 40 位校验", () => {
  const text = buildHandoff({ ticket: "YPJ-663", sha: SHA, branch: "feat/x", runDir: ".qa-runs/1-663", auto: { e2e: { total: 3, passed: 3 }, apiHttp: { executed: 904, failed: 0 } }, manualTests: ["能登录"], mode: "3.1" });
  const obj = JSON.parse(text.match(/```json\s*\n([\s\S]*?)```/)[1]);
  assert.equal(obj.v, 1);
  assert.equal(obj.kind, "qa-handoff");
  assert.equal(obj.sha, SHA);
  assert.equal(obj.mode, "3.1");
  assert.throws(() => buildHandoff({ ticket: "t", sha: "short", branch: "b", runDir: "r" }), /40 位/);
});

test("parseFencedJson:第一条 json 块;坏 JSON/无块 → null", () => {
  assert.equal(parseFencedJson(`前文\n${buildHandoff({ ticket: "t", sha: SHA, branch: "b", runDir: "r" })}`).kind, "qa-handoff");
  assert.equal(parseFencedJson("普通 comment"), null);
  assert.equal(parseFencedJson("```json\n{bad\n```"), null);
});

test("handoffSha:取最后一条合法交接的 sha;夹杂其它 comment 不干扰", () => {
  const h1 = buildHandoff({ ticket: "t", sha: "b".repeat(40), branch: "b", runDir: "r" });
  const h2 = buildHandoff({ ticket: "t", sha: SHA, branch: "b", runDir: "r" });
  assert.equal(handoffSha([C("聊天"), C(h1), C("再聊"), C(h2)]), SHA);
  assert.equal(handoffSha([C("没有交接")]), null);
});

test("readConclusion:严格两值 —— 通过 / 不通过 / 缺结论 / 没 mt-result", () => {
  const good = { v: 1, kind: "mt-result", items: [{ item: "登录", expected: "进首页", actual: "进了", repro: "点登录" }] };
  const fence = (obj) => C("```json\n" + JSON.stringify(obj) + "\n```");
  assert.deepEqual(readConclusion([C(buildHandoff({ ticket: "t", sha: SHA, branch: "b", runDir: "r" })), C("通过")]), { verdict: "pass", reason: null });
  assert.equal(readConclusion([C("通过"), fence(good), C("不通过")]).verdict, "fail");
  // 不通过但缺 mt-result → no-result,不动作;裸 JSON(无 fence)同样不算
  const nr = readConclusion([C("聊"), C("不通过")]);
  assert.equal(nr.verdict, "no-result");
  assert.match(nr.reason, /mt-result/);
  assert.equal(readConclusion([C("聊"), C(JSON.stringify(good)), C("不通过")]).verdict, "no-result");
  // 恰好为 QA 交接 comment = 未出结论
  assert.equal(readConclusion([C(buildHandoff({ ticket: "t", sha: SHA, branch: "b", runDir: "r" }))]).verdict, "none");
  assert.equal(readConclusion([]).verdict, "none");
});

test("checkMtResult:items 空 / actual 或 repro 空 → 拒", () => {
  const ok = { v: 1, kind: "mt-result", items: [{ item: "a", expected: "b", actual: "c", repro: "d" }] };
  assert.equal(checkMtResult(ok), null);
  assert.match(checkMtResult({ v: 1, kind: "mt-result", items: [] }), /为空/);
  assert.match(checkMtResult({ v: 1, kind: "mt-result", items: [{ item: "a", expected: "b", actual: "", repro: "d" }] }), /缺 actual/);
  assert.match(checkMtResult({ v: 1, kind: "other", items: ok.items }), /mt-result/);
});

test("sameEnv:幂等键 ticket+sha —— sha 变了 = 环境作废", () => {
  assert.equal(sameEnv(SHA, SHA), true);
  assert.equal(sameEnv("b".repeat(40), SHA), false);
  assert.equal(sameEnv(null, SHA), false);
});

test("truncateLines:超 4000 字符砍尾并留「另 N 项」提示", () => {
  const lines = Array.from({ length: 200 }, (_, i) => `用例 ${i} ${"x".repeat(60)}`);
  const out = truncateLines(lines);
  assert.ok(out.length < lines.length);
  assert.match(out.at(-1), /另 \d+ 项见票面/);
  // 合计不超限
  const used = out.reduce((n, l) => n + l.length + 1, 0);
  assert.ok(used <= 3800 + 40);
  assert.deepEqual(truncateLines(["短", "行"]), ["短", "行"]);
});

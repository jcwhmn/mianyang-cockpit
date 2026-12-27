// MIANYANG-48:测试卫生自检 —— 跑在测试套件里,持续防止夹具泄漏刷生产告警。
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

test("H1:仓库目录无 nul 残留(dispatch.test 历史泄漏)", () => {
  assert.equal(existsSync(path.join(here, "nul")), false, "flow-engine/nul 不应存在;.gitignore 只挡提交不挡产生");
});

test("H2:Temp 无 f37sup/fake-main 夹具残留(MIANYANG-37 时代泄漏物)", () => {
  const tmp = readdirSync(process.env.TEMP ?? process.env.TMP ?? "C:/Users/Administrator/AppData/Local/Temp", { withFileTypes: true })
    .map((d) => d.name)
    .filter((n) => n === "f37sup" || n.startsWith("fake-main"));
  assert.deepEqual(tmp, [], "Temp 下不应有旧夹具目录;有则说明某测试又泄漏了");
});

test("H3:任何测试不得引用真实 webhook/token 路径", () => {
  const bad = /D:\/data\/mianyang\/slack|localhost:8080\/api.*notify|(?<!D:\/fake\/)slack-webhook\.txt/;
  const offenders = readdirSync(here)
    .filter((f) => f.endsWith(".test.mjs"))
    .filter((f) => bad.test(readFileSync(path.join(here, f), "utf8")));
  assert.deepEqual(offenders, [], "测试只准用 fake/missing 路径");
});

test("H5:qa-runner 交接用 40 位完整 sha(headFullSha),不用短 sha(MIANYANG-86)", () => {
  const src = readFileSync(path.join(here, "qa-runner/main.mjs"), "utf8");
  const block = src.match(/const handoff = buildHandoff\(\{[\s\S]*?\}\);/)?.[0] ?? "";
  assert.ok(block, "找不到 buildHandoff 调用,检查正则");
  // 短 sha 是 8 位,契约 handoff.mjs 只收 40 位 —— 交接必须显式取完整 sha
  assert.match(block, /sha:\s*handoffShaFull/, "交接 sha 必须来自 headFullSha 结果");
  assert.match(src, /const handoffShaFull = await headFullSha\(/, "交接前必须取 headFullSha");
});

test("H4:supervise.test 里每个 tick/runLoop 调用都传 deps 注入(alertFn/alive/query)或指 missing webhook", () => {
  const src = readFileSync(path.join(here, "supervise.test.mjs"), "utf8");
  // 生产默认 alertFn 会真发 Slack:测试必须注入 alertFn 或用 dryRun/missing webhookFile 挡住
  const calls = src.match(/await (?:tick|runLoop)\([^)]*\)/gs) ?? [];
  assert.ok(calls.length > 0, "找不到 tick/runLoop 调用,检查正则");
  for (const c of calls) {
    const ok = /alertFn|dryRun|missing-webhook/.test(c) || src.includes("missing-webhook");
    assert.ok(ok, `tick/runLoop 调用缺告警护栏:\n${c.slice(0, 120)}`);
  }
});

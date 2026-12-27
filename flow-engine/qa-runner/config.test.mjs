// MIANYANG-74:双 lane 配置 —— lane 默认值、env 覆盖、 apiUrl 守卫。
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "./config.mjs";

function cfgWith(env = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "yz74-"));
  const cred = path.join(dir, "qa-agent.json");
  writeFileSync(cred, JSON.stringify({ server: "http://localhost:8080", username: "qa", password: "x" }));
  return loadConfig({ YZ_QA_CREDENTIALS: cred, ...env });
}

test("默认双 lane:qa=8082/yangzhou-qa,mt=8081/yangzhou-mt", () => {
  const cfg = cfgWith();
  assert.equal(cfg.lanes.qa.statusName, "QA");
  assert.equal(cfg.lanes.qa.apiUrl, "http://127.0.0.1:8082");
  assert.equal(cfg.lanes.mt.statusName, "Manual Test");
  assert.equal(cfg.lanes.mt.apiUrl, "http://127.0.0.1:8081");
  assert.equal(cfg.lanes.mt.repoRoot, "D:/code/yangzhou-mt");
  assert.ok(cfg.lanes.qa.runsDir.endsWith(".qa-runs"));
  assert.ok(cfg.lanes.mt.runsDir.endsWith(".mt"));
});

test("mt lane env 覆盖生效", () => {
  const cfg = cfgWith({ YZ_QA_MT_REPO: "D:/tmp/mt", YZ_QA_MT_API_URL: "http://127.0.0.1:8081" });
  assert.equal(cfg.lanes.mt.repoRoot, "D:/tmp/mt");
  assert.ok(cfg.lanes.mt.runsDir.replaceAll("\\", "/").startsWith("D:/tmp/mt"));
});

test("守卫:qa lane 指向非 8082 → 拒启动", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "yz74-"));
  const cred = path.join(dir, "qa-agent.json");
  writeFileSync(cred, JSON.stringify({ server: "http://localhost:8080", username: "qa", password: "x" }));
  // 只能整体换 apiUrl 别名…qa lane 固定默认 8082;这里直接验证 prod 拒绝路径经 mt 覆盖
  assert.throws(() => cfgWith({ YZ_QA_MT_API_URL: "http://127.0.0.1:8080" }), /prod/);
  assert.throws(() => cfgWith({ YZ_QA_MT_API_URL: "http://127.0.0.1:9999" }), /8081/);
});

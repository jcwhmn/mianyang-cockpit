// MIANYANG-69:静默守卫 —— 扫描器单测 + 全仓静态检查(缺 windowsHide 即红)。
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { defaultDirs, scanDirs, scanText } from "./script/check-silent.mjs";

test("scanText:spawn 缺 windowsHide → 报;有 windowsHide:true → 过", () => {
  const bad = scanText(`spawn(node, [x], { stdio: "ignore" });\n`, "a.mjs");
  assert.equal(bad.length, 1);
  assert.match(bad[0], /a\.mjs:1 .* 缺 windowsHide:true/);
  const good = scanText(`spawn(node, [x], { stdio: "ignore", windowsHide: true });\n`, "a.mjs");
  assert.deepEqual(good, []);
});

test("scanText:execFileSync 跨行 options 也认;Start-Process 缺 -WindowStyle Hidden → 报", () => {
  const cross = scanText("execFileSync(\"git\", args, {\n  cwd,\n  windowsHide: true,\n});\n", "b.mjs");
  assert.deepEqual(cross, []);
  const ps1 = scanText("Start-Process powershell -File x.ps1\n", "c.ps1");
  assert.equal(ps1.length, 1);
  const psOk = scanText("Start-Process powershell -WindowStyle Hidden -File x.ps1\n", "c.ps1");
  assert.deepEqual(psOk, []);
});

test("scanDirs:故意造一个缺 windowsHide 的文件 → 命中(等价守卫非零退出路径)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "silent-guard-"));
  writeFileSync(path.join(dir, "bad.mjs"), "const c = spawn(\"cmd\", []);\n");
  const bad = scanDirs([dir]);
  assert.equal(bad.length, 1);
  assert.match(bad[0], /bad\.mjs:1/);
});

test("本仓 flow-engine + qa-runner 全量扫描:0 违例(回归守卫)", () => {
  const bad = scanDirs(defaultDirs());
  assert.deepEqual(bad, [], `静默违例:\n${bad.join("\n")}`);
});

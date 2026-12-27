// spec 编号纯函数单测(2026-12-19 撞号两次后加的 git 全分支扫描)。
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { collectNumbers, collectNumbersFromGit, collectNumbersFromPaths, nextNumber } from "./spec-next.mjs";

test("提取 docs/spec 根与 sprint 子目录的编号", () => {
  const lines = [
    "docs/spec/0356-YPJ-599-name-disambiguation.md",
    "docs/spec/V39/0340-YPJ-574-cache-infra.md",
    "",
    "backend/api/Foo.kt",
  ];
  assert.deepEqual(collectNumbersFromPaths(lines), [340, 356]);
});

test("同一号出现多次只算一次", () => {
  assert.deepEqual(collectNumbersFromPaths(["docs/spec/0351-a.md", "docs/spec/0351-b.md"]), [351]);
});

test("nextNumber 不小于工作区最大号", () => {
  const nums = collectNumbers();
  assert.ok(Number(nextNumber()) > (nums.at(-1) ?? 0));
});

test("nextNumber 不小于任一未合并分支上出现过的号(git 全分支历史)", () => {
  const next = Number(nextNumber());
  for (const n of collectNumbersFromGit()) assert.ok(next > n, `撞号:${n}`);
});
test("nextNumber:自定义目录时仍扫仓库全分支历史(回归 A146:早先误传 dirname 导致漏号)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "spec-next-"));
  writeFileSync(path.join(dir, "0001-legacy.md"), "");
  const gitMax = collectNumbersFromGit().at(-1) ?? 0;
  assert.ok(Number(nextNumber(dir)) > gitMax, "应大于 git 全分支最大号 " + gitMax);
});

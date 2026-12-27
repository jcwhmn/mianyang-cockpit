// YPJ-529(spec 0316):零差异分支判定 —— 临时仓实测(git 语义不可 mock)。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { branchDiffEmpty } from "./git.mjs";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
const commit = (cwd, name, content) => {
  writeFileSync(path.join(cwd, name), content);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", name);
};

/** main 分支已提交 1 次;origin/main 指向它;HEAD 从 main 切出(feature 分支)。 */
function repo() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "yz-zero-diff-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@t");
  git(dir, "config", "user.name", "t");
  commit(dir, "a.txt", "1");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(dir, "switch", "-q", "-c", "feat");
  return dir;
}

test("C1:分支自 main 切出且无 commit → 零差异", async () => {
  assert.deepEqual((await branchDiffEmpty(repo())).empty, true);
});

test("C2:分支上新增 1 个 commit(哪怕只一行文档)→ 非零差异", async () => {
  const dir = repo();
  commit(dir, "b.txt", "1");
  assert.deepEqual((await branchDiffEmpty(dir)).empty, false);
});

test("C3:main 已前进、分支无改动 → 仍判零差异(merge-base 语义)", async () => {
  const dir = repo();
  git(dir, "switch", "-q", "main");
  commit(dir, "c.txt", "1");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(dir, "switch", "-q", "feat");
  assert.deepEqual((await branchDiffEmpty(dir)).empty, true);
});

test("C4:非 git 目录 → ok=false(调用方不跳过,行为不变)", async () => {
  const r = await branchDiffEmpty(mkdtempSync(path.join(os.tmpdir(), "yz-nogit-")));
  assert.equal(r.ok, false);
  assert.equal(r.empty, false);
});
#!/usr/bin/env node
// 取下一个空闲 spec 编号 —— 扫 docs/spec 全部子目录 + **所有分支的历史**(2026-12-19 起)。
// 用法:node script/spec-next.mjs  → 打印 4 位号(如 0359)
// 为什么需要:旧口径「ls docs/spec | tail -3」在分目录后失效;并行线反复撞号(0290..0334 共 12 组,
// 2026-12-19 又撞 0351×2 / 0355×2)。只扫工作区/只扫 main 都会漏「未合并分支上的号」,
// 故编号全集 = `git log --all -- docs/spec` 里出现过的所有 4 位前缀(含已删分支的历史)。
import { readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const REPO_ROOT = path.resolve(process.env.YZ_REPO_ROOT ?? "D:/code/yangzhou");
const SPEC_DIR = path.join(REPO_ROOT, "docs", "spec");

/** 递归收集工作区编号(文件名前缀 4 位数字);返回升序去重列表。 */
export function collectNumbers(dir = SPEC_DIR) {
  const nums = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      nums.push(...collectNumbers(full));
      continue;
    }
    const m = /^(\d{4})-/.exec(entry);
    if (m) nums.push(Number(m[1]));
  }
  return [...new Set(nums)].sort((a, b) => a - b);
}

/** 从 `git log --all` 输出的文件路径行里提取编号(纯函数,便于测)。 */
export function collectNumbersFromPaths(lines) {
  const nums = new Set();
  for (const line of lines) {
    const m = /(?:^|\/)docs\/spec\/(?:\w+\/)?(\d{4})-/.exec(line.replace(/\\/g, "/"));
    if (m) nums.add(Number(m[1]));
  }
  return [...nums].sort((a, b) => a - b);
}

/** 全分支历史里的编号;无 git 或不认识仓库时返回空表(退化为只扫工作区)。 */
export function collectNumbersFromGit(root = REPO_ROOT) {
  try {
    const out = execFileSync(
      "git",
      ["log", "--all", "--name-only", "--pretty=format:", "--", "docs/spec"],
      { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    return collectNumbersFromPaths(out.split("\n"));
  } catch {
    return [];
  }
}

export function nextNumber(dir = SPEC_DIR) {
  // git 扫描必须走仓库根:早先误传 `path.dirname(dir)`(=docs/),`git log -- docs/spec` 在该 cwd 下找不到路径 → 全分支历史被静默漏掉(2026-12-20 YPJ-601/602 连撞 0359,台账 A146)。
  const nums = [...collectNumbers(dir), ...collectNumbersFromGit(REPO_ROOT)];
  return String(Math.max(0, ...nums) + 1).padStart(4, "0");
}

if (process.argv[1] && import.meta.url === new URL(`file:///${process.argv[1].replace(/\\/g, "/")}`).href) {
  console.log(nextNumber());
}
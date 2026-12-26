// YPJ-481(spec 0292 §5 F):回写票面 / 建 PR。副作用的唯一出口。
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { run } from "./proc.mjs";

const tail = (s, n = 30) => String(s ?? "").trim().split(/\r?\n/).slice(-n).join("\n");

/** F3/F4/F5:统一 comment 模板(人读优先)。 */
export function failureComment({ number, branch, sha, verdict, e2e, apiHttp, runRelDir, extra }) {
  const lines = [
    `[QA Runner] ${verdict === "alert-env" ? "环境故障(非代码问题)" : "验证失败"}(${number} 自动执行)`,
    "",
    `- 分支:${branch ?? "(无)"}${sha ? ` @ ${sha}` : ""}`,
    `- 环境:test 容器 8082`,
    e2e ? `- e2e:失败 ${e2e.failed.length} / 通过 ${e2e.passed}${e2e.timedOut ? "(超时)" : ""}` : null,
    ...(e2e?.failed ?? []).slice(0, 8).map((f) => `  - ${f.file}:${f.line ?? "?"} ${f.title}${f.error ? ` —— ${f.error}` : ""}`),
    apiHttp?.summary
      ? `- api.http:失败 ${apiHttp.summary.failed} / 执行 ${apiHttp.summary.executed}${apiHttp.summary.skipped ? `(跳过 ${apiHttp.summary.skipped})` : ""}(报告:${rel(apiHttp.summary.reportPath)})`
      : apiHttp
        ? `- api.http:未产出报告${apiHttp.timedOut ? "(超时)" : ""}`
        : null,
    runRelDir ? `- 运行记录:${runRelDir}/` : null,
    extra ? `- 摘要:\n${indent(tail(extra, 20))}` : null,
    "",
    verdict === "alert-env"
      ? "判定:环境故障 → 票留 QA,不派回(修好环境后可重跑)。"
      : "判定:测试/构建故障 → 回派开发修复后重新移入 QA。",
  ];
  return lines.filter((l) => l !== null).join("\n");
}

export function successComment({ number, branch, sha, plan, e2e, apiHttp, prUrl, runRelDir }) {
  return [
    `[QA Runner] 验证通过(${number} 自动执行)`,
    "",
    `- 分支:${branch ?? "(无)"}${sha ? ` @ ${sha}` : ""}`,
    e2e ? `- e2e:通过 ${e2e.passed}/${e2e.total}` : "- e2e:未要求",
    apiHttp?.summary ? `- api.http:全绿(执行 ${apiHttp.summary.executed})` : "- api.http:未要求",
    plan?.manualTests?.length ? `- manual test:${plan.manualTests.length} 项(转人工)` : null,
    prUrl ? `- PR:${prUrl}` : null,
    runRelDir ? `- 运行记录:${runRelDir}/` : null,
  ]
    .filter((l) => l !== null)
    .join("\n");
}

/** YPJ-529(spec 0316):零差异分支 —— 跳过 PR 直推 Done 的回写文案。 */
export function zeroDiffComment({ number, branch, sha, plan, e2e, apiHttp, runRelDir }) {
  return [
    `[QA Runner] 验证通过(${number} 自动执行)`,
    "",
    `- 分支:${branch ?? "(无)"}${sha ? ` @ ${sha}` : ""}`,
    e2e ? `- e2e:通过 ${e2e.passed}/${e2e.total}` : "- e2e:未要求",
    apiHttp?.summary ? `- api.http:全绿(执行 ${apiHttp.summary.executed})` : "- api.http:未要求",
    plan?.manualTests?.length ? `- manual test:${plan.manualTests.length} 项(转人工)` : null,
    "- **分支与 main 零差异(无代码改动)→ 未建 PR,按通过直推 Done**",
    runRelDir ? `- 运行记录:${runRelDir}/` : null,
  ]
    .filter((l) => l !== null)
    .join("\n");
}

/** YPJ-547(spec 0318):动作失败回写 —— 不静默,带步名与原文摘要。 */
export function anomalyComment({ number, step, detail, runRelDir }) {
  return [
    `[QA Runner] 动作失败:${step}(${number} 自动执行)`,
    "",
    `- 分支/步骤:${step}`,
    `- 原文:\n${indent(tail(detail, 20))}`,
    runRelDir ? `- 运行记录:${runRelDir}/` : null,
    "",
    "判定:Runner 自身动作失败(非代码问题) → 本轮已停手,不回派;连续同类失败会自动回 In Progress。",
  ]
    .filter((l) => l !== null)
    .join("\n");
}

/** F1/F6:已开 PR 不重复建(返回已有链接)。 */
export async function createPr({ api, itemId, number, title, branch, sha, body, cwd }) {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), "qa-pr-")), "body.md");
  writeFileSync(file, body);
  const r = await run(
    "gh",
    ["pr", "create", "--base", "main", "--head", branch, "--title", `${number}: ${title}`, "--body-file", file],
    { cwd, timeoutMs: 120_000 },
  );
  if (r.code !== 0) throw new Error(`gh pr create 失败:${tail(r.stderr || r.stdout)}`);
  const url = (r.stdout.match(/https:\/\/\S+\/pull\/\d+/) ?? [])[0] ?? r.stdout.trim();
  await api.comment(itemId, `[QA Runner] 已建 PR:${url}(分支 ${branch}${sha ? ` @ ${sha}` : ""})`);
  return url;
}

export function prBody({ number, title, branch, sha, plan, e2e, apiHttp, diffStat, runRelDir }) {
  const md = [];
  md.push(`## 目的`, "", `${number} ${title}(QA Runner 验证通过后建出，人工审阅合并)`);
  md.push("", "## 改动", "", "```", diffStat || "(无 diff 摘要)", "```");
  md.push("", "## 验证(spec 0292 验证清单)", "");
  md.push(`- 分支:${branch}${sha ? ` @ ${sha}` : ""}`);
  md.push(e2e ? `- [x] e2e:通过 ${e2e.passed}/${e2e.total}` : "- e2e:清单未要求");
  md.push(apiHttp?.summary ? `- [x] api.http:全绿(执行 ${apiHttp.summary.executed})` : "- api.http:清单未要求");
  if (plan?.manualTests?.length) md.push(`- manual test:${plan.manualTests.join(" / ")}`);
  if (runRelDir) md.push(`- 运行记录:${runRelDir}/`);
  return md.join("\n");
}

const rel = (p) =>
  p ? String(p).replace(/\\/g, "/").split("/").slice(-3).join("/") : "(无)";
const indent = (s) => s.split(/\r?\n/).map((l) => `  ${l}`).join("\n");
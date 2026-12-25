// MIANYANG-22(spec flow-engine-S2-record.md §3):读 QA index.jsonl 出统计。
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const PASS_VERDICTS = new Set(["create-pr", "manual-test", "zero-diff"]);
export const DEFAULT_INDEX = "D:/code/yangzhou-qa/.qa-runs/index.jsonl";

/** JSONL → 记录数组;空行/损坏行跳过。 */
export function parseRecords(text) {
  const out = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r && typeof r === "object" && !Array.isArray(r)) out.push(r);
    } catch {
      /* 损坏行跳过,不拖垮统计 */
    }
  }
  return out;
}

const avg = (nums) => (nums.length ? Math.round(nums.reduce((a, b) => a + b, 0) / nums.length) : 0);

export function summarize(records) {
  const total = records.length;
  const passed = records.filter((r) => PASS_VERDICTS.has(r.verdict)).length;
  const failureCounts = {};
  const tickets = {};
  const groups = {};
  for (const r of records) {
    for (const f of r.failures ?? []) failureCounts[f] = (failureCounts[f] ?? 0) + 1;
    const t = (tickets[r.ticket] ??= { ticket: r.ticket, runs: 0, passed: 0, lastRun: "", lastVerdict: "" });
    t.runs++;
    if (PASS_VERDICTS.has(r.verdict)) t.passed++;
    const run = String(r.run ?? "");
    if (run >= t.lastRun) {
      t.lastRun = run;
      t.lastVerdict = String(r.verdict ?? "");
    }
    const key = `${r.ticket}@${r.headSha ?? ""}`;
    (groups[key] ??= []).push(r);
  }
  const flakes = [];
  for (const [key, rows] of Object.entries(groups)) {
    if (rows.length < 2) continue;
    const hasPass = rows.some((r) => PASS_VERDICTS.has(r.verdict));
    const hasFail = rows.some((r) => !PASS_VERDICTS.has(r.verdict));
    if (!hasPass || !hasFail) continue;
    const at = key.lastIndexOf("@");
    flakes.push({
      ticket: key.slice(0, at),
      headSha: key.slice(at + 1),
      runs: rows.length,
      verdicts: rows.map((r) => String(r.verdict ?? "")),
    });
  }
  flakes.sort((a, b) => b.runs - a.runs || a.ticket.localeCompare(b.ticket));
  const reworkRuns = records.filter((r) => r.rework).length;
  return {
    total,
    passed,
    passRate: total ? passed / total : 0,
    avgBuildMs: avg(records.map((r) => Number(r.buildMs) || 0)),
    avgE2eMs: avg(records.map((r) => Number(r.e2eMs) || 0)),
    reworkRuns,
    reworkRate: total ? reworkRuns / total : 0,
    failures: Object.entries(failureCounts)
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)),
    tickets: Object.values(tickets).sort((a, b) => String(a.ticket).localeCompare(String(b.ticket))),
    flakes,
  };
}

const pct = (n, total) => (total ? `${((n / total) * 100).toFixed(1)}%` : "-");

export function formatStats(s) {
  const lines = [];
  lines.push(`QA 留痕统计(样本 ${s.total} 轮)`);
  lines.push(`通过率: ${pct(s.passed, s.total)} (${s.passed}/${s.total})`);
  lines.push(`平均耗时: build ${s.avgBuildMs}ms / e2e ${s.avgE2eMs}ms`);
  lines.push(`返工率: ${pct(s.reworkRuns, s.total)} (${s.reworkRuns}/${s.total})`);
  lines.push("失败原因分布:");
  if (s.failures.length === 0) lines.push("  (无)");
  else for (const f of s.failures) lines.push(`  ${f.count}× ${f.reason}`);
  lines.push("单票历史:");
  if (s.tickets.length === 0) lines.push("  (无)");
  else {
    for (const t of s.tickets) {
      lines.push(`  ${t.ticket}: ${t.runs} 轮,通过 ${t.passed},最近 ${t.lastVerdict || "-"} @ ${t.lastRun || "-"}`);
    }
  }
  lines.push("flake 榜(同票同 headSha 通过/失败并列):");
  if (s.flakes.length === 0) lines.push("  (无)");
  else {
    for (const f of s.flakes) lines.push(`  ${f.ticket} @ ${f.headSha}: ${f.runs} 轮 ${f.verdicts.join(", ")}`);
  }
  return lines.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const file = process.argv[2] ?? DEFAULT_INDEX;
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    console.error(`读取失败 ${file}: ${e.message}`);
    process.exit(2);
  }
  console.log(formatStats(summarize(parseRecords(text))));
}

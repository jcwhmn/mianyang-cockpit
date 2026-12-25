// MIANYANG-22(spec flow-engine-S2-record.md):QA 留痕引擎侧写入 —— 每轮(正常/回派/异常/环境故障)
// 结束后向 .qa-runs/index.jsonl 追加一行。数据来源 = run 目录的 verdict.json + run.log + e2e/report.json
// (替代已关闭的 jcwhmn/yangzhou#622:那边改 runner 本体,归属不对;这边引擎观察 run 目录,单一写入者 = 引擎)。
import { appendFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

export function newRecord({ ticket, run, rework = false }) {
  return {
    ticket,
    headSha: "",
    run,
    rework: Boolean(rework),
    checklist: { e2e: null, apiHttp: false },
    buildMs: 0,
    e2eMs: 0,
    verdict: "error",
    failures: [],
    env: false,
  };
}

const LINE_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3})Z (.*)$/;

export function parseRunLog(text) {
  const lines = [];
  for (const line of String(text ?? "").split("\n")) {
    const m = LINE_RE.exec(line.trim());
    if (m) lines.push({ ts: Date.parse(`${m[1]}Z`), msg: m[2] });
  }
  return lines;
}

const findLog = (lines, re) => lines.find((l) => re.test(l.msg)) ?? null;
const lastLog = (lines, re) => [...lines].reverse().find((l) => re.test(l.msg)) ?? null;
const duration = (a, b) => (a && b && b.ts > a.ts ? b.ts - a.ts : 0);

/** Playwright report.json 里失败的用例(file › title)。 */
function e2eFailures(reportText) {
  let report;
  try {
    report = JSON.parse(reportText);
  } catch {
    return ["e2e: 失败(无报告)"];
  }
  const out = [];
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      if (spec.ok === false) {
        out.push(`e2e: ${(spec.file ?? "") ? `${spec.file} › ` : ""}${spec.title ?? "失败"}`.slice(0, 240));
      }
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const s of report.suites ?? []) walk(s);
  if (out.length === 0) return ["e2e: 失败(无报告)"];
  return out;
}

/** 由一个已出 verdict 的 run 目录构造留痕记录;轮次未结束(verdict.json 缺失/损坏)返回 null,下轮再看。 */
export function recordForRun(runDir, dirName) {
  let verdict;
  try {
    verdict = JSON.parse(readFileSync(path.join(runDir, "verdict.json"), "utf8"));
  } catch {
    return null;
  }
  const m = /^(.+)-([A-Z]+-\d+)$/.exec(dirName);
  const run = m ? m[1] : dirName;
  const rec = newRecord({
    ticket: verdict.row?.number ?? (m ? m[2] : ""),
    run,
    rework: verdict.row?.rework === true,
  });
  rec.verdict = String(verdict.action ?? "error");
  const plan = verdict.plan ?? {};
  rec.checklist = { e2e: plan.e2e ?? null, apiHttp: plan.apiHttp === true };

  let lines = [];
  try {
    lines = parseRunLog(readFileSync(path.join(runDir, "run.log"), "utf8"));
  } catch {
    /* 无 run.log:sha/耗时留默认值 */
  }
  const ready = findLog(lines, /^分支就绪 .*@([0-9a-f]{7,})/);
  if (ready) rec.headSha = (/@([0-9a-f]{7,})/.exec(ready.msg)?.[1] ?? "").slice(0, 7);
  rec.buildMs = duration(findLog(lines, /build test/), findLog(lines, /^app-infra up test/));
  rec.e2eMs = duration(lastLog(lines, /^跑 (?:e2e|api\.http)/), findLog(lines, /^判定 /));

  const anomaly = findLog(lines, /^动作失败:([^ ]+) ?(.*)/);
  if (anomaly && rec.verdict !== "alert-env") {
    const step = /^动作失败:([^ ]+) ?(.*)/.exec(anomaly.msg);
    rec.failures.push(`anomaly: ${step[1]}: ${String(step[2] ?? "").slice(0, 200)}`);
  }
  const e2eRed = lines.some((l) => l.msg.startsWith("e2e 红"));
  if (e2eRed) {
    let reportText = null;
    try {
      reportText = readFileSync(path.join(runDir, "e2e", "report.json"), "utf8");
    } catch {
      /* 无报告走兜底 */
    }
    rec.failures.push(...e2eFailures(reportText));
  }
  if (lines.some((l) => l.msg.startsWith("api.http 红"))) {
    rec.failures.push("api.http: 失败(详见 run 目录 api-http 日志)");
  }
  if (rec.verdict === "alert-env") {
    rec.env = true;
    rec.failures.push(anomaly ? `env: ${anomaly.msg.slice(0, 200)}` : "env: 环境故障(详见 run.log)");
  }
  return rec;
}

export function appendRecord(runsDir, rec) {
  mkdirSync(runsDir, { recursive: true });
  appendFileSync(path.join(runsDir, "index.jsonl"), JSON.stringify(rec) + "\n");
}

/**
 * 每轮同步:扫描 runsDir 下已出 verdict 的 run 目录,把 index.jsonl 里没有的补一行。
 * 只追加不改历史;单个 run 写失败只记日志,绝不抛出(契约:失败不阻断本轮)。
 */
export function syncRecords(runsDir, log = () => {}) {
  if (!runsDir) return 0;
  let done = new Set();
  try {
    done = new Set(
      readFileSync(path.join(runsDir, "index.jsonl"), "utf8")
        .split("\n")
        .filter((l) => l.trim())
        .map((l) => {
          try {
            const r = JSON.parse(l);
            return r.run && r.ticket ? `${r.run}|${r.ticket}` : null;
          } catch {
            return null;
          }
        })
        .filter(Boolean),
    );
  } catch {
    /* 无 index.jsonl:全量首次写入 */
  }
  let names = [];
  try {
    names = readdirSync(runsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /-[A-Z]+-\d+$/.test(e.name))
      .map((e) => e.name);
  } catch (e) {
    log(`[warn] QA 留痕:扫描 ${runsDir} 失败:${e.message ?? e}`);
    return 0;
  }
  let n = 0;
  for (const name of names.sort()) {
    const tm = /^(.+)-([A-Z]+-\d+)$/.exec(name);
    if (tm && done.has(`${tm[1]}|${tm[2]}`)) continue;
    try {
      const rec = recordForRun(path.join(runsDir, name), name);
      if (!rec) continue;
      appendRecord(runsDir, rec);
      n++;
    } catch (e) {
      log(`[warn] QA 留痕:${name} 写入失败(不阻断):${e.message ?? e}`);
    }
  }
  return n;
}

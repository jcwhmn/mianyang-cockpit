// YPJ-481(spec 0292 §5 E / §6):跑 e2e / api.http 并解析结果。
// 复用既有入口:playwright(--reporter=json)、backend/script/run-api-http.mjs(锁/打码/报告)。
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { run } from "./proc.mjs";


/* ——— 纯解析(单测覆盖) ——— */

/** playwright json 报告 → {total, passed, failed:[{file,title,line,error}]} */
export function parsePlaywrightJson(json) {
  const stats = json?.stats ?? {};
  const failed = [];
  walk(json?.suites ?? [], [], failed);
  const total = (stats.expected ?? 0) + (stats.unexpected ?? 0) + (stats.flaky ?? 0) + (stats.skipped ?? 0);
  return { total, passed: stats.expected ?? 0, failed, skipped: stats.skipped ?? 0 };
}

function walk(suites, trail, failed, file) {
  for (const s of suites) {
    const here = [...trail, s.title].filter(Boolean);
    const hereFile = s.file ?? file;
    for (const spec of s.specs ?? []) {
      if (spec.ok !== false) continue;
      const line = spec.line ?? spec.tests?.[0]?.line ?? null;
      const titles = spec.title ? [spec.title] : [];
      for (const t of spec.tests ?? []) {
        if (t.ok !== false) continue;
        const err = t.results?.[0]?.error?.message ?? t.results?.[0]?.errors?.[0]?.message ?? "";
        failed.push({
          file: spec.file ?? hereFile ?? "",
          title: [...here, ...titles, ...(t.title ? [] : [])].join(" › "),
          line,
          error: String(err).split("\n")[0].slice(0, 300),
        });
      }
    }
    walk(s.suites ?? [], here, failed, hereFile);
  }
}

/**
 * run-api-http.mjs 的两行输出(实锤,别照抄 generate() 的单行格式):
 *   报告:<path>.md
 *   汇总:执行 749/静态 749,通过 749,失败 0,跳过 0
 */
export function parseApiHttpSummary(stdout) {
  const m = /^汇总:\s*执行\s*(\d+)\/静态\s*(\d+),通过\s*(\d+),失败\s*(\d+),跳过\s*(\d+)/m.exec(stdout);
  if (!m) return null;
  return {
    reportPath: (/^报告:\s*(.+)$/m.exec(stdout)?.[1] ?? "").trim(),
    executed: Number(m[1]),
    total: Number(m[2]),
    passed: Number(m[3]),
    failed: Number(m[4]),
    skipped: Number(m[5]),
  };
}

/* ——— 执行(副作用) ——— */

/** E2/E3:任一红都算失败;超时也算(调用方按 env 归类)。 */
export async function runE2e({ repoRoot, spec, frontPort, outDir, timeoutMs, workers }) {
  const dir = path.join(outDir, "e2e");
  mkdirSync(dir, { recursive: true });
  const jsonOut = path.join(dir, "report.json");
  // --retries=1 与 CI 同档:单次 30s 超时类抖动不算真红(冒烟实锤 item-prev-next 偶发超时)
  const args = [
    "test",
    ...(spec && spec !== "all" ? [spec] : []),
    "--reporter=json",
    "--retries=1",
    ...(workers ? [`--workers=${workers}`] : []),
  ];
  // 直呼 node + playwright cli(.bin 的 .cmd shim 在没有 shell 时会被 Node 拒:EINVAL)
  const r = await run(process.execPath, [path.join(repoRoot, "web", "node_modules", "@playwright", "test", "cli.js"), ...args], {
    cwd: path.join(repoRoot, "web"),
    timeoutMs,
    env: {
      E2E_FRONT_PORT: String(frontPort),
      E2E_BASE_URL: `http://127.0.0.1:${frontPort}`,
      E2E_API_URL: "http://localhost:8082",
      PLAYWRIGHT_JSON_OUTPUT_NAME: jsonOut,
      YZ_E2E_OUTPUT_DIR: path.join(dir, "test-results"),
    },
  });
  let parsed = { total: 0, passed: 0, failed: [], skipped: 0 };
  try {
    parsed = parsePlaywrightJson(JSON.parse(readFileSync(jsonOut, "utf8")));
  } catch {
    /* 报告缺失兜底:用退出码判定,失败列表留空 */
  }
  const lockConflict = /互踩|setup-lock/.test(r.stdout + r.stderr);
  return {
    ok: r.code === 0 && !r.timedOut,
    timedOut: r.timedOut,
    lockConflict,
    ...parsed,
    log: path.join(dir, "stdout.log"),
    raw: r.stdout,
    stderr: r.stderr,
  };
}

/**
 * api.http 前置:清测试库 + 补种 me/secret123(复用 web/e2e/reset-db.mjs 的 CLI 入口)。
 * 必要性(冒烟实锤):e2e 清库后留下大量夹具,接着跑 api.http 会让 /api/shortfall 超时变红——
 * 顺序耦合不是真失败;两个入口各自都要求「干净基线」。
 */
export async function resetTestDb({ repoRoot, timeoutMs }) {
  const r = await run(process.execPath, [path.join("e2e", "reset-db.mjs")], {
    cwd: path.join(repoRoot, "web"),
    timeoutMs,
  });
  return { ok: r.code === 0, detail: tail(r.stderr || r.stdout) };
}

const tail = (s, n = 20) => String(s ?? "").trim().split(/\r?\n/).slice(-n).join("\n");

/** E4/E5:exit 1 = 失败或跳过 ≠0(既有语义)。 */
export async function runApiHttp({ repoRoot, timeoutMs }) {
  const r = await run("node", ["run-api-http.mjs"], {
    cwd: path.join(repoRoot, "backend", "script"),
    timeoutMs,
    env: { IJHTTP: process.env.IJHTTP ?? "C:/installed/ijhttp/ijhttp.bat" },
  });
  const summary = parseApiHttpSummary(r.stdout);
  const lockConflict = /互踩|setup-lock|未启动/.test(r.stdout + r.stderr);
  return {
    ok: r.code === 0 && !r.timedOut && summary !== null && summary.failed === 0 && summary.skipped === 0,
    timedOut: r.timedOut,
    lockConflict,
    summary,
    raw: r.stdout,
    stderr: r.stderr,
  };
}
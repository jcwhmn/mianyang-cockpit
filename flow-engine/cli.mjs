#!/usr/bin/env node
// MIANYANG-33(spec flow-engine-S8-boss-cli.md):boss CLI —— 人—boss 一次性命令面。
// 每个 verb 跑完即退,输出人可读行 + 末行 JSON,退出码 0 成功 / 2 用法错 / 1 执行失败。
import path from "node:path";
import os from "node:os";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildSnapshot, createLiveAdapters, formatFindings, loadConfig, resolveLedgerFile, resolveStateFile, runOnce } from "./main.mjs";
import { judge } from "./judge.mjs";
import { decorate } from "./policy.mjs";
import { clearFailure, loadState, saveState } from "./state.mjs";
import { withStateLock } from "./filelock.mjs";
import { dispatch } from "./actions/dispatch.mjs";
import { executeApprovedAsks } from "./actions/index.mjs";

const DEFAULT_CONFIG = path.join(path.dirname(fileURLToPath(import.meta.url)), "project.yangzhou.yaml");
const VERBS = ["status", "dispatch", "asks", "ok", "skip", "comment", "run", "reset"];

const USAGE = `用法: boss <verb> [参数] [--config <yaml>]
  status                                    只读:当前非 Done 票 + 子状态
  dispatch [--dry-run] [--only 票] [--assign 名]  挑票→分支→worktree→指派→In Progress,随后跑一轮
  asks                                      列待拍板卡片
  ok <id> [<id>...]                         批准卡片并执行
  skip <id> [<id>...]                       跳过卡片
  comment <票> <文本...>                    写票面评论(信号入口)
  run [--dry-run]                           跑一轮完整循环
  reset <key> [<key>...]                    清失败/airborne(reset 后原命令重跑即可)`;

export function parseBossArgs(argv) {
  const out = { verb: null, args: [], only: null, assign: null, dryRun: false, config: DEFAULT_CONFIG, text: [], quiet: false, fresh: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--config") out.config = argv[++i];
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--verbose") out.verbose = true;
    else if (a === "--quiet") out.quiet = true; // MIANYANG-70:关进度提示
    else if (a === "--fresh") out.fresh = true; // MIANYANG-70:绕过 status 快照缓存
    else if (a === "--only") out.only = argv[++i] ?? null;
    else if (a === "--assign") out.assign = argv[++i] ?? null;
    else if (a === "--help" || a === "-h") out.help = true;
    else if (!out.verb) out.verb = a;
    else out.args.push(a);
  }
  if (out.help || (out.verb && !VERBS.includes(out.verb))) out.usage = true;
  if (!out.verb) out.usage = true;
  return out;
}

function makeCtx({ cfg, adapters, state, log, opts = {}, snapshot = null }) {
  return {
    ...adapters,
    adapters,
    cfg,
    opts,
    dryRun: Boolean(opts.dryRun),
    state,
    snapshot,
    ledgerFile: resolveLedgerFile(cfg, resolveStateFile(cfg)),
    now: Date.now(),
    log,
    saveState: () => {
      if (!opts.dryRun) saveState(resolveStateFile(cfg), state);
    },
  };
}

const line = (s) => process.stdout.write(`${s}\n`);
const finish = (verb, payload, code = 0) => {
  line(JSON.stringify({ verb, ...payload }));
  return code;
};

async function verbStatus(cfg, adapters, opts, log) {
  const state = loadState(resolveStateFile(cfg));
  // MIANYANG-70:stderr 进度行,每 5s 更新;stdout 只出结果不破坏脚本解析
  const t0 = Date.now();
  const tick = opts.quiet
    ? null
    : setInterval(() => { process.stderr.write(`采集中… ${Math.round((Date.now() - t0) / 1000)}s\n`); }, 5000);
  let snapshot;
  try {
    snapshot = await statusSnapshot(cfg, adapters, opts);
  } finally {
    if (tick) clearInterval(tick);
  }
  process.stderr.write(`采集中… ${((Date.now() - t0) / 1000).toFixed(1)}s 完成\n`);
  const findings = decorate(judge(snapshot), cfg.policy);
  const text = formatFindings(snapshot, findings, { verbose: opts.verbose });
  if (text) log(text);
  const counts = {};
  for (const t of snapshot.tickets) counts[t.status] = (counts[t.status] ?? 0) + 1;
  line(`票(${snapshot.tickets.length}): ${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(" ") || "无"}`);
  // MIANYANG-37:失败必须可见
  const failed = Object.entries(state.failed ?? {});
  if (failed.length) {
    line(`失败(${failed.length}):`);
    for (const [key, f] of failed) {
      line(`  ${key} 次数=${f.attempts ?? 1} at=${f.at ?? "?"} — ${String(f.error ?? "").split("\n")[0]}`);
    }
    // MIANYANG-41:失败段必须带下一步,别让人猜
    line("  下一步:boss reset <key> 清失败/airborne,原命令下轮自动重跑");
  } else {
    line("失败(0)");
  }
  return finish("status", { ok: true, tickets: snapshot.tickets.length, findings: findings.length, failed: failed.map(([key]) => key), cached: snapshot.__cached === true });
}

const CACHE_TTL_MS = 10 * 60_000; // MIANYANG-70:热跑 <2s = 10 分钟内复用上次快照(tmp 缓存,不碰运行态目录)
const cacheFile = (cfg) => path.join(os.tmpdir(), `mianyang-status-cache-${cfg.project ?? "x"}.json`);

export async function statusSnapshot(cfg, adapters, opts) {
  const cache = cacheFile(cfg);
  if (!opts.fresh) {
    try {
      const hit = JSON.parse(readFileSync(cache, "utf8"));
      if (hit.at && Date.now() - Date.parse(hit.at) < CACHE_TTL_MS && hit.snapshot) {
        return { ...hit.snapshot, __cached: true };
      }
    } catch {}
  }
  const state = loadState(resolveStateFile(cfg));
  const snapshot = await buildSnapshot({ cfg, ...adapters, opts: { only: null }, state });
  try {
    writeFileSync(cache, JSON.stringify({ at: snapshot.now, snapshot }));
  } catch {}
  return snapshot;
}

/** MIANYANG-52:读改写全程持 state 锁(S3 §5.1),与 boss 常驻同一协议。 */
async function verbDispatch(cfg, adapters, opts, log) {
  return withStateLock(resolveStateFile(cfg), () => verbDispatchLocked(cfg, adapters, opts, log));
}

async function verbDispatchLocked(cfg, adapters, opts, log) {
  const state = loadState(resolveStateFile(cfg));
  const ctx = makeCtx({ cfg, adapters, state, log, opts });
  const snapshot = await buildSnapshot({ cfg, ...adapters, opts, state });
  const res = await dispatch({ ...ctx, snapshot, opts: { ...opts, assign: opts.assign } });
  if (res.status === "skipped") {
    line(`dispatch 跳过: ${res.reason ?? "?"}`);
    return finish("dispatch", { ok: false, reason: res.reason ?? null }, 1);
  }
  line(res.status === "dry" ? `dispatch planned: ${res.ticket}(dry-run 未执行)` : `dispatch 完成: ${res.ticket}`);
  if (!opts.dryRun) {
    // 紧接着跑一轮,让 spec-draft(wake-dev)立刻起,不用等 60s 轮询
    const run = await runOnce({ cfg, adapters, opts: { ...opts }, state, log });
    const dev = run.wakeFindings.filter((f) => f.action === "wake-dev").map((f) => f.ticket);
    line(`随后一轮: wake-dev planned=[${dev.join(",")}]`);
  }
  return finish("dispatch", { ok: true, ticket: res.ticket, branch: res.branch ?? null });
}

async function verbAsks(cfg) {
  const state = loadState(resolveStateFile(cfg));
  const asks = Object.values(state.asks ?? {});
  if (!asks.length) line("无卡片");
  for (const a of asks) line(`#${a.id} ${a.tier} ${a.action} ${a.ticket ?? "-"} [${a.state}] ${a.detail ?? ""}`);
  return finish("asks", { ok: true, asks: asks.length });
}

async function verbDecide(cfg, verb, ids) {
  if (!ids.length) {
    line("用法: boss ok|skip <id> [<id>...]");
    return 2;
  }
  return withStateLock(resolveStateFile(cfg), () => verbDecideLocked(cfg, verb, ids));
}

async function verbDecideLocked(cfg, verb, ids) {
  if (!ids.length) return 2;
  const state = loadState(resolveStateFile(cfg));
  const all = Object.values(state.asks ?? {});
  const changed = [];
  for (const raw of ids) {
    const a = all.find((x) => Number(x.id) === Number(raw));
    if (!a) {
      line(`#${raw} 不存在`);
      continue;
    }
    a.state = verb === "ok" ? "approved" : "skipped";
    a.decision = verb === "ok" ? "approve" : "skip";
    a.decidedAt = new Date().toISOString();
    changed.push(a.id);
    line(`#${a.id} → ${a.state}`);
  }
  if (!changed.length) return finish(verb, { ok: false, reason: "no-match" }, 1);
  saveState(resolveStateFile(cfg), state);
  if (verb === "ok") {
    const adapters = createLiveAdapters(cfg);
    // MIANYANG-43:即时执行与 cycle 同构,必须带 snapshot,否则动作拿不到票静默 skipped
    let snapshot = null;
    try {
      snapshot = await buildSnapshot({ cfg, ...adapters, opts: { only: null }, state });
    } catch (e) {
      line(`[warn] snapshot 获取失败(${e.message ?? e}),动作将待下一轮执行`);
    }
    const ctx = makeCtx({ cfg, adapters, state, log: line, snapshot });
    const executed = await executeApprovedAsks(ctx);
    for (const e of executed) line(`#${e.id} ${e.action} → ${e.status}${e.pending ? "(待下轮)" : ""}`);
  }
  return finish(verb, { ok: true, ids: changed });
}

async function verbReset(cfg, keys) {
  if (!keys.length) {
    line("用法: boss reset <key> [<key>...](key 见 boss status 的「失败」段)");
    return 2;
  }
  return withStateLock(resolveStateFile(cfg), () => verbResetLocked(cfg, keys));
}

async function verbResetLocked(cfg, keys) {
  if (!keys.length) return 2;
  const stateFile = resolveStateFile(cfg);
  const state = loadState(stateFile);
  const done = [];
  for (const key of keys) {
    const r = clearFailure(state, key);
    line(r.ok ? `#${key} 已清(airborne=${r.hadAirborne} failed=${r.hadFailed})` : `#${key} 无记录`);
    if (r.ok) done.push(key);
  }
  if (done.length) saveState(stateFile, state);
  return finish("reset", { ok: done.length > 0, keys: done }, done.length ? 0 : 1);
}

async function verbComment(cfg, adapters, args) {
  const [ticket, ...rest] = args;
  const text = rest.join(" ");
  if (!ticket || !text) {
    line("用法: boss comment <票> <文本...>");
    return 2;
  }
  const items = (await adapters.tracker.listTickets()) ?? [];
  const hit = items.find((t) => t.number === ticket);
  if (!hit) {
    line(`票 ${ticket} 不存在`);
    return finish("comment", { ok: false, reason: "no-ticket" }, 1);
  }
  await adapters.tracker.comment(hit.itemId, text);
  line(`已评论 ${ticket}: ${text}`);
  return finish("comment", { ok: true, ticket });
}

async function main() {
  const opts = parseBossArgs(process.argv.slice(2));
  if (opts.usage) {
    line(USAGE);
    return 2;
  }
  const cfg = loadConfig(opts.config);
  const adapters = createLiveAdapters(cfg);
  const log = line;
  switch (opts.verb) {
    case "status":
      return verbStatus(cfg, adapters, opts, log);
    case "dispatch":
      return verbDispatch(cfg, adapters, opts, log);
    case "asks":
      return verbAsks(cfg);
    case "ok":
    case "skip":
      return verbDecide(cfg, opts.verb, opts.args);
    case "comment":
      return verbComment(cfg, adapters, opts.args);
    case "reset":
      return verbReset(cfg, opts.args);
    case "run": {
      const stateFile = resolveStateFile(cfg);
      // MIANYANG-52:run 从盘加载并整份覆盖,必须持锁
      await withStateLock(stateFile, async () => {
        const state = loadState(stateFile);
        await runOnce({ cfg, adapters, opts: { dryRun: opts.dryRun }, state, log });
      });
      return finish("run", { ok: true, dryRun: Boolean(opts.dryRun) });
    }
    default: {
      line(USAGE);
      return 2;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main()
    .then((code) => process.exit(code ?? 0))
    .catch((e) => {
      line(`错误: ${e.message ?? e}`);
      process.exit(1);
    });
}
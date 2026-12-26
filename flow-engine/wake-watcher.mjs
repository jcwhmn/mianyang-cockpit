#!/usr/bin/env node
// YPJ-544(spec 0332):唤醒通道 S2 —— mailbox + watcher。
// 轮询 notification 未读 → ping(幂等)→ 5min 节流 → 单飞串行 → pi --print 冷启。
// 设计真相源:docs/planning/2026-12-21-唤醒通道设计.md;不按事件分派、不续 TUI session。
import { readFileSync, appendFileSync, existsSync, mkdirSync } from "node:fs";
import { spawn, execFile } from "node:child_process";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { notify } from "./qa-runner/notify.mjs";

const ENGINE_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.env.YZ_REPO_ROOT ?? "D:/code/yangzhou");
const MAILBOX_DIR = path.join(ROOT, ".scratch", "mailbox");
const AGENTS = [
  {
    name: "老大",
    cwd: ROOT,
    credFile: path.join(homedir(), ".yangzhou", "sessions", "localhost-8080.json"),
    prSource: true, // PR 冲突源挂本机 primary agent(冲突唤醒走本机,不给每个 agent 重复一份)
  },
];
const POLL_MS = 30_000;
const THROTTLE_MS = 5 * 60_000;
const WAKE_TIMEOUT_MS = 30 * 60_000; // 挂死封顶:超时按失败计,防单飞永久占锁
const BACKOFF_MS = [1, 2, 4].map((m) => m * 60_000);
const DRY = process.env.WAKE_DRY === "1"; // 只轮询记日志,不真 spawn(自检用)
// 唤醒命令可替换:手测用替身验证 spawn/stdin 链路,不动真 agent(生产默认 pi --print)
const PI_CMD = process.env.WAKE_PI_CMD ?? "pi --print";

// ---------- 纯函数(单测覆盖) ----------

/** 解析 mailbox 文本 → 行对象数组;坏行跳过不抛(半写容错)。 */
export function parseMailbox(text) {
  const rows = [];
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      /* 半写行:跳过 */
    }
  }
  return rows;
}

/** 已消解 id 集合(agent 追加 {"id","resolved":true} 即消解)。 */
export function resolvedIds(rows) {
  return new Set(rows.filter((r) => r.resolved).map((r) => r.id));
}

/** 未消解 ping(去重保首条;resolved 后同 id 允许再次入列)。 */
export function pendingPings(rows) {
  const resolved = resolvedIds(rows);
  const seen = new Map();
  for (const r of rows) {
    if (r.resolved || !r.id) continue;
    if (!resolved.has(r.id) && !seen.has(r.id)) seen.set(r.id, r);
  }
  return [...seen.values()];
}

/** 未读通知 → 新 ping;幂等:未消解的同 id 不重复,已消解的同 id 重新入列(解锁下一轮)。 */
/** 未读通知 → 新 ping;幂等:未消解的同 id 不重复,已消解的同 id 重新入列(解锁下一轮)。summary 归一化单行截断(通知正文可含多行大文本)。 */
export function normalizeSummary(n) {
  const change = n.oldValue != null || n.newValue != null ? ` ${n.oldValue ?? ""}→${n.newValue ?? ""}` : "";
  return `${n.number} ${n.kind}${change}`.replace(/\s+/g, " ").trim().slice(0, 200);
}

export function pingsFromNotifications(notifications, rows, now = new Date().toISOString()) {
  // 幂等键用 notificationId(UUID,唯一事件):同通知永不重复;新通知 = 新 id = 新 ping
  const seen = new Set(rows.map((r) => r.id));
  const out = [];
  for (const n of notifications ?? []) {
    if (n.read || n.notificationId == null) continue;
    const id = `notif:${n.notificationId}`;
    if (seen.has(id)) continue;
    out.push({ id, at: now, source: "notification", summary: normalizeSummary(n) });
  }
  return out;
}

/** 首启基线:存量未读不是事件,全部标记 resolved,只对基线之后的新通知产 ping(防首启洪水)。 */
export function baselineRows(notifications, now = new Date().toISOString()) {
  const seen = new Set();
  const out = [];
  for (const n of notifications ?? []) {
    if (n.read || n.notificationId == null) continue;
    const id = `notif:${n.notificationId}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, at: now, source: "baseline", resolved: true });
  }
  return out;
}

/** 唤醒判定:有 pending + 节流到期 + 退避到期 + 未死信。 */
export function shouldWake({ pendingCount, lastWakeAt, backoffUntilAt, dead }, now = Date.now()) {
  if (dead || pendingCount === 0) return false;
  if (lastWakeAt && now - lastWakeAt < THROTTLE_MS) return false;
  if (backoffUntilAt && now < backoffUntilAt) return false;
  return true;
}

/** 恒定唤醒语(设计 §5,摘要行注入;禁区写死,勿改语义)。
 *  nextLines = 唤醒前跑 script/next-work.mjs 拿到的现成取活清单(见 workflow §11.1);空数组时退化为旧文案。 */
export function wakeText(summary, nextLines = []) {
  const scan = nextLines.length
    ? `已扫好的取活清单(node script/next-work.mjs 现出炉,别自己再拼一遍):\n${nextLines.map((l) => `  - ${l}`).join("\n")}\n`
    : "";
  return `【唤醒】老大,触发: ${summary}
${scan}按 docs/agent/workflow.md §接班/停手前自检 执行:
1) 扫三张表 + 本人名下 open PR 的冲突/CI
2) 有活 → 按 workflow 处理(建 PR / 修 CI 红 / 返工 / 合并后回合),做完把结果写进
   .scratch/handoff/CURRENT.md 的 <线> 段
3) 无活 → 回一句「无待办」即停
禁区(必须人做):迁移/发布/删数据/合并 PR/改流程真相源;遇到写票面 comment 请人拍板。`;
}

/** 分支名提票号(仓内分支约定恒带 YPJ-\d+;取不到返回 null,summary 降级)。 */
export function prTicket(branch) {
  const m = /YPJ-\d+/.exec(String(branch ?? ""));
  return m ? m[0] : null;
}

/** 冲突 ping summary:PR 号 + 分支(票号)+ 冲突文件前 5;文件拿不到则省略。 */
export function prSummary(pr, files = null) {
  const ticket = prTicket(pr.headRefName);
  const label = ticket ? `(${ticket})` : "";
  const fileList = files?.length ? `:${files.slice(0, 5).join(", ")}` : "";
  return `PR #${pr.number} ${pr.headRefName}${label} 与 main 冲突${fileList}`;
}

/** 待消解的冲突 ping id:pending 里 pr:* 且 PR 已 MERGEABLE 或已不在 open 列表(已合/关)。
 *  UNKNOWN(重算中)/ CONFLICTING 都不消解——UNKNOWN 误消解会让该 id 永久不再产 ping。 */
export function prIdsToResolve(rows, mergeableByNumber) {
  const done = (n) => {
    const m = mergeableByNumber.get ? mergeableByNumber.get(n) : undefined;
    return m === undefined || m === "MERGEABLE";
  };
  return pendingPings(rows)
    .filter((p) => /^pr:\d+:CONFLICTING$/.test(p.id))
    .filter((p) => done(Number(p.id.split(":")[1])))
    .map((p) => p.id);
}

// ---------- 守护本体 ----------

const ts = () => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
const log = (msg) => console.log(`[wake] ${ts()} ${msg}`);

function mailboxPath(agent) {
  return path.join(MAILBOX_DIR, `${agent.name}.jsonl`);
}

function readRows(agent) {
  const file = mailboxPath(agent);
  return existsSync(file) ? parseMailbox(readFileSync(file, "utf8")) : [];
}

function appendPing(agent, ping) {
  mkdirSync(MAILBOX_DIR, { recursive: true });
  appendFileSync(mailboxPath(agent), JSON.stringify(ping) + "\n");
}

async function fetchUnread(agent) {
  const cred = JSON.parse(readFileSync(agent.credFile, "utf8"));
  const r = await fetch(new URL("/api/notifications", cred.server), {
    headers: { Authorization: `Bearer ${cred.token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`notifications ${r.status}`);
  return r.json();
}

/** 唤醒前跑取活扫描,拿前 n 条「源 票号 → 动作」;失败只记日志(不给唤醒加故障点)。 */
function scanLines(agent, n = 3) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [path.join(ENGINE_DIR, "..", "tools", "next-work.mjs"), "--as", agent.name, "--json", "--limit", "2"],
      { cwd: ROOT, timeout: 120_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err) {
          log(`取活扫描跳过:${String(err.message).split("\n")[0]}`);
          return resolve([]);
        }
        try {
          const { findings } = JSON.parse(stdout);
          resolve(
            (findings ?? [])
              .filter((f) => !f.source.startsWith("proposal-"))
              .slice(0, n)
              .map((f) => `${f.source} ${f.ticket ?? "(无票)"}${f.status ? ` (${f.status})` : ""} → ${f.action}`),
          );
        } catch (e) {
          log(`取活扫描解析失败:${e.message}`);
          resolve([]);
        }
      },
    );
  });
}

/** 冷启唤醒;resolve = 成功(exit 0),reject = 失败(非 0 / 超时 / 起不动)。 */
async function wake(agent, summary) {
  const nextLines = await scanLines(agent);
  return new Promise((resolve, reject) => {
    log(`唤醒 ${agent.name}(cwd=${agent.cwd})… 取活清单 ${nextLines.length} 条`);
    if (DRY) {
      log(`DRY: 唤醒语 →\n${wakeText(summary, nextLines)}`);
      resolve();
      return;
    }
    // .cmd 需经 cmd.exe;唤醒语走 stdin(pi --print 支持读 stdin),避开引号转义
    const child = spawn("cmd.exe", ["/d", "/s", "/c", PI_CMD], {
      cwd: agent.cwd,
      stdio: ["pipe", "inherit", "inherit"],
      windowsHide: true,
    });
    const timer = setTimeout(() => child.kill(), WAKE_TIMEOUT_MS);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      code === 0 ? resolve() : reject(new Error(`pi exit ${code}`));
    });
    child.stdin.end(wakeText(summary, nextLines), "utf8");
  });
}

async function processAgent(agent, state, lock) {
  const rows = readRows(agent);
  let notifications = [];
  try {
    notifications = await fetchUnread(agent);
  } catch (e) {
    markFailure(agent, state, `拉取通知失败:${e.message}`);
    return;
  }
  if (!rows.some((r) => r.source === "baseline")) {
    // 首启基线(防洪水,持久在 mailbox 里,重启不重做):存量未读全标记 resolved
    const base = baselineRows(notifications);
    for (const row of base) appendPing(agent, row);
    log(`${agent.name} 基线完成(${base.length} 条存量未读已标记)`);
    return; // 本轮不产 ping 不唤醒,下轮起只看增量
  }
  for (const ping of pingsFromNotifications(notifications, rows)) {
    appendPing(agent, ping);
    log(`${agent.name} +ping ${ping.id}`);
  }
  const pending = pendingPings(readRows(agent));
  if (!shouldWake({ ...state, pendingCount: pending.length })) return;
  if (lock.busy) {
    log(`单飞:${agent.name} 待唤醒,但锁被占,下轮再看`);
    return;
  }
  const summary = pending.map((p) => p.summary).join("; ").slice(0, 300);
  lock.busy = true;
  try {
    await wake(agent, summary);
    state.lastWakeAt = Date.now();
    state.failCount = 0;
    state.backoffUntilAt = 0;
    log(`${agent.name} 唤醒完成`);
  } catch (e) {
    markFailure(agent, state, e.message);
  } finally {
    lock.busy = false;
  }
}

function markFailure(agent, state, reason) {
  state.failCount = (state.failCount ?? 0) + 1;
  // spec 0332 §3.4 / 票面验收:失败 3 次即落死信,不无限重试(528 病根同型)
  if (state.failCount >= BACKOFF_MS.length) {
    state.dead = true;
    const deadFile = mailboxPath(agent).replace(/\.jsonl$/, ".dead.jsonl");
    mkdirSync(MAILBOX_DIR, { recursive: true });
    appendFileSync(deadFile, JSON.stringify({ at: new Date().toISOString(), reason }) + "\n");
    log(`${agent.name} 连续失败 ${state.failCount} 次,落死信 ${deadFile},停止唤醒`);
    notify(
      { toast: true },
      { title: "唤醒通道死信", lines: [`${agent.name} 唤醒连续失败:${reason}`, `死信:${deadFile}`] },
    ).catch(() => {});
  } else {
    state.backoffUntilAt = Date.now() + BACKOFF_MS[state.failCount - 1];
    log(`${agent.name} 失败(${reason}),退避至 ${new Date(state.backoffUntilAt).toLocaleTimeString()}`);
  }
}

function gh(args, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    execFile("gh", args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout) =>
      err ? reject(err) : resolve(stdout),
    );
  });
}

/** PR 冲突源:产 ping / 自判消解;gh 故障只记日志,不计 agent 退避(不拖死 notification 唤醒)。 */
async function processPrSource(agent, state) {
  const rows = readRows(agent);
  let prs;
  try {
    prs = JSON.parse(await gh(["pr", "list", "--state", "open", "--json", "number,headRefName,mergeable"]));
  } catch (e) {
    log(`PR 轮询跳过(gh 故障,不影响通知源):${e.message.split("\n")[0]}`);
    return;
  }
  const conflicting = (prs ?? []).filter((p) => p.mergeable === "CONFLICTING");
  // 自判消解:变 MERGEABLE 或已合/关(不在 CONFLICTING 集合)→ resolved
  const mergeableByNumber = new Map((prs ?? []).map((p) => [p.number, p.mergeable]));
  for (const id of prIdsToResolve(rows, mergeableByNumber)) {
    appendPing(agent, { id, at: new Date().toISOString(), source: "pr-conflict", resolved: true });
    log(`${agent.name} pr 消解 ${id}`);
  }
  // 产 ping:UNKNOWN 不是冲突;已见过(含已消解)的 pr id 不重复
  const seen = new Set(rows.map((r) => r.id));
  for (const pr of conflicting) {
    const id = `pr:${pr.number}:CONFLICTING`;
    if (seen.has(id)) continue;
    let files = null;
    try {
      files = JSON.parse(await gh(["pr", "view", String(pr.number), "--json", "files"])).files.map((f) => f.path);
    } catch {
      /* 文件拿不到 → summary 省略文件段 */
    }
    appendPing(agent, { id, at: new Date().toISOString(), source: "pr-conflict", summary: prSummary(pr, files) });
    log(`${agent.name} +ping ${id}`);
  }
}

async function main() {
  log(`watcher 启动(agent=${AGENTS.map((a) => a.name).join("/")} poll=${POLL_MS / 1000}s throttle=${THROTTLE_MS / 60_000}min${DRY ? " DRY" : ""})`);
  const states = new Map(AGENTS.map((a) => [a.name, {}]));
  const lock = { busy: false };
  for (;;) {
    for (const agent of AGENTS) {
      try {
        if (agent.prSource) await processPrSource(agent, states.get(agent.name));
        await processAgent(agent, states.get(agent.name), lock);
      } catch (e) {
        log(`${agent.name} 轮询异常(下一轮继续):${e.message}`);
      }
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

if (process.argv[1] && import.meta.url === new URL(`file:///${process.argv[1].replace(/\\/g, "/")}`).href) {
  main().catch((e) => {
    console.error(`[wake] 致命:${e.message}`);
    process.exit(1);
  });
}

#!/usr/bin/env node
// 通用进程守护(MIANYANG-21 / 设计 §8.1):pid 判活 → 崩溃重启(3 次/小时上限)→ 心跳停滞告警。
// 零依赖;只守护一个对象,配置见 project.yangzhou.yaml 的 automation.supervise。
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WINDOW_MS = 60 * 60 * 1000;
const DEFAULT_MAX_CONSECUTIVE_FAILURES = 5;
import { checkLockOwner, pidAlive, queryProcess, readLockInfo, verifyPidIdentity } from "./pidlock.mjs";
export { checkLockOwner, pidAlive, queryProcess, readLockInfo, readLockPid, verifyPidIdentity } from "./pidlock.mjs";

/** 守护器状态落盘(闸门/告警去重不能靠内存)。 */
export function stateFileFor(logFile) {
  if (!logFile) return "";
  return /\.log$/i.test(logFile) ? logFile.replace(/\.log$/i, ".state.json") : `${logFile}.state.json`;
}

export function loadSuperviseState(file) {
  const empty = { restartTimes: [], spawnPid: 0, spawnedAt: 0, stallAlerted: false, limitAlerted: false, stallAlertedAt: 0, limitAlertedAt: 0, adoptedAt: 0 };
  try {
    const j = JSON.parse(readFileSync(file, "utf8"));
    const laneStalls = normalizeLaneStalls(j.laneStalls);
    return {
      restartTimes: Array.isArray(j.restartTimes) ? j.restartTimes.filter((t) => Number.isFinite(t)) : [],
      spawnPid: Number.isInteger(Number(j.spawnPid)) && Number(j.spawnPid) > 0 ? Number(j.spawnPid) : 0,
      spawnedAt: Number.isFinite(Number(j.spawnedAt)) ? Number(j.spawnedAt) : 0,
      stallAlerted: Boolean(j.stallAlerted),
      limitAlerted: Boolean(j.limitAlerted),
      stallAlertedAt: Number(j.stallAlertedAt) || 0,
      limitAlertedAt: Number(j.limitAlertedAt) || 0,
      adoptedAt: Number.isFinite(Number(j.adoptedAt)) ? Number(j.adoptedAt) : 0,
      ...(Object.keys(laneStalls).length ? { laneStalls } : {}),
    };
  } catch {
    return empty;
  }
}

function normalizeLaneStalls(v) {
  const out = {};
  if (v && typeof v === "object") {
    for (const [name, s] of Object.entries(v)) {
      if (s && typeof s === "object") out[name] = { stallAlerted: Boolean(s.stallAlerted), stallAlertedAt: Number(s.stallAlertedAt) || 0 };
    }
  }
  return out;
}

export function saveSuperviseState(file, state, { dryRun = false } = {}) {
  if (!file || dryRun) return false;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    const data = {
      restartTimes: state.restartTimes || [],
      spawnPid: state.spawnPid || 0,
      spawnedAt: state.spawnedAt || 0,
      stallAlerted: Boolean(state.stallAlerted),
      limitAlerted: Boolean(state.limitAlerted),
      stallAlertedAt: state.stallAlertedAt || 0,
      limitAlertedAt: state.limitAlertedAt || 0,
      adoptedAt: state.adoptedAt || 0,
      ...(Object.keys(normalizeLaneStalls(state.laneStalls)).length ? { laneStalls: normalizeLaneStalls(state.laneStalls) } : {}),
      updatedAt: new Date().toISOString(),
    };
    writeFileSync(tmp, JSON.stringify(data));
    renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

export function pruneRestarts(times, now, windowMs = WINDOW_MS) {
  return (times || []).filter((t) => Number.isFinite(t) && t <= now && t > now - windowMs);
}

/** 滚动窗口内剩余重启次数是否还允许再重启。 */
export function restartGate(times, now, { maxRestartsPerHour = 3, windowMs = WINDOW_MS } = {}) {
  const recent = pruneRestarts(times, now, windowMs);
  return { allow: recent.length < maxRestartsPerHour, recent };
}

export function isStale(lastActivityMs, now, staleMs) {
  if (!Number.isFinite(lastActivityMs) || lastActivityMs <= 0) return true;
  return now - lastActivityMs >= staleMs;
}

/** 心跳日志末尾连续包含 marker 的行数(空行忽略);出现非 idle 行即清零。 */
export function trailingIdleCount(text, marker = "idle poll") {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let n = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].includes(marker)) n++;
    else break;
  }
  return n;
}

/** MIANYANG-51:JSONL 心跳(boss 的 cycle.jsonl)—— 只认能解析的 JSON 行。 */
export function parseCycleLines(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    try {
      out.push(JSON.parse(t));
    } catch {
      /* 半行/污染行跳过 */
    }
  }
  return out;
}

/** MIANYANG-51:心跳的「最近成功轮次」= 尾部最后一条 phase!=="error" 行的 ts;非 JSONL 心跳返回 0。 */
export function lastSuccessRound(text) {
  const recs = parseCycleLines(text);
  for (let i = recs.length - 1; i >= 0; i--) {
    if (recs[i]?.phase === "error") continue;
    const ms = Date.parse(recs[i]?.ts);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

/** MIANYANG-51:尾部连续失败轮数与最近错误摘要(告警正文用)。 */
export function trailingErrors(text) {
  const recs = parseCycleLines(text);
  let count = 0;
  let lastError = "";
  for (let i = recs.length - 1; i >= 0; i--) {
    if (recs[i]?.phase !== "error") break;
    count++;
    if (!lastError) lastError = String(recs[i].error ?? "");
  }
  return { count, lastError };
}

export function isStalled({ lastActivityMs, now, staleMs, queueNonEmpty = false, idleCount = 0, idleRounds = 3 }) {
  if (isStale(lastActivityMs, now, staleMs)) return true;
  return Boolean(queueNonEmpty && idleRounds > 0 && idleCount >= idleRounds);
}

/** 告警第一行固定 [supervise] <对象名> <结论>(Slack 手机推送只露第一行)。 */
export function formatAlert(name, conclusion, detailLines = []) {
  return [`[supervise] ${name} ${conclusion}`, ...detailLines.filter(Boolean)].join("\n");
}

/** 极简 YAML 子集:嵌套 map + 标量 + 行内数组 + 注释(够读 project.yangzhou.yaml)。 */
export function parseYamlSubset(text) {
  const root = {};
  const stack = [{ indent: -1, node: root }];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = stripComment(raw);
    if (!line.trim()) continue;
    const indent = line.match(/^\s*/)[0].length;
    const m = line.trim().match(/^([^:]+):(?:\s*(.*))?$/);
    if (!m) continue;
    const key = m[1].trim().replace(/^["']|["']$/g, "");
    const valRaw = (m[2] ?? "").trim();
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
    const parent = stack[stack.length - 1].node;
    if (valRaw === "") {
      const child = {};
      parent[key] = child;
      stack.push({ indent, node: child });
    } else {
      parent[key] = parseScalar(valRaw);
    }
  }
  return root;
}

function stripComment(line) {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote && line[i - 1] !== "\\") quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseScalar(raw) {
  const s = raw.trim();
  if (s.startsWith("[") && s.endsWith("]")) {
    return s
      .slice(1, -1)
      .split(",")
      .map((x) => parseScalar(x.trim()))
      .filter((x) => x !== "");
  }
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1);
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null") return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}

const expandHome = (p) => (p ? String(p).replace(/^~(?=$|[\\/])/, os.homedir()) : p);

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`未知参数:${a}`);
    const key = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (key === "once" || key === "dryRun") {
      opts[key] = true;
      continue;
    }
    const val = argv[++i];
    if (val === undefined) throw new Error(`缺少参数值:${a}`);
    opts[key] = val;
  }
  return opts;
}

export function loadConfig(opts = {}) {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const configPath = path.resolve(scriptDir, opts.config || "project.yangzhou.yaml");
  const root = parseYamlSubset(readFileSync(configPath, "utf8"));
  const notify = root.notify ?? null;
  const auto = root.automation ?? {};
  const sup = auto.supervise ?? {};
  const probe = sup.queueProbe ?? {};
  const name = opts.name || "qa-runner";
  // MIANYANG-37:boss 常驻监护读 automation.boss(心跳 = cycle.jsonl,无 QA 队列探针)
  const boss = auto.boss ?? {};
  const isBoss = name === "boss";
  const script = opts.cmd ? path.resolve(opts.cmd) : isBoss ? boss.script : auto.qaScript;
  const cwd = opts.cwd ? path.resolve(opts.cwd) : isBoss ? boss.cwd : auto.qaCwd;
  // MIANYANG-74:子进程参数(如 qa-runner 的 --mt 开 MT lane)。--args 逗号分隔优先级最高
  const scriptArgs = opts.args
    ? String(opts.args).split(",").map((a) => a.trim()).filter(Boolean)
    : (isBoss ? boss.args : auto.qaArgs) ?? [];
  if (!script) throw new Error("缺少被守护脚本路径(automation.qaScript / automation.boss.script 或 --cmd)");
  if (!cwd) throw new Error("缺少工作目录(automation.qaCwd / automation.boss.cwd 或 --cwd)");
  const runsDir = auto.runsDir ? path.resolve(auto.runsDir) : "";
  const queueUrl = isBoss ? null : opts.queueUrl !== undefined ? opts.queueUrl : probe.url;
  // MIANYANG-79:supervise 按 lane 盯多把执行锁 + 多个心跳(仅非 boss;缺项跳过)
  const lanes = isBoss || !sup.lanes || typeof sup.lanes !== "object"
    ? []
    : Object.entries(sup.lanes)
        .map(([laneName, l]) => ({
          name: laneName,
          lockFile: l?.lockFile ? expandHome(String(l.lockFile)) : "",
          heartbeatFile: l?.heartbeatFile ? expandHome(String(l.heartbeatFile)) : "",
        }))
        .filter((l) => l.lockFile && l.heartbeatFile);
  const logFile =
    opts.logFile
      ? path.resolve(opts.logFile)
      : (isBoss ? boss.logFile : sup.logFile) || path.join("D:/data/mianyang/flow", root.project || "project", `supervise-${name}.log`);
  return {
    name,
    notify,
    script,
    scriptArgs,
    cwd,
    lockFile: opts.lockFile
      ? path.resolve(opts.lockFile)
      : isBoss
        ? path.resolve(boss.lockFile)
        : path.join(runsDir, "qa-runner.lock"),
    heartbeatFile: opts.heartbeatFile
      ? path.resolve(opts.heartbeatFile)
      : isBoss
        ? path.resolve(boss.heartbeatFile)
        : path.join(runsDir, "qa-runner.log"),
    logFile,
    stateFile: opts.stateFile
      ? path.resolve(opts.stateFile)
      : isBoss
        ? path.resolve(boss.stateFile || stateFileFor(logFile))
        : path.resolve(sup.stateFile || stateFileFor(logFile)),
    maxConsecutiveFailures: Number(opts.maxFailures ?? sup.maxConsecutiveFailures ?? DEFAULT_MAX_CONSECUTIVE_FAILURES) || DEFAULT_MAX_CONSECUTIVE_FAILURES,
    webhookFile: opts.webhookFile ? path.resolve(opts.webhookFile) : root.notify?.webhookFile,
    intervalMs: Number(opts.intervalMs ?? sup.intervalMs ?? 60_000),
    staleMinutes: Number(opts.staleMin ?? (isBoss ? boss.staleMinutes : sup.staleMinutes) ?? root.limits?.ciHangMinutes ?? 30),
    childLogFile: opts.childLogFile
      ? path.resolve(opts.childLogFile)
      : isBoss
        ? path.resolve(boss.childLogFile ?? path.join(path.dirname(path.resolve(boss.heartbeatFile)), "boss.out.log"))
        : null,
    maxRestartsPerHour: Number(opts.maxRestarts ?? sup.maxRestartsPerHour ?? 3),
    idleRounds: Number(opts.idleRounds ?? sup.idleRounds ?? 3),
    idleMarker: sup.idleMarker || "idle poll",
    queueProbe: queueUrl
      ? {
          url: queueUrl,
          tokenFile: expandHome(opts.queueTokenFile !== undefined ? opts.queueTokenFile : probe.tokenFile),
          status: opts.queueStatus !== undefined ? opts.queueStatus : probe.status,
        }
      : null,
    lanes,
    once: Boolean(opts.once),
    dryRun: Boolean(opts.dryRun),
  };
}

function createLogger(cfg) {
  if (!cfg.dryRun && cfg.logFile) mkdirSync(path.dirname(cfg.logFile), { recursive: true });
  return (msg) => {
    const line = `[supervise] ${new Date().toISOString()} ${msg}`;
    if (!cfg.dryRun && cfg.logFile) {
      try {
        appendFileSync(cfg.logFile, line + "\n");
      } catch {
        /* 日志失败不阻断守护 */
      }
    }
    console.log(line);
  };
}

function fileMtime(file) {
  try {
    return statSync(file).mtimeMs || 0;
  } catch {
    return 0;
  }
}

function readTail(file, maxBytes = 65_536) {
  try {
    const st = statSync(file);
    if (!st.size) return "";
    const start = Math.max(0, st.size - maxBytes);
    const buf = Buffer.alloc(st.size - start);
    const fd = openSync(file, "r");
    try {
      readSync(fd, buf, 0, buf.length, start);
    } finally {
      closeSync(fd);
    }
    return buf.toString("utf8");
  } catch {
    return "";
  }
}

async function probeQueue(probe) {
  if (!probe?.url) return { count: 0, error: null };
  try {
    let token = "";
    const tokenFile = expandHome(probe.tokenFile);
    if (tokenFile && existsSync(tokenFile)) {
      token = JSON.parse(readFileSync(tokenFile, "utf8")).token || "";
    }
    const r = await fetch(probe.url, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const items = await r.json();
    if (!Array.isArray(items)) throw new Error("响应不是数组");
    return { count: items.filter((i) => i.status === probe.status && !i.blocked).length, error: null };
  } catch (e) {
    return { count: 0, error: e.message ?? String(e) };
  }
}

// MIANYANG-54:告警只发一次 = Slack 被忽略/发送失败就永远没人知道;改为每小时复报,恢复时复位
const RE_ALERT_MS = 60 * 60_000;
const shouldReAlert = (state, flag, now) => !state[flag] || now - (state[`${flag}At`] || 0) >= RE_ALERT_MS;

async function sendSlack(webhookFile, text, log, notifyCfg = null) {
  // MIANYANG-48:测试进程护栏 —— 测试环境一律不发网络,防夹具误触生产告警
  if (process.env.FLOW_ENGINE_TEST) {
    log("slack skipped:FLOW_ENGINE_TEST=1(测试护栏)");
    return false;
  }
  if (!webhookFile || !existsSync(webhookFile)) {
    log("slack skipped:webhook 文件不存在");
    return false;
  }
  const url = readFileSync(webhookFile, "utf8").trim();
  if (!url) {
    log("slack skipped:webhook 为空");
    return false;
  }
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    log("slack sent");
    return true;
  } catch (e) {
    log(`slack failed:${e.message ?? e}`);
  }
  // MIANYANG-54:单一通道 = webhook 挂了告警就静默;失败后走 bot token 第二通道
  try {
    const tokenFile = notifyCfg?.tokenFile;
    const channel = notifyCfg?.channelOps;
    if (tokenFile && channel && existsSync(tokenFile)) {
      const parsed = JSON.parse(readFileSync(tokenFile, "utf8"));
      if (parsed?.botToken) {
        const r = await fetch("https://slack.com/api/chat.postMessage", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${parsed.botToken}` },
          body: JSON.stringify({ channel, text }),
          signal: AbortSignal.timeout(15_000),
        });
        const data = await r.json().catch(() => null);
        if (data?.ok) {
          log("slack sent via bot token(第二通道)");
          return true;
        }
        log(`slack bot-token fallback failed:${data?.error ?? "unknown"}`);
      }
    }
  } catch (e) {
    log(`slack bot-token fallback failed:${e.message ?? e}`);
  }
  return false;
}

function spawnChild(cfg) {
  // MIANYANG-49:子进程 stdout/stderr 落 childLogFile(boss 的 heartbeat 是 cycle.jsonl,不能被非 JSON 行污染);
  // 未给 childLogFile 的对象(qa-runner)保持原口径 = 写 heartbeat 文件(尾部 idle 检测靠它)
  const target = cfg.childLogFile || cfg.heartbeatFile;
  mkdirSync(path.dirname(target), { recursive: true });
  const fd = openSync(target, "a");
  try {
    const child = spawn(process.execPath, [cfg.script, ...(cfg.scriptArgs ?? [])], {
      cwd: cfg.cwd,
      detached: true,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
    child.unref();
    return child.pid || 0;
  } finally {
    closeSync(fd);
  }
}

async function alert(cfg, log, conclusion, detailLines) {
  const text = formatAlert(cfg.name, conclusion, detailLines);
  log(`ALERT ${conclusion} :: ${detailLines.join(" | ")}`);
  if (cfg.dryRun) {
    console.log(text);
    return;
  }
  await sendSlack(cfg.webhookFile, text, log, cfg.notify);
}

const fmtTime = (ms) => new Date(ms).toISOString().slice(11, 19);

export async function tick(cfg, state, log, deps = {}) {
  const now = Date.now();
  const alive = deps.alive || pidAlive;
  const query = deps.query || queryProcess;
  const lock = readLockInfo(cfg.lockFile);
  const check = checkLockOwner(lock, { expectedScript: cfg.script, query, alive });
  if (check.reason === "probe-error") log(`identity probe error:${check.error}`);
  let livePid = check.alive ? check.pid : 0;
  if (!check.alive && lock.pid && check.reason !== "probe-error") {
    log(`stale lock: pid=${lock.pid} reason=${check.reason}${check.detail ? `/${check.detail}` : ""}`);
    if (!cfg.dryRun && !cfg.once) {
      try {
        unlinkSync(cfg.lockFile);
      } catch {
        /* 已被清理/不可删:下一轮再看 */
      }
    }
  }
  if (!livePid && state.spawnPid) {
    const s = verifyPidIdentity(state.spawnPid, { script: cfg.script, startedAtMs: state.spawnedAt, query, alive });
    if (s.alive) livePid = state.spawnPid;
    else state.spawnPid = 0;
  }

  if (!livePid) {
    if (cfg.once) {
      log(`once: dead pid=${lock.pid || 0}(不重启)`);
      return;
    }
    const gate = restartGate(state.restartTimes, now, cfg);
    state.restartTimes = gate.recent;
    if (!gate.allow) {
      if (shouldReAlert(state, "limitAlerted", now)) {
        state.limitAlerted = true;
        state.limitAlertedAt = now;
        await alert(cfg, log, `重启超限(>=${cfg.maxRestartsPerHour}/小时)`, [
          `上一 pid: ${lock.pid || 0};窗口内重启: ${gate.recent.map(fmtTime).join(", ")}`,
        ]);
      }
      return;
    }
    state.limitAlerted = false;
    state.stallAlerted = false;
    let childPid = 0;
    try {
      // dry-run:不启动子进程,只报告将重启
      if (cfg.dryRun) log(`dry-run: 将重启(dead pid=${lock.pid || 0})`);
      else childPid = spawnChild(cfg);
    } catch (e) {
      log(`restart failed:${e.message ?? e}`);
    }
    if (!cfg.dryRun) {
      state.restartTimes.push(now);
      state.spawnPid = childPid;
      state.spawnedAt = now;
      log(childPid ? `restart pid=${childPid} was=${lock.pid || 0}` : `restart-failed was=${lock.pid || 0}`);
      if (childPid) await alert(cfg, log, "重启", [`新 pid: ${childPid}; 旧 pid: ${lock.pid || 0}`]);
    }
    return;
  }

  if (!state.adoptLogged) {
    state.adoptLogged = true;
    state.adoptedAt = now;
    log(`${cfg.once ? "once: " : ""}alive pid=${livePid}`);
  }
  const tail = readTail(cfg.heartbeatFile);
  const mtime = fileMtime(cfg.heartbeatFile);
  // MIANYANG-51:JSONL 心跳只把「成功轮次」当 progress —— 一直失败但一直在写也算停滞;纯文本心跳(successMs=0)口径不变
  const successMs = lastSuccessRound(tail);
  const errors = trailingErrors(tail);
  const lastActivityMs = successMs
    ? successMs
    : state.spawnedAt > 0
      ? Math.max(mtime, state.spawnedAt)
      : mtime || state.adoptedAt || state.startedAt;
  let queueCount = 0;
  let queueNonEmpty = false;
  if (cfg.queueProbe?.url) {
    const q = await probeQueue(cfg.queueProbe);
    if (q.error) log(`queue probe error:${q.error}`);
    else {
      queueCount = q.count;
      queueNonEmpty = q.count > 0;
    }
  }
  const idleCount = trailingIdleCount(tail, cfg.idleMarker);
  const staleMs = cfg.staleMinutes * 60_000;
  const stalled = isStalled({ lastActivityMs, now, staleMs, queueNonEmpty, idleCount, idleRounds: cfg.idleRounds });
  if (stalled) {
    if (shouldReAlert(state, "stallAlerted", now)) {
      state.stallAlerted = true;
      state.stallAlertedAt = now;
      const ageMin = lastActivityMs ? ((now - lastActivityMs) / 60_000).toFixed(1) : "?";
      await alert(cfg, log, "停滞", [
        // MIANYANG-47:此告警只在 pid 存活时到(死进程走重启路径),语义=「卡住」不是「死」
        `boss 进程存活(pid=${livePid})但疑似卡住(如卡在外部调用):心跳日志 ${ageMin} 分钟无新增(阈值 ${cfg.staleMinutes});队列非空=${queueCount},尾部 idle 轮数=${idleCount}` +
          (errors.count > 0 ? `;尾部连续失败 ${errors.count} 轮,最近错误:${errors.lastError || "?"}` : ""),
      ]);
    }
  } else if (state.stallAlerted) {
    state.stallAlerted = false;
    log("heartbeat recovered");
  }
  // MIANYANG-79:分 lane 盯执行锁 + 心跳(进程级判活/重启口径不变)
  const laneStalls = (state.laneStalls ??= {});
  for (const lane of cfg.lanes ?? []) {
    const lock = readLockInfo(lane.lockFile);
    if (lock.pid) {
      const lc = checkLockOwner(lock, { expectedScript: cfg.script, query, alive });
      if (!lc.alive && lc.reason !== "probe-error") {
        log(`stale lane lock:${lane.name} pid=${lock.pid} reason=${lc.reason}${lc.detail ? `/${lc.detail}` : ""}`);
        if (!cfg.dryRun && !cfg.once) {
          try {
            unlinkSync(lane.lockFile);
          } catch {
            /* 已被清理/不可删:下一轮再看 */
          }
        }
      }
    }
    const lmtime = fileMtime(lane.heartbeatFile);
    const laneLast = Math.max(lmtime, state.spawnedAt || 0, state.adoptedAt || 0, state.startedAt || 0);
    const laneStale = isStale(laneLast, now, staleMs);
    const ls = (laneStalls[lane.name] ??= { stallAlerted: false, stallAlertedAt: 0 });
    if (laneStale) {
      if (shouldReAlert(ls, "stallAlerted", now)) {
        ls.stallAlerted = true;
        ls.stallAlertedAt = now;
        const ageMin = laneLast ? ((now - laneLast) / 60_000).toFixed(1) : "?";
        await alert(cfg, log, `lane ${lane.name} 停滞`, [
          `lane=${lane.name} 心跳 ${ageMin} 分钟无新增(阈值 ${cfg.staleMinutes});锁 pid=${lock.pid || 0}(${lock.pid && alive(lock.pid) ? "活" : "无/死"})`,
        ]);
      }
    } else if (ls.stallAlerted) {
      ls.stallAlerted = false;
      log(`lane ${lane.name} heartbeat recovered`);
    }
  }
}

export async function runLoop(cfg, state, log, deps = {}) {
  const tickFn = deps.tickFn || ((c, s, l) => tick(c, s, l, deps));
  const alertFn = deps.alertFn || ((conclusion, detail) => alert(cfg, log, conclusion, detail));
  const sleep = deps.sleepMs || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const maxFailures = cfg.maxConsecutiveFailures > 0 ? cfg.maxConsecutiveFailures : DEFAULT_MAX_CONSECUTIVE_FAILURES;
  let failCount = 0;
  for (;;) {
    try {
      await tickFn(cfg, state, log);
      failCount = 0;
    } catch (e) {
      failCount++;
      const msg = e.message ?? String(e);
      try {
        log(`tick error #${failCount}: ${msg}`);
      } catch {
        /* 日志失败也不能带崩主循环 */
      }
      if (failCount >= maxFailures) {
        try {
          await alertFn(`连续失败退出(>=${maxFailures}次)`, [`最后错误: ${msg}`]);
        } catch {
          /* 告警失败仍要退出 */
        }
        saveSuperviseState(cfg.stateFile, state, cfg);
        return { exited: true, reason: "consecutive-failures", failCount };
      }
    }
    saveSuperviseState(cfg.stateFile, state, cfg);
    if (cfg.once) return { exited: false, failCount };
    await sleep(cfg.intervalMs);
  }
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  let cfg;
  try {
    cfg = loadConfig(opts);
  } catch (e) {
    console.error(`supervise 配置错误:${e.message}`);
    process.exit(2);
  }
  if (!Number.isFinite(cfg.intervalMs) || cfg.intervalMs <= 0) cfg.intervalMs = 60_000;
  const log = createLogger(cfg);
  log(`start name=${cfg.name} cmd=${cfg.script} cwd=${cfg.cwd} interval=${cfg.intervalMs}ms stale=${cfg.staleMinutes}min`);
  const loaded = loadSuperviseState(cfg.stateFile);
  const state = {
    ...loaded,
    adoptLogged: false,
    startedAt: Date.now(),
  };
  const res = await runLoop(cfg, state, log);
  if (res?.exited) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`supervise 致命:${e.message ?? e}`);
    process.exit(1);
  });
}

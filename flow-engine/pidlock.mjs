// MIANYANG-52:进程身份判活共用模块(从 supervise.mjs 抽出)。
// 使用方:supervise(守护判活)、main(boss.lock 单实例)、filelock(state 并发锁)。
// 零依赖;只依赖 node 内置模块,避免 main/supervise 循环引用。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export const LOCK_TIME_TOLERANCE_MS = 5_000;

/** pid 探活;EPERM = 存在但无权限,视为活。 */
export function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

/** 读 lock 文件:支持 {"pid":123}(qa-runner) 或纯数字;缺失/损坏=0。 */
export function readLockPid(file) {
  return readLockInfo(file).pid;
}

/** 读 lock 身份:{"pid":N,"startedAt":ISO,"script":path};旧格式只有 pid 也兼容。 */
export function readLockInfo(file) {
  const empty = { pid: 0, startedAtMs: 0, script: "" };
  try {
    const raw = readFileSync(file, "utf8").trim();
    if (!raw) return empty;
    if (!raw.startsWith("{")) {
      const n = Number(raw);
      return { ...empty, pid: Number.isInteger(n) && n > 0 ? n : 0 };
    }
    const o = JSON.parse(raw);
    const pid = Number(o.pid);
    const startedAtMs = o.startedAt ? Date.parse(o.startedAt) : 0;
    return {
      pid: Number.isInteger(pid) && pid > 0 ? pid : 0,
      startedAtMs: Number.isFinite(startedAtMs) ? startedAtMs : 0,
      script: o.script ? String(o.script) : "",
    };
  } catch {
    return empty;
  }
}

/** Windows 进程身份:PowerShell Get-CimInstance -> {pid, createdAtMs, commandLine};进程不存在=null。 */
export function queryProcess(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return null;
  if (process.platform !== "win32") {
    try {
      process.kill(n, 0);
      return { pid: n, createdAtMs: 0, commandLine: "" };
    } catch {
      return null;
    }
  }
  const ps = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $p = Get-CimInstance Win32_Process -Filter 'ProcessId=${n}'; if ($p) { @{ pid = $p.ProcessId; createdAt = $p.CreationDate.ToUniversalTime().ToString('o'); commandLine = $p.CommandLine } | ConvertTo-Json -Compress }`;
  const out = String(
    execFileSync("powershell", ["-NoProfile", "-Command", ps], {
      encoding: "utf8",
      timeout: 8_000,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    }) || "",
  ).trim();
  if (!out) return null;
  const j = JSON.parse(out);
  const createdAtMs = Date.parse(j.createdAt || "") || 0;
  return { pid: Number(j.pid), createdAtMs, commandLine: j.commandLine || "" };
}

/** 进程实际创建时间(ms);探测失败/无此进程=0(调用方回退到引擎时钟)。 */
export function processStartedAt(pid) {
  try {
    return queryProcess(pid)?.createdAtMs ?? 0;
  } catch {
    return 0;
  }
}

export const normPath = (p) => String(p || "").replace(/\\/g, "/").toLowerCase();

/** 判活 = pid 存在 ∧ 启动时间(±5s) ∧ 命令行匹配;lock 可传文件或 readLockInfo 的结果。 */
export function checkLockOwner(lockOrFile, { expectedScript = "", query = queryProcess, alive = pidAlive, toleranceMs = LOCK_TIME_TOLERANCE_MS } = {}) {
  const lock = typeof lockOrFile === "string" ? readLockInfo(lockOrFile) : lockOrFile || { pid: 0 };
  if (!lock.pid) return { alive: false, pid: 0, reason: "no-lock" };
  if (!alive(lock.pid)) return { alive: false, pid: lock.pid, reason: "dead" };
  let info;
  try {
    info = query(lock.pid);
  } catch (e) {
    // 身份探针本身故障时保守认活,避免把健康进程误杀成重启风暴
    return { alive: true, pid: lock.pid, reason: "probe-error", error: e.message ?? String(e) };
  }
  if (!info) return { alive: false, pid: lock.pid, reason: "dead" };
  if (Number(info.pid) !== lock.pid) return { alive: false, pid: lock.pid, reason: "mismatch", detail: "pid" };
  if (lock.startedAtMs > 0 && info.createdAtMs > 0 && Math.abs(info.createdAtMs - lock.startedAtMs) > toleranceMs) {
    return { alive: false, pid: lock.pid, reason: "mismatch", detail: "startedAt" };
  }
  const cmd = normPath(info.commandLine);
  const want = [lock.script, expectedScript].filter(Boolean).map(normPath);
  if (cmd && want.length > 0 && !want.some((s) => cmd.includes(s))) {
    return { alive: false, pid: lock.pid, reason: "mismatch", detail: "script" };
  }
  return { alive: true, pid: lock.pid, reason: "ok", info };
}

export function verifyPidIdentity(pid, { script = "", startedAtMs = 0, ...opts } = {}) {
  return checkLockOwner({ pid: Number(pid) || 0, startedAtMs, script }, { ...opts, expectedScript: script });
}

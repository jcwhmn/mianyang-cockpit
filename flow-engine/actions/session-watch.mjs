// MIANYANG-42(spec flow-engine-S7-dev-session.md §2.6):会话存活看护。
// spawn 落 pid 台账(dev/mt 同协议),每轮身份判活;死亡/停滞 → 自动重派同阶段(限流防风暴)。
import { readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkLockOwner, pidAlive } from "../pidlock.mjs";

export const DEFAULT_MAX_RESPAWNS = 3;
export const DEFAULT_STALL_MINUTES = 30;
const REPENDING_WINDOW_MS = 60 * 60_000; // 重派挂着超过 1h 视为卡死,允许再发

/** spawn 成功后登记/换代;gen+1;respawns 按 sessionId 累计(限流看总数,防 kill 循环风暴)。 */
export function recordSession(state, { sessionId, pid, ticket, stage, cwd = null, action, now = Date.now(), startedAtMs = 0 }) {
  if (!Number.isInteger(pid) || pid <= 0) return false; // 没起来的不进台账(MIANYANG-37 同口径)
  state.sessions ??= {};
  const prev = state.sessions[sessionId];
  state.sessions[sessionId] = {
    pid,
    startedAt: new Date(Number(startedAtMs) > 0 ? Number(startedAtMs) : now).toISOString(),
    ticket,
    stage,
    action,
    cwd,
    gen: prev ? (prev.gen ?? 0) + 1 : 0,
    respawns: prev ? (prev.respawns ?? 0) + 1 : 0, // 当前会话本身是第 N 次重派;达到上限不再自动重派
    spawnedAt: now,
  };
  return true;
}

/** MIANYANG-80/81:pi 会话文件在 <sessions>/<cwd-编码>/<时间>_<sessionId>.jsonl;同 id 多轮会留多文件,取 mtime 最新。 */
function findSessionFile(sessionId, base) {
  const hits = [];
  try {
    const entries = readdirSync(base, { withFileTypes: true });
    for (const e of entries) {
      if (e.isFile() && e.name.includes(sessionId) && e.name.endsWith(".jsonl")) hits.push(path.join(base, e.name));
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const sub = path.join(base, e.name);
      try {
        for (const f of readdirSync(sub)) {
          if (f.includes(sessionId) && f.endsWith(".jsonl")) hits.push(path.join(sub, f));
        }
      } catch {
        /* 子目录不可读继续 */
      }
    }
  } catch {
    /* sessions 目录不存在 */
  }
  if (!hits.length) return "";
  const mtime = (f) => {
    try {
      return statSync(f).mtimeMs || 0;
    } catch {
      return 0;
    }
  };
  hits.sort((a, b) => mtime(b) - mtime(a) || b.localeCompare(a));
  return hits[0];
}

function sessionJsonlMtime(sessionId, dir = null) {
  const base = dir ?? path.join(os.homedir(), ".pi", "agent", "sessions");
  const file = findSessionFile(sessionId, base);
  if (!file) return 0;
  try {
    return statSync(file).mtimeMs || 0;
  } catch {
    return 0;
  }
}

/** MIANYANG-80:一次性 pi 会话正常收尾 = 末条记录 assistant 且 stopReason=stop;找不到/坏文件不猜(false)。 */
export function sessionCompleted(sessionId, dir = null) {
  const base = dir ?? path.join(os.homedir(), ".pi", "agent", "sessions");
  const file = findSessionFile(sessionId, base);
  if (!file) return false;
  try {
    const lines = readFileSync(file, "utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim());
    if (!lines.length) return false;
    const last = JSON.parse(lines[lines.length - 1]);
    return last?.type === "message" && last?.message?.role === "assistant" && last?.message?.stopReason === "stop";
  } catch {
    return false;
  }
}

/**
 * 每轮扫台账:死 pid / 停滞 → 重派 finding(幂等键 respawn:<sid>:gen<N>)。
 * mutate=false(dry-run):纯计算,不写任何 state 字段。
 */
export function watchSessions({
  state,
  now = Date.now(),
  alive = pidAlive,
  check = null,
  statMtime = sessionJsonlMtime,
  completed = sessionCompleted,
  stallMinutes = DEFAULT_STALL_MINUTES,
  maxRespawns = DEFAULT_MAX_RESPAWNS,
  delivered = null,
  wakeEnded = null,
  mutate = true,
}) {
  const out = [];
  const sessions = state?.sessions ?? {};
  const set = (obj, k, v) => {
    if (mutate) obj[k] = v;
  };
  for (const [sid, s] of Object.entries(sessions)) {
    const startedAtMs = Date.parse(s.startedAt ?? "") || 0;
    const r = check
      ? check({ pid: s.pid, startedAtMs })
      : checkLockOwner({ pid: s.pid, startedAtMs, script: "" });
    const base = { ticket: s.ticket, action: s.action ?? "wake-dev" };
    if (!r.alive) {
      // MIANYANG-88/90:通知批唤醒会话不重派 —— 结束回调 main 回队/出队;旧码重派时 notify-wake
      // 拿 key.slice(0,8) 当会话名,respawn: 被截成同一个 wake-respawn: → 自激(gen 冲到 19)
      if (s.stage === "notify-wake") {
        if (wakeEnded) wakeEnded(sid, s, { completed: completed(sid) });
        if (mutate) delete sessions[sid];
        continue;
      }
      // MIANYANG-80:正常收尾的一次性会话清台账、不重派;只有非正常退出才走重派/升级
      // MIANYANG-88:但「自行停手 ≠ 干完了」—— ended 且 delivered() 明确说没交付 → 按死亡走重派(YPJ-660 实锤)
      const ended = completed(sid);
      const undelivered = ended && delivered ? delivered(s) === false : false;
      if (ended && !undelivered) {
        if (mutate) delete sessions[sid];
        continue;
      }
      if ((s.respawns ?? 0) >= maxRespawns) {
        // 限流:不自动重派,升级请人接手(只报一次) —— MIANYANG-68:Slack + 票面 comment + state.failed 三件
        if (!s.exhaustedAlerted) {
          set(s, "exhaustedAlerted", true);
          out.push({
            ...base,
            action: "session-escalate",
            substate: "session-exhausted",
            key: `session-exhausted:${sid}`,
            detail: `dev 会话 ${sid}(${s.ticket} ${s.stage})已重派 ${s.respawns} 次仍失败,停止自动重派,需人介入;最后 pid=${s.pid}`,
          });
        }
        continue;
      }
      const repending = s.pendingRespawn && now - (s.lastRespawnAttempt ?? 0) < REPENDING_WINDOW_MS;
      if (!repending) {
        set(s, "pendingRespawn", true);
        set(s, "lastRespawnAttempt", now);
        out.push({
          ...base,
          stage: s.stage,
          key: `respawn:${sid}:gen${s.gen ?? 0}`,
          redeploy: true,
          detail: undelivered
            ? `会话 ${sid} 自行退出但 ${s.ticket} 未交付(票仍在进行中且盘上实现未进 commit);接着做别重写`
            : `会话 ${sid} 已死亡(pid=${s.pid});盘上已有未提交实现,接着做别重写`,
        });
      }
      continue;
    }
    set(s, "pendingRespawn", false);
    // 停滞侧写:进程活着但 session JSONL 无写入超阈值(找不到 JSONL 不误报)
    if (stallMinutes > 0) {
      const mtime = statMtime(sid);
      if (mtime > 0 && now - mtime > stallMinutes * 60_000) {
        const key = `session-stall:${sid}:gen${s.gen ?? 0}`;
        if (!state?.stallAlerted?.[key]) {
          if (mutate) {
            state.stallAlerted ??= {};
            state.stallAlerted[key] = now;
          }
          out.push({
            ...base,
            action: "alert",
            substate: "session-stall",
            key,
            detail: `会话 ${sid}(${s.ticket} ${s.stage})进程活着但 ${(now - mtime) / 60_000 | 0} 分钟无任何写入(阈值 ${stallMinutes} 分钟),疑似停滞`,
          });
        }
      } else if (mutate) {
        const k = `session-stall:${sid}:gen${s.gen ?? 0}`;
        if (state?.stallAlerted?.[k]) delete state.stallAlerted[k]; // 恢复即清,可再报
      }
    }
  }
  return out;
}

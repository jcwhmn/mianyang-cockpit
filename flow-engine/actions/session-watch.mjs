// MIANYANG-42(spec flow-engine-S7-dev-session.md §2.6):会话存活看护。
// spawn 落 pid 台账(dev/mt 同协议),每轮身份判活;死亡/停滞 → 自动重派同阶段(限流防风暴)。
import { readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkLockOwner, pidAlive } from "../pidlock.mjs";

export const DEFAULT_MAX_RESPAWNS = 3;
export const DEFAULT_STALL_MINUTES = 30;
const REPENDING_WINDOW_MS = 60 * 60_000; // 重派挂着超过 1h 视为卡死,允许再发

/** spawn 成功后登记/换代;gen+1;respawns 按 sessionId 累计(限流看总数,防 kill 循环风暴)。 */
export function recordSession(state, { sessionId, pid, ticket, stage, cwd = null, action, now = Date.now() }) {
  if (!Number.isInteger(pid) || pid <= 0) return false; // 没起来的不进台账(MIANYANG-37 同口径)
  state.sessions ??= {};
  const prev = state.sessions[sessionId];
  state.sessions[sessionId] = {
    pid,
    startedAt: new Date(now).toISOString(),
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

function sessionJsonlMtime(sessionId, dir = null) {
  try {
    const base = dir ?? path.join(os.homedir(), ".pi", "agent", "sessions");
    const hit = readdirSync(base).find((f) => f.includes(sessionId));
    return hit ? statSync(path.join(base, hit)).mtimeMs : 0;
  } catch {
    return 0;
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
  stallMinutes = DEFAULT_STALL_MINUTES,
  maxRespawns = DEFAULT_MAX_RESPAWNS,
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
          detail: `会话 ${sid} 已死亡(pid=${s.pid});盘上已有未提交实现,接着做别重写`,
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

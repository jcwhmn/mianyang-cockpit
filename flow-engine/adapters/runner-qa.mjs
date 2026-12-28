// MIANYANG-23(spec flow-engine-S3-skeleton.md §6):runner-qa 适配器(读 index.jsonl + 锁/心跳探活)。
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parseRecords } from "../stats.mjs";
import { pidAlive, readLockPid, trailingIdleCount } from "../supervise.mjs";

/** MIANYANG-92:runner 的单实例锁是 worker.lock(qa-runner/main.mjs 进程生命周期锁);
 *  qa-runner.lock 只是 lane 运行期间才存在的 lane 锁,空闲时不存在 —— 不能当存活信号。 */
export function workerLockPath(cfg) {
  const runsDir = cfg?.automation?.runsDir ?? "";
  return path.join(runsDir, "worker.lock");
}

export function createRunner(cfg, deps = {}) {
  const runsDir = deps.runsDir ?? cfg.automation?.runsDir ?? "";
  const sup = cfg.automation?.supervise ?? {};
  const idleMarker = deps.idleMarker ?? sup.idleMarker ?? "idle poll";
  const staleMinutes = Number(deps.staleMinutes ?? sup.staleMinutes ?? 30);
  return {
    kind: "qa",
    runsDir,
    async snapshot(now = Date.now()) {
      const indexFile = deps.indexFile ?? path.join(runsDir, "index.jsonl");
      let records = [];
      try {
        records = parseRecords(readFileSync(indexFile, "utf8"));
      } catch {
        records = [];
      }
      const latestByTicket = {};
      for (const r of records) if (r.ticket) latestByTicket[r.ticket] = r;
      const lockFile = deps.lockFile ?? workerLockPath(cfg);
      const lockPid = readLockPid(lockFile);
      const lockAlive = pidAlive(lockPid);
      // MIANYANG-92:心跳文件是 heartbeat.log(MIANYANG-79 分 lane 心跳),不是 qa-runner.log  stdout
      const heartbeatFile = deps.heartbeatFile ?? sup.lanes?.qa?.heartbeatFile ?? path.join(runsDir, "heartbeat.log");
      let lastActivityMs = 0;
      let tail = "";
      try {
        lastActivityMs = statSync(heartbeatFile).mtimeMs;
        tail = readFileSync(heartbeatFile, "utf8").slice(-65_536);
      } catch {
        /* 无心跳文件 = 未运行过 */
      }
      const idleCount = trailingIdleCount(tail, idleMarker);
      const stale = lastActivityMs > 0 && now - lastActivityMs >= staleMinutes * 60_000;
      return { lockPid, lockAlive, lastActivityMs, idleCount, stale, records, latestByTicket };
    },
  };
}

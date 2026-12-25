// MIANYANG-23(spec flow-engine-S3-skeleton.md §6):runner-qa 适配器(读 index.jsonl + 锁/心跳探活)。
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parseRecords } from "../stats.mjs";
import { pidAlive, readLockPid, trailingIdleCount } from "../supervise.mjs";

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
      const lockFile = deps.lockFile ?? path.join(runsDir, "qa-runner.lock");
      const lockPid = readLockPid(lockFile);
      const lockAlive = pidAlive(lockPid);
      const heartbeatFile = deps.heartbeatFile ?? path.join(runsDir, "qa-runner.log");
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

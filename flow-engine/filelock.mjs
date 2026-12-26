// MIANYANG-52(S3 spec §5.1):state.json 读改写并发锁。
// 锁文件 <stateFile>.lock,格式同 boss.lock {pid, startedAt, script, at};
// 判活复用 pidlock 身份校验,锁主死了/身份不符 → 僵尸锁自愈接管。
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkLockOwner, readLockInfo } from "./pidlock.mjs";

export const STATE_LOCK_WAIT_MS = 30_000;
const STEP_MS = 250;

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function procStartedAt() {
  return new Date(Date.now() - process.uptime() * 1000).toISOString();
}

/**
 * 拿锁;拿不到等 waitMs,超时抛错(不降级无锁写)。
 * 返回句柄 {file, pid, startedAt};成功后必须 releaseStateLock。
 */
export function acquireStateLock(file, { waitMs = STATE_LOCK_WAIT_MS, script = process.argv[1] || "", startedAt = procStartedAt(), now = Date.now() } = {}) {
  mkdirSync(path.dirname(file), { recursive: true });
  const self = { pid: process.pid, startedAtMs: Date.parse(startedAt), script };
  const deadline = now + waitMs;
  for (;;) {
    try {
      writeFileSync(file, JSON.stringify({ pid: self.pid, startedAt, script, at: new Date().toISOString() }), { flag: "wx" });
      return { file, pid: self.pid, startedAt };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    // 锁已存在:自己重入(同 pid 同 startedAt)视为持锁;否则身份判活,僵尸锁清掉重抢
    const lock = readLockInfo(file);
    if (lock.pid === self.pid && lock.startedAtMs === self.startedAtMs) {
      return { file, pid: self.pid, startedAt };
    }
    const check = checkLockOwner(lock, { expectedScript: script });
    if (!check.alive) {
      try {
        unlinkSync(file);
      } catch { /* 下一轮再抢 */ }
      continue;
    }
    if (Date.now() >= deadline) {
      throw new Error(`state 锁被占:pid=${lock.pid} script=${lock.script || "?"}(等待 ${waitMs}ms 超时)`);
    }
    sleepSync(STEP_MS);
  }
}

/** 释放:确认锁还是自己的再删,避免删掉接管者的锁。 */
export function releaseStateLock(handle) {
  if (!handle?.file) return;
  const lock = readLockInfo(handle.file);
  if (lock.pid === handle.pid && Math.abs(lock.startedAtMs - Date.parse(handle.startedAt)) <= 2000) {
    try {
      unlinkSync(handle.file);
    } catch { /* 已被清理 */ }
  }
}

/** state 读改写全流程持锁;fn 可 async。同进程先排队(否则同进程各拿锁方互判持锁死锁),跨进程靠文件锁。 */
const chains = new Map();

export function withStateLock(stateFile, fn, opts = {}) {
  const lockFile = opts.lockFile ?? `${stateFile}.lock`;
  const prev = chains.get(lockFile) ?? Promise.resolve();
  const gate = prev.catch(() => {}).then(async () => {
    const handle = acquireStateLock(lockFile, opts);
    try {
      return await fn();
    } finally {
      releaseStateLock(handle);
    }
  });
  chains.set(lockFile, gate.catch(() => {}));
  return gate;
}

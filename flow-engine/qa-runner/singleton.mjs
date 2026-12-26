// YPJ-562(spec 0331):单例守卫 —— 锁文件存 {pid},活实例拒绝双开;死 PID 覆写自愈。
// 与 web/e2e 的 setup-lock 分文件(runner 专属 qa-runner.lock),互不干扰。
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";

export function lockOwner(file, pidAlive) {
  let pid = 0;
  try {
    pid = JSON.parse(readFileSync(file, "utf8")).pid;
  } catch {
    return 0; // 无锁/空文件/半写 = 无主
  }
  if (!pid) return 0;
  return pidAlive(pid) ? pid : 0;
}

export function acquireLock(file, pid, pidAlive) {
  const owner = lockOwner(file, pidAlive);
  if (owner && owner !== pid) return { ok: false, owner };
  writeFileSync(file, JSON.stringify({ pid }));
  return { ok: true, owner: 0 };
}

// 只清自己写的锁(硬杀残留由下一个启动者按「PID 已死」覆写自愈,不清他人锁)。
export function releaseLock(file, pid) {
  try {
    const cur = JSON.parse(readFileSync(file, "utf8")).pid;
    if (cur === pid) unlinkSync(file);
  } catch {
    /* 无锁/半写:无事可清 */
  }
}

// YPJ-481(spec 0292 §6 / §5 E1):复用 web/e2e 的 setup-lock 协议(不重写)。
// 关键:锁必须由**子进程**持有(playwright globalSetup / run-api-http.mjs 自己会 acquire);
// 本程序持锁再起子进程 = 子进程必失败。故这里只做「预检 + 等空」,从不 acquire。
import { lockFile, pidAlive } from "../../web/e2e/setup-lock.mjs";
import { readFileSync } from "node:fs";

/** 有活进程(非自己)持锁 → 返回其 pid,否则 null。 */
export function lockedByOther() {
  const file = lockFile();
  let pid = 0;
  try {
    pid = JSON.parse(readFileSync(file, "utf8")).pid;
  } catch {
    return null; // 无锁/空文件/半写 = 可跑
  }
  if (!pid || pid === process.pid) return null;
  return pidAlive(pid) ? pid : null;
}

/** 等锁空出来(E1:最长 10min,每 10s 探一次)。 */
export async function waitUnlocked(timeoutMs, sleep = defaultSleep) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pid = lockedByOther();
    if (!pid) return true;
    await sleep(10_000);
  }
  return false;
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));
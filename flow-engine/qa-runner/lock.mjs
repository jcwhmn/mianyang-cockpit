// YPJ-481(spec 0292 §6 / §5 E1):复用 web/e2e 的 setup-lock 协议(不重写)。
// 关键:锁必须由**子进程**持有(playwright globalSetup / run-api-http.mjs 自己会 acquire);
// 本程序持锁再起子进程 = 子进程必失败。故这里只做「预检 + 等空」,从不 acquire。
// shortcut: 协议与 D:/code/yangzhou/web/e2e/setup-lock.mjs 同源(锁文件名 + {pid} 载荷);
// 跨仓 import 会在迁入后断链(该文件留在 yangzhou 测试资产里),改锁名须同步两边。
import { readFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";

export const lockFile = () => join(os.tmpdir(), "yangzhou-e2e-setup.lock");

/** pid 探活;EPERM = 存在但无权限,视为活。 */
export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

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
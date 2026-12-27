// MIANYANG-52(S3 §5.1):state 并发锁 —— 互斥、僵尸锁自愈、pid 复用不误判、重入、释放。
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { acquireStateLock, releaseStateLock, withStateLock } from "./filelock.mjs";

const tmp = () => mkdtempSync(path.join(os.tmpdir(), "filelock-"));
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const ghostPid = () => {
  for (let n = 419400; n > 400000; n--) {
    try {
      process.kill(n, 0);
    } catch {
      return n;
    }
  }
  throw new Error("no ghost pid");
};

test("互斥:别人活着持锁时,等待超时抛错", () => {
  const dir = tmp();
  const lockFile = path.join(dir, "state.json.lock");
  const marker = path.join(dir, "held.marker");
  // 真子进程持锁(同 CLI 场景:命令行含 script 路径);持 8s —— 全量跑负载下 parent 到 throws 可能超 1.5s(MIANYANG-59),finally 必 kill 不会拖慢测试
  const holder = path.join(dir, "holder.mjs");
  writeFileSync(
    holder,
    `import { acquireStateLock } from ${JSON.stringify(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "filelock.mjs")).href)};
import { writeFileSync } from "node:fs";
acquireStateLock(${JSON.stringify(lockFile)});
writeFileSync(${JSON.stringify(marker)}, "1");
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8000);
`,
  );
  const child = spawn(process.execPath, [holder], { stdio: "ignore" });
  try {
    for (let i = 0; i < 60 && !existsSync(marker); i++) sleepSync(50);
    assert.ok(existsSync(marker), "子进程应已持锁");
    assert.throws(() => acquireStateLock(lockFile, { waitMs: 400 }), /state 锁被占/);
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("重入:同 pid 同 startedAt 视为自己持锁", () => {
  const dir = tmp();
  const lockFile = path.join(dir, "state.json.lock");
  const startedAt = new Date().toISOString();
  writeFileSync(lockFile, JSON.stringify({ pid: process.pid, startedAt, script: "cli.mjs" }));
  const h = acquireStateLock(lockFile, { waitMs: 400, startedAt });
  releaseStateLock(h);
  assert.ok(!existsSync(lockFile));
  rmSync(dir, { recursive: true, force: true });
});

test("僵尸锁自愈:锁主 pid 已死 → 清掉接管", () => {
  const dir = tmp();
  const lockFile = path.join(dir, "state.json.lock");
  writeFileSync(lockFile, JSON.stringify({ pid: ghostPid(), startedAt: new Date().toISOString(), script: "main.mjs" }));
  const h = acquireStateLock(lockFile, { waitMs: 400 });
  assert.ok(existsSync(lockFile));
  releaseStateLock(h);
  assert.ok(!existsSync(lockFile));
  rmSync(dir, { recursive: true, force: true });
});

test("pid 复用不误判:pid 活着但 startedAt 对不上 → 视为僵尸并接管", () => {
  const dir = tmp();
  const lockFile = path.join(dir, "state.json.lock");
  // 自己的 pid 复用,但 startedAt 差 2.5 小时 → mismatch
  writeFileSync(lockFile, JSON.stringify({ pid: process.pid, startedAt: new Date(Date.now() - 9_000_000).toISOString(), script: "main.mjs" }));
  const h = acquireStateLock(lockFile, { waitMs: 8000 });
  releaseStateLock(h);
  assert.ok(!existsSync(lockFile));
  rmSync(dir, { recursive: true, force: true });
});

test("释放不删别人的锁:startedAt 对不上不删", () => {
  const dir = tmp();
  const lockFile = path.join(dir, "state.json.lock");
  // 锁的 startedAt 与句柄差 2.5h → 不是自己的锁,不能删
  writeFileSync(lockFile, JSON.stringify({ pid: process.pid, startedAt: new Date(Date.now() - 9_000_000).toISOString(), script: "other.mjs" }));
  releaseStateLock({ file: lockFile, pid: process.pid, startedAt: new Date().toISOString() });
  assert.ok(existsSync(lockFile), "别人的锁不能被删");
  rmSync(dir, { recursive: true, force: true });
});

test("withStateLock:并发写不丢更新(fn 结果/异常都释放)", async () => {
  const dir = tmp();
  const stateFile = path.join(dir, "state.json");
  const shared = { n: 0 };
  const jobs = Array.from({ length: 20 }, (_, i) =>
    withStateLock(stateFile, async () => {
      const cur = shared.n;
      await new Promise((r) => setTimeout(r, 5)); // 读改写之间的窗口
      shared.n = cur + 1;
      if (i === 0) throw new Error("boom");
      return i;
    }).catch(() => "err"),
  );
  const res = await Promise.all(jobs);
  assert.equal(shared.n, 20, "串行化后 20 次读改写全部生效,不丢更新");
  assert.equal(res.filter((r) => r === "err").length, 1);
  assert.ok(!existsSync(`${stateFile}.lock`), "异常/正常退出都释放锁");
  rmSync(dir, { recursive: true, force: true });
});

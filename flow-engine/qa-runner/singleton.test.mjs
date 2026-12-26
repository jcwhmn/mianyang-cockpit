// YPJ-562(spec 0331):单例守卫 —— 活实例拒双开 / 死 PID 覆写自愈 / 只清自己的锁。
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { acquireLock, lockOwner, releaseLock } from "./singleton.mjs";

const alive = () => true;
const dead = () => false;
const tmpLock = () => path.join(mkdtempSync(path.join(tmpdir(), "qa-runner-lock-")), "qa-runner.lock");

test("S1:无锁文件 → 无主,可获取并写入自己", () => {
  const f = tmpLock();
  assert.equal(lockOwner(f, alive), 0);
  const r = acquireLock(f, 111, alive);
  assert.equal(r.ok, true);
  assert.equal(lockOwner(f, alive), 111);
});

test("S2:锁属活实例且非自己 → 拒绝,返回 owner", () => {
  const f = tmpLock();
  acquireLock(f, 100, alive);
  const r = acquireLock(f, 222, alive);
  assert.deepEqual(r, { ok: false, owner: 100 });
});

test("S3:锁属死 PID → 覆写自愈", () => {
  const f = tmpLock();
  acquireLock(f, 100, alive);
  const r = acquireLock(f, 333, dead); // 探活判死 → 覆写
  assert.equal(r.ok, true);
  assert.equal(lockOwner(f, alive), 333);
});

test("S4:自己持有锁 → 幂等续持", () => {
  const f = tmpLock();
  acquireLock(f, 100, alive);
  assert.equal(acquireLock(f, 100, alive).ok, true);
});

test("S5:releaseLock 只清自己的锁", () => {
  const f = tmpLock();
  acquireLock(f, 100, alive);
  releaseLock(f, 999);
  assert.equal(lockOwner(f, alive), 100);
  releaseLock(f, 100);
  assert.equal(lockOwner(f, alive), 0);
});

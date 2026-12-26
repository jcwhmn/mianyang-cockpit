// YPJ-558(spec 0329):fetchRetry —— 网络级失败重试 + 30s 超时;HTTP 状态错不重试。
import assert from "node:assert/strict";
import test from "node:test";
import { fetchRetry } from "./api.mjs";

test("R1:前两次网络错第三次成功 → 返回响应,退避按 1s/4s", async () => {
  const sleeps = [];
  let calls = 0;
  const res = await fetchRetry("http://x", {}, {
    delays: [1000, 4000],
    sleepMs: (ms) => sleeps.push(ms),
    doFetch: async () => {
      if (calls++ < 2) throw new TypeError("fetch failed");
      return "ok";
    },
  });
  assert.equal(res, "ok");
  assert.deepEqual(sleeps, [1000, 4000]);
  assert.equal(calls, 3);
});

test("R2:重试耗尽 → 抛最后一次错误", async () => {
  let calls = 0;
  await assert.rejects(
    fetchRetry("http://x", {}, { delays: [1, 2], sleepMs: () => {}, doFetch: async () => { calls++; throw new TypeError("fetch failed"); } }),
    /fetch failed/,
  );
  assert.equal(calls, 3);
});

test("R3:HTTP 500 不重试(直接返回响应,交由调用点既有分支)", async () => {
  let calls = 0;
  const r = await fetchRetry("http://x", {}, { delays: [1], sleepMs: () => {}, doFetch: async () => { calls++; return { status: 500 }; } });
  assert.equal(r.status, 500);
  assert.equal(calls, 1);
});

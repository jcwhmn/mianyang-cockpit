// MIANYANG-74 切片3:MT prep 纯函数 —— .env.json 幂等、detach 到交接 sha、/api/version fail-fast。
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { envJsonBody, envState, fetchVersion, prepMt, readEnvJson, versionMismatch, writeEnvJson } from "./mt.mjs";

const SHA = "a".repeat(40);
const SHA2 = "b".repeat(40);

test(".env.json 字段全集落盘并可回读", () => {
  const root = mkdtempSync(path.join(tmpdir(), "mt74-"));
  writeEnvJson(root, envJsonBody({ ticket: "YPJ-1", branch: "feat/x", sha: SHA, builtAt: "2026-12-27T01:00:00Z" }));
  const back = readEnvJson(root);
  assert.deepEqual(Object.keys(back).sort(), ["branch", "builtAt", "manualSha", "seededFor", "sha", "stackState", "ticket"]);
  assert.equal(back.sha, SHA);
});

test("readEnvJson:坏 JSON → corrupt(视同无环境),无文件 → null", () => {
  const root = mkdtempSync(path.join(tmpdir(), "mt74-"));
  assert.equal(readEnvJson(root), null);
  writeFileSync(path.join(root, ".env.json"), "{半写");
  assert.deepEqual(readEnvJson(root), { corrupt: true });
});

test("envState:同 ticket+sha 且栈在跑 → reuse;sha 变 → stale", () => {
  const up = envJsonBody({ ticket: "YPJ-1", sha: SHA, stackState: "up" });
  assert.deepEqual(envState(up, { ticket: "YPJ-1", sha: SHA }), { reuse: true, stale: false });
  assert.deepEqual(envState(up, { ticket: "YPJ-1", sha: SHA2 }), { reuse: false, stale: true });
  assert.deepEqual(envState(null, { ticket: "YPJ-1", sha: SHA }), { reuse: false, stale: false });
  // 栈没起(unknown/down)→ 不复用,但不算 stale
  assert.deepEqual(envState({ ...up, stackState: "unknown" }, { ticket: "YPJ-1", sha: SHA }), { reuse: false, stale: true });
});

test("versionMismatch:commit 不符 / unknown → 报错;相符 → null", () => {
  assert.equal(versionMismatch({ commit: SHA }, SHA), null);
  assert.match(versionMismatch({ commit: SHA2 }, SHA), /旧栈冒充新代码/);
  assert.match(versionMismatch({ commit: "unknown" }, SHA), /未自证 commit/);
  assert.match(versionMismatch(null, SHA), /未自证 commit/);
});

function deps({ env = null, co = { ok: true }, headValue = SHA, version = { commit: SHA } } = {}) {
  let written = env;
  return {
    readEnv: () => env,
    writeEnv: (_root, body) => (written = body),
    checkout: async () => co,
    head: async () => headValue,
    getVersion: async () => version,
    written: () => written,
  };
}

test("prepMt:无环境 → detach + 落 .env.json + 校验通过", async () => {
  const d = deps();
  const r = await prepMt({ repoRoot: "/x", ticket: "YPJ-1", branch: "feat/x", sha: SHA, deps: d });
  assert.deepEqual({ ok: r.ok, reused: r.reused, stale: r.stale }, { ok: true, reused: false, stale: false });
  assert.equal(d.written().sha, SHA);
  assert.equal(d.written().stackState, "up");
});

test("prepMt:同 ticket+sha 已在跑 → reuse 不重复 detach", async () => {
  let checkedOut = false;
  const d = { ...deps({ env: envJsonBody({ ticket: "YPJ-1", sha: SHA, stackState: "up" }) }), checkout: async () => ((checkedOut = true), { ok: true }) };
  const r = await prepMt({ repoRoot: "/x", ticket: "YPJ-1", sha: SHA, deps: d });
  assert.equal(r.reused, true);
  assert.equal(checkedOut, false);
});

test("prepMt:/api/version commit 不符 → fail-fast 且环境标 stale", async () => {
  const d = deps({ version: { commit: SHA2 } });
  const r = await prepMt({ repoRoot: "/x", ticket: "YPJ-1", sha: SHA, deps: d });
  assert.equal(r.ok, false);
  assert.match(r.reason, /旧栈冒充新代码/);
  assert.equal(d.written().stackState, "stale");
});

test("prepMt:未注入 deps.getVersion → 抛错,不静默回退 null 伪装「栈未自证 commit」(MIANYANG-89)", async () => {
  const d = deps();
  delete d.getVersion;
  await assert.rejects(() => prepMt({ repoRoot: "/x", ticket: "YPJ-1", branch: "feat/x", sha: SHA, deps: d }), /deps.getVersion/);
});

test("prepMt:detach 后 HEAD 不等于交接 sha → 中止", async () => {
  const d = deps({ headValue: SHA2 });
  const r = await prepMt({ repoRoot: "/x", ticket: "YPJ-1", sha: SHA, deps: d });
  assert.equal(r.ok, false);
  assert.match(r.reason, /detach 后 HEAD/);
});

test("prepMt:detach 失败 → 中止,不落 .env.json", async () => {
  const d = deps({ co: { ok: false, detail: "no such commit" } });
  const r = await prepMt({ repoRoot: "/x", ticket: "YPJ-1", sha: SHA, deps: d });
  assert.equal(r.ok, false);
  assert.match(r.reason, /detach 到交接 sha 失败/);
  assert.equal(d.written(), null);
});

test("prepMt:旧 sha 环境 + 新交接 sha → stale 标出(mt-stale-env)", async () => {
  const d = deps({ env: envJsonBody({ ticket: "YPJ-1", sha: SHA2, stackState: "up" }) });
  const r = await prepMt({ repoRoot: "/x", ticket: "YPJ-1", sha: SHA, deps: d });
  assert.equal(r.stale, true);
  assert.equal(r.ok, true);
});
test("fetchVersion:打 lane 自己的基址(/api/version),不走 tracker;非 ok / 网络错 → null", async () => {
  const seen = [];
  const ok = (body) => async (url) => { seen.push(url); return { ok: true, json: async () => body }; };
  assert.deepEqual(await fetchVersion("http://127.0.0.1:8081", ok({ commit: "abc" })), { commit: "abc" });
  assert.equal(seen[0], "http://127.0.0.1:8081/api/version", "必须打 /api/version,不是 /version");
  await fetchVersion("http://127.0.0.1:8081/", ok({ commit: "abc" }));
  assert.equal(seen[1], "http://127.0.0.1:8081/api/version", "尾斜杠归一");
  assert.equal(await fetchVersion("http://127.0.0.1:8081", async () => ({ ok: false })), null);
  assert.equal(await fetchVersion("http://127.0.0.1:8081", async () => { throw new Error("ECONNREFUSED"); }), null);
  assert.equal(await fetchVersion("", ok({})), null);
});

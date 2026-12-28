// MIANYANG-74 切片3:MT lane 执行流 —— prep(detach 到交接 sha + 落 .env.json + /api/version fail-fast)
// 与幂等键(ticket+sha;sha 变 = mt-stale-env 作废重来)。手测执行本身归 agent/人,runner 只备环境与转交。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkoutDetached, checkoutRefDetached, headFullSha, headSha } from "./git.mjs";

const ENV_FILE = ".env.json";

/** 环境信息落盘(handoff §3.1 字段全集):MT 与 dev 共用同一份形状,便于人对账。 */
export function envJsonBody({ ticket, branch, sha, builtAt = null, stackState = "unknown", seededFor = null, manualSha = null }) {
  return { ticket, branch: branch ?? null, sha, builtAt, stackState, seededFor, manualSha };
}

/**
 * 栈版本探针:直接打 lane 自己的 API 基址(8081 dev / 8082 test),不走 tracker(8080 = prod)。
 * 读不到返 null —— 调用方按 versionMismatch 报「栈未自证 commit」失败,不猜测。
 */
export async function fetchVersion(apiBase, doFetch = fetch) {
  const base = String(apiBase ?? "").replace(/\/$/, "");
  if (!base) return null;
  try {
    const r = await doFetch(`${base}/api/version`, { signal: AbortSignal.timeout(10_000) });
    return r?.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

export function envJsonPath(repoRoot) {
  return path.join(repoRoot, ENV_FILE);
}

export function readEnvJson(repoRoot) {
  const f = envJsonPath(repoRoot);
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return { corrupt: true }; // 半写/坏 JSON = 视同无环境,重来
  }
}

export function writeEnvJson(repoRoot, body) {
  writeFileSync(envJsonPath(repoRoot), JSON.stringify(body, null, 1));
  return body;
}

/**
 * 幂等:同 ticket + 同 sha + 栈在跑 → 复用现有环境,不重复 prep。
 * 返回 {reuse:true} / {reuse:false, stale:boolean}(stale = 有旧环境但 sha 变了 → mt-stale-env)。
 */
export function envState(envJson, { ticket, sha }) {
  if (!envJson || envJson.corrupt) return { reuse: false, stale: false };
  const same = envJson.ticket === ticket && envJson.sha === sha;
  if (same && envJson.stackState === "up") return { reuse: true, stale: false };
  return { reuse: false, stale: Boolean(envJson.ticket) };
}

/** /api/version 校验:运行中的栈 commit 必须 == 交接 sha,不符 fail-fast(不拿旧栈冒充新代码)。 */
export function versionMismatch(versionBody, expectedSha) {
  const commit = String(versionBody?.commit ?? "").trim();
  if (!commit || commit === "unknown") return `栈未自证 commit(/api/version commit=${commit || "空"}),无法确认跑的是交接 sha`;
  if (commit !== expectedSha) return `栈 commit=${commit} != 交接 sha=${expectedSha}(旧栈冒充新代码)`;
  return null;
}

/**
 * MT prep:detach 到交接 sha → 落 .env.json → 校验栈 commit。
 * 入参 deps 便于单测:readEnv/writeEnv/checkout/head/getVersion。
 */
export async function prepMt({ repoRoot, ticket, branch, sha, stackState = "up", deps = {} }) {
  const readEnv = deps.readEnv ?? readEnvJson;
  const writeEnv = deps.writeEnv ?? writeEnvJson;
  const checkout = deps.checkout ?? checkoutRefDetached;
  const head = deps.head ?? headFullSha;
  const getVersion = deps.getVersion;

  const st = envState(readEnv(repoRoot), { ticket, sha });
  if (st.reuse) return { ok: true, reused: true, stale: false };
  // MIANYANG-89:探针没注入 = 接线漏了,不许静默回退 null 伪装成「栈未自证 commit」
  if (typeof getVersion !== "function") throw new Error("prepMt 缺少 deps.getVersion(栈版本探针未接线)");

  // 必须 detach 到交接 sha:分支名会动,sha pin 快照(handoff §3.3)
  const co = await checkout(repoRoot, sha);
  if (!co.ok) return { ok: false, reused: false, stale: st.stale, reason: `detach 到交接 sha 失败:${co.detail}` };
  // checkoutDetached 接受 branch/ref;这里传 sha,dirty 检出不应存在
  const actual = await head(repoRoot);
  if (actual !== sha) return { ok: false, reused: false, stale: st.stale, reason: `detach 后 HEAD=${actual} != 交接 sha=${sha}` };

  const body = writeEnv(repoRoot, envJsonBody({ ticket, branch, sha, stackState, manualSha: sha }));
  const version = await getVersion();
  const bad = versionMismatch(version, sha);
  if (bad) {
    writeEnv(repoRoot, { ...body, stackState: "stale" });
    return { ok: false, reused: false, stale: st.stale, reason: bad };
  }
  return { ok: true, reused: false, stale: st.stale };
}
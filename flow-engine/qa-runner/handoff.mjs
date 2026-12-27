// MIANYANG-75:QA → MT 交接契约(schema v1,handoff §3.3 逐条拍板,勿重新发明)。
// 全部纯函数:构建/解析 fenced JSON、结论判定、mt-result 强制校验、幂等键。机器读,不为人优化。

const KIND_HANDOFF = "qa-handoff";
const KIND_RESULT = "mt-result";

/**
 * 构建 qa-handoff fenced JSON comment。
 * mode: "3.1"(agent 测,默认)/ "3.2"(含 look & feel,必须人测,由票面 label mt:human 决定)。
 * sha 必须 40 位;auto.e2e/apiHttp 只作证据引用(MT 不重跑)。
 */
export function buildHandoff({ ticket, sha, branch, runDir, auto, manualTests = [], mode = "3.1" }) {
  if (!/^[0-9a-f]{40}$/i.test(sha ?? "")) throw new Error(`交接 sha 必须 40 位 commit,现为:${sha}`);
  return [
    "```json",
    JSON.stringify(
      { v: 1, kind: KIND_HANDOFF, ticket, sha, branch, runDir, auto: auto ?? { e2e: null, apiHttp: null }, manualTests, mode },
      null,
      1,
    ),
    "```",
  ].join("\n");
}

/** 从 comment 文本里抽取 fenced JSON(第一条 ```json 块);非契约内容返 null。 */
export function parseFencedJson(text) {
  const m = String(text ?? "").match(/```json\s*\n([\s\S]*?)```/);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

export function isHandoff(obj) {
  return obj?.v === 1 && obj.kind === KIND_HANDOFF && typeof obj.sha === "string" && /^[0-9a-f]{40}$/i.test(obj.sha);
}

/**
 * comment 顺序归一:yz API 返回是「最新在前」(2026-12-27 实测),而契约语义都是「最后一条 = 最新」。
 * 有 createdAt 就按时间升序排;没有(纯字符串 fixture)= 视为调用方已排好。
 */
function ordered(comments) {
  const ts = (c) => String(c?.createdAt ?? "");
  const list = [...(comments ?? [])];
  if (!list.length || !list.every(ts)) return list;
  return list.sort((a, b) => (ts(a) < ts(b) ? -1 : ts(a) > ts(b) ? 1 : 0));
}

/**
 * MT prep 的交接源:comments 里最后一条合法 qa-handoff 的 sha。
 * 必须 detach 到交接 sha,不许 checkout origin/<branch>(分支会动,sha pin 快照)。
 */
export function handoffSha(comments) {
  const list = ordered(comments);
  for (let i = list.length - 1; i >= 0; i--) {
    const obj = parseFencedJson(list[i]?.body ?? list[i]);
    if (isHandoff(obj)) return obj.sha;
  }
  return null;
}

/**
 * 结论读取器:票在 Manual Test 期间的最后一条 comment,严格两值 通过/不通过。
 * 返回 {verdict, reason}:
 *   - pass      → 通过
 *   - fail      → 不通过,且前一条是合法 mt-result
 *   - no-result → 不通过但缺/坏 mt-result → 不动作 + Slack 催补,票留 Manual Test
 *   - none      → 尚未出结论(最后一条不是结论词,含恰好为 QA 交接 comment)
 */
export function readConclusion(rawComments) {
  const comments = ordered(rawComments);
  const body = (i) => String(comments[i]?.body ?? comments[i] ?? "").trim();
  const last = comments.length - 1;
  if (last < 0) return { verdict: "none", reason: "无 comment" };
  const text = body(last);
  if (text === "通过") return { verdict: "pass", reason: null };
  if (text !== "不通过") return { verdict: "none", reason: "最后一条不是结论词(通过/不通过)" };
  // 不通过:强制前一条为 mt-result JSON 且 items 非空、actual/repro 非空
  const prev = last > 0 ? parseFencedJson(body(last - 1)) : null;
  const bad = checkMtResult(prev);
  if (bad) return { verdict: "no-result", reason: bad };
  return { verdict: "fail", reason: null };
}

/** mt-result 校验:返回错误文案(null = 合法)。items[] 非空,每条 item/expected/actual/repro 非空。 */
export function checkMtResult(obj) {
  if (!obj || obj.v !== 1 || obj.kind !== KIND_RESULT) return "前一条不是 mt-result JSON(v1 kind=mt-result)";
  if (!Array.isArray(obj.items) || obj.items.length === 0) return "mt-result items[] 为空";
  for (const [i, it] of obj.items.entries()) {
    for (const f of ["item", "expected", "actual", "repro"]) {
      if (!String(it?.[f] ?? "").trim()) return `mt-result items[${i}] 缺 ${f}`;
    }
  }
  return null;
}

/**
 * 幂等键 = ticket + sha;sha 变 → MT job 作废重来(mt-stale-env)。
 * sameSha(当前环境 sha, 交接 sha) → true = 环境没换,继续;false = 作废重来。
 */
export function sameEnv(currentSha, handoffShaValue) {
  return Boolean(currentSha) && currentSha === handoffShaValue;
}

/**
 * Slack 逐条用例 4000 字符上限 → 截断降级:保头部,逐条砍尾,尾部一行「…另 N 项见票面」。
 */
export function truncateLines(lines, limit = 3800) {
  const out = [];
  let used = 0;
  for (const [i, l] of lines.entries()) {
    const cost = l.length + 1;
    if (used + cost > limit) {
      const rest = lines.length - i;
      if (rest > 0) out.push(`…另 ${rest} 项见票面`);
      return out;
    }
    out.push(l);
    used += cost;
  }
  return out;
}

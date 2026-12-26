// YPJ-481(spec 0292 §5 A3/G):运行状态持久化,原子写(临时文件 + rename)。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

const EMPTY = { items: {} };

export function loadState(runsDir) {
  try {
    return JSON.parse(readFileSync(path.join(runsDir, "state.json"), "utf8"));
  } catch {
    return structuredClone(EMPTY);
  }
}

export function saveState(runsDir, state) {
  mkdirSync(runsDir, { recursive: true });
  const keep = Object.entries(state.items).slice(-50); // 只留最近 50 条
  const payload = { ...state, items: Object.fromEntries(keep) };
  const tmp = path.join(runsDir, "state.json.tmp");
  writeFileSync(tmp, JSON.stringify(payload, null, 1));
  renameSync(tmp, path.join(runsDir, "state.json"));
}

export function markDone(state, { itemId, entryAt, runDir, action }) {
  const steps = state.items[itemId]?.steps; // YPJ-530(spec 0317):保留阶段缓存,回派/建 PR 后续跑才有意义
  state.items[itemId] = {
    qaEntryAt: entryAt,
    runDir,
    action,
    at: new Date().toISOString(),
    ...(steps ? { steps } : {}),
  };
}

/**
 * YPJ-547(spec 0318):同一票同类异常连续计数 —— 同 step 累加、换 step 归 1。
 * 顶层 `anomalies` 独立于 items(后者被 markDone 反复覆写)。
 */
export function bumpAnomaly(state, itemId, step) {
  const prev = state.anomalies?.[itemId];
  const count = prev?.step === step ? prev.count + 1 : 1;
  state.anomalies = { ...(state.anomalies ?? {}), [itemId]: { step, count, at: new Date().toISOString() } };
  return count;
}

/** YPJ-530(spec 0317):同 headSha 的阶段缓存 —— sha 变即整份作废(仅保留新 sha 的空记录)。 */
export function cachedSteps(state, itemId, sha) {
  const steps = state.items[itemId]?.steps;
  return steps && steps.headSha === sha ? steps : { headSha: sha };
}

/** 落一步结果(仅 green 调 true;红/未知调 null 覆盖——下次重跑)。sha 不一致时先整体重置。 */
export function markStep(state, itemId, sha, step, value) {
  const cur = state.items[itemId]?.steps;
  const steps = cur && cur.headSha === sha ? cur : { headSha: sha };
  steps[step] = value;
  state.items[itemId] = { ...(state.items[itemId] ?? {}), steps };
}
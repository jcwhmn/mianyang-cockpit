// YPJ-481(spec 0292 §5 F):判定真值表——纯函数,单测逐行断言。

export const ACTION = {
  createPr: "create-pr", // F1
  manualTest: "manual-test", // F2
  returnDev: "return-dev", // F3/F4
  alertEnv: "alert-env", // F5
};

/**
 * @param {object} input
 * @param {object} input.plan      parseChecklist 结果
 * @param {'ok'|'build'|'env'} input.faultClass  构建/环境故障(已按 step 归类)
 * @param {boolean} input.e2eOk
 * @param {boolean} input.apiHttpOk
 * @param {boolean} input.hasOpenPr
 * @param {boolean} input.hasDeveloper  B5:查不到原开发者
 */
export function decide({ plan, faultClass, e2eOk, apiHttpOk, hasOpenPr, hasDeveloper }) {
  if (faultClass === "env") return ACTION.alertEnv; // F5:不改状态不改指派
  if (faultClass === "build") return ACTION.returnDev; // F4:编译错 → 回派
  const failed = !e2eOk || !apiHttpOk;
  if (failed) return ACTION.returnDev; // F3
  if (!hasDeveloper) return ACTION.alertEnv; // F7/B5 前置:能跑通但无人可派回(仅 manual 分支会用到)
  if (plan.manualTests.length > 0) return ACTION.manualTest; // F2
  return ACTION.createPr; // F1(F6 由 PR 步自行判已有 open PR)
}

/** 环境故障重试判定(spec §5 C/E:指数退避 1/3/9 分钟,共 3 次)。 */
export function retryDelayMs(attemptNo) {
  return attemptNo >= 1 && attemptNo <= 3 ? [60_000, 180_000, 540_000][attemptNo - 1] : null;
}
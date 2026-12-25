// MIANYANG-24(spec flow-engine-S4-actions.md §2):动作步骤统一外壳 —— 幂等键/airborne/台账。
import { abortAction, appendLedger, beginAction, finishAction, isDone, recordFailure } from "../state.mjs";

export async function runStep(ctx, { key, intent, ticket, action, tier, run }) {
  const { state, log, dryRun, now, ledgerFile } = ctx;
  const stepTier = tier ?? ctx.tier ?? "auto";
  if (isDone(state, key)) {
    log?.(`[auto] ${key} skip already-done`);
    return { status: "done", cached: true };
  }
  if (dryRun) {
    log?.(`[dry] ${key} would ${intent}`);
    return { status: "dry" };
  }
  const began = beginAction(state, key, intent, now);
  if (!began.ok) {
    log?.(`[auto] ${key} skip ${began.reason}`);
    return { status: "skipped", reason: began.reason };
  }
  ctx.saveState?.(); // 先落 intent(airborne),再执行/崩溃可恢复
  const started = Date.now();
  log?.(`[auto] ${key} begin ${intent}`);
  try {
    const res = await run();
    const ms = Date.now() - started;
    if (res?.skipped) {
      abortAction(state, key);
      ctx.saveState?.();
      log?.(`[auto] ${key} skip ${res.skipped}`);
      return { status: "skipped", reason: res.skipped };
    }
    const result = res?.result ?? "ok";
    const revert = res?.revert ?? "";
    finishAction(state, key, { result, revert, ticket, action, tier: stepTier, ms }, now);
    appendLedger(ledgerFile, {
      at: new Date(now).toISOString(),
      ticket,
      action,
      tier: stepTier,
      key,
      ms,
      result,
      revert,
    });
    ctx.saveState?.();
    log?.(`[auto] ${key} done ${ms}ms revert: ${revert}`);
    return { status: "done", ...res };
  } catch (e) {
    const ms = Date.now() - started;
    const error = String(e.message ?? e).slice(0, 300);
    // MIANYANG-37:失败落 state.failed(清 airborne),不再只 append 台账
    recordFailure(state, key, { error, ticket, action, intent }, now);
    appendLedger(ledgerFile, {
      at: new Date(now).toISOString(),
      ticket,
      action,
      tier: stepTier,
      key,
      ms,
      result: "error",
      revert: "",
      error,
    });
    ctx.saveState?.();
    log?.(`[auto] ${key} error ${e.message ?? e}`);
    throw e;
  }
}

// MIANYANG-24:执行器 —— 按 policy 档位只执行 auto 动作,ask/never 只列计划。
import { validatePolicy, tierOf } from "../policy.mjs";
import { closeChain } from "./close-chain.mjs";
import { createPr } from "./create-pr.mjs";
import { worktreeClean } from "./worktree-clean.mjs";

const ACTION_MAP = {
  "close-chain": closeChain,
  "create-pr": createPr,
  "worktree-clean": worktreeClean,
};

export async function executeActions(findings, ctx) {
  const policy = validatePolicy(ctx.cfg?.policy);
  const executed = [];
  const planned = [];
  for (const f of findings) {
    if (!f.action) continue;
    const tier = tierOf(f.action, policy);
    if (tier !== "auto") {
      planned.push({ key: f.key, action: f.action, tier, ticket: f.ticket });
      if (tier === "ask") ctx.log?.(`[ask ] ${f.action}:${f.ticket ?? "global"} 卡片待 MIANYANG-25`);
      continue;
    }
    const fn = ACTION_MAP[f.action];
    if (!fn) {
      planned.push({ key: f.key, action: f.action, tier, ticket: f.ticket, note: "no-auto-impl" });
      continue;
    }
    try {
      const res = await fn({ ...ctx, finding: f, tier });
      executed.push({ key: f.key, action: f.action, ticket: f.ticket, status: res?.status ?? "done" });
    } catch (e) {
      executed.push({ key: f.key, action: f.action, ticket: f.ticket, status: "error", error: String(e.message ?? e) });
    }
  }
  return { executed, planned, note: "MIANYANG-24" };
}

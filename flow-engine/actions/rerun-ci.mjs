// MIANYANG-84(G10):rerun-ci —— PR 基建红(checksFailureClass=infra)自动重跑该 workflow run。
// 幂等键沿用 ciFlakeKey(pr,runId):同一 runId 只重跑一次,新 commit 换 runId 才会再跑。
import { runStep } from "./step.mjs";

export async function rerunCi(ctx) {
  const f = ctx.finding ?? {};
  const vcs = ctx.adapters?.vcs;
  const runId = ctx.snapshot?.tickets?.find((t) => t.number === f.ticket)?.pr?.checksRunId ?? null;
  return runStep(ctx, {
    key: f.key ?? `ci-flake:${f.ticket}:nosha`,
    intent: `gh run rerun ${runId ?? "?"}(PR ${f.detail ?? ""})`,
    ticket: f.ticket ?? null,
    action: "rerun-ci",
    tier: ctx.tier ?? "auto",
    run: async () => {
      if (!vcs?.rerunCi) throw new Error("rerun-ci: 缺 vcs.rerunCi 适配器");
      if (!runId) return { skipped: "no-run-id" };
      await vcs.rerunCi(runId);
      return {
        result: `rerun CI run ${runId}(PR ${f.ticket ?? "?"})`,
        // 重跑是幂等性有限的外部动作:再点一次会再排一轮 build,回退 = 取消该 run
        revert: `gh run cancel ${runId}`,
      };
    },
  });
}
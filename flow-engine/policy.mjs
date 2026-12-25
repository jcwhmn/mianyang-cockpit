// MIANYANG-23(spec flow-engine-S3-skeleton.md §4):policy 三档 auto/ask/never,缺省全 ask。

export const TIERS = ["auto", "ask", "never"];

export function validatePolicy(policy) {
  if (!policy || !Array.isArray(policy.never)) {
    throw new Error("缺少 policy.never 数组:拒绝启动(防止误开合并/关闭通道)");
  }
  return {
    auto: Array.isArray(policy.auto) ? policy.auto : [],
    ask: Array.isArray(policy.ask) ? policy.ask : [],
    never: policy.never,
  };
}

/** never 优先;auto 次之;其余(含显式 ask/未知/未配置)→ ask 安全缺省。 */
export function tierOf(actionId, policy) {
  if (!actionId) return null;
  const p = policy ?? {};
  if ((p.never ?? []).includes(actionId)) return "never";
  if ((p.auto ?? []).includes(actionId)) return "auto";
  return "ask";
}

export function decorate(findings, policy) {
  const p = validatePolicy(policy);
  return findings.map((f) => ({ ...f, tier: tierOf(f.action, p) }));
}

export function executable(tier, approved = false) {
  if (tier === "auto") return true;
  if (tier === "ask") return approved === true;
  return false;
}

// MIANYANG-25(spec flow-engine-S5-slack-cards.md §2.2):决策卡格式 + 回执解析(纯函数,零 IO)。

/** §7.4 缺 revert 命令 → ask 自动升 never。 */
export function resolveAskTier(tier, revert) {
  if (tier !== "ask") return tier;
  return typeof revert === "string" && revert.trim() ? "ask" : "never";
}

/** 卡片格式见 §7.4;首行保证含票号,手机推送可定位。 */
export function formatAskCard({
  id,
  tier = "ask",
  action = "",
  target = "",
  ticket = null,
  impact = "",
  revert = "",
  timeoutHours = 4,
} = {}) {
  const finalTier = resolveAskTier(tier, revert);
  let label = String(target ?? "").trim();
  if (ticket && !label.includes(String(ticket))) {
    label = label ? `${ticket}（${label}）` : `${ticket}`;
  }
  label = label || String(ticket ?? action ?? "?");
  const impactLine = `      影响:${impact || "—"}       回退:${finalTier === "never" ? revert || "无(升 never)" : revert}`;
  if (finalTier === "never") {
    return [
      `[#${id}] never  ${action}  ${label}`,
      impactLine,
      `      默认:不执行(never,只提示)`,
    ].join("\n");
  }
  // MIANYANG-38:spec 卡 = 一次可完成的 review,两条回执路都写明
  const receipt = action === "spec-card"
    ? `      回执:#${id} 同意(=spec 通过,起 impl)/ #${id} 跳过(仅记录);或 thread 回「spec 通过」        默认:不执行`
    : `      回执:#${id} 同意 / #${id} 跳过        默认:不执行`;
  return [
    `[#${id}] ask  ${action}  ${label}`,
    impactLine,
    receipt,
  ].join("\n");
}

const REPLY_RE = /^#(\d+)\s*(同意|跳过)$/;
const APPROVE_EMOJI = new Set(["white_check_mark", "heavy_check_mark", "ballot_box_with_check"]);
const SKIP_EMOJI = new Set(["x", "heavy_multiplication_x", "negative_squared_cross_mark"]);

/** 只认 reply 的 `#id 同意/跳过` 与 thread 内 ✅/❌ reaction;自由文本忽略。 */
export function parseReceipts(messages, { cardByTs = {} } = {}) {
  const events = [];
  for (const msg of messages ?? []) {
    const text = String(msg?.text ?? "").trim();
    const reply = REPLY_RE.exec(text);
    if (reply) {
      events.push({
        id: Number(reply[1]),
        verb: reply[2] === "同意" ? "approve" : "skip",
        source: "reply",
        ts: msg.ts ?? null,
        userId: msg.user ?? null,
      });
    }
    for (const reaction of msg?.reactions ?? []) {
      const name = String(reaction?.name ?? "");
      const verb = APPROVE_EMOJI.has(name) ? "approve" : SKIP_EMOJI.has(name) ? "skip" : null;
      if (!verb) continue;
      const fromTs = cardByTs[msg.ts] ?? null;
      const fromText = /#(\d+)\b/.exec(text)?.[1] ?? null;
      const id = fromTs ?? (fromText ? Number(fromText) : null);
      if (!id) continue;
      events.push({
        id,
        verb,
        source: "reaction",
        ts: msg.ts ?? null,
        userId: reaction?.users?.[0] ?? null,
      });
    }
  }
  return events;
}

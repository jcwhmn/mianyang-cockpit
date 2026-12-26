// MIANYANG-26(spec flow-engine-S6-signals.md):审批信号通道 —— 票面 comment + Slack thread → state.signals。
import { specKey } from "./state.mjs";

const SPEC_APPROVE_RE = /^spec\s*通过$/;
const SPEC_REJECT_RE = /^spec\s*打回[:：]\s*([\s\S]*)$/;
const MT_PASS_RE = /^通过$/;
const ASK_CARD_RE = /^\[#\d+\]\s*(ask|never)\b/;
// MIANYANG-58:入站指令须带票号前缀,如「MIANYANG-42: spec 通过」
const INBOUND_RE = /^((?:MIANYANG|YPJ)-\d+)\s*[:：]\s*([\s\S]+)$/;
const APPROVE_EMOJI = new Set(["white_check_mark", "heavy_check_mark", "ballot_box_with_check"]);
const SKIP_EMOJI = new Set(["x", "heavy_multiplication_x", "negative_squared_cross_mark"]);

function textSignal(text, base, allowMtPass) {
  const t = String(text ?? "").trim();
  if (!t) return null;
  if (SPEC_APPROVE_RE.test(t)) return { ...base, kind: "spec-approved", feedback: "" };
  const rejected = SPEC_REJECT_RE.exec(t);
  if (rejected) return { ...base, kind: "spec-rejected", feedback: rejected[1].trim() };
  if (allowMtPass && MT_PASS_RE.test(t)) return { ...base, kind: "mt-passed", feedback: "" };
  return null;
}

export function parseCommentSignals(comments) {
  const out = [];
  for (const c of comments ?? []) {
    const id = c?.commentId;
    if (!id) continue;
    const parsedAt = Date.parse(c?.createdAt ?? "");
    const at = Number.isFinite(parsedAt) ? parsedAt : null;
    const sig = textSignal(c?.body, { source: "comment", id, at }, true);
    if (sig) out.push(sig);
  }
  return out;
}

export function parseSlackSignals(messages) {
  const out = [];
  for (const msg of messages ?? []) {
    const text = String(msg?.text ?? "");
    if (ASK_CARD_RE.test(text.trim())) continue;
    const ts = msg?.ts ?? null;
    const tsNum = ts == null ? NaN : Number(ts);
    const at = Number.isFinite(tsNum) ? Math.round(tsNum * 1000) : null;
    if (ts != null) {
      const sig = textSignal(text, { source: "slack", id: `slack:${ts}`, at }, false);
      if (sig) out.push(sig);
    }
    if (ts == null) continue;
    const seen = new Set();
    for (const reaction of msg?.reactions ?? []) {
      const name = String(reaction?.name ?? "");
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const kind = APPROVE_EMOJI.has(name) ? "spec-approved" : SKIP_EMOJI.has(name) ? "spec-rejected" : null;
      if (!kind) continue;
      out.push({
        kind,
        source: "slack",
        id: `slack:${ts}:${name}`,
        feedback: "",
        at,
        userId: reaction?.users?.[0] ?? null,
      });
    }
  }
  return out;
}

/** MIANYANG-58:入站频道消息 → { signals:[{number,text,ts}], ignored:[留痕] }。白名单外/无票号/非 bot 本人一律拦。 */
export function parseInboundSignals(messages, { whitelist = [], selfId = null } = {}) {
  const signals = [];
  const ignored = [];
  for (const msg of messages ?? []) {
    const ts = msg?.ts;
    if (ts == null) continue;
    const user = msg?.user ?? null;
    const text = String(msg?.text ?? "").replace(/<@\w+>/g, "").trim();
    if (msg?.subtype === "bot_message" || (selfId && user === selfId)) continue;
    const m = INBOUND_RE.exec(text);
    if (!m) {
      ignored.push({ ts, user, reason: "no-ticket-prefix", text: text.slice(0, 80) });
      continue;
    }
    if (!whitelist.includes(user)) {
      ignored.push({ ts, user, reason: "not-whitelisted", text: text.slice(0, 80) });
      continue;
    }
    signals.push({ number: m[1], text: m[2].trim(), ts });
  }
  return { signals, ignored };
}
/** 进入 In Progress 之前最后一次 assigned/reassigned 的 newValue(显示名);找不到返回 null。 */
export function resolveOriginalDeveloper(activity, { wipName = "In Progress" } = {}) {
  const list = (activity ?? [])
    .map((e, i) => ({ ...e, _at: Date.parse(e?.createdAt ?? ""), _i: i }))
    .filter((e) => Number.isFinite(e._at))
    .sort((a, b) => a._at - b._at || a._i - b._i);
  let wipAt = null;
  for (const e of list) {
    const kind = String(e.kind ?? "");
    if (kind !== "status_changed" && kind !== "github_status_changed") continue;
    const nv = String(e.newValue ?? "");
    if (nv === wipName || nv.startsWith(wipName)) wipAt = e._at;
  }
  if (wipAt == null) return null;
  let developer = null;
  for (const e of list) {
    const kind = String(e.kind ?? "");
    if (kind !== "assigned" && kind !== "reassigned") continue;
    if (e._at > wipAt) continue;
    const nv = e.newValue == null ? "" : String(e.newValue).trim();
    developer = nv || null;
  }
  return developer;
}

const seenIdOf = (sig) => `${sig.source === "comment" ? "c" : "s"}:${sig.id}`;

export function markSpecApproved(state, ticket, round, sig, now) {
  state.actions ??= {};
  const key = specKey(ticket, round);
  if (state.actions[key]?.state === "done") return false;
  state.actions[key] = {
    at: new Date(now).toISOString(),
    state: "done",
    intent: `spec v${round} approved`,
    result: `spec-approved(${sig.source}:${sig.id})`,
    revert: "",
    ticket,
    action: "spec",
    tier: "signal",
    ms: 0,
  };
  return true;
}

/**
 * 消费快照内 In Progress / Manual Test 票的未处理信号。
 * 幂等:按 commentId / slack reaction id 记入 state.signals[ticket].seen*;dryRun 不改 state/不发写请求。
 */
export async function consumeSignals(ctx) {
  const { cfg, snapshot, state } = ctx;
  const dryRun = Boolean(ctx.dryRun);
  const log = ctx.log ?? (() => {});
  const stages = cfg?.stages ?? {};
  const wipName = stages.wip ?? "In Progress";
  const manualName = stages.manual ?? "Manual Test";
  const notifier = ctx.adapters?.notifier ?? ctx.notifier;
  const tracker = ctx.adapters?.tracker ?? ctx.tracker;
  const now = ctx.now ?? Date.now();
  const nowIso = new Date(now).toISOString();
  const consumed = [];
  const planned = [];

  for (const ticket of snapshot?.tickets ?? []) {
    const status = ticket.status;
    if (status !== wipName && status !== manualName) continue;
    const number = ticket.number;
    let slackMessages = [];
    if (status === wipName && notifier?.fetchThread) {
      try {
        slackMessages = (await notifier.fetchThread({ ticket: number, state })) ?? [];
      } catch (e) {
        log(`[warn] 读取 Slack thread ${number} 失败:${e.message ?? e}`);
      }
    }
    const events = [
      ...parseCommentSignals(ticket.comments),
      ...parseSlackSignals(slackMessages),
    ].filter((sig) => {
      if (sig.kind === "mt-passed") return status === manualName;
      return status === wipName;
    });
    events.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));

    const current = state.signals?.[number] ?? {};
    const localSeen = new Set([
      ...(current.seenComments ?? []).map((x) => `c:${x}`),
      ...(current.seenSlack ?? []).map((x) => `s:${x}`),
    ]);
    for (const sig of events) {
      const sid = seenIdOf(sig);
      if (localSeen.has(sid)) continue;
      if (dryRun) {
        planned.push({ ticket: number, kind: sig.kind, source: sig.source, id: sig.id, feedback: sig.feedback });
        log(`[signal] ${number} ${sig.kind} ${sig.source}:${sig.id}(dry planned)`);
        localSeen.add(sid);
        continue;
      }

      state.signals ??= {};
      state.signals[number] ??= {
        specRound: 1,
        lastCommentId: null,
        seenComments: [],
        seenSlack: [],
        lastSignal: null,
        feedback: null,
        next: null,
        mtPassed: null,
      };
      const s = state.signals[number];
      s.seenComments ??= [];
      s.seenSlack ??= [];
      s.specRound ??= 1;

      let applied = true;
      let note = "";
      if (sig.kind === "spec-approved") {
        const round = s.specRound;
        applied = markSpecApproved(state, number, round, sig, now);
        if (applied) {
          s.feedback = null;
          s.next = {
            action: "wake-dev",
            stage: "impl",
            ticket: number,
            round,
            signalId: sig.id,
            feedback: "",
            requestedAt: nowIso,
          };
          note = `v${round} done → next wake-dev(impl)`;
        } else {
          note = `v${round} already done, ignore duplicate`;
        }
      } else if (sig.kind === "spec-rejected") {
        const round = s.specRound;
        s.specRound = round + 1;
        s.feedback = sig.feedback;
        s.next = {
          action: "wake-dev",
          stage: "revise-spec",
          ticket: number,
          round: round + 1,
          signalId: sig.id,
          feedback: sig.feedback,
          requestedAt: nowIso,
        };
        note = `v${round} 打回 → v${round + 1} revise-spec`;
      } else if (sig.kind === "mt-passed") {
        let developer = null;
        try {
          const activity = (await tracker?.listActivity?.(ticket.itemId)) ?? [];
          developer = resolveOriginalDeveloper(activity, { wipName });
        } catch (e) {
          log(`[warn] 读取 activity ${number} 失败:${e.message ?? e}`);
        }
        if (developer) {
          try {
            await tracker.assign(ticket.itemId, developer);
          } catch (e) {
            log(`[warn] 回派原开发者 ${number}→${developer} 失败:${e.message ?? e}`);
            applied = false;
          }
          if (applied) {
            s.mtPassed = { commentId: sig.id, developer, at: nowIso };
            s.next = {
              action: "create-pr",
              stage: "mt-pass",
              ticket: number,
              developer,
              signalId: sig.id,
              requestedAt: nowIso,
            };
            note = `手测通过 → 回派 ${developer} → create-pr`;
          }
        } else {
          s.mtPassed = { commentId: sig.id, developer: null, at: nowIso };
          s.next = null;
          note = "手测通过但未找到原开发者,仅记录";
          log(`[warn] ${number} 手测通过:未找到原开发者,不回派`);
        }
      }
      if (!applied) {
        log(`[signal] ${number} ${sig.kind} ${note},下轮重试`);
        continue;
      }

      if (sig.source === "comment") {
        s.seenComments.push(sig.id);
        s.lastCommentId = sig.id;
      } else {
        s.seenSlack.push(sig.id);
      }
      s.lastSignal = { kind: sig.kind, source: sig.source, id: sig.id, at: sig.at ?? null };
      localSeen.add(sid);
      consumed.push({
        ticket: number,
        kind: sig.kind,
        source: sig.source,
        id: sig.id,
        feedback: sig.feedback,
        next: s.next,
      });
      log(`[signal] ${number} ${sig.kind} ${sig.source}:${sig.id} — ${note}`);
    }
  }

  // MIANYANG-58:Slack 入站(@bot 派活/应答)→ 白名单校验 → 桥接为票面 comment(与 comment 入口同一地位,judge/信号机不感知来源)
  if (!ctx.dryRun && notifier?.fetchChannel) {
    try {
      const whitelist = ctx.cfg?.notify?.inbound?.whitelist ?? [];
      const { messages } = await notifier.fetchChannel({ oldest: state.slackInbound?.lastTs ?? null });
      const { signals: inbound, ignored } = parseInboundSignals(messages, { whitelist });
      state.slackInbound ??= { lastTs: null, seen: [], ignored: [] };
      state.slackInbound.seen ??= [];
      if (ignored.length) {
        state.slackInbound.ignored = [...(state.slackInbound.ignored ?? []), ...ignored].slice(-100); // 留痕,最多 100 条
        for (const g of ignored) log(`[inbound] 忽略(${g.reason})user=${g.user}:${g.text}`);
      }
      for (const m of inbound) {
        if (state.slackInbound.seen.includes(m.ts)) continue;
        const num = m.number.replace(/^\w+-/, "");
        const ticket = (snapshot?.tickets ?? []).find((t) => String(t.number).replace(/^\w+-/, "") === num);
        if (!ticket) {
          state.slackInbound.ignored = [...(state.slackInbound.ignored ?? []), { ts: m.ts, reason: "ticket-not-on-board", text: `${m.number} ${m.text.slice(0, 60)}` }].slice(-100);
          log(`[inbound] 忽略(ticket-not-on-board):${m.number}`);
          continue;
        }
        await tracker.comment(ticket.itemId, m.text);
        state.slackInbound.seen.push(m.ts);
        log(`[inbound] ${m.number} ← slack:${m.ts} 桥接为 comment`);
      }
      state.slackInbound.seen = state.slackInbound.seen.slice(-200);
      const maxTs = (messages ?? []).map((x) => x?.ts).filter(Boolean).sort().pop();
      if (maxTs) state.slackInbound.lastTs = maxTs;
    } catch (e) {
      log(`[warn] 入站频道桥接失败:${e.message ?? e}`);
    }
  }

  return { consumed, planned };
}

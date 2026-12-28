// MIANYANG-25(spec flow-engine-S5-slack-cards.md §2.3):Slack bot API 出口 + 一票一 thread + 四类分投 + webhook 兜底。
import { readFileSync } from "node:fs";
import os from "node:os";
import { setThread } from "../state.mjs";

const expandHome = (p) => (p ? String(p).replace(/^~(?=$|[\\/])/, os.homedir()) : p);

const CATEGORY_CHANNEL = {
  action: "channelActions",
  flow: "channelActions",
  alert: "channelOps",
  urgent: "channelOps", // MIANYANG-93:未配 webhookCategories 时退回告警频道,不丢消息
  stats: "channelStats",
};

export function createNotifier(cfg, deps = {}) {
  const notifyCfg = cfg?.notify ?? {};
  const fetchImpl = deps.fetch ?? fetch;
  const readText = deps.readFile ?? ((file) => readFileSync(file, "utf8"));
  const log = deps.log ?? ((m) => console.error(m));
  let tokens = deps.tokens ?? null;
  let tokensLoaded = Boolean(deps.tokens);
  let webhookUrl = null;
  let webhookLoaded = false;

  function loadTokens() {
    if (tokensLoaded) return tokens;
    tokensLoaded = true;
    // MIANYANG-48:测试进程护栏 —— 测试环境不读真实凭据
    if (process.env.FLOW_ENGINE_TEST) return (tokens = null);
    const file = notifyCfg.tokenFile ? expandHome(notifyCfg.tokenFile) : null;
    if (!file) return (tokens = null);
    try {
      const parsed = JSON.parse(readText(file));
      tokens = parsed?.botToken ? { botToken: parsed.botToken, appToken: parsed.appToken } : null;
    } catch {
      tokens = null;
    }
    return tokens;
  }

  function loadWebhook() {
    if (webhookLoaded) return webhookUrl;
    webhookLoaded = true;
    // MIANYANG-48:测试进程护栏
    if (process.env.FLOW_ENGINE_TEST) return (webhookUrl = null);
    const file = notifyCfg.webhookFile ? expandHome(notifyCfg.webhookFile) : null;
    if (!file) return (webhookUrl = null);
    try {
      webhookUrl = readText(file).trim().split(/\r?\n/)[0] || null;
    } catch {
      webhookUrl = null;
    }
    return webhookUrl;
  }

  function channelInbound() {
    // MIANYANG-58:入站频道;未配 notify.inbound.channel 时返回 null(上层回退 actions 频道)
    return notifyCfg.inbound?.channel ?? null;
  }

  function channelFor(category) {
    const key = CATEGORY_CHANNEL[category];
    if (!key) throw new Error(`notify-slack: 未知 category「${category}」`);
    const channel = notifyCfg[key];
    if (!channel) throw new Error(`notify-slack: 缺 notify.${key} (category=${category})`);
    return channel;
  }

  async function apiPost(method, payload, asForm = false) {
    const t = loadTokens();
    if (!t?.botToken) throw new Error("notify-slack: 无 bot token");
    const init = {
      method: "POST",
      headers: { Authorization: `Bearer ${t.botToken}` },
    };
    if (asForm) {
      init.headers["content-type"] = "application/x-www-form-urlencoded; charset=utf-8";
      init.body = new URLSearchParams(payload).toString();
    } else {
      init.headers["content-type"] = "application/json; charset=utf-8";
      init.body = JSON.stringify(payload);
    }
    // MIANYANG-47:黑洞地址不能挂死整轮,与 vcs/tracker 同口径 30s
    const res = await fetchImpl(`https://slack.com/api/${method}`, { ...init, signal: AbortSignal.timeout(30_000) });
    if (res && res.ok === false) throw new Error(`Slack ${method} HTTP ${res.status ?? "?"}`);
    const data = await res.json();
    if (!data?.ok) throw new Error(`Slack ${method} 失败:${data?.error ?? "unknown"}`);
    return data;
  }

  async function postWithFallback(channel, text, threadTs) {
    if (loadTokens()?.botToken) {
      const data = await apiPost("chat.postMessage", {
        channel,
        text,
        ...(threadTs ? { thread_ts: threadTs } : {}),
      });
      return { ts: data.ts ?? null, channel: data.channel ?? channel, via: "slack" };
    }
    const url = loadWebhook();
    if (!url) throw new Error("notify-slack: 无 bot token 且无 notify.webhookFile");
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(30_000), // MIANYANG-47
    });
    if (res && res.ok === false) throw new Error(`Slack webhook HTTP ${res.status ?? "?"}`);
    return { ts: null, channel: null, via: "webhook" };
  }

  const webhookCategories = new Set(notifyCfg.webhookCategories ?? []);

  async function postWebhook(text) {
    const url = loadWebhook();
    if (!url) throw new Error("notify-slack: 未配 notify.webhookFile(webhookCategories 需要它)");
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(30_000),
    });
    if (res && res.ok === false) throw new Error(`Slack webhook HTTP ${res.status ?? "?"}`);
    return { ts: null, channel: null, via: "webhook" };
  }

  async function send({ ticket = null, category = "flow", text = "", state = null, dryRun = false } = {}) {
    if (dryRun) return { ok: true, ts: null, channel: null, via: "dry", category };
    if (!text) throw new Error("notify-slack: 缺 text");
    // MIANYANG-93:按类目选出口 —— 配在 webhookCategories 里的走私信(必须处理的告警),其余走 bot 频道
    if (webhookCategories.has(category)) {
      const r = await postWebhook(text);
      return { ok: true, ...r, category };
    }
    const channel = channelFor(category);
    if (category === "alert" || category === "stats" || !ticket) {
      const r = await postWithFallback(channel, text, null);
      return { ok: true, ...r, category };
    }
    const existingTs = state?.threads?.[ticket] ?? null;
    if (!existingTs) {
      const r = await postWithFallback(channel, text, null);
      if (r.via === "slack" && r.ts && state) setThread(state, ticket, r.ts);
      return { ok: true, ...r, category, threadRoot: true };
    }
    const r = await postWithFallback(channel, text, existingTs);
    if (category === "action" && r.via === "slack") {
      // §9.1 需人动作:票 thread + 顶层一条(首行含票号)
      await postWithFallback(channel, text, null);
    }
    return { ok: true, ...r, category, threadTs: existingTs };
  }

  return {
    kind: "slack-bot",
    async send(opts) {
      return send(opts);
    },
    async notify(message = {}) {
      const category = message.category ?? (message.ticket ? "flow" : "alert");
      return send({ ...message, category });
    },
    async fetchThread({ ticket, state } = {}) {
      if (!loadTokens()?.botToken) return [];
      const ts = state?.threads?.[ticket];
      if (!ts) return [];
      try {
        const channel = channelFor("flow");
        const data = await apiPost("conversations.replies", { channel, ts }, true);
        return data.messages ?? [];
      } catch (e) {
        log(`[slack] 读取 thread ${ticket} 失败:${e.message ?? e}`);
        return [];
      }
    },
    // MIANYANG-58:入站频道轮询(单页 50 条,oldest 排重;翻页不够再升级)
    async fetchChannel({ oldest = null } = {}) {
      if (!loadTokens()?.botToken) return { messages: [] };
      try {
        const channel = channelInbound() ?? channelFor("actions");
        const data = await apiPost("conversations.history", { channel, limit: 50, ...(oldest ? { oldest } : {}) }, true);
        return { messages: data.messages ?? [], channel };
      } catch (e) {
        log(`[slack] 读取入站频道失败:${e.message ?? e}`);
        return { messages: [] };
      }
    },
  };
}

export function createStubNotifier() {
  const sent = [];
  const stubApi = {
    kind: "slack-stub",
    sent,
    async fetchChannel() {
      return { messages: [] };
    },
    async notify(message) {
      sent.push(message);
      return { stub: true, ok: true, ts: `stub-${sent.length}`, via: "stub" };
    },
    async send(message) {
      return stubApi.notify(message);
    },
    async fetchThread() {
      return [];
    },
  };
  return stubApi;
}

// MIANYANG-93:必须处理的告警(走私信 urgent)与例行告警(留频道 alert)分开 —— 判据按 substate,不按 P 级
export const DEFAULT_URGENT_SUBSTATES = [
  "action-stuck",
  "action-failed",
  "qa-stalled",
  "session-lost",
  "session-exhausted",
  "zero-tickets",
];

export function alertCategory(cfg, substate) {
  const list = cfg?.notify?.urgentSubstates ?? DEFAULT_URGENT_SUBSTATES;
  return list.includes(String(substate ?? "")) ? "urgent" : "alert";
}

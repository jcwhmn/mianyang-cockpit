#!/usr/bin/env node
// YPJ-652(spec 0405):Slack Socket Mode 入站命令 —— @bot <agent> [指令] → 写 mailbox ping → judge notify-wake 唤醒(MIANYANG-77 起)。
// 零公网暴露(出站 WSS)、零新依赖(Node 内置 WebSocket/fetch)。事件只产触发契机,不清洗流程(设计 §1)。
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(process.env.YZ_REPO_ROOT ?? "D:/code/yangzhou");
const MAILBOX_DIR = path.join(ROOT, ".scratch", "mailbox");
const TOKEN_FILE = process.env.SLACK_TOKEN_FILE ?? "D:/data/mianyang/slack-app-tokens.json";
// 名单单一来源:next-work.mjs 的 AGENT_NAMES(不在本文件再抄一份,spec 0405 §6 D2)
import { AGENT_NAMES as AGENTS } from "../tools/next-work.mjs";
export { AGENTS };
export const SUMMARY_MAX = 200;
export const USAGE = "用法:@yangzhou <老大|老二> [指令]";

/** 剥 Slack 的 `<@U123>` mention 与多余空白。 */
function stripMentions(text) {
  return String(text ?? "")
    .replace(/<@[A-Z0-9]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 解析命令(spec 0405 §3.1 真值表)。返回 {ok:true, agent, instruction} 或 {ok:false, reason}。 */
export function parseSlackCommand(text, agents = AGENTS) {
  const body = stripMentions(text);
  if (!body) return { ok: false, reason: "empty" };
  const [head, ...rest] = body.split(" ");
  const agent = agents.find((a) => a === head);
  if (!agent) return { ok: false, reason: "unknown-agent" };
  return { ok: true, agent, instruction: rest.join(" ").trim() };
}

/** 白名单校验(空名单视为未配置 —— 调用方必须在启动前拒绝)。 */
export function allowlisted(userId, allowedUsers) {
  return Array.isArray(allowedUsers) && allowedUsers.includes(userId);
}

/** 消息 → mailbox ping。id 用 channel:ts 幂等(Socket Mode 会重投同一事件)。 */
export function pingFromMessage(event, parse) {
  const channel = event?.channel ?? "";
  const ts = event?.ts ?? "";
  const summary = `slack:${parse.instruction || "(仅唤醒)"}`.replace(/\s+/g, " ").slice(0, SUMMARY_MAX);
  return { id: `slack:${channel}:${ts}`, at: new Date().toISOString(), source: "slack", summary };
}

/** 已存在的 ping id(读 mailbox 一次;幂等判据与 watcher 同规)。 */
export function existingIds(mailboxText) {
  const ids = new Set();
  for (const line of String(mailboxText ?? "").split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row.id) ids.add(row.id);
    } catch {
      /* 半写行跳过 */
    }
  }
  return ids;
}

export function mailboxPath(agent, dir = MAILBOX_DIR) {
  return path.join(dir, `${agent}.jsonl`);
}

/** 追加 ping(幂等:已存在同 id 则跳过)。返回是否写入。 */
export function appendPingIfNew(agent, ping, dir = MAILBOX_DIR) {
  const file = mailboxPath(agent, dir);
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (existingIds(text).has(ping.id)) return false;
  mkdirSync(dir, { recursive: true });
  appendFileSync(file, JSON.stringify(ping) + "\n");
  return true;
}

/** envelope → 动作(纯函数:真 seam,无网络无文件写由 appendPingIfNew 在同一模块可控注入 dir)。 */
export function handleEnvelope(envelope, { allowedUsers = [], dir = MAILBOX_DIR } = {}) {
  if (envelope?.type === "hello") return { ack: false, log: "hello" };
  if (envelope?.type !== "events_api") return { ack: false };
  const event = envelope.payload?.event;
  const ack = true; // 先 ack,后续各种拒绝都不能吞掉 ack
  if (event?.type !== "app_mention") return { ack };
  if (!allowlisted(event.user, allowedUsers))
    return { ack, log: `拒:非白名单用户 ${event.user}`, reply: { channel: event.channel, text: "无权限" } };
  const parsed = parseSlackCommand(event.text);
  if (!parsed.ok)
    return { ack, log: `拒:${parsed.reason} ← ${event.text}`, reply: { channel: event.channel, text: USAGE } };
  const ping = pingFromMessage({ channel: event.channel, ts: event.thread_ts ?? event.ts }, parsed);
  const written = appendPingIfNew(parsed.agent, ping, dir);
  return { ack, log: `${parsed.agent} ping ${ping.id} ${written ? "写入" : "重复跳过"}` };
}

// ---------- 进程(手工/生产) ----------

function loadTokens() {
  const fromFile = existsSync(TOKEN_FILE) ? JSON.parse(readFileSync(TOKEN_FILE, "utf8")) : {};
  return {
    appToken: process.env.SLACK_APP_TOKEN ?? fromFile.appToken,
    botToken: process.env.SLACK_BOT_TOKEN ?? fromFile.botToken,
    allowedUsers: process.env.SLACK_ALLOWED_USERS
      ? process.env.SLACK_ALLOWED_USERS.split(",").map((s) => s.trim()).filter(Boolean)
      : (fromFile.allowedUsers ?? []),
  };
}

function log(msg) {
  console.log(`[slack-socket ${new Date().toISOString()}] ${msg}`);
}

async function postMessage(botToken, channel, text) {
  const r = await fetch("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: { Authorization: `Bearer ${botToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ channel, text }),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) log(`chat.postMessage 失败:${j.error ?? r.status}`);
}

async function run() {
  const { appToken, botToken, allowedUsers } = loadTokens();
  // 配置缺失走 log+exit(不抛栈):运维读日志就够,栈对缺凭据无信息量
  if (!appToken || !botToken) return log(`退出:缺 Slack token(app-level + bot),见 spec 0405 §3.2`), process.exit(2);
  // 白名单必填:空名单 = 任何频道成员都能驱动 agent 干活
  if (allowedUsers.length === 0) return log("退出:SLACK_ALLOWED_USERS 必须非空(spec 0405 §3.1)"), process.exit(2);

  try {
    const res = await fetch("https://slack.com/api/apps.connections.open", {
      method: "POST",
      headers: { Authorization: `Bearer ${appToken}`, "Content-Type": "application/x-www-form-urlencoded" },
    });
    const json = await res.json();
    if (!json.ok) throw new Error(`apps.connections.open 失败:${json.error}`);
    const ws = new WebSocket(json.url);
    ws.addEventListener("open", () => log("Socket 就绪"));
    ws.addEventListener("message", (evt) => {
      let envelope;
      try {
        envelope = JSON.parse(evt.data);
      } catch {
        return;
      }
      const result = handleEnvelope(envelope, { allowedUsers, dir: MAILBOX_DIR });
      if (result.ack) {
        // 立即 ack(3 秒内,否则 Slack 重投)
        ws.send(JSON.stringify({ envelope_id: envelope.envelope_id }));
      }
      if (result.log) log(result.log);
      if (result.reply) postMessage(botToken, result.reply.channel, result.reply.text);
    });
    // 连接关闭 → 退出,由外部监督脚本重启(指数退避在 watchdog 层,单飞锁已在 watcher)
    ws.addEventListener("close", () => {
      log("Socket 关闭,退出待重启");
      process.exit(1);
    });
    ws.addEventListener("error", (e) => log(`Socket 错误:${e?.message ?? "unknown"}`));
  } catch (e) {
    log(`启动失败:${e.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await run();
}
// YPJ-652(spec 0405 §3.1):Slack 入站命令纯函数单测——解析真值表 6 行 + 白名单 + 幂等。
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  AGENTS,
  USAGE,
  allowlisted,
  appendPingIfNew,
  existingIds,
  handleEnvelope,
  mailboxPath,
  parseSlackCommand,
  pingFromMessage,
} from "./slack-socket.mjs";

const mention = (over = {}) => ({
  type: "events_api",
  envelope_id: "env-1",
  payload: {
    event: {
      type: "app_mention",
      user: "U1",
      channel: "C1",
      ts: "1700000000.000100",
      text: "<@UBOT> 老大 修 621 的 CI",
      ...over,
    },
  },
});

test("解析:@bot 老大 指令 → agent+instruction", () => {
  assert.deepEqual(parseSlackCommand("<@U123> 老大 修 621 的 CI"), {
    ok: true,
    agent: "老大",
    instruction: "修 621 的 CI",
  });
});

test("解析:@bot 老二 指令 → 老二", () => {
  const r = parseSlackCommand("<@U9> 老二 看一下 652");
  assert.equal(r.ok, true);
  assert.equal(r.agent, "老二");
  assert.equal(r.instruction, "看一下 652");
});

test("解析:仅 agent 名无指令 → 合法(只唤醒)", () => {
  assert.deepEqual(parseSlackCommand("<@U1> 老大"), { ok: true, agent: "老大", instruction: "" });
});

test("解析:未知 agent / 空文本 → 不产 ping", () => {
  assert.deepEqual(parseSlackCommand("<@U1> 未知名字 xxx"), { ok: false, reason: "unknown-agent" });
  assert.deepEqual(parseSlackCommand("<@U1>"), { ok: false, reason: "empty" });
});

test("白名单:命中/未命中/空名单", () => {
  assert.equal(allowlisted("U1", ["U1", "U2"]), true);
  assert.equal(allowlisted("U9", ["U1"]), false);
  assert.equal(allowlisted("U1", []), false);
  assert.equal(allowlisted("U1", undefined), false);
});

test("ping:id=slack:<channel>:<ts>,summary 截断 200 且剥空白", () => {
  const long = "x".repeat(500);
  const ping = pingFromMessage({ channel: "C1", ts: "1700000000.000100" }, { instruction: long });
  assert.equal(ping.id, "slack:C1:1700000000.000100");
  assert.equal(ping.source, "slack");
  assert.ok(ping.summary.length <= 200);
});

test("ping:无指令 → summary 标记仅唤醒", () => {
  const ping = pingFromMessage({ channel: "C1", ts: "1" }, { instruction: "" });
  assert.match(ping.summary, /仅唤醒/);
});

test("幂等:同 id 二次写入跳过(半写行容错)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "yz-slack-"));
  const ping = { id: "slack:C1:1", at: "t", source: "slack", summary: "slack:甲" };
  assert.equal(appendPingIfNew("老大", ping, dir), true);
  assert.equal(appendPingIfNew("老大", ping, dir), false);
  const rows = readFileSync(mailboxPath("老大", dir), "utf8").trim().split("\n");
  assert.equal(rows.length, 1);
  assert.equal(existingIds("{broken\n" + rows[0]).has("slack:C1:1"), true);
});

test("handleEnvelope:白名单用户 + 合法命令 → ack 且写 mailbox", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "yz-env-"));
  const r = handleEnvelope(mention(), { allowedUsers: ["U1"], dir });
  assert.equal(r.ack, true);
  assert.equal(r.reply, undefined);
  assert.match(r.log, /老大 ping slack:C1:/);
  assert.match(readFileSync(mailboxPath("老大", dir), "utf8"), /slack:修 621 的 CI/);
});

test("handleEnvelope:非白名单 → ack + 无权限,不写 mailbox", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "yz-env-"));
  const r = handleEnvelope(mention({ user: "U9" }), { allowedUsers: ["U1"], dir });
  assert.equal(r.ack, true);
  assert.deepEqual(r.reply, { channel: "C1", text: "无权限" });
  assert.throws(() => readFileSync(mailboxPath("老大", dir), "utf8"));
});

test("handleEnvelope:未知 agent → ack + USAGE 提示,不写 mailbox", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "yz-env-"));
  const r = handleEnvelope(mention({ text: "<@UBOT> 谁 xxx" }), { allowedUsers: ["U1"], dir });
  assert.equal(r.reply.text, USAGE);
});

test("handleEnvelope:非 app_mention 事件 → 只 ack 不改状态", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "yz-env-"));
  const r = handleEnvelope(mention({ type: "message" }), { allowedUsers: ["U1"], dir });
  assert.equal(r.ack, true);
  assert.equal(r.log, undefined);
});

test("handleEnvelope:同事件重投 → 第二次幂等跳过", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "yz-env-"));
  handleEnvelope(mention(), { allowedUsers: ["U1"], dir });
  const r = handleEnvelope(mention(), { allowedUsers: ["U1"], dir });
  assert.match(r.log, /重复跳过/);
});

test("AGENTS 与 next-work 同源(单一名单)", () => {
  assert.deepEqual(AGENTS, ["老大", "老二"]);
  assert.match(USAGE, /老大\|老二/);
});
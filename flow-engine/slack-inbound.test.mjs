// MIANYANG-58:Slack 入站呼叫 —— parseInboundSignals 白名单/语法 + consumeSignals 桥接为票面 comment。
import assert from "node:assert/strict";
import test from "node:test";
import { parseInboundSignals, consumeSignals } from "./signals.mjs";

test("58-parse:白名单内带票号 → 信号;白名单外/无票号/bot → ignored 留痕;@提及被剥掉", () => {
  const msgs = [
    { ts: "100.1", user: "U1", text: "<@U999> MIANYANG-42: spec 通过" },
    { ts: "100.2", user: "U2", text: "MIANYANG-42: spec 打回:边界没写" },
    { ts: "100.3", user: "U3", text: "MIANYANG-99: spec 通过" }, // 白名单外
    { ts: "100.4", user: "U1", text: "随便聊聊" }, // 无票号
    { ts: "100.5", user: "U1", subtype: "bot_message", text: "MIANYANG-42: spec 通过" }, // bot 自身
    { ts: "100.6", user: "U1", text: "MIANYANG-42: 随便一句" }, // 语法不识别 → 也桥接(comment 入口收自由文本)
  ];
  const { signals, ignored } = parseInboundSignals(msgs, { whitelist: ["U1"], selfId: "U999" });
  assert.deepEqual(signals.map((s) => [s.number, s.text, s.ts]), [
    ["MIANYANG-42", "spec 通过", "100.1"],
    ["MIANYANG-42", "随便一句", "100.6"],
  ]);
  assert.deepEqual(ignored.map((g) => [g.ts, g.reason]), [
    ["100.2", "not-whitelisted"],
    ["100.3", "not-whitelisted"],
    ["100.4", "no-ticket-prefix"],
  ]);
});

test("58-bridge:consumeSignals 把入站消息写成票面 comment(下轮走 comment 通道),seen/lastTs 落 state;重复 ts 不重写", async () => {
  const comments = [];
  let fetched = 0;
  const notifier = {
    fetchChannel: async () => {
      fetched++;
      return { messages: [{ ts: "200.1", user: "U1", text: "MIANYANG-661: spec 通过" }] };
    },
    fetchThread: async () => [],
  };
  const tracker = { comment: async (itemId, body) => comments.push([itemId, body]) };
  const state = {};
  const ctx = {
    now: Date.now(),
    dryRun: false,
    log: () => {},
    cfg: { stages: {}, notify: { inbound: { whitelist: ["U1"] } } },
    adapters: { notifier, tracker },
    snapshot: { tickets: [{ number: "YPJ-661", itemId: "item-661", status: "In Progress", comments: [] }] },
    state,
  };
  const r1 = await consumeSignals(ctx);
  assert.deepEqual(comments, [["item-661", "spec 通过"]]);
  assert.equal(state.slackInbound.lastTs, "200.1");
  assert.deepEqual(state.slackInbound.seen, ["200.1"]);
  const r2 = await consumeSignals(ctx); // 同 ts 不重写;fetchChannel 若仍返回同条,seen 拦住
  assert.equal(comments.length, 1);
  assert.equal(r1.consumed.length + r2.consumed.length, 0, "本轮只桥接,信号由下轮 comment 通道消费");

  // 白名单外:只留痕不写票
  const state2 = {};
  const comments2 = [];
  await consumeSignals({
    ...ctx,
    state: state2,
    cfg: { stages: {}, notify: { inbound: { whitelist: ["U9"] } } },
    adapters: { notifier, tracker: { comment: async (i, b) => comments2.push(b) } },
  });
  assert.deepEqual(comments2, []);
  assert.ok(state2.slackInbound.ignored.some((g) => g.reason === "not-whitelisted"));
});

// MIANYANG-25:决策卡/回执解析/thread 路由/webhook 兜底/超时提醒/同意执行幂等。
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { formatAskCard, parseReceipts, resolveAskTier } from "./ask-cards.mjs";
import { createNotifier } from "./adapters/notify-slack.mjs";
import { executeActions, pollAskReceipts, executeApprovedAsks, revertForFinding } from "./actions/index.mjs";
import { runOnce } from "./main.mjs";
import { emptyState } from "./state.mjs";

const NOW = Date.parse("2026-12-25T10:00:00Z");
const ledgerLines = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean) : []);

test("S5-1:卡片格式含票号/回执/回退;缺 revert 自动升 never", () => {
  const ask = formatAskCard({
    id: 12,
    action: "fallback-done",
    target: "webhook 未推 Done",
    ticket: "YPJ-214",
    impact: "票不再显示 In Review",
    revert: "move In Review",
  });
  const lines = ask.split("\n");
  assert.match(lines[0], /^\[#12\] ask\s+fallback-done\s+YPJ-214/);
  assert.match(lines[1], /影响:票不再显示 In Review.*回退:move In Review/);
  assert.match(lines[2], /回执:#12 同意 \/ #12 跳过/);
  assert.equal(resolveAskTier("ask", ""), "never");
  assert.equal(resolveAskTier("ask", "   "), "never");
  assert.equal(resolveAskTier("ask", "move In Review"), "ask");
  assert.equal(resolveAskTier("never", "x"), "never");
  const never = formatAskCard({ id: 3, tier: "ask", action: "cross-line-status", ticket: "YPJ-9", target: "双真相源错位", revert: "" });
  assert.match(never.split("\n")[0], /^\[#3\] never\s+cross-line-status\s+YPJ-9/);
  assert.ok(!never.includes("同意"), "never 卡不给回执动词");
  assert.ok(never.includes("不执行"));
});

test("S5-2:回执解析只认 #id+动词 与 thread reaction,自由文本忽略", () => {
  const messages = [
    { ts: "1.1", text: "[#1] ask  fallback-done  YPJ-214（webhook 未推）" },
    { ts: "1.2", text: "#1 同意", user: "U1" },
    { ts: "1.3", text: "  #2 跳过 ", user: "U2" },
    { ts: "1.4", text: "好的我同意", user: "U3" },
    { ts: "1.5", text: "#1 同意 但是改一下", user: "U4" },
    { ts: "2.1", text: "[#2] ask  rerun-ci  YPJ-9", reactions: [{ name: "white_check_mark", users: ["U5"] }] },
    { ts: "2.2", text: "看看 #3", reactions: [{ name: "x", users: ["U6"] }, { name: "+1", users: ["U7"] }] },
  ];
  const ev = parseReceipts(messages, { cardByTs: { "1.1": 1, "2.1": 2 } });
  assert.deepEqual(
    ev.map((e) => [e.id, e.verb, e.source]),
    [
      [1, "approve", "reply"],
      [2, "skip", "reply"],
      [2, "approve", "reaction"],
      [3, "skip", "reaction"],
    ],
  );
  const byCard = parseReceipts(
    [{ ts: "9.1", text: "[#7] ask  fallback-done  YPJ-1", reactions: [{ name: "white_check_mark", users: ["U"] }] }],
    { cardByTs: { "9.1": 7 } },
  );
  assert.equal(byCard.length, 1);
  assert.equal(byCard[0].id, 7);
  assert.equal(byCard[0].verb, "approve");
});

function makeNotifyHarness() {
  const calls = [];
  let seq = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/chat.postMessage")) {
      return { ok: true, json: async () => ({ ok: true, ts: `100.${++seq}`, channel: JSON.parse(init.body).channel }) };
    }
    if (url.endsWith("/conversations.replies")) {
      return { ok: true, json: async () => ({ ok: true, messages: [{ ts: "100.1", text: "#1 同意" }] }) };
    }
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const cfg = {
    notify: {
      tokenFile: "D:/fake/slack-app-tokens.json",
      channelActions: "C_ACT",
      channelOps: "C_OPS",
      channelStats: "C_STATS",
      webhookFile: "D:/fake/slack-webhook.txt",
    },
  };
  const notifier = createNotifier(cfg, { fetch: fetchImpl, tokens: { botToken: "xoxb-secret" } });
  return { calls, notifier, cfg };
}

test("S5-3:notify-slack 一票一 thread + 四类分投 + 读取 replies", async () => {
  const { calls, notifier } = makeNotifyHarness();
  const state = emptyState();
  const r1 = await notifier.send({ ticket: "YPJ-1", category: "flow", text: "YPJ-1 状态迁移", state });
  assert.equal(r1.via, "slack");
  assert.equal(state.threads["YPJ-1"], "100.1");
  const posted1 = JSON.parse(calls[0].init.body);
  assert.equal(posted1.channel, "C_ACT");
  assert.equal(posted1.thread_ts, undefined, "首条创建 thread 根");
  assert.match(calls[0].init.headers.Authorization, /^Bearer xoxb-secret$/);
  assert.ok(!JSON.stringify(state).includes("xoxb-secret"), "token 不落状态");

  const r2 = await notifier.send({ ticket: "YPJ-1", category: "flow", text: "YPJ-1 第二条", state });
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(calls[1].init.body).thread_ts, "100.1");
  assert.equal(r2.threadTs, "100.1");

  await notifier.send({ ticket: "YPJ-1", category: "action", text: "[#1] ask  fallback-done  YPJ-1", state });
  assert.equal(calls.length, 4, "thread 内一条 + 顶层提醒一条");
  assert.equal(JSON.parse(calls[2].init.body).thread_ts, "100.1");
  assert.equal(JSON.parse(calls[3].init.body).thread_ts, undefined);
  assert.match(JSON.parse(calls[3].init.body).text, /YPJ-1/);

  await notifier.send({ ticket: null, category: "alert", text: "QA 停摆", state });
  assert.equal(JSON.parse(calls[4].init.body).channel, "C_OPS");
  await notifier.send({ ticket: null, category: "stats", text: "日报", state });
  assert.equal(JSON.parse(calls[5].init.body).channel, "C_STATS");

  const msgs = await notifier.fetchThread({ ticket: "YPJ-1", state });
  assert.equal(msgs.length, 1);
  const replyCall = calls[6];
  assert.equal(replyCall.init.method, "POST");
  assert.match(replyCall.init.body, /channel=C_ACT/);
  assert.match(replyCall.init.body, /ts=100\.1/);
});

test("S5-4:缺 bot token 降级 webhook 单向发字,fetchThread 返回空", async () => {
  const calls = [];
  const notifier = createNotifier(
    { notify: { channelActions: "C_ACT", webhookFile: "D:/fake/webhook.txt" } },
    {
      readFile: () => "https://hooks.slack.com/services/T/B/X\n",
      fetch: async (url, init) => {
        calls.push({ url, init });
        return { ok: true };
      },
      tokens: null,
    },
  );
  const state = emptyState();
  const r = await notifier.send({ ticket: "YPJ-2", category: "action", text: "卡片正文", state });
  assert.equal(r.via, "webhook");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://hooks.slack.com/services/T/B/X");
  assert.equal(JSON.parse(calls[0].init.body).text, "卡片正文");
  assert.equal(state.threads["YPJ-2"], undefined);
  assert.deepEqual(await notifier.fetchThread({ ticket: "YPJ-2", state }), []);
});

function lifecycleEnv({ messagesByTicket = {} } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-asks-"));
  const cfg = {
    project: "YPJ",
    stages: { todo: "To Do", wip: "In Progress", review: "In Review", done: "Done" },
    limits: { askTimeoutHours: 4 },
    policy: { auto: ["close-chain"], ask: ["fallback-done", "rerun-ci", "cross-line-status"], never: ["merge-pr"] },
  };
  const state = emptyState();
  const sent = [];
  let seq = 0;
  const notifier = {
    async send(msg) {
      sent.push(msg);
      return { ok: true, ts: `500.${++seq}`, channel: "C_ACT" };
    },
    async fetchThread({ ticket }) {
      return messagesByTicket[ticket] ?? [];
    },
  };
  const statusWrites = [];
  const adapters = {
    tracker: {
      getItem: async (id) => ({ itemId: id, number: "YPJ-7", status: "In Review" }),
      setStatusByName: async (id, name) => {
        statusWrites.push([id, name]);
      },
    },
    notifier,
  };
  const snapshot = { tickets: [{ number: "YPJ-7", itemId: "item-7", status: "In Review", headSha: "abc123" }] };
  const ctx = (extra = {}) => ({
    cfg,
    adapters,
    snapshot,
    state,
    ledgerFile: cfg.ledgerFile ?? path.join(dir, "actions.jsonl"),
    now: NOW,
    dryRun: false,
    log: () => {},
    ...extra,
  });
  return { dir, cfg, state, sent, notifier, statusWrites, ctx };
}

test("S5-5:ask 发卡幂等 + 缺 revert 升 never + dryRun 零副作用", async () => {
  const env = lifecycleEnv();
  const find = {
    ticket: "YPJ-7",
    substate: "fallback-done",
    action: "fallback-done",
    key: "fallback-done:YPJ-7:abc123",
    detail: "PR 已合并但 webhook 未推 Done",
  };
  const dry = await executeActions([find], env.ctx({ dryRun: true }));
  assert.equal(env.sent.length, 0);
  assert.equal(Object.keys(env.state.asks).length, 0);
  assert.equal(dry.cards.length, 0);

  const first = await executeActions([find], env.ctx());
  assert.equal(first.cards.length, 1);
  assert.equal(env.sent.length, 1);
  assert.equal(env.state.asks[find.key].tier, "ask");
  assert.equal(env.state.asks[find.key].id, 1);
  assert.equal(env.state.asks[find.key].messageTs, "500.1");
  assert.match(env.sent[0].text.split("\n")[0], /^\[#1\] ask\s+fallback-done\s+YPJ-7/);
  assert.ok(env.sent[0].text.includes('yz items move YPJ-7 "In Review"'));

  const again = await executeActions([find], env.ctx());
  assert.equal(again.cards.length, 0);
  assert.equal(env.sent.length, 1, "同 finding 不重发卡");

  const noRevert = {
    ticket: "YPJ-7",
    substate: "dual-truth",
    action: "cross-line-status",
    key: "cross-line-status:YPJ-7",
    detail: "双真相源错位",
  };
  // MIANYANG-46:cross-line-status 有了回灌实现 + revert,不再升 never
  assert.equal(revertForFinding(noRevert, env.cfg), 'yz items move YPJ-7 "Done"(确认 PR 已合后)');
  await executeActions([noRevert], env.ctx());
  const ask2 = env.state.asks[noRevert.key];
  assert.equal(ask2.tier, "ask");
  assert.equal(ask2.state, "pending");
  assert.match(env.sent[1].text.split("\n")[0], /^\[#2\] ask\s+cross-line-status/);
  assert.ok(env.sent[1].text.includes("#2 同意"));
});

test("MIANYANG-54:发卡失败标记 sendFailed,下轮重发;成功后不复发", async () => {
  const env = lifecycleEnv();
  const find = {
    ticket: "YPJ-9",
    substate: "fallback-done",
    action: "fallback-done",
    key: "fallback-done:YPJ-9:abc123",
    detail: "PR 已合并但 webhook 未推 Done",
  };
  let fail = true;
  const flaky = {
    async send(msg) {
      if (fail) throw new Error("Slack 503");
      return { ok: true, ts: "900.1", channel: "C_ACT" };
    },
    async fetchThread() {
      return [];
    },
  };
  const badCtx = () => ({ ...env.ctx(), adapters: { ...env.ctx().adapters, notifier: flaky } });

  const r1 = await executeActions([find], badCtx());
  assert.equal(r1.cards.length, 1, "失败也建卡(状态 pending),不静默丢");
  assert.equal(env.state.asks[find.key].sendFailed, true);
  assert.equal(env.state.asks[find.key].messageTs, null);

  fail = false;
  const r2 = await executeActions([find], badCtx());
  assert.equal(r2.cards.length, 1, "下轮重发成功");
  assert.equal(env.state.asks[find.key].sendFailed, undefined);
  assert.equal(env.state.asks[find.key].messageTs, "900.1");

  const r3 = await executeActions([find], badCtx());
  assert.equal(r3.cards.length, 0, "成功后不再重发");
});

test("S5-6:超 4h 提醒一次、8h 升级一次(MIANYANG-53),不自动执行,票面不变", async () => {
  const env = lifecycleEnv();
  const find = {
    ticket: "YPJ-7",
    substate: "fallback-done",
    action: "fallback-done",
    key: "fallback-done:YPJ-7:abc123",
    detail: "PR 已合并但 webhook 未推 Done",
  };
  await executeActions([find], env.ctx());
  const ask = env.state.asks[find.key];
  assert.equal(env.sent.length, 1);

  const before = await executeActions([find], env.ctx({ now: NOW + 3 * 3600_000 }));
  assert.equal(before.reminders.length, 0);
  assert.equal(env.sent.length, 1);

  const due = await executeActions([find], env.ctx({ now: NOW + 4 * 3600_000 + 1000 }));
  assert.equal(due.reminders.length, 1);
  assert.equal(env.sent.length, 2);
  assert.match(env.sent[1].text, /\[#1\] 提醒/);
  assert.ok(ask.remindedAt);
  assert.equal(ask.state, "pending", "超时不自动执行");
  assert.equal(env.statusWrites.length, 0, "票面状态不变");

  // MIANYANG-53:提醒后再过 askEscalateHours(4h)→ 升级一条,带阻塞时长
  const soonAfter = await executeActions([find], env.ctx({ now: NOW + 7 * 3600_000 }));
  assert.equal(soonAfter.escalations.length, 0, "提醒后未满 4h 不升级");
  const escalated = await executeActions([find], env.ctx({ now: NOW + 8 * 3600_000 + 2000 }));
  assert.equal(escalated.escalations.length, 1);
  assert.equal(env.sent.length, 3);
  assert.match(env.sent[2].text, /\[#1\] 升级/);
  assert.match(env.sent[2].text, /已阻塞 8\.0h/);
  assert.ok(ask.escalatedAt);
  assert.equal(ask.state, "pending", "升级同样不自动执行");

  const later = await executeActions([find], env.ctx({ now: NOW + 20 * 3600_000 }));
  assert.equal(later.reminders.length, 0);
  assert.equal(later.escalations.length, 0);
  assert.equal(env.sent.length, 3, "提醒/升级各只发一次");
});

test("S5-7:同意回执 → fallback-done 执行 + 台账含 revert;重复回执不重复执行;跳过丢弃", async () => {
  const env = lifecycleEnv({ messagesByTicket: { "YPJ-7": [{ ts: "500.9", text: "#1 同意", user: "U1" }] } });
  const find = {
    ticket: "YPJ-7",
    substate: "fallback-done",
    action: "fallback-done",
    key: "fallback-done:YPJ-7:abc123",
    detail: "PR 已合并但 webhook 未推 Done",
  };
  await executeActions([find], env.ctx());
  const ask = env.state.asks[find.key];
  assert.equal(ask.state, "pending");

  const receipts = await pollAskReceipts(env.ctx());
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].verb, "approve");
  assert.equal(ask.state, "approved");

  const exec = await executeApprovedAsks(env.ctx());
  assert.equal(exec.length, 1);
  assert.equal(exec[0].status, "done");
  assert.equal(ask.state, "executed");
  assert.deepEqual(env.statusWrites, [["item-7", "Done"]]);
  const lines = ledgerLines(env.ctx().ledgerFile).map((l) => JSON.parse(l));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].action, "fallback-done");
  assert.equal(lines[0].tier, "ask");
  assert.equal(lines[0].ticket, "YPJ-7");
  assert.equal(lines[0].revert, 'yz items move YPJ-7 "In Review"');

  // 再收到同一条回执(甚至手动改回 pending 也不行:已 executed 不接受第二次)
  const again = await pollAskReceipts(env.ctx());
  assert.equal(again.length, 0);
  const exec2 = await executeApprovedAsks(env.ctx());
  assert.equal(exec2.length, 0);
  assert.equal(env.statusWrites.length, 1);
  assert.equal(ledgerLines(env.ctx().ledgerFile).length, 1);

  // 跳过分支
  const env2 = lifecycleEnv({ messagesByTicket: { "YPJ-7": [{ ts: "500.9", text: "#1 跳过", user: "U2" }] } });
  await executeActions([find], env2.ctx());
  await pollAskReceipts(env2.ctx());
  const ask2 = env2.state.asks[find.key];
  assert.equal(ask2.state, "skipped");
  assert.equal((await executeApprovedAsks(env2.ctx())).length, 0);
  assert.equal(env2.statusWrites.length, 0);
  assert.equal(ledgerLines(env2.ctx().ledgerFile).length, 0);
});

test("S5-8:runOnce dryRun 零 Slack 发送/零 state/零台账(含 ask 卡路径)", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-dry-"));
  const stateFile = path.join(dir, "state.json");
  const ledgerFile = path.join(dir, "actions.jsonl");
  let sends = 0;
  const cfg = {
    project: "YPJ",
    stages: { todo: "To Do", wip: "In Progress", verify: "QA", manual: "Manual Test", review: "In Review", done: "Done" },
    limits: { staleDays: 3, askTimeoutHours: 4 },
    agent: { maxSessions: 2 },
    automation: { stateFile, ledgerFile, supervise: { staleMinutes: 30, idleRounds: 3, idleMarker: "idle poll" } },
    policy: { auto: ["create-pr"], ask: ["fallback-done", "proposal"], never: ["merge-pr"] },
  };
  const items = [{ itemId: "i1", number: "YPJ-1", title: "a", status: "To Do", sprintId: null, onBoard: true, assignee: null }];
  const adapters = {
    tracker: {
      listTickets: async () => items,
      getItem: async (id) => items.find((x) => x.itemId === id),
      listComments: async () => [],
    },
    vcs: { listPrs: async () => [], listWorktrees: async () => [], branchFiles: async () => [] },
    runner: { snapshot: async () => ({ lockAlive: true, lastActivityMs: NOW, idleCount: 0, latestByTicket: {} }) },
    notifier: { send: async () => { sends++; return { ok: true }; }, fetchThread: async () => [] },
  };
  const logs = [];
  const res = await runOnce({ cfg, adapters, opts: { dryRun: true }, now: NOW, log: (s) => logs.push(s) });
  assert.equal(sends, 0, "dryRun 不得调用 Slack");
  assert.equal(existsSync(stateFile), false, "dryRun 不写 state");
  assert.equal(existsSync(ledgerFile), false, "dryRun 不写台账");
  assert.ok(res.execution.planned.some((p) => p.action === "proposal" || p.action === "digest") || res.findings.length > 0);
  assert.ok(logs.join("\n").includes("卡片 planned"));
});

test("MIANYANG-43:无 snapshot 即时执行显式 pending,不静默 skipped;有 snapshot 正常执行", async () => {
  const env = lifecycleEnv();
  const find = {
    ticket: "YPJ-7",
    action: "fallback-done",
    key: "fallback:YPJ-7",
    substate: "green-ready",
    detail: "PR 已合并但 webhook 未推 Done",
  };
  await executeActions([find], env.ctx());
  const ask = env.state.asks[find.key];
  ask.state = "approved";

  // 无 snapshot:状态不得静默变 skipped/error,应显式 pending
  const noSnap = await executeApprovedAsks(env.ctx({ snapshot: null }));
  assert.equal(noSnap.length, 1);
  assert.equal(noSnap[0].status, "skipped");
  assert.equal(noSnap[0].pending, true, "必须带 pending 标记供 CLI 输出「待下轮」");
  assert.equal(ask.state, "approved", "无 snapshot 时保持 approved,下轮 boss cycle 自动重试");

  // 有 snapshot:正常执行
  const exec = await executeApprovedAsks(env.ctx());
  assert.equal(exec.length, 1);
  assert.equal(exec[0].status, "done");
  assert.equal(ask.state, "executed");
});

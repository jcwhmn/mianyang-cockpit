// MIANYANG-16:手测呼叫 —— 本机 toast 适配器 + mt-notice 动作(Slack 并发 / 幂等 / 全失败落 state.failed)。
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { judge } from "./judge.mjs";
import { emptyState } from "./state.mjs";
import { buildMtNotice, manualTestUrl, notifyManualTest } from "./actions/mt-notice.mjs";
import { createToastNotifier, TOAST_PS } from "./adapters/notify-toast.mjs";

const NOW = Date.parse("2026-12-27T09:00:00Z");

function fakeSpawn({ fail = false } = {}) {
  const calls = [];
  const spawnImpl = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const child = new EventEmitter();
    child.unref = () => {};
    setImmediate(() => child.emit(fail ? "error" : "spawn", fail ? new Error("ENOENT") : undefined));
    return child;
  };
  return { calls, spawnImpl };
}

test("16-adapter:注入 spawn → powershell 带 windowsHide,标题正文走 env,脚本纯 ASCII", async () => {
  const { calls, spawnImpl } = fakeSpawn();
  const toast = createToastNotifier({ notify: { toast: { enabled: true } } }, { spawn: spawnImpl, log: () => {} });
  const r = await toast.send({ title: "[MIANYANG-16] 转 Manual Test", body: "标题\n手测:http://localhost:3000/p/MIANYANG/i/x" });
  assert.deepEqual(r, { ok: true, via: "toast" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, "powershell");
  assert.equal(calls[0].opts.windowsHide, true);
  assert.equal(calls[0].opts.env.TOAST_TITLE, "[MIANYANG-16] 转 Manual Test");
  assert.match(calls[0].opts.env.TOAST_BODY, /手测:http/);
  assert.match(calls[0].args.join(" "), /ToastText02/);
  assert.ok(/^[\x00-\x7f]*$/.test(TOAST_PS), "脚本必须纯 ASCII(GBK 解析下中文会碎)");
});

test("16-adapter:enabled=false / dryRun → 不 spawn;spawn 失败 → 抛错(交动作层当部分失败)", async () => {
  const off = fakeSpawn();
  const disabled = createToastNotifier({ notify: { toast: { enabled: false } } }, { spawn: off.spawnImpl, log: () => {} });
  assert.deepEqual(await disabled.send({ title: "t", body: "b" }), { ok: false, via: "disabled" });
  assert.equal(off.calls.length, 0);
  const dry = fakeSpawn();
  const notifier = createToastNotifier({}, { spawn: dry.spawnImpl, log: () => {} });
  assert.deepEqual(await notifier.send({ title: "t", body: "b", dryRun: true }), { ok: true, via: "dry" });
  assert.equal(dry.calls.length, 0);
  const broken = createToastNotifier({}, { spawn: fakeSpawn({ fail: true }).spawnImpl, log: () => {} });
  if (process.platform === "win32") await assert.rejects(broken.send({ title: "t", body: "b" }), /ENOENT/);
});

function setup({ slackOk = true, toastOk = true, withAdapters = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-toast-"));
  const cfg = {
    project: "yangzhou",
    stages: { todo: "To Do", wip: "In Progress", verify: "QA", manual: "Manual Test", review: "In Review", done: "Done" },
    test: { prodWeb: "http://localhost:3000/" },
    policy: { auto: ["mt-notice"], ask: [], never: ["merge-pr"] },
  };
  const state = emptyState();
  const sent = { slack: [], toast: [] };
  const logs = [];
  const adapters = withAdapters
    ? {
      notifier: {
        send: async (m) => {
          if (!slackOk) throw new Error("slack 挂");
          sent.slack.push(m);
          return { ok: true, via: "slack" };
        },
      },
      toast: {
        send: async (m) => {
          if (!toastOk) throw new Error("toast 挂");
          sent.toast.push(m);
          return { ok: true, via: "toast" };
        },
      },
    }
    : {};
  return {
    cfg, state, sent, logs, dir, adapters,
    ctx: (finding, ticket, extra = {}) => ({
      cfg,
      adapters,
      snapshot: { tickets: ticket ? [ticket] : [] },
      state,
      finding,
      ledgerFile: path.join(dir, "actions.jsonl"),
      now: NOW,
      dryRun: false,
      log: (s) => logs.push(s),
      saveState: () => {},
      ...extra,
    }),
  };
}

const ticket = { number: "MIANYANG-16", title: "Windows toast 通知", itemId: "abc-123", status: "Manual Test" };
const finding = { ticket: "MIANYANG-16", action: "mt-notice", key: "mt-notice:MIANYANG-16:deadbeef" };

test("16-action:slack 与 toast 并发各一条,内容含票号+标题+手测位置;同键重跑不重发", async () => {
  const env = setup();
  const first = await notifyManualTest(env.ctx(finding, ticket));
  assert.equal(first.status, "done");
  assert.equal(env.sent.slack.length, 1);
  assert.equal(env.sent.toast.length, 1);
  assert.equal(env.sent.slack[0].category, "action");
  assert.match(env.sent.slack[0].text, /MIANYANG-16/);
  assert.match(env.sent.slack[0].text, /Windows toast 通知/);
  assert.match(env.sent.slack[0].text, /http:\/\/localhost:3000\/p\/MIANYANG\/i\/abc-123/);
  assert.equal(env.sent.toast[0].title, "[MIANYANG-16] 转 Manual Test");
  assert.match(env.sent.toast[0].body, /localhost:3000\/p\/MIANYANG\/i\/abc-123/);
  const again = await notifyManualTest(env.ctx(finding, ticket));
  assert.equal(again.cached, true);
  assert.equal(env.sent.slack.length, 1);
  assert.equal(env.sent.toast.length, 1);
});

test("16-action:通道自报 ok:false(disabled)不算发出 —— toast 关 + Slack 挂 必须抛错重试", async () => {
  const env = setup({ slackOk: false });
  env.adapters.toast.send = async () => ({ ok: false, via: "disabled" });
  await assert.rejects(notifyManualTest(env.ctx(finding, ticket)), /全部失败/);
  assert.equal(env.sent.slack.length, 0);
});

test("16-action:一边挂另一边照发;两路全挂 → state.failed(下轮重试);无适配器只记台账", async () => {
  const half = setup({ toastOk: false });
  const r = await notifyManualTest(half.ctx(finding, ticket));
  assert.equal(r.status, "done");
  assert.equal(half.sent.slack.length, 1, "Slack 成功即算发出");
  assert.match(half.logs.join("\n"), /部分发送失败.*toast/);

  const dead = setup({ slackOk: false, toastOk: false });
  await assert.rejects(notifyManualTest(dead.ctx(finding, ticket)), /全部失败/);
  assert.equal(dead.state.failed[finding.key]?.error ? true : existsSync(path.join(dead.dir, "actions.jsonl")), true);
  assert.equal(dead.state.actions[finding.key]?.state, undefined, "失败不许记 done");

  const none = setup({ withAdapters: false });
  const skipped = await notifyManualTest(none.ctx(finding, ticket));
  assert.equal(skipped.result, "no-notifier");
  assert.match(none.logs.join("\n"), /只记台账/);
});

test("16-url:有 itemId 给票详情页,缺 itemId 退回 web 根,缺 prodWeb 返回空", () => {
  const cfg = { test: { prodWeb: "http://localhost:3000/" } };
  assert.equal(manualTestUrl(cfg, ticket), "http://localhost:3000/p/MIANYANG/i/abc-123");
  assert.equal(manualTestUrl(cfg, { number: "MIANYANG-16" }), "http://localhost:3000");
  assert.equal(manualTestUrl({}, ticket), "");
  assert.match(buildMtNotice({}, { number: "MIANYANG-16", title: "t" }).text, /见票面/);
});

test("16-judge:已在 MT 且有「已准备」 → 不再呼叫;新 sha 换键", () => {
  const base = (t) => ({
    now: new Date(NOW).toISOString(),
    stages: { todo: "To Do", wip: "In Progress", verify: "QA", manual: "Manual Test", review: "In Review", done: "Done" },
    limits: { staleDays: 3 },
    tickets: [t],
    qa: { lockAlive: true, idleCount: 0, stalled: false, queueNonEmpty: false },
  });
  const ready = judge(base({ ...ticket, comments: [{ body: "已准备(commit deadbeef)" }] }));
  assert.deepEqual(ready.map((f) => f.substate), ["mt-pending"]);
  const fresh = judge(base({ ...ticket, headSha: "deadbeef0000000000000000000000000000000000" }));
  const notice = fresh.find((f) => f.substate === "mt-notify");
  assert.equal(notice.key, "mt-notice:MIANYANG-16:deadbeef");
  assert.equal(notice.action, "mt-notice");
  assert.equal(notice.tier ?? "auto", "auto");
});
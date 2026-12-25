// MIANYANG-53(spec flow-engine-S11-idle-alerts.md):空转/降级/0 票/失败/恢复 的自动告警 + ask 升级。
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { runOnce } from "./main.mjs";
import { createStubNotifier } from "./adapters/notify-slack.mjs";

const NOW = Date.parse("2026-12-26T08:00:00Z");
const H = 3600_000;

const cfgOf = (dir, limits = {}) => ({
  project: "YPJ",
  stages: { todo: "To Do", wip: "In Progress", verify: "QA", manual: "Manual Test", review: "In Review", done: "Done" },
  limits: { staleDays: 3, askTimeoutHours: 4, ...limits },
  agent: { maxSessions: 2 },
  automation: {
    stateFile: path.join(dir, "state.json"),
    ledgerFile: path.join(dir, "actions.jsonl"),
    supervise: { staleMinutes: 30, idleRounds: 3, idleMarker: "idle poll" },
  },
  policy: { auto: ["alert"], ask: [], never: ["merge-pr"] },
});

const ticket = (o = {}) => ({
  itemId: "i-" + (o.number ?? "1"), number: "YPJ-1", title: "t", status: "In Progress",
  sprintId: null, onBoard: true, assignee: "me", blocked: false, blockedBy: [], ...o,
});

function adaptersOf(items, { warnings = [], notifier } = {}) {
  return {
    tracker: {
      listTickets: async () => items,
      listSprints: async () => [],
      getItem: async (id) => items.find((x) => x.itemId === id) ?? {},
      listComments: async () => [],
    },
    vcs: {
      listPrs: async () => {
        if (warnings.length) throw new Error(warnings[0]);
        return [];
      },
      listWorktrees: async () => [],
      listRemoteBranches: async () => [],
      branchFiles: async () => [],
    },
    runner: { snapshot: async () => ({ lockAlive: true, lastActivityMs: NOW, idleCount: 0, latestByTicket: {} }) },
    notifier: notifier ?? createStubNotifier(),
  };
}

const firstLine = (m) => String(m?.text ?? "").split("\n")[0];

test("A1 降级:一轮内 warnings 非空 → [alert] degraded;同小时桶不重发,下一小时桶再发", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-alert-warn-"));
  const cfg = cfgOf(dir);
  const notifier = createStubNotifier();
  const adapters = adaptersOf([ticket()], { warnings: ["vcs.listPrs: HTTP 500"], notifier });

  await runOnce({ cfg, adapters, opts: {}, now: NOW, log: () => {} });
  assert.equal(notifier.sent.length, 1);
  assert.equal(firstLine(notifier.sent[0]), "[alert] degraded");
  assert.match(notifier.sent[0].text, /采集降级 1 轮/);
  assert.match(notifier.sent[0].text, /vcs\.listPrs/);
  assert.match(notifier.sent[0].text, /HTTP 500/);

  await runOnce({ cfg, adapters, opts: {}, now: NOW + 60_000, log: () => {} });
  assert.equal(notifier.sent.length, 1, "同小时桶幂等");

  await runOnce({ cfg, adapters, opts: {}, now: NOW + H, log: () => {} });
  assert.equal(notifier.sent.length, 2, "下一小时桶复报");
  assert.match(notifier.sent[1].text, /采集降级 3 轮/);
});

test("A1b 采集瞎了:tracker 整体抛错(8080 挂/令牌失效)也只算降级,不打断本轮", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-alert-tracker-"));
  const cfg = cfgOf(dir, { zeroTicketRounds: 9 });
  const notifier = createStubNotifier();
  const adapters = adaptersOf([ticket()], { notifier });
  adapters.tracker = { ...adapters.tracker, listTickets: async () => { throw new Error("HTTP 401 令牌失效"); } };
  const res = await runOnce({ cfg, adapters, opts: {}, now: NOW, log: () => {} });
  assert.equal(res.snapshot.tickets.length, 0, "本轮不炸,按 0 票继续");
  const degraded = notifier.sent.find((m) => firstLine(m) === "[alert] degraded");
  assert.ok(degraded);
  assert.match(degraded.text, /tracker\.listTickets/);
  assert.match(degraded.text, /HTTP 401/);
  assert.ok(!notifier.sent.some((m) => firstLine(m).includes("zero-tickets")), "0 票未达阈值");
});

test("A2 空转:超过 idleAlertHours 无迁移 → [alert] pipeline-idle", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-alert-idle-"));
  const cfg = cfgOf(dir, { idleAlertHours: 1 });
  const notifier = createStubNotifier();
  const items = [ticket({ status: "Manual Test" })];
  writeFileSync(
    path.join(dir, "state.json"),
    JSON.stringify({ seenStatus: { "YPJ-1": { status: "Manual Test", at: new Date(NOW - 2 * H).toISOString() } } }),
  );
  await runOnce({ cfg, adapters: adaptersOf(items, { notifier }), opts: {}, now: NOW, log: () => {} });
  const idle = notifier.sent.find((m) => firstLine(m) === "[alert] pipeline-idle");
  assert.ok(idle, "2h 无活动 > 1h 阈值 应告警");
  assert.match(idle.text, /流水线 2\.0h 无状态迁移/);
  assert.match(idle.text, /卡在 Manual Test/);
});

test("A3 0 票:连续达到 zeroTicketRounds 才报", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-alert-zero-"));
  const cfg = cfgOf(dir, { zeroTicketRounds: 2, idleAlertHours: 999 });
  const notifier = createStubNotifier();
  const adapters = adaptersOf([], { notifier });
  await runOnce({ cfg, adapters, opts: {}, now: NOW, log: () => {} });
  assert.equal(notifier.sent.filter((m) => firstLine(m) === "[alert] zero-tickets").length, 0, "第 1 轮不报");
  await runOnce({ cfg, adapters, opts: {}, now: NOW + 60_000, log: () => {} });
  const zero = notifier.sent.filter((m) => firstLine(m) === "[alert] zero-tickets");
  assert.equal(zero.length, 1);
  assert.match(zero[0].text, /连续 2 轮 0 票/);
});

test("A4 失败 → 立即 [alert] action-failed;清掉失败后 → [alert] action-recovered", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-alert-failed-"));
  const cfg = cfgOf(dir);
  const notifier = createStubNotifier();
  const key = "create-pr:YPJ-1:abc123";
  const stateFile = path.join(dir, "state.json");
  writeFileSync(stateFile, JSON.stringify({ failed: { [key]: { at: new Date(NOW).toISOString(), error: "分支已存在但推送失败", attempts: 2 } } }));

  await runOnce({ cfg, adapters: adaptersOf([ticket()], { notifier }), opts: {}, now: NOW, log: () => {} });
  const failed = notifier.sent.find((m) => firstLine(m) === "[alert] action-failed");
  assert.ok(failed);
  assert.match(failed.text, /create-pr:YPJ-1:abc123 失败 2 次/);
  assert.match(failed.text, /推送失败/);

  // 人工清掉失败(等价于重试成功 / boss reset)
  const st = JSON.parse(readFileSync(stateFile, "utf8"));
  delete st.failed[key];
  writeFileSync(stateFile, JSON.stringify(st));
  await runOnce({ cfg, adapters: adaptersOf([ticket()], { notifier }), opts: {}, now: NOW + 60_000, log: () => {} });
  const recovered = notifier.sent.filter((m) => firstLine(m) === "[alert] action-recovered");
  assert.equal(recovered.length, 1);
  assert.match(recovered[0].text, /已恢复/);

  // 恢复只报一次
  await runOnce({ cfg, adapters: adaptersOf([ticket()], { notifier }), opts: {}, now: NOW + 120_000, log: () => {} });
  assert.equal(notifier.sent.filter((m) => firstLine(m) === "[alert] action-recovered").length, 1);
});

test("A5 告警经台账留痕(dry-run 不发不写)", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-alert-ledger-"));
  const cfg = cfgOf(dir);
  const notifier = createStubNotifier();
  await runOnce({ cfg, adapters: adaptersOf([ticket()], { warnings: ["tracker.listComments: HTTP 401"], notifier }), opts: {}, now: NOW, log: () => {} });
  const ledger = readFileSync(path.join(dir, "actions.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const alertEntry = ledger.find((e) => e.action === "alert");
  assert.ok(alertEntry, "告警进台账");
  assert.equal(alertEntry.tier, "auto");
  assert.match(alertEntry.key, /^alert:warn:/);

  const dryDir = mkdtempSync(path.join(tmpdir(), "flow-alert-dry-"));
  const dryNotifier = createStubNotifier();
  await runOnce({ cfg: cfgOf(dryDir), adapters: adaptersOf([ticket()], { warnings: ["x: y"], notifier: dryNotifier }), opts: { dryRun: true }, now: NOW, log: () => {} });
  assert.equal(dryNotifier.sent.length, 0, "dry-run 不真发");
});
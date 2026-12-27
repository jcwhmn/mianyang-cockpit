// MIANYANG-44:手测执行会话 —— judge 派 mt-exec/mt-reback 分支、exec 提示词注入清单、mt-reback 执行器。
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { judge } from "./judge.mjs";
import { buildMtPrompt } from "./actions/wake-mt.mjs";
import { mtReback } from "./actions/mt-reback.mjs";

const NOW = Date.parse("2026-12-28T10:00:00Z");
const SHA = "eef73c44aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const base = (tickets, extra = {}) => ({
  now: new Date(NOW).toISOString(),
  stages: { todo: "To Do", wip: "In Progress", verify: "QA", manual: "Manual Test", review: "In Review", done: "Done" },
  limits: { staleDays: 3 },
  tickets,
  qa: { lockAlive: true, idleCount: 0, stalled: false, queueNonEmpty: false },
  ...extra,
});
const mtTicket = (p) => ({
  number: "YPJ-661", title: "t", status: "Manual Test", headSha: SHA,
  comments: [{ body: "已准备(commit eef73c44)" }], ...p,
});

test("44-judge:已准备 → mt-pending 带 mt-exec 动作(key 带票 sha);失败 comment → mt-reback;通过 → mt-pass", () => {
  const pending = judge(base([mtTicket()]));
  const exec = pending.find((x) => x.substate === "mt-pending");
  assert.equal(exec.action, "mt-exec");
  assert.equal(exec.key, `mt-exec:YPJ-661:eef73c44`);
  assert.equal(exec.priority, "P2");
  const fail = judge(base([mtTicket({ comments: [{ body: "已准备" }, { body: "失败:登录按钮无响应" }] })]));
  const reback = fail.find((x) => x.substate === "mt-reback");
  assert.ok(reback, "失败必须回派");
  assert.equal(reback.action, "mt-reback");
  assert.match(reback.detail, /登录按钮无响应/);
  const failContract = judge(base([mtTicket({ comments: [{ body: "已准备" }, { body: "不通过" }] })]));
  const reback2 = failContract.find((x) => x.substate === "mt-reback");
  assert.ok(reback2, "MIANYANG-75 契约结论「不通过」也必须回派");
  assert.equal(reback2.action, "mt-reback");
  const pass = judge(base([mtTicket({ comments: [{ body: "通过" }] })]));
  assert.deepEqual(pass.filter((x) => x.action).map((x) => x.action), ["create-pr", "mt-clean"]);
});

test("44-prompt:exec 提示词带清单原文+环境 URL+数据命名,不改代码;prep/clean 不受影响", () => {
  const p = buildMtPrompt({ test: { devWeb: "http://localhost:3001", devApi: "http://localhost:8081" } }, {
    ticket: "YPJ-661", stage: "exec", checklist: "- [ ] 登录\n- [ ] 导出",
  });
  assert.match(p, /验证清单原文:\s*- \[ \] 登录/);
  assert.match(p, /http:\/\/localhost:3001 \/ http:\/\/localhost:8081/);
  assert.match(p, /数据命名带 YPJ-661/);
  assert.match(p, /不要改代码/);
  assert.match(p, /「失败:/);
  const noList = buildMtPrompt({}, { ticket: "YPJ-661", stage: "exec", checklist: null });
  assert.match(noList, /票面描述/);
  assert.doesNotMatch(buildMtPrompt({}, { ticket: "YPJ-661", stage: "prep" }), /验证清单原文/);
});

test("44-exec:mt-reback 票回 In Progress + 起 dev rework;非 Manual 拒做", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-mtreback-"));
  const statusWrites = [];
  const spawns = [];
  const snapshot = { tickets: [{ number: "YPJ-661", itemId: "item-661", status: "Manual Test", headSha: SHA, branch: "feat/YPJ-661-dev" }] };
  const ctx = (extra = {}) => ({
    cfg: { stages: { wip: "In Progress", manual: "Manual Test" } },
    snapshot,
    state: {},
    ledgerFile: path.join(dir, "ledger.jsonl"),
    now: NOW,
    dryRun: false,
    log: () => {},
    saveState: () => {},
    adapters: {
      tracker: {
        getItem: async () => ({ status: "Manual Test" }),
        setStatusByName: async (id, name) => statusWrites.push([id, name]),
      },
      agent: { spawnSession: async (o) => { spawns.push(o); return { pid: 4321 }; } },
      vcs: { listWorktrees: async () => [{ path: "D:/wt-661", branch: "feat/YPJ-661-dev" }] },
    },
    ...extra,
  });
  const ok = await mtReback(ctx({ finding: { ticket: "YPJ-661", action: "mt-reback", key: "mt-reback:YPJ-661:abc", detail: "手测失败:回派开发者 失败:登录无响应" } }));
  assert.equal(ok.status, "done");
  assert.deepEqual(statusWrites, [["item-661", "In Progress"]]);
  assert.equal(spawns.length, 1);
  assert.match(spawns[0].prompt, /按 run 日志修|失败/);
  const skipped = await mtReback(ctx({ finding: { ticket: "YPJ-661", key: "k2" }, adapters: { ...ctx().adapters, tracker: { getItem: async () => ({ status: "In Progress" }) } } }));
  assert.equal(skipped.status, "skipped");
  assert.equal(skipped.reason, "not-in-manual-anymore");
});

// —— MIANYANG-76:mt-exec 只对 3.1 生效;3.2(mt:human)不接管,不哑巴 ——
test("76-judge:3.1(无 mt:human)→ mt-exec 照常派", () => {
  const f = judge(base([mtTicket({ labels: [] })])).find((x) => x.substate === "mt-pending");
  assert.equal(f.action, "mt-exec");
});

test("76-judge:3.2(有 mt:human)→ 不派 mt-exec,转 mt-notice 提醒人", () => {
  const out = judge(base([mtTicket({ labels: ["mt:human"] })]));
  assert.equal(out.find((x) => x.action === "mt-exec"), undefined, "3.2 票不得被 agent 执行会话接管");
  const human = out.find((x) => x.substate === "mt-human-pending");
  assert.ok(human, "不哑巴:必须留一条人测提醒");
  assert.equal(human.action, "mt-notice");
  assert.equal(human.owner, "me");
});

test("76-judge:mt:human 用对象形状({name})也认", () => {
  const out = judge(base([mtTicket({ labels: [{ name: "mt:human" }, { name: "backend" }] })]));
  assert.equal(out.find((x) => x.action === "mt-exec"), undefined);
  assert.ok(out.find((x) => x.substate === "mt-human-pending"));
});

test("76-judge:兜底幂等 —— 人工反复推票,同 sha 只产同一条 key(状态机去重)", () => {
  const t = mtTicket({ labels: ["mt:human"] });
  const a = judge(base([t])).find((x) => x.substate === "mt-human-pending");
  const b = judge(base([t])).find((x) => x.substate === "mt-human-pending");
  assert.equal(a.key, b.key);
  assert.equal(a.key, `mt-notice-human:YPJ-661:eef73c44`);
});

test("76-judge:3.2 准备就绪后的提醒键 ≠ 进列时 mt-notify 键(否则被 already-done 跳过)", () => {
  const triage = judge(base([{ ...mtTicket({ labels: ["mt:human"] }), comments: [] }])).find((x) => x.substate === "mt-notify");
  const human = judge(base([mtTicket({ labels: ["mt:human"] })])).find((x) => x.substate === "mt-human-pending");
  assert.ok(triage && human);
  assert.notEqual(human.key, triage.key, "两条通知不能共用幂等键");
});

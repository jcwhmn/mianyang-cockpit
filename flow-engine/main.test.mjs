// MIANYANG-23:适配器(注入 stub)+ main 采集/判态/零副作用。
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createTracker } from "./adapters/tracker-yz.mjs";
import { createVcs, normalizeChecks, parsePrList, parseWorktrees } from "./adapters/vcs-github.mjs";
import { createRunner } from "./adapters/runner-qa.mjs";
import { buildAgentCommand, createAgent } from "./adapters/agent-pi.mjs";
import { createNotifier, createStubNotifier } from "./adapters/notify-slack.mjs";
import { buildSnapshot, loadConfig, parseCliArgs, runOnce } from "./main.mjs";

const NOW = Date.parse("2026-12-25T10:00:00Z");

test("A1:tracker-yz 读/写接口走 REST+token;未实现写接口仍拒绝", async () => {
  const calls = [];
  const tracker = createTracker(
    { tracker: { server: "http://x", projectKey: "YPJ", sessionFile: "unused" } },
    {
      token: "tok",
      fetch: async (url, init) => {
        calls.push({ url, method: init.method, auth: init.headers.Authorization, body: init.body });
        if (url.endsWith("/api/projects/YPJ")) return { ok: true, status: 200, json: async () => ({ statuses: [{ name: "Done", statusId: "s-done" }] }) };
        if (url.endsWith("/api/members")) return { ok: true, status: 200, json: async () => [{ memberId: "m1", displayName: "老二" }] };
        return { ok: true, status: 200, json: async () => [{ number: "YPJ-1" }] };
      },
    },
  );
  assert.deepEqual(await tracker.listTickets(), [{ number: "YPJ-1" }]);
  assert.equal(calls[0].url, "http://x/api/projects/YPJ/items");
  assert.equal(calls[0].auth, "Bearer tok");
  await tracker.setStatusByName("i1", "Done");
  assert.equal(calls.at(-1).method, "PATCH");
  assert.equal(calls.at(-1).body, JSON.stringify({ statusItemId: "s-done" }));
  await tracker.comment("i1", "x");
  assert.equal(calls.at(-1).url, "http://x/api/items/i1/comments");
  await tracker.assign("i1", "老二");
  assert.equal(calls.at(-1).method, "PUT");
  assert.equal(calls.at(-1).url, "http://x/api/items/i1/assignee");
  assert.equal(calls.at(-1).body, JSON.stringify({ assigneeItemId: "m1" }));
  await assert.rejects(() => tracker.assign("i1", "不存在"), /成员不存在/);
  await assert.rejects(() => tracker.applyBoardOrder("YPJ-1"), /未实现/);
});

test("A2:vcs-github 解析 checks/PR/worktree 与 exec 注入", async () => {
  assert.deepEqual(normalizeChecks([{ name: "web", status: "COMPLETED", conclusion: "SUCCESS" }]), { checksStatus: "success", failingChecks: [] });
  assert.deepEqual(normalizeChecks([{ name: "web", status: "IN_PROGRESS", conclusion: "" }]), { checksStatus: "pending", failingChecks: [] });
  assert.deepEqual(normalizeChecks([{ name: "web", status: "COMPLETED", conclusion: "FAILURE" }]), { checksStatus: "failure", failingChecks: ["web"] });
  const prs = parsePrList(JSON.stringify([{
    number: 622, state: "OPEN", isDraft: false, mergeable: "MERGEABLE", reviewDecision: "",
    headRefName: "feat/x", headRefOid: "abc", url: "u",
    statusCheckRollup: [{ name: "web", status: "COMPLETED", conclusion: "SUCCESS" }],
  }]));
  assert.equal(prs[0].checksStatus, "success");
  assert.equal(prs[0].headSha, "abc");
  assert.deepEqual(parseWorktrees("worktree D:/wt-22\nHEAD abc\nbranch refs/heads/feat/x\n\nworktree D:/main\ndetached\n"), [
    { path: "D:/wt-22", branch: "feat/x", detached: false },
    { path: "D:/main", branch: null, detached: true },
  ]);

  const seen = [];
  const vcs = createVcs(
    { vcs: { repo: "o/r", repoRoot: "D:/repo" } },
    {
      exec: async (cmd, args) => {
        seen.push([cmd, ...args]);
        if (cmd === "gh") return { stdout: "[]" };
        if (args.includes("worktree")) return { stdout: "worktree D:/wt-9\nbranch refs/heads/feat/YPJ-9\n" };
        return { stdout: "docs/spec/1.md\nsrc/a.kt\nsrc/a.kt\n" };
      },
    },
  );
  assert.deepEqual(await vcs.listPrs(), []);
  assert.equal((await vcs.listWorktrees())[0].branch, "feat/YPJ-9");
  assert.deepEqual(await vcs.branchFiles("feat/YPJ-9"), ["docs/spec/1.md", "src/a.kt"]);
  assert.ok(seen.some((x) => x[0] === "gh" && x.includes("--repo")));
  assert.ok(seen.some((x) => x[0] === "git" && x.includes("origin/main..feat/YPJ-9")));
});

test("A3:runner-qa 读 index.jsonl + 锁判活 + 心跳 idle 计数", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "runner-qa-"));
  writeFileSync(path.join(dir, "index.jsonl"), JSON.stringify({ ticket: "YPJ-1", run: "r1", verdict: "create-pr" }) + "\n");
  writeFileSync(path.join(dir, "worker.lock"), JSON.stringify({ pid: process.pid }));
  writeFileSync(path.join(dir, "heartbeat.log"), "[qa] idle poll…\n[qa] idle poll…\n");
  const runner = createRunner({ automation: { runsDir: dir, supervise: { staleMinutes: 30, idleMarker: "idle poll" } } });
  const s = await runner.snapshot(Date.now());
  assert.equal(s.lockAlive, true);
  assert.equal(s.idleCount, 2);
  assert.equal(s.latestByTicket["YPJ-1"].verdict, "create-pr");
  assert.equal(s.stale, false);
  // MIANYANG-92:lane 锁(qa-runner.lock)只在跑 lane 时存在,空闲时不能当存活信号
  const dir2 = mkdtempSync(path.join(tmpdir(), "runner-qa2-"));
  writeFileSync(path.join(dir2, "qa-runner.lock"), JSON.stringify({ pid: process.pid }));
  const s2 = await createRunner({ automation: { runsDir: dir2, supervise: { staleMinutes: 30 } } }).snapshot(Date.now());
  assert.equal(s2.lockAlive, false, "只有 lane 锁 → 未在跑(空闲≠活着)");
});

test("A4:agent-pi 命令构造 + spawn 注入;notify-slack stub", async () => {
  const cmd = buildAgentCommand({ agent: { bin: "pi" } }, { sessionId: "dev-YPJ-1", prompt: "go", cwd: "D:/wt" });
  assert.deepEqual(cmd, { bin: "pi", args: ["--print", "--session-id", "dev-YPJ-1", "go"], cwd: "D:/wt" });
  let spawned = null;
  const agent = createAgent({ agent: { bin: "pi" } }, { spawn: (bin, args, opts) => { spawned = { bin, args, opts }; return { pid: 42 }; } });
  const r = await agent.spawnSession({ sessionId: "dev-1", prompt: "p", cwd: "D:/w" });
  assert.equal(r.pid, 42);
  assert.equal(spawned.bin, "pi");

  const stub = createStubNotifier();
  await stub.notify({ title: "x" });
  assert.equal(stub.sent.length, 1);
  const notifier = createNotifier(
    { notify: { channelOps: "C_OPS" } },
    { tokens: { botToken: "xoxb-test" }, fetch: async () => ({ ok: true, json: async () => ({ ok: true, ts: "1.2" }) }) },
  );
  const sent = await notifier.notify({ category: "alert", text: "x" });
  assert.equal(sent.ok, true);
  assert.equal(sent.via, "slack");
});

test("A5:main CLI/config 解析;缺 policy.never 拒绝启动", () => {
  assert.deepEqual(parseCliArgs(["--once", "--dry-run", "--only", "YPJ-1", "--verbose"]), {
    once: true, dryRun: true, only: "YPJ-1", verbose: true,
    config: parseCliArgs([]).config, intervalMs: null, logDetail: "summary",
  });
  const dir = mkdtempSync(path.join(tmpdir(), "flow-cfg-"));
  const ok = path.join(dir, "ok.yaml");
  writeFileSync(ok, "project: t\ntracker:\n  kind: yz-rest\nvcs:\n  kind: github\npolicy:\n  auto: [create-pr]\n  never: [merge-pr]\n");
  const cfg = loadConfig(ok);
  assert.equal(cfg.project, "t");
  assert.deepEqual(cfg.policy.never, ["merge-pr"]);
  const bad = path.join(dir, "bad.yaml");
  writeFileSync(bad, "project: t\ntracker:\n  kind: yz-rest\nvcs:\n  kind: github\npolicy:\n  auto: []\n");
  assert.throws(() => loadConfig(bad), /policy\.never/);
});

test("A6:runOnce 用 stub 适配器:判态+policy 装饰+不改任何票面", async () => {
  const cfg = {
    project: "YPJ",
    stages: { todo: "To Do", wip: "In Progress", verify: "QA", manual: "Manual Test", review: "In Review", done: "Done" },
    limits: { staleDays: 3 },
    agent: { maxSessions: 2 },
    automation: { supervise: { staleMinutes: 30, idleRounds: 3, idleMarker: "idle poll" } },
    policy: { auto: ["close-chain"], ask: ["rerun-ci"], never: ["merge-pr"] },
  };
  let writes = 0;
  const items = [
    { itemId: "i1", number: "YPJ-1", title: "a", status: "To Do", sprintId: null, onBoard: true, assignee: null },
    { itemId: "i2", number: "YPJ-2", title: "b", status: "In Progress", assignee: "老大", branch: "feat/YPJ-2" },
  ];
  const adapters = {
    tracker: {
      listTickets: async () => items,
      getItem: async (id) => (id === "i2" ? { ...items[1], gitRefs: [{ kind: "branch", ref: "feat/YPJ-2" }] } : items[0]),
      listComments: async () => [],
      setStatus: async () => { writes++; }, comment: async () => { writes++; }, assign: async () => { writes++; },
    },
    vcs: {
      listPrs: async () => [],
      listWorktrees: async () => [],
      branchFiles: async () => ["docs/spec/0001-x.md"],
    },
    runner: {
      snapshot: async () => ({ lockAlive: true, lastActivityMs: NOW, idleCount: 0, latestByTicket: {} }),
    },
  };
  const logs = [];
  const res = await runOnce({ cfg, adapters, opts: { dryRun: true }, now: NOW, log: (s) => logs.push(s) });
  assert.equal(writes, 0);
  assert.ok(res.findings.some((f) => f.ticket === "YPJ-1" && f.substate === "unassigned" && f.tier === "ask"));
  assert.ok(res.findings.some((f) => f.ticket === "YPJ-2" && f.substate === "spec-pending-review"));
  assert.equal(res.execution.executed.length, 0);
  assert.ok(logs.join("\n").includes("MIANYANG-24 执行"));

  const only = await buildSnapshot({
    cfg, ...adapters, opts: { only: "YPJ-1" }, now: NOW,
  });
  assert.equal(only.tickets.length, 1);
  assert.equal(only.tickets[0].number, "YPJ-1");
  assert.equal(only.wipCount, 1, "wipCount 按全部非 Done 票统计,不受 --only 影响");
  // MIANYANG-83:schedule-proposal 要拿 sprint 名建议,快照必须带 sprints(此前只留 groupId 的 activeSprints)
  const withSprints = await buildSnapshot({
    cfg,
    ...adapters,
    tracker: { ...adapters.tracker, listSprints: async () => [{ groupId: "g1", name: "V3 FlowEngine", status: "active" }] },
    opts: {}, now: NOW,
  });
  assert.deepEqual(withSprints.sprints, [{ groupId: "g1", name: "V3 FlowEngine", status: "active" }]);
});

test("A5 MIANYANG-37:agent-pi 等 spawn/error 事件 —— error 事件不返回 pid(空 pid 不许当成功)", async () => {
  const EventEmitter = (await import("node:events")).EventEmitter;
  const fake = (emitError) => {
    const child = new EventEmitter();
    child.pid = 777;
    setImmediate(() => (emitError ? child.emit("error", new Error("spawn EINVAL")) : child.emit("spawn")));
    return child;
  };
  const okAgent = createAgent({ agent: { bin: "pi" } }, { spawn: () => fake(false) });
  const r = await okAgent.spawnSession({ sessionId: "dev-1", prompt: "p", cwd: "D:/w" });
  assert.equal(r.pid, 777);

  const badAgent = createAgent({ agent: { bin: "pi" } }, { spawn: () => fake(true) });
  await assert.rejects(() => badAgent.spawnSession({ sessionId: "dev-2", prompt: "p", cwd: "D:/w" }), /EINVAL/);
});

test("A6 MIANYANG-49:一轮 wake-dev 截断到 agent.maxSessions(其余暂缓,下轮再起)", async () => {
  const { capWakeFindings, anotherBossAlive } = await import("./main.mjs");
  const f = (t) => ({ ticket: t, action: "wake-dev", key: `wake-dev:${t}:spec-draft:v1` });
  const list = [f("YPJ-1"), { ticket: "YPJ-2", action: "create-pr" }, f("YPJ-3"), f("YPJ-4"), f("YPJ-5")];
  const r = capWakeFindings(list, 2);
  assert.deepEqual(r.list.map((x) => x.ticket), ["YPJ-1", "YPJ-2", "YPJ-3"]);
  assert.deepEqual(r.dropped.map((x) => x.ticket), ["YPJ-4", "YPJ-5"]);
  assert.equal(capWakeFindings(list, 0).list.filter((x) => x.action === "wake-dev").length, 2, "0/非法回落 2");

  // 单实例:lock 里 pid 活着 → 拒启;自己是同一 pid / 死 pid / 无 lock → 放行
  const dir = mkdtempSync(path.join(tmpdir(), "flow-lock-"));
  const lock = path.join(dir, "boss.lock");
  const cfg = { automation: { boss: { lockFile: lock } } };
  writeFileSync(lock, JSON.stringify({ pid: 999999 }));
  assert.equal(anotherBossAlive(cfg), 0, "死 pid 不算在跑");
  writeFileSync(lock, JSON.stringify({ pid: process.pid }));
  assert.equal(anotherBossAlive(cfg), 0, "自己不算");
  writeFileSync(lock, JSON.stringify({ pid: process.ppid }));
  assert.equal(anotherBossAlive(cfg), process.ppid);
  writeFileSync(lock, "not json");
  assert.equal(anotherBossAlive(cfg), 0);
  // MIANYANG-50:pid 复用(启动时间/脚本对不上)不算在跑
  writeFileSync(
    lock,
    JSON.stringify({ pid: process.ppid, startedAt: new Date(Date.now() - 3_600_000).toISOString(), script: "D:/expected/main.mjs" }),
  );
  assert.equal(anotherBossAlive({ automation: { boss: { lockFile: lock, script: "D:/expected/main.mjs" } } }), 0, "pid 复用不算在跑");
  assert.equal(anotherBossAlive({ automation: {} }), 0);
});

// MIANYANG-47:safeStep —— 单步外呼失败降级为 warning + fallback,不弃整轮
test("MIANYANG-47:safeStep 失败降级记录 warning 并返回 fallback", async () => {
  const { safeStep } = await import("./main.mjs");
  const warnings = [];
  const logs = [];
  const ok = await safeStep((m) => logs.push(m), warnings, "stepA", async () => 42, "fb");
  assert.equal(ok, 42);
  assert.deepEqual(warnings, []);
  const bad = await safeStep((m) => logs.push(m), warnings, "stepB", async () => { throw new Error("挂了"); }, "fb");
  assert.equal(bad, "fb");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /stepB 失败/);
  assert.match(logs[0], /\[warn\] stepB 失败/);
});

// MIANYANG-47:withRoundTimeout —— 卡死轮超时即返(roundTimeout 标记),迟到 reject 被吞
test("MIANYANG-47:withRoundTimeout 超时打标,不触发 unhandled rejection", async () => {
  const { withRoundTimeout } = await import("./main.mjs");
  const stuck = new Promise(() => {});
  const t0 = Date.now();
  await assert.rejects(
    withRoundTimeout(stuck, 30),
    (e) => e.roundTimeout === true && Date.now() - t0 < 5_000,
  );
  // 迟到失败的轮(内部已写过 error 行)不再抛 unhandled
  const late = new Promise((_, rej) => setTimeout(() => rej(new Error("迟到")), 60));
  await assert.rejects(withRoundTimeout(late, 30), (e) => e.roundTimeout === true);
  await new Promise((r) => setTimeout(r, 120));
  // 正常轮直通;无超时(0)不设闸
  assert.equal(await withRoundTimeout(Promise.resolve("ok"), 1_000), "ok");
  assert.equal(await withRoundTimeout(Promise.resolve("ok"), 0), "ok");
});

// MIANYANG-91:PR↔票匹配必须按完整票号 token(YPJ-6 不得吞掉 YPJ-658),票面 gitRefs 的 PR 引用优先
test("91:merged PR 只匹配完整票号 token;带 PR gitRefs 的票优先命中", async () => {
  const cfg = {
    project: "YPJ",
    stages: { todo: "To Do", wip: "In Progress", verify: "QA", manual: "Manual Test", review: "In Review", done: "Done" },
    limits: { staleDays: 3, failedAttemptsStuck: 3 },
    agent: { maxSessions: 2 },
    policy: { auto: ["close-chain"], ask: [], never: ["merge-pr"] },
  };
  const items = [
    { itemId: "i6", number: "YPJ-6", title: "V16 体验上浮", status: "Done", gitRefs: [] },
    { itemId: "i658", number: "YPJ-658", title: "提名线", status: "Done", gitRefs: [] },
    { itemId: "i9", number: "YPJ-9", title: "带 PR 引用", status: "Done", gitRefs: [{ kind: "pr", ref: "632" }] },
  ];
  const prs = [
    { number: 630, state: "MERGED", headRefName: "feat/YPJ-658-dev", title: "YPJ-658: 提名线", headSha: "a" },
    { number: 632, state: "MERGED", headRefName: "some-branch", title: "无票号标题", headSha: "b" },
  ];
  const worktrees = [
    { path: "D:/code/yangzhou-wt-658", branch: "feat/YPJ-658-dev" },
    { path: "D:/code/yangzhou-wt-6", branch: null },
    { path: "D:/code/yangzhou-wt-9", branch: "some-branch" },
  ];
  const adapters = {
    tracker: {
      listTickets: async () => items,
      listSprints: async () => [],
      getItem: async (id) => items.find((i) => i.itemId === id),
      listComments: async () => [],
      listActivity: async () => [],
    },
    vcs: {
      listPrs: async () => prs,
      listWorktrees: async () => worktrees,
      listRemoteBranches: async () => [],
      branchFiles: async () => [],
    },
    runner: { snapshot: async () => ({ lockAlive: true, lastActivityMs: NOW, idleCount: 0, latestByTicket: {} }) },
  };
  const snap = await buildSnapshot({ cfg, ...adapters, opts: {}, now: NOW });
  const nums = snap.tickets.map((t) => t.number);
  assert.ok(nums.includes("YPJ-658"), "feat/YPJ-658-dev + 残留 worktree 必须匹配到 YPJ-658(收尾第 5 步才补得起来)");
  assert.ok(!nums.includes("YPJ-6"), "YPJ-6 不得被 feat/YPJ-658-dev 吃掉");
  assert.ok(nums.includes("YPJ-9"), "票面 gitRefs pr=632 优先命中,标题/分支不必含票号");
  });

// MIANYANG-91:worktree 只剩未跟踪文件时 --force 一次;有已跟踪改动则如实报错
test("91:worktreeRemove 只对未跟踪文件兜底 --force,已跟踪改动不吞", async () => {
  const calls = [];
  const make = (porcelain) => createVcs(
    { vcs: { repo: "o/r", repoRoot: "D:/repo" } },
    {
      exec: async (cmd, args) => {
        calls.push(args);
        const isStatus = args.includes("status");
        const isRemove = args.includes("remove");
        if (isRemove && !args.includes("--force")) throw new Error("fatal: contains modified or untracked files, use --force");
        if (isStatus) return { stdout: porcelain };
        return { stdout: "" };
      },
    },
  );
  await make("?? NUL\n").worktreeRemove("D:/wt-1");
  assert.ok(calls.some((a) => a.includes("remove") && a.includes("--force")), "未跟踪文件 → 重试 --force");

  calls.length = 0;
  await assert.rejects(() => make(" M src/a.kt\n?? NUL\n").worktreeRemove("D:/wt-2"), /--force/);
  assert.ok(!calls.some((a) => a.includes("remove") && a.includes("--force")), "有已跟踪改动 → 不 --force");
});

// MIANYANG-93:出口路由 —— 必须处理的告警走 webhook(私信),例行告警留频道
test("93:webhookCategories 命中 → 只打 webhook;未命中 → 只打 bot 频道;未配则 urgent 退回 channelOps", async () => {
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(url);
    return { ok: true, json: async () => ({ ok: true, ts: "1.1" }) };
  };
  const mk = (notify) => createNotifier(
    { notify: { channelOps: "C_OPS", ...notify } },
    { tokens: { botToken: "xoxb-test" }, fetch: fakeFetch, readFile: () => "https://hooks.slack.test/abc" },
  );
  const routed = mk({ webhookCategories: ["urgent"], webhookFile: "D:/x" });
  const u = await routed.send({ category: "urgent", text: "x" });
  assert.equal(u.via, "webhook");
  assert.deepEqual(calls, ["https://hooks.slack.test/abc"], "urgent 只打 webhook,不调 slack.com");
  calls.length = 0;
  const a = await routed.send({ category: "alert", text: "y" });
  assert.equal(a.via, "slack");
  assert.equal(calls[0], "https://slack.com/api/chat.postMessage", "例行告警只打 bot 频道");

  calls.length = 0;
  const plain = mk({});
  const p = await plain.send({ category: "urgent", text: "z" });
  assert.equal(p.via, "slack", "未配 webhookCategories 时 urgent 退回 channelOps");
});

test("93:alertCategory 按 substate 分档(可配覆盖)", async () => {
  const { alertCategory, DEFAULT_URGENT_SUBSTATES } = await import("./adapters/notify-slack.mjs");
  for (const s of DEFAULT_URGENT_SUBSTATES) assert.equal(alertCategory({}, s), "urgent", `${s} 必须走私信`);
  assert.equal(alertCategory({}, "degraded"), "alert");
  assert.equal(alertCategory({}, "pipeline-idle"), "alert");
  assert.equal(alertCategory({ notify: { urgentSubstates: ["degraded"] } }, "degraded"), "urgent", "配置可覆盖默认清单");
});

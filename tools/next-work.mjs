#!/usr/bin/env node
// 取活扫描(2026-12-19 用户拍板落地)—— 一次拿全 workflow.md §11 三表 + §11.1 七源,按优先级给出下一步动作。
// 设计真相源:docs/agent/workflow.md §11/§11.1/§11.2;只读,不碰票、不碰 git(动作以可复制命令形式给出)。
// 数据源:REST(yz 后端)+ `gh`(PR 冲突/CI/已合)+ `git ls-remote`(远端分支是否已删)。
import { execFile } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** 两位开发 agent 的固定成员名(仓内约定;wake-watcher 的 AGENTS 同源)。 */
export const AGENT_NAMES = ["老大", "老二"];

/** 优先级顺序(2026-12-19 用户拍板):别人在等我 > 会静默卡死 > 只能等人的提案。 */
export const SOURCE_ORDER = [
  "ci-red",
  "qa-failed",
  "manual-test-fail",
  "merged-unclosed",
  "pr-conflict",
  "manual-test-pass",
  "mine-progress",
  "mine-todo",
  "main-behind",
  "proposal-backlog",
  "proposal-unassigned",
];

/** 失败类 check 结论(GitHub CheckRun.conclusion / StatusContext.state)。 */
const FAILED_CONCLUSIONS = new Set([
  "FAILURE",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "ERROR",
]);
const PENDING_STATES = new Set(["QUEUED", "IN_PROGRESS", "PENDING", "WAITING", "REQUESTED"]);

// ---------- 纯函数(单测覆盖) ----------

/** 解析参数;未知开关**显式报错**(A123:CLI 对未知开关静默忽略,坑过一整轮)。 */
export function parseArgs(argv) {
  const out = { as: null, server: null, json: false, limit: 3, repo: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const take = () => {
      const v = argv[++i];
      if (v == null || v.startsWith("--")) throw new Error(`${a} 缺少取值`);
      return v;
    };
    if (a === "--as") out.as = take();
    else if (a === "--server") out.server = take();
    else if (a === "--repo") out.repo = take();
    else if (a === "--limit") out.limit = Number(take());
    else if (a === "--json") out.json = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`未知参数:${a}(见 --help)`);
  }
  if (!out.help && !out.as) throw new Error("必须显式 --as 老大|老二(CLI 登录用户可能叫 me,不能靠 session 推断)");
  return out;
}

/** 分支名提票号(仓内分支约定恒带 YPJ-\d+)。 */
export function prTicket(branch) {
  const m = /YPJ-\d+/.exec(String(branch ?? ""));
  return m ? m[0] : null;
}

/** statusCheckRollup → {failed:[name], pending:[name]}(失败 + 未完成分开报,失败优先)。 */
export function checkState(rollup) {
  const failed = [];
  const pending = [];
  for (const c of rollup ?? []) {
    const name = c.name ?? c.context ?? "(unnamed)";
    if (c.__typename === "StatusContext") {
      if (c.state === "FAILURE" || c.state === "ERROR") failed.push(name);
      else if (PENDING_STATES.has(c.state)) pending.push(name);
      continue;
    }
    if (c.status !== "COMPLETED") {
      if (PENDING_STATES.has(c.status)) pending.push(name);
      continue;
    }
    if (FAILED_CONCLUSIONS.has(c.conclusion)) failed.push(name);
  }
  return { failed, pending };
}

/** 谁负责这张票 = activity 里最后一次 assigned/reassigned 落到某个 agent 名下(跳过 Runner 改派到「用户」)。 */
export function responsibleAgent(activity) {
  const rows = (activity ?? [])
    .filter((a) => (a.kind === "assigned" || a.kind === "reassigned") && AGENT_NAMES.includes(a.newValue))
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return rows.length ? rows[rows.length - 1].newValue : null;
}

/** 最近一次进入某状态的时刻(ISO 串,无则 null)。 */
export function lastStatusChangeInto(activity, status) {
  const rows = (activity ?? [])
    .filter((a) => a.kind === "status_changed" && a.newValue === status)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return rows.length ? rows[rows.length - 1].createdAt : null;
}

/** 票分支名:activity 里 github_branch_created 的 newValue(形如 `分支 feat/YPJ-1-x(jcwhmn/yangzhou)`)。 */
export function branchOf(activity) {
  const rows = (activity ?? []).filter((a) => a.kind === "github_branch_created" && a.newValue);
  if (!rows.length) return null;
  const m = /(?:分支\s+)?([A-Za-z0-9._/\-]*YPJ-\d+[A-Za-z0-9._/\-]*)/.exec(String(rows[rows.length - 1].newValue));
  return m ? m[1] : null;
}

/** 最近一次状态迁移(old→new),用于判「QA 打回」。 */
export function lastStatusChange(activity) {
  const rows = (activity ?? [])
    .filter((a) => a.kind === "status_changed")
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return rows.length ? rows[rows.length - 1] : null;
}

const RUNNER_PREFIX = "[QA Runner]";
const isRunnerComment = (c) => String(c?.body ?? "").startsWith(RUNNER_PREFIX);

/** 最新一条**非 Runner** 评论(Runner 与人共用同一账号,只能靠正文前缀区分)。 */
export function latestHumanComment(comments) {
  const rows = (comments ?? [])
    .filter((c) => !isRunnerComment(c))
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return rows.length ? rows[rows.length - 1] : null;
}

/** 人话判定:通过 / 打回 / 等(只认**进入 Manual Test 之后**的那条,旧评论不算)。 */
export function manualTestVerdict(comments, sinceIso) {
  const last = latestHumanComment(comments);
  if (!last || !sinceIso) return { verdict: "waiting", comment: last };
  if (String(last.createdAt) < String(sinceIso)) return { verdict: "waiting", comment: last };
  const body = String(last.body ?? "");
  if (/通过/.test(body)) return { verdict: "pass", comment: last };
  if (/打回|失败|复现/.test(body)) return { verdict: "fail", comment: last };
  return { verdict: "waiting", comment: last };
}

const estText = (it) => {
  if (it.estimateValue == null || !it.estimateUnit) return "-";
  const unit = { hour: "h", day: "d", week: "w" }[it.estimateUnit] ?? it.estimateUnit;
  return `${it.estimateValue}${unit}`;
};

/**
 * 七源 → 有序清单。details 只对「需要活动流/评论」的票查(in/around 手工测试与 In Progress)。
 * 返回 [{rank, source, ticket, projectKey, itemId, status, assignee, owner, action, detail, cmd}]
 */
export function buildFindings(input) {
  const { member, items, details = {}, openPrs = [], mergedPrs = [], remoteBranchExists = () => null, mainBehind = null, mainWorktree = null } = input;
  const byNumber = new Map(items.map((i) => [i.number, i]));
  const findings = [];
  const detailOf = (no) => details[no] ?? { activity: [], comments: [] };
  const ownerOf = (no) => responsibleAgent(detailOf(no).activity) ?? byNumber.get(no)?.assignee ?? null;

  const push = (f) => findings.push(f);

  // 1. CI 红(open PR)
  for (const pr of openPrs) {
    const ticket = prTicket(pr.headRefName);
    if (!ticket || pr.isDraft) continue;
    const st = checkState(pr.statusCheckRollup);
    if (st.failed.length === 0) continue;
    const it = byNumber.get(ticket);
    push({
      source: "ci-red",
      ticket,
      projectKey: it?.projectKey ?? null,
      itemId: it?.itemId ?? null,
      status: it?.status ?? null,
      owner: ownerOf(ticket),
      action: `修 CI 红:gh run view --log-failed(${st.failed.join("/")} 失败),推同分支,票留 In Review`,
      detail: `PR #${pr.number} ${pr.headRefName}`,
      cmd: `gh pr checks ${pr.number} && gh run view --log-failed`,
    });
  }

  // 2/3. 我名下被退回:QA 打回 / 用户手测打回
  for (const it of items) {
    if (it.status !== "In Progress" && it.status !== "Manual Test") continue;
    if (ownerOf(it.number) !== member) continue;
    const d = detailOf(it.number);
    if (it.status === "Manual Test") {
      const since = lastStatusChangeInto(d.activity, "Manual Test");
      const v = manualTestVerdict(d.comments, since);
      if (v.verdict === "fail") {
        push({
          source: "manual-test-fail",
          ticket: it.number,
          projectKey: it.projectKey,
          itemId: it.itemId,
          status: it.status,
          owner: member,
          action: "按用户复现步骤修 → 搬回 In Progress 并置顶 → 回 §6",
          detail: String(v.comment?.body ?? "").split("\n")[0].slice(0, 120),
          cmd: `yz items move ${it.number} "In Progress"`,
        });
      } else if (v.verdict === "pass") {
        push({
          source: "manual-test-pass",
          ticket: it.number,
          projectKey: it.projectKey,
          itemId: it.itemId,
          status: it.status,
          owner: member,
          action: "用户已「通过」→ 建 PR(--base main --head 本票分支)",
          detail: String(v.comment?.body ?? "").split("\n")[0].slice(0, 120),
          cmd: `gh pr create --base main --head ${branchOf(d.activity) ?? "<本票分支>"} --title "${it.number}: …" --body-file <body>`,
        });
      }
      continue;
    }
    const last = lastStatusChange(d.activity);
    const runnerFailed = (d.comments ?? []).some((c) => isRunnerComment(c) && /验证失败/.test(String(c.body)));
    if (last?.newValue === "In Progress" && last?.oldValue === "Manual Test") {
      push({
        source: "manual-test-fail",
        ticket: it.number,
        projectKey: it.projectKey,
        itemId: it.itemId,
        status: it.status,
        owner: member,
        action: "用户手测打回(票已回 In Progress)→ 按复现步骤修,验证绿后重推 → move QA",
        detail: "activity: Manual Test → In Progress",
        cmd: `yz items show ${it.number}`,
      });
      continue;
    }
    if (last?.newValue === "In Progress" && last?.oldValue === "QA") {
      push({
        source: "qa-failed",
        ticket: it.number,
        projectKey: it.projectKey,
        itemId: it.itemId,
        status: it.status,
        owner: member,
        action: "QA 打回,最高优先级返工(读 Runner 失败输出 → 修 → 重推 → move QA)",
        detail: runnerFailed ? "Runner comment: 验证失败" : "activity: QA → In Progress",
        cmd: `yz items show ${it.number}`,
      });
      continue;
    }
    push({
      source: "mine-progress",
      ticket: it.number,
      projectKey: it.projectKey,
      itemId: it.itemId,
      status: it.status,
      owner: member,
      action: "继续推进(§6 五步),或交付:验证绿 → commit → push → 票面清单 → move QA",
      detail: runnerFailed ? "Runner comment: 验证失败(但未回 In Progress?)" : "自家在飞",
      cmd: `yz items show ${it.number}`,
    });
  }

  // 4. 已合并未收尾(票没 Done,或远端分支还在)
  for (const pr of mergedPrs) {
    const ticket = prTicket(pr.headRefName);
    if (!ticket) continue;
    const it = byNumber.get(ticket);
    const stuckStatus = it && it.status !== "Done" && it.status !== "Cancelled";
    const branchAlive = pr.branchAlive ?? remoteBranchExists(pr.headRefName);
    if (!stuckStatus && !branchAlive) continue;
    const why = [stuckStatus && `票仍 ${it?.status}`, branchAlive && "远端分支未删"].filter(Boolean).join(" + ");
    // 票不在 board/backlog(已 Done 且被回收站或别的 sprint 藏住)时也能收尾:分支检测照报
    push({
      source: "merged-unclosed",
      ticket,
      projectKey: it?.projectKey ?? null,
      itemId: it?.itemId ?? null,
      status: it?.status ?? null,
      owner: ownerOf(ticket),
      action: `§10 收尾四步:main 拉取 → 删远端分支 → 等 webhook 推 Done(否则兜底 move)→ 扫父票`,
      detail: `PR #${pr.number} 已合(${String(pr.mergedAt).slice(0, 10)});${why}`,
      cmd: `git switch main && git pull --ff-only && git push origin --delete ${pr.headRefName}`,
    });
  }

  // 5. PR 冲突
  for (const pr of openPrs) {
    if (pr.mergeable !== "CONFLICTING") continue;
    const ticket = prTicket(pr.headRefName);
    push({
      source: "pr-conflict",
      ticket,
      projectKey: byNumber.get(ticket)?.projectKey ?? null,
      itemId: byNumber.get(ticket)?.itemId ?? null,
      status: byNumber.get(ticket)?.status ?? null,
      owner: ticket ? ownerOf(ticket) : null,
      action: "rebase origin/main 解冲突 → 验证 → push(票状态不动)",
      detail: `PR #${pr.number} ${pr.headRefName} CONFLICTING`,
      cmd: `git fetch origin && git rebase origin/main`,
    });
  }

  // 6. 我的 To Do(当前 sprint 板内,boardOrder 序)
  const mineTodo = items
    .filter((i) => i.status === "To Do" && i.assignee === member)
    .sort((a, b) => (a.boardOrder ?? 1e9) - (b.boardOrder ?? 1e9) || a.number.localeCompare(b.number, undefined, { numeric: true }));
  const onBoard = mineTodo.filter((i) => i.onBoard);
  for (const [idx, it] of onBoard.entries()) {
    push({
      source: "mine-todo",
      ticket: it.number,
      projectKey: it.projectKey,
      itemId: it.itemId,
      status: it.status,
      owner: member,
      action: idx === 0 ? "取活开工(§6:分支经 yz 建、spec 先行)" : "排队中的自己的 To Do(不跳序)",
      detail: `${it.sprintName ?? "无 sprint"} · 预估 ${estText(it)}`,
      cmd: `yz items branch ${it.number} feat/${it.number}-… --base main`,
    });
  }

  // 7/8. 提案(需人拍板):我的 backlog / 未指派的板上 To Do
  const proposals = [
    {
      source: "proposal-backlog",
      list: mineTodo.filter((i) => !i.onBoard),
      why: "本人 backlog To Do",
      action: "提案给用户,等一句「拉进来」再取",
    },
    {
      source: "proposal-unassigned",
      list: items.filter((i) => i.status === "To Do" && !i.assignee && i.onBoard),
      why: "板上未指派 To Do",
      action: "提案给用户(派工),可先做不入库的准备工作",
    },
  ];
  for (const p of proposals) {
    for (const it of p.list.slice(0, input.limit ?? 3)) {
      push({
        source: p.source,
        ticket: it.number,
        projectKey: it.projectKey,
        itemId: it.itemId,
        status: it.status,
        owner: it.assignee ?? null,
        action: p.action,
        detail: `${it.sprintName ?? "无 sprint"} · 预估 ${estText(it)}`,
        cmd: `yz items show ${it.number}`,
      });
    }
  }

  // 9. 本地 main 落后(§10 收尾第 1 步;也会让「祖先链检查」失真,属可自主的维护项)
  if (mainBehind > 0) {
    push({
      source: "main-behind",
      ticket: null,
      projectKey: null,
      itemId: null,
      status: null,
      owner: null,
      action: `拉 main(§10 收尾第 1 步);main 的检出目录${mainWorktree ? `是 ${mainWorktree}` : "需 git worktree list 自查"}`,
      detail: `本地 main 落后 origin/main ${mainBehind} 个 commit`,
      cmd: mainWorktree ? `git -C "${mainWorktree}" pull --ff-only` : "git switch main && git pull --ff-only",
    });
  }

  // 排序 = 源序,同源内保持采集序
  const order = new Map(SOURCE_ORDER.map((s, i) => [s, i]));
  findings.sort((a, b) => (order.get(a.source) ?? 99) - (order.get(b.source) ?? 99));
  return findings.map((f, i) => ({ rank: i + 1, ...f }));
}

/** 我名下正等用户手测的票(没有 verdict 就不进清单,但要进「无动作」区计数——handoff 要写这个数)。 */
export function waitingManualTests(items, details, member) {
  return items
    .filter((i) => i.status === "Manual Test")
    .filter((i) => (responsibleAgent(details[i.number]?.activity) ?? i.assignee) === member)
    .map((i) => i.number);
}

/** 人读输出。quiet 段 = 「无动作」区(QA 列/Runner 计数、open PR 数、本地 main 落后)。 */
export function formatReport(findings, meta) {
  const lines = [];
  const acting = findings.filter((f) => !f.source.startsWith("proposal-"));
  const proposals = findings.filter((f) => f.source.startsWith("proposal-"));
  lines.push(
    `=== 取活扫描(${meta.member})· ${acting.length} 项待处理 · ${meta.scannedAt} ===`,
  );
  if (acting.length === 0) lines.push("(无)");
  for (const f of acting) {
    const tag = f.ticket ?? "(无票)";
    lines.push(`[${f.rank}] ${f.source.padEnd(18)} ${tag}${f.status ? ` (${f.status})` : ""}${f.owner && f.owner !== meta.member ? ` · 归属 ${f.owner}` : ""}`);
    if (f.detail) lines.push(`    现状: ${f.detail}`);
    lines.push(`    动作: ${f.action}`);
    if (f.cmd) lines.push(`    命令: ${f.cmd}`);
  }
  if (proposals.length) {
    lines.push(`--- 提案(需人拍板,未决定前先做第 7 源可自主的)---`);
    for (const f of proposals) lines.push(`[${f.rank}] ${f.source.padEnd(18)} ${f.ticket} — ${f.detail}`);
  }
  lines.push("--- 无动作(计数)---");
  const waiting = meta.waitingManual ?? [];
  lines.push(
    `等用户手测 ${waiting.length} 张${waiting.length ? `(${waiting.join(", ")})` : ""} · QA 列 ${meta.qaCount} 张(归 Runner)· In Review ${meta.inReview ?? 0} 张(CI 绿即等合并)· open PR ${meta.openPrCount} 个 · 本地 main 落后 ${meta.mainBehind ?? "?"} 个 commit · 通知未读 ${meta.unread ?? "?"}`,
  );
  lines.push("维护项(§11.1 第 7 源,可自主):PR 巡检 / 台账补录 / 下票预研 —— 上面没有其它活时做这个,别空转");
  return lines.join("\n");
}

// ---------- IO(不在单测范围) ----------

const credFileFor = (port) => path.join(homedir(), ".yangzhou", "sessions", `localhost-${port}.json`);
const portOf = (server) => {
  if (!server) return 8080;
  const m = /:(\d+)$/.exec(server);
  return m ? Number(m[1]) : 8080;
};

function loadCred(serverOverride) {
  const file = credFileFor(portOf(serverOverride));
  if (!existsSync(file)) throw new Error(`找不到会话凭据 ${file}(先 yz login)`);
  const c = JSON.parse(readFileSync(file, "utf8"));
  const server = serverOverride ?? c.server;
  if (!c.token) throw new Error(`${file} 缺 token`);
  return { server, token: c.token };
}

function makeApi({ server, token }) {
  return async (p) => {
    const r = await fetch(new URL(p, server), {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!r.ok) throw new Error(`GET ${p} → ${r.status}`);
    return r.json();
  };
}

function ghJson(args) {
  return new Promise((resolve, reject) => {
    execFile("gh", args, { timeout: 20_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout) =>
      err ? reject(new Error(`gh ${args.join(" ")}: ${String(err.message).split("\n")[0]}`)) : resolve(JSON.parse(stdout || "[]")),
    );
  });
}

function remoteBranchExists(branch) {
  return new Promise((resolve) => {
    execFile("git", ["ls-remote", "--exit-code", "origin", branch], { timeout: 15_000, windowsHide: true }, (err) =>
      resolve(err ? (err.code === 2 ? false : null) : true),
    );
  });
}

/** main 的检出目录(worktree 共用时,别在本目录里 switch/pull);没有检出则 null。 */
function mainWorktree() {
  return new Promise((resolve) => {
    execFile("git", ["worktree", "list", "--porcelain"], { timeout: 10_000, windowsHide: true }, (err, stdout) => {
      if (err) return resolve(null);
      let cur = null;
      for (const line of String(stdout).split("\n")) {
        if (line.startsWith("worktree ")) cur = line.slice("worktree ".length).trim();
        else if (line.trim() === "branch refs/heads/main") return resolve(cur);
      }
      resolve(null);
    });
  });
}

function mainBehind() {
  return new Promise((resolve) => {
    execFile("git", ["rev-list", "--count", "main..origin/main"], { timeout: 10_000, windowsHide: true }, (err, stdout) =>
      resolve(err ? null : Number(String(stdout).trim())),
    );
  });
}

async function collect(api, opts) {
  const members = await api("/api/members");
  if (!members.some((m) => m.displayName === opts.as)) {
    throw new Error(`成员 ${opts.as} 不存在;可选:${members.map((m) => m.displayName).join(" / ")}`);
  }
  const projects = await api("/api/projects");
  const perProject = await Promise.all(
    projects.map(async (p) => {
      const [board, backlog] = await Promise.all([
        api(`/api/projects/${p.key}/board`).catch(() => ({ items: [] })),
        api(`/api/projects/${p.key}/backlog`).catch(() => []),
      ]);
      return { key: p.key, board: board.items ?? [], backlog: backlog ?? [] };
    }),
  );
  const items = [];
  for (const { key, board, backlog } of perProject) {
    for (const [list, isBoard] of [
      [board, true],
      [backlog, false],
    ]) {
      for (const it of list) {
        items.push({
          projectKey: key,
          itemId: it.itemId,
          number: it.number,
          status: it.status,
          assignee: it.assignee ?? null,
          sprintName: it.sprintName ?? null,
          boardOrder: it.boardOrder ?? null,
          estimateValue: it.estimateValue ?? null,
          estimateUnit: it.estimateUnit ?? null,
          parentItemId: it.parentItemId ?? null,
          onBoard: isBoard,
        });
      }
    }
  }
  return items;
}

async function collectPrs() {
  const warn = [];
  let openPrs = [];
  let mergedPrs = [];
  try {
    openPrs = await ghJson([
      "pr",
      "list",
      "--state",
      "open",
      "--limit",
      "50",
      "--json",
      "number,headRefName,mergeable,statusCheckRollup,isDraft,title",
    ]);
    mergedPrs = await ghJson(["pr", "list", "--state", "merged", "--limit", "15", "--json", "number,headRefName,mergedAt"]);
  } catch (e) {
    warn.push(`gh 不可用,PR 三源(CI红/已合未收尾/冲突)本轮跳过:${e.message}`);
  }
  return { openPrs, mergedPrs, warn };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`用法: node D:/code/mianyang/tools/next-work.mjs --as <老大|老二> [--server http://localhost:8081] [--json] [--limit 3] [--repo owner/name]
  只读扫描 workflow §11 三表 + §11.1 七源,按优先级输出「下一动作」;不自动改票/改 git。`);
    return;
  }
  const api = makeApi(loadCred(opts.server));
  const items = await collect(api, opts);
  const { openPrs, mergedPrs, warn } = await collectPrs();

  // 只对可能需要活动流/评论的票查详情(PR 相关票 + 我名下的 In Progress/Manual Test)
  const needDetail = new Set();
  for (const pr of [...openPrs, ...mergedPrs]) {
    const t = prTicket(pr.headRefName);
    if (t) needDetail.add(t);
  }
  // 手测票的票面 assignee 是「用户」(Runner 改派),所以这里**不能**按 assignee 过滤;
  // 归属要靠 activity(见 responsibleAgent),否则会漏掉「我开发、用户手测」的票。
  for (const it of items) {
    if (it.status === "In Progress" || it.status === "Manual Test") needDetail.add(it.number);
  }
  const details = {};
  await Promise.all(
    [...needDetail].map(async (no) => {
      const it = items.find((i) => i.number === no);
      if (!it) return;
      const [activity, comments] = await Promise.all([
        api(`/api/items/${it.itemId}/activity`).catch((e) => {
          console.error(`[next-work] ${no} activity 拉取失败(该票归属判定会退化):${e.message}`);
          return [];
        }),
        api(`/api/items/${it.itemId}/comments`).catch((e) => {
          console.error(`[next-work] ${no} comments 拉取失败:${e.message}`);
          return [];
        }),
      ]);
      details[no] = { activity, comments };
    }),
  );

  // 已合并票大多已不在 board/backlog → 用 search 补齐,才能判「票仍 Non-Done(webhook 没推)」
  for (const pr of mergedPrs) {
    const ticket = prTicket(pr.headRefName);
    if (!ticket || items.some((i) => i.number === ticket)) continue;
    try {
      const hits = await api(`/api/search?q=${encodeURIComponent(ticket)}`);
      const hit = (hits ?? []).find((h) => h.number === ticket);
      if (!hit) continue;
      const full = await api(`/api/items/${hit.itemId}`);
      items.push({
        projectKey: hit.projectKey,
        itemId: full.itemId,
        number: full.number,
        status: full.status,
        assignee: full.assignee ?? null,
        sprintName: full.sprintName ?? null,
        boardOrder: null,
        estimateValue: full.estimateValue ?? null,
        estimateUnit: full.estimateUnit ?? null,
        parentItemId: full.parentItemId ?? null,
        onBoard: false,
      });
    } catch {
      /* 补不齐就只靠远端分支判定 */
    }
  }

  const branchCache = new Map();
  const branchExists = (b) => {
    if (!branchCache.has(b)) branchCache.set(b, remoteBranchExists(b));
    return branchCache.get(b);
  };
  const mergedWithBranch = [];
  for (const pr of mergedPrs.slice(0, 10)) mergedWithBranch.push({ ...pr, branchAlive: await branchExists(pr.headRefName) });

  const behind = await mainBehind();
  const mainWt = await mainWorktree();
  const unread = await api("/api/notifications").then((n) => (n ?? []).filter((x) => !x.read).length).catch(() => null);

  const findings = buildFindings({
    member: opts.as,
    items,
    details,
    openPrs,
    mergedPrs: mergedWithBranch,
    mainBehind: behind,
    mainWorktree: mainWt,
    limit: opts.limit,
  });

  const meta = {
    member: opts.as,
    scannedAt: new Date().toISOString().slice(11, 16),
    qaCount: items.filter((i) => i.status === "QA").length,
    inReview: items.filter((i) => i.status === "In Review").length,
    openPrCount: openPrs.length,
    mainBehind: behind,
    unread,
    waitingManual: waitingManualTests(items, details, opts.as),
  };
  if (warn.length) console.error(warn.join("\n"));
  if (opts.json) console.log(JSON.stringify({ findings, meta }, null, 2));
  else console.log(formatReport(findings, meta));
}

if (process.argv[1] && import.meta.url === new URL(`file:///${process.argv[1].replace(/\\/g, "/")}`).href) {
  main().catch((e) => {
    // 不用 process.exit(1):子进程(git/gh)回调未收敛时会触发 libuv 断言
    console.error(`[next-work] 失败:${e.message}`);
    process.exitCode = 1;
  });
}
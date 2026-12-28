#!/usr/bin/env node
// YPJ-481(spec 0292):QA Runner 主循环。确定性:轮询 QA 票 → 切分支 → 重建 test → 跑清单 → 回写。
// 用法:node script/qa-runner/main.mjs [--once] [--dry-run] [--interval <ms>]
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { YzApi } from "./api.mjs";
import { portBusy, rebuildTest, waitHealthy } from "./build.mjs";
import { parseChecklist } from "./checklist.mjs";
import { loadConfig } from "./config.mjs";
import { branchDiffEmpty, checkoutDetached, diffStat, fetchPrune, hasOpenPr, headFullSha, headSha, remoteBranchExists } from "./git.mjs";
import { buildHandoff, handoffSha, readConclusion, truncateLines } from "./handoff.mjs";
import { fetchVersion, prepMt } from "./mt.mjs";
import { pidAlive, waitUnlocked } from "./lock.mjs";
import { notify } from "./notify.mjs";
import { run } from "./proc.mjs";
import { buildQueue, pickRunnable, recordEnvFailure } from "./queue.mjs";
import { acquireLock, releaseLock } from "./singleton.mjs";
import { bumpAnomaly, cachedSteps, loadState, markDone, markStep, saveState } from "./state.mjs";
import { resetTestDb, runApiHttp, runE2e } from "./verify.mjs";
import { ACTION, decide } from "./verdict.mjs";
import { anomalyComment, createPr, failureComment, prBody, successComment, zeroDiffComment } from "./writeback.mjs";

const MANUAL = "Manual Test";
const IN_PROGRESS = "In Progress";
const DONE = "Done";
// YPJ-547(spec 0318):同一票同类动作异常连续达此时 → 停手回派 In Progress
const ANOMALY_LIMIT = 2;

const argv = process.argv.slice(2);
const once = argv.includes("--once");
const dryRun = argv.includes("--dry-run");
// MIANYANG-74:MT lane 执行流等交接契约(MIANYANG-75)落地,门关时不拾票不哑跑
const mtEnabled = argv.includes("--mt");
const intervalArg = argv.indexOf("--interval");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

/** YPJ-527(spec 0314):控制台行时间前缀——给人看的本地时刻;run.log 仍走 UTC ISO（机器比对）。 */
const ts = () => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
const qlog = (msg) => console.log(`[qa] ${ts()} ${msg}`);
const qerr = (msg) => console.error(`[qa] ${ts()} ${msg}`);

// YPJ-509(spec 0299)/YPJ-528(spec 0315):环境故障记账,进程生命周期(重启即清,跨进程仍可重试)。
// Map<itemId,{attempts,nextAt}>:退避未到期不拾起,3 次重试(1/3/9 分钟)耗尽才拉黑。
// 必须模块顶层:alertEnv 是模块级函数,退避记账 Map 按 lane 分(lane.attempted),不再用模块级单 Map

async function main() {
  const cfg = loadConfig();
  if (intervalArg > -1) cfg.pollIntervalMs = Number(argv[intervalArg + 1]);
  const api = new YzApi(cfg);

  // MIANYANG-74:全局单实例 worker.lock(进程生命周期)——活实例拒双开;死 PID 覆写自愈;退出时清自己的锁
  const workerLock = path.join(cfg.lanes.qa.runsDir, "worker.lock");
  const acquired = acquireLock(workerLock, process.pid, pidAlive);
  if (!acquired.ok) {
    qerr(`Worker 已在运行(PID ${acquired.owner}),拒绝双开`);
    process.exit(1);
  }

  // 每 lane 一套独立运行态:状态文件/退避记账/心跳/忙碌标记互不串(心跳按 lane 分别记,MT 卡死也要告警)
  const lanes = {};
  for (const [name, lc] of Object.entries(cfg.lanes)) {
    lanes[name] = {
      name,
      statusName: lc.statusName,
      repoRoot: lc.repoRoot,
      apiUrl: lc.apiUrl, // MT prep 的 /api/version 探针打这个基址(不是 tracker 的 8080)
      runsDir: lc.runsDir,
      busy: false,
      busySince: 0,
      lastBeat: Date.now(),
      attempted: new Map(),
      state: loadState(lc.runsDir),
    };
  }
  const activeLanes = mtEnabled ? Object.values(lanes) : [lanes.qa];
  const state = lanes.qa.state; // QA lane 状态沿用旧入口(向后兼容既有 state.json 语义)
  const me = await api.request("GET", "/api/members/me");
  const project = await api.project(cfg.project);
  const statusId = (name) => {
    const hit = project.statuses.find((s) => s.name === name);
    if (!hit) throw new Error(`项目 ${cfg.project} 无状态列「${name}」`);
    return hit.statusId;
  };
  qlog(`账号 ${me.displayName} · 项目 ${cfg.project} · ${cfg.baseUrl}${dryRun ? " · DRY-RUN" : ""} · lane=${activeLanes.map((l) => l.name).join("+")}`);

  // YPJ-562(spec 0331):空转心跳 —— 无票可拾时每 5 分钟一行,活着一眼可见
  const IDLE_BEAT_MS = 5 * 60_000;
  // MIANYANG-79:空闲 lane 节拍刷新自己的心跳文件(另一 lane 长任务期间也不误报);busy lane 不刷 = 卡死可判
  const idleBeatTimer = setInterval(() => beatIdleLanes(activeLanes), IDLE_BEAT_MS);
  idleBeatTimer.unref?.();

  for (;;) {
    // MIANYANG-74:扫板一次,双 lane 各建各的队;扫板在单票 try 之外(YPJ-558) —— fetch 抖动记日志进下一轮
    let scan = null;
    try {
      scan = await scanBoard(api, cfg, activeLanes, me.displayName);
    } catch (e) {
      qerr(`扫板失败,本轮跳过:${e.message ?? e}`);
      if (once) break;
      await sleep(cfg.pollIntervalMs);
      continue;
    }

    // MIANYANG-79:每轮扫板后给所有 active lane 落一次心跳(空转/轮询也是活着)
    for (const lane of activeLanes) beatLane(lane, { busy: lane.busy, note: "poll" });

    // lane 内严格串行(busy 不拾),lane 间 async 并发(并发 1+1)
    for (const lane of activeLanes) {
      if (lane.busy && Date.now() - lane.lastBeat >= IDLE_BEAT_MS) {
        qlog(`lane ${lane.name} 执行中(${Math.round((Date.now() - lane.busySince) / 60_000)}min)…`);
        lane.lastBeat = Date.now();
      }
    }
    const picked = pickLaneJobs(activeLanes, scan);
    for (const { lane } of picked) {
      lane.busy = true;
      lane.busySince = Date.now();
      lane.lastBeat = Date.now();
      beatLane(lane, { busy: true, note: "pick" });
    }
    const jobs = picked.map(({ lane, row }) =>
      runLaneRow({ api, cfg, lane, row, me, statusId })
        .catch(() => {})
        .finally(() => {
          lane.busy = false;
          beatLane(lane, { busy: false, note: "done" });
        }),
    );

    if (jobs.length > 0) await Promise.allSettled(jobs);
    else if (Date.now() - Math.max(...activeLanes.map((l) => l.lastBeat)) >= IDLE_BEAT_MS) {
      qlog("idle poll…");
      for (const lane of activeLanes) lane.lastBeat = Date.now();
    }
    for (const lane of activeLanes) saveState(lane.runsDir, lane.state);
    if (once) break;
    await sleep(cfg.pollIntervalMs);
  }
  clearInterval(idleBeatTimer);
  for (const lane of activeLanes) saveState(lane.runsDir, lane.state);
}

/** MIANYANG-79:每 lane 心跳落各自 runsDir,supervise 按 lane 判停。 */
export function laneHeartbeatFile(lane) {
  return path.join(lane.runsDir, "heartbeat.log");
}

/** MIANYANG-79:向 lane 心跳文件追加一行(有进展才写;失败不阻断 lane)。 */
export function beatLane(lane, { now = Date.now(), busy = Boolean(lane?.busy), note = "" } = {}) {
  if (!lane?.runsDir) return;
  try {
    mkdirSync(lane.runsDir, { recursive: true });
    appendFileSync(
      laneHeartbeatFile(lane),
      `[${lane.name}] ${new Date(now).toISOString()} heartbeat busy=${busy}${note ? ` ${note}` : ""}\n`,
    );
  } catch {
    /* 心跳写失败不阻断 lane */
  }
}

/** MIANYANG-79:空闲 lane 节拍——只刷 !busy 的 lane(调用方 setInterval 用)。 */
export function beatIdleLanes(lanes, now = Date.now()) {
  for (const lane of lanes) if (!lane.busy) beatLane(lane, { now, busy: false, note: "idle" });
}

/**
 * MIANYANG-74:本轮可跑的行 —— 每 lane 至多 1 票(busy 不拾)= 并发 1+1;
 * 一条 lane 卡在 busy 不影响另一条 lane 拾票(票面验收)。
 */
export function pickLaneJobs(lanes, scan, now = Date.now()) {
  const out = [];
  for (const lane of lanes) {
    if (lane.busy) continue;
    const row = pickRunnable(scan[lane.name] ?? [], lane.state, lane.attempted, now);
    if (row) out.push({ lane, row });
  }
  return out;
}

/** MIANYANG-74:单票执行外壳 —— 每 lane 执行期锁 + 异常记账;单 lane 卡死不影响另一 lane(jobs 并发 + catch 児底)。 */
async function runLaneRow({ api, cfg, lane, row, me, statusId }) {
  const laneLock = path.join(lane.runsDir, lane.name === "qa" ? "qa-runner.lock" : "runtime.lock");
  const got = acquireLock(laneLock, process.pid, pidAlive);
  if (!got.ok) {
    qerr(`lane ${lane.name} 执行锁被占(PID ${got.owner}),本票本轮跳过`);
    return;
  }
  try {
    row.laneAttempted = lane.attempted; // alertEnv 退避记账按 lane 分(MIANYANG-74)
    if (lane.name === "mt") {
      await runMtLane({ api, cfg, lane, row });
      return;
    }
    await runOne({ api, cfg, state: lane.state, row, me, statusId, lane });
  } catch (e) {
    // YPJ-547(spec 0318):异常不再只进 console —— run.log/票面/通知三处落痕,本轮停手(防无限重跑)
    await recordAnomaly(
      { api, cfg, state: lane.state, row, log: row.log ?? ((m) => qerr(`${row.number} ${m}`)), relDir: row.relDir ?? "", done: row.done },
      { step: "run", detail: e.message },
    );
  } finally {
    releaseLock(laneLock, process.pid);
  }
}

/** MIANYANG-74:扫一次板,每 lane 一条队(QA 列 / Manual Test 列);dry-run 双队都列。 */
export async function scanBoard(api, cfg, laneList, selfName) {
  const items = await api.listItems(cfg.project);
  const laneStatuses = laneList.map((l) => l.statusName);
  const candidates = items.filter((i) => laneStatuses.includes(i.status));
  if (candidates.length === 0) return {};
  const members = await api.members(cfg.project);
  const entries = [];
  for (const item of candidates) {
    entries.push({
      item,
      detail: await api.item(item.itemId),
      activities: await api.activity(item.itemId),
    });
  }
  const out = {};
  for (const lane of laneList) {
    // MT 列的票在「转手测」时被改派给 notifyMember(me):只有把 me 当本 lane 的「交接人」,
    // resolveDeveloper 才会沿活动流回溯到真正的原开发者(转手测前最后一次 assigned);否则回派会派给 me 自己
    const laneSelf = lane.name === "mt" ? cfg.notifyMember : selfName;
    out[lane.name] = buildQueue({ entries, members, qaMemberName: laneSelf, qaStatusName: lane.statusName });
    if (dryRun) {
      for (const r of out[lane.name]) {
        const plan = parseChecklist(entries.find((e) => e.item.itemId === r.itemId).item.description);
        console.log(
          `[dry-run:${lane.name}] ${ts()} ${r.number} 返工=${r.rework} entry=${r.entryAt} branch=${r.branch} dev=${r.developer?.name ?? "?"} ` +
            `清单=${JSON.stringify({ e2e: plan.e2e ?? null, apiHttp: Boolean(plan.apiHttp), manual: plan.manualTests?.length ?? 0 })}`,
        );
      }
    }
  }
  return out;
}

/**
 * MIANYANG-74:MT lane 单票 —— 读交接 comment → prep(detach 到交接 sha + .env.json + /api/version 校验)
 * → 按结论回派。手测执行本身归 agent/人:3.2(mt:human)与 3.1 都只备环境并转交,不在此跑套件。
 */
export async function runMtLane({ api, cfg, lane, row }) {
  const log = (msg) => {
    beatLane(lane, { busy: true, note: "progress" });
    qlog(`${row.number} [mt] ${msg}`);
  };
  const comments = await api.comments(row.itemId);
  const sha = handoffSha(comments);
  if (!sha) {
    log("无 qa-handoff 交接 comment,不动作(等 QA 交票)");
    return;
  }
  // 结论已出不重复 prep;MIANYANG-82:pass 不再 sendBack(票留 Manual Test,等引擎 mt-passed→create-pr)
  const concl = readConclusion(comments);
  if (concl.verdict === "pass") {
    log("结论已出(pass) → 留 Manual Test 等引擎回派+建 PR");
    // 票仍在 Manual Test:不记 done 会被本 lane 每轮重拾,挡住队列后面的票
    if (lane.state) markDone(lane.state, { itemId: row.itemId, entryAt: row.entryAt, action: "mt-pass" });
    return;
  }
  if (concl.verdict === "fail") {
    log("结论已出(fail) → 回派原开发");
    await sendBack(api, cfg, row, "In Progress", "MT 不通过");
    return;
  }
  if (concl.verdict === "no-result") {
    log(`结论=不通过但缺 mt-result(${concl.reason}) → 不动作,催补`);
    await api.comment(row.itemId, `[Runner] 收到「不通过」但前一条不是合法 mt-result:${concl.reason}\n请先补结构化结果(items[].item/expected/actual/repro 均非空),再发结论。`);
    await notify(cfg, { title: `${row.number} MT 结果缺结构化证据`, lines: [concl.reason] }).catch(() => {});
    return;
  }
  // 未出结论 → prep 环境
  const ticket = `${cfg.project}-${row.number}`;
  const prep = await prepMt({
    repoRoot: lane.repoRoot,
    ticket,
    branch: row.branch,
    sha,
    deps: { getVersion: () => fetchVersion(lane.apiUrl) }, // 必须打 lane 自己的栈:8081/8082;用 tracker(8080)会拿 prod 冒充 dev
  });
  if (!prep.ok) {
    log(`prep 失败:${prep.reason}`);
    await alertEnv(api, cfg, row, null, `MT prep 失败(${prep.reason})`, `repo=${lane.repoRoot} sha=${sha}`);
    return;
  }
  log(prep.reused ? `复用现有环境 sha=${sha}` : `环境就绪 sha=${sha}${prep.stale ? "(旧环境作废重来)" : ""} → 等手测结论`);
  if (!prep.reused) {
    const labels = await api.labels(row.itemId);
    const mode = labels.some((l) => String(l?.name ?? l).includes("mt:human")) ? "3.2" : "3.1";
    await api.comment(
      row.itemId,
      `[Runner] MT 环境就绪:${lane.repoRoot}\n- 交接 sha:${sha}\n- 分档:${mode}${mode === "3.2" ? "(含 look & feel,必须人测)" : "(agent 可测)"}\n结论请最后发一条 comment,严格两值:\`通过\` / \`不通过\`(不通过前一条必须为 mt-result JSON)。`,
    );
    await notify(cfg, { title: `${row.number} 待手测(mode=${mode})`, lines: [row.title] }).catch(() => {});
  }
}

async function runOne({ api, cfg, state, row, me, statusId, lane }) {
  const runDir = path.join(lane.runsDir, `${stamp()}-${row.number}`);
  mkdirSync(runDir, { recursive: true });
  const relDir = path.relative(lane.repoRoot, runDir).replace(/\\/g, "/");
  const log = (msg) => {
    beatLane(lane, { busy: true, note: "progress" });
    qlog(`${row.number} ${msg}`);
    appendFileSync(path.join(runDir, "run.log"), `${new Date().toISOString()} ${msg}\n`);
  };
  const done = (action) => {
    markDone(state, { itemId: row.itemId, entryAt: row.entryAt, runDir: relDir, action });
    saveState(lane.runsDir, state);
  };
  // YPJ-547(spec 0318):主循环 catch 需要日志出口与标记 —— 异常可能发生在本函数内部任意处
  Object.assign(row, { log, relDir, done });

  log(`开始(返工=${row.rework} branch=${row.branch ?? "无"})`);

  // B1/B2:分支缺失 → 异常回派
  if (!row.branch) {
    await api.comment(row.itemId, "[QA Runner] 缺分支引用:未用 `yz items branch` 建分支?请建分支后重新移入 QA。");
    await sendBack(api, cfg, row, IN_PROGRESS, "缺分支引用");
    return done("anomaly-nobranch");
  }
  const fetched = await fetchPrune(lane.repoRoot);
  if (!fetched.ok) {
    await alertEnv(api, cfg, row, me, "git fetch 失败", fetched.detail);
    return;
  }
  if (!(await remoteBranchExists(lane.repoRoot, row.branch))) {
    await api.comment(row.itemId, `[QA Runner] 远端分支不存在:${row.branch}。请 push 分支后重新移入 QA。`);
    await sendBack(api, cfg, row, IN_PROGRESS, `远端分支不存在:${row.branch}`);
    return done("anomaly-nobranch");
  }

  // B3:执行前再确认仍在 QA
  const fresh = await api.item(row.itemId);
  if (fresh.status !== lane.statusName) {
    await api.comment(row.itemId, `[Runner] 票已离开列(${fresh.status}),运行中止。`);
    log("票已离开 QA,中止");
    return;
  }

  // E1:人工可能正在跑 8082 → 等锁;E7:专用前端端口被占 → 环境故障
  if (!(await waitUnlocked(cfg.timeouts.lock))) {
    await alertEnv(api, cfg, row, me, "setup-lock 超时(人工套件占用 8082)", "等待 10min 仍未释放");
    return;
  }
  if (await portBusy(cfg.e2eFrontPort)) {
    await alertEnv(api, cfg, row, me, `前端端口 ${cfg.e2eFrontPort} 被占用`, "不复用未知前端(防假绿),请人工确认后释放");
    return;
  }

  // C:切分支 + 依赖 + 重建
  const co = await checkoutDetached(lane.repoRoot, row.branch);
  if (!co.ok) {
    await alertEnv(api, cfg, row, me, "切分支失败", co.detail);
    return;
  }
  const sha = await headSha(lane.repoRoot);
  log(`分支就绪 ${row.branch}@${sha}`);
  // YPJ-530(spec 0317):同 headSha 已绿阶段不重跑(rework 从失败点续跑;sha 变自动作废)
  const steps = cachedSteps(state, row.itemId, sha);
  const stepLog = (name) => log(`${name} 同 sha 已绿,跳过`);
  const mark = (step, value) => {
    markStep(state, row.itemId, sha, step, value);
    saveState(lane.runsDir, state);
  };
  if (steps.install) stepLog("pnpm install");
  else {
    // pnpm 是 .cmd:Windows 直接 spawn 会 EINVAL;经 cmd.exe 显式调(参数为常量,无注入面)
    const inst = await run(
      process.platform === "win32" ? "cmd.exe" : "pnpm",
      process.platform === "win32"
        ? ["/d", "/s", "/c", "pnpm install --frozen-lockfile"]
        : ["install", "--frozen-lockfile"],
      { cwd: path.join(lane.repoRoot, "web"), timeoutMs: cfg.timeouts.install },
    );
    if (inst.code !== 0) {
      await alertEnv(api, cfg, row, me, "pnpm install 失败", inst.stderr || inst.stdout);
      return;
    }
    mark("install", true);
  }
  // 缓存命中但容器已被停/换掉 → 不拿健康假设充数,照常重建
  let buildGreen = Boolean(steps.build);
  if (buildGreen) buildGreen = await waitHealthy(5_000);
  if (buildGreen) stepLog("重建 test");
  else {
    const build = await rebuildTest({ repoRoot: lane.repoRoot, mainRepoRoot: cfg.mainRepoRoot, timeouts: cfg.timeouts, log });
    if (!build.ok) {
      if (build.faultClass === "build") {
        await api.comment(row.itemId, failureComment({
          number: row.number, branch: row.branch, sha, verdict: "return-dev", e2e: null, apiHttp: null,
          runRelDir: relDir, extra: build.detail,
        }));
        await sendBack(api, cfg, row, IN_PROGRESS, "编译/构建错");
        return done("build-fault");
      }
      await alertEnv(api, cfg, row, me, "重建 test 容器失败", build.detail);
      return;
    }
    mark("build", true);
  }
  writeFileSync(path.join(runDir, "build.log"), "ok");

  // D:验证清单
  const plan = parseChecklist(fresh.description);
  if (!plan.hasSection) {
    await api.comment(row.itemId, "[QA Runner] 缺「## 验证清单」段落,无法判定跑什么。请补清单后重新移入 QA。");
    await sendBack(api, cfg, row, IN_PROGRESS, "缺「## 验证清单」段落");
    return done("anomaly-noplan");
  }
  log(`清单 ${JSON.stringify(plan)}`);

  // E:执行(e2e 与 api.http 独立,任红仍跑另一项以聚合信息)
  // YPJ-530(spec 0317):e2e/api.http 的缓存额外要求 planKey 一致——清单过滤串变了不得拿旧结果的绿充数
  const planKey = `${plan.e2e ?? ""}|${plan.apiHttp ? "1" : "0"}`;
  const planCached = steps.planKey === planKey;
  let e2e = planCached && steps.e2e ? steps.e2e : null;
  let apiHttp = planCached && steps.apiHttp ? steps.apiHttp : null;
  if (e2e) stepLog(`e2e(${plan.e2e})`);
  if (apiHttp) stepLog("api.http");
  if (plan.e2e && !e2e) {
    log(`跑 e2e(${plan.e2e})`);
    e2e = await runE2e({
      repoRoot: lane.repoRoot, spec: plan.e2e, frontPort: cfg.e2eFrontPort,
      outDir: runDir, timeoutMs: cfg.timeouts.e2e, workers: cfg.e2eWorkers,
    });
    writeFileSync(path.join(runDir, "e2e.stdout.log"), e2e.raw + "\n" + e2e.stderr);
    if (e2e.lockConflict) {
      await alertEnv(api, cfg, row, me, "e2e 抢锁冲突", e2e.stderr || e2e.raw);
      return;
    }
    log(`e2e ${e2e.ok ? "绿" : "红"}:通过 ${e2e.passed}/${e2e.total}`);
    mark("planKey", planKey);
    mark("e2e", e2e.ok ? { ok: true, passed: e2e.passed, total: e2e.total, failed: [] } : null);
  }
  if (plan.apiHttp && !apiHttp) {
    // api.http 非幂等(实锤:同库连跑两次,第二次固定 8 处红) → 每次尝试都必须先清库补种,
    // 否则"重跑一次"只是在脏库上再红一遍,白费 3 分钟。
    for (let attempt = 1; attempt <= 2 && !apiHttp?.ok; attempt++) {
      const reset = await resetTestDb({ repoRoot: lane.repoRoot, timeoutMs: cfg.timeouts.install });
      if (!reset.ok) {
        await alertEnv(api, cfg, row, me, "清测试库失败", reset.detail);
        return;
      }
      log(`跑 api.http(第 ${attempt} 次,已清库补种)`);
      const r = await runApiHttp({ repoRoot: lane.repoRoot, timeoutMs: cfg.timeouts.apiHttp });
      writeFileSync(path.join(runDir, `api-http.attempt${attempt}.log`), r.raw + "\n" + r.stderr);
      if (r.lockConflict) {
        await alertEnv(api, cfg, row, me, "api.http 抢锁冲突", r.stderr || r.raw);
        return;
      }
      apiHttp = r;
      if (!r.ok) log(`api.http 第 ${attempt} 次红${attempt === 1 ? ",清库重跑一次" : ""}`);
    }
    log(`api.http ${apiHttp.ok ? "绿" : "红"}`);
    mark("planKey", planKey);
    mark("apiHttp", apiHttp.ok ? { ok: true, summary: apiHttp.summary } : null);
  }

  // F:判定
  const action = decide({
    plan,
    faultClass: "ok",
    e2eOk: e2e ? e2e.ok : true,
    apiHttpOk: apiHttp ? apiHttp.ok : true,
    hasOpenPr: false,
    hasDeveloper: row.developer !== null,
  });
  writeFileSync(path.join(runDir, "verdict.json"), JSON.stringify({ action, plan, row }, null, 1));
  log(`判定 ${action}`);

  if (action === ACTION.returnDev) {
    await api.comment(row.itemId, failureComment({
      number: row.number, branch: row.branch, sha, verdict: "return-dev", e2e, apiHttp, runRelDir: relDir,
      extra: e2e?.ok === false ? e2e.stderr || e2e.raw : apiHttp?.ok === false ? apiHttp.stderr : null,
    }));
    await sendBack(api, cfg, row, IN_PROGRESS, e2e?.ok === false ? `e2e 红:通过 ${e2e.passed}/${e2e.total}` : `api.http 红`);
    return done("return-dev");
  }

  if (action === ACTION.manualTest) {
    await api.setStatus(row.itemId, statusId(MANUAL));
    await assignTo(api, cfg, row, cfg.notifyMember, "user");
    await api.comment(row.itemId, successComment({ number: row.number, branch: row.branch, sha, plan, e2e, apiHttp, runRelDir: relDir }));
    // MIANYANG-75:QA → MT 交接契约 —— mode 由票面 label mt:human 定(有 = 3.2 必须人测,无 = 3.1 agent 测);
    // fenced JSON 机器读,MT prep detach 到此 sha,不重跑 e2e/api.http(auto 只作证据)
    // 读 label 失败不能静默当 3.1:3.2(含 look & feel)必须人测,降级必须留痕
    const labels = await api.labels(row.itemId).catch((e) => {
      log(`label 读取失败,按 3.1 处理(若本票应 3.2 请补 mt:human):${e?.message ?? e}`);
      return [];
    });
    const mode = labels.some((l) => String(l?.name ?? l).includes("mt:human")) ? "3.2" : "3.1";
    // MIANYANG-86:交接契约要求 40 位 commit,`sha` 是短 sha(展示/幂等键用),这里必须取完整 sha
    const handoffShaFull = await headFullSha(lane.repoRoot);
    if (!handoffShaFull) throw new Error(`交接取 40 位 sha 失败(${row.branch})`);
    const handoff = buildHandoff({
      ticket: `${cfg.project}-${row.number}`,
      sha: handoffShaFull,
      branch: row.branch,
      runDir: relDir,
      auto: { e2e: e2e ? { total: e2e.total, passed: e2e.passed } : null, apiHttp: apiHttp?.summary ?? null },
      manualTests: plan.manualTests ?? [],
      mode,
    });
    await api.comment(row.itemId, handoff);
    log(`交接已发(mode=${mode},manualTests=${plan.manualTests?.length ?? 0})`);
    await notify(cfg, {
      title: `${row.number} 待手工测试(mode=${mode})`,
      lines: truncateLines([row.title, ...(plan.manualTests ?? []).map((t) => `· ${t}`)]),
    }).catch(() => {});
    return done("manual-test");
  }

  // YPJ-529(spec 0316):零差异分支(无代码改动票)不建 PR —— gh 必报 No commits 并引发重跑循环;按判过直推 Done
  const diff = await branchDiffEmpty(lane.repoRoot);
  if (diff.ok && diff.empty) {
    log("零差异(无代码改动)→ 跳过 PR,直推 Done");
    await api.setStatus(row.itemId, statusId(DONE));
    await api.comment(row.itemId, zeroDiffComment({ number: row.number, branch: row.branch, sha, plan, e2e, apiHttp, runRelDir: relDir }));
    await notify(cfg, { title: `${row.number} 零差异跳过 PR,已 Done`, lines: [row.title] }).catch(() => {});
    return done("zero-diff");
  }

  // createPr:已有 open PR 则不重复建(F6)
  // YPJ-547(spec 0318):动作步整体兑底 —— 535 实锤就是 gh pr create 报错落进外层洞
  try {
    const existing = await hasOpenPr(lane.repoRoot, row.branch);
    const prUrl = existing?.url ?? (await createPr({
      api, itemId: row.itemId, number: row.number, title: row.title, branch: row.branch, sha,
      body: prBody({
        number: row.number, title: row.title, branch: row.branch, sha, plan, e2e, apiHttp,
        diffStat: await diffStat(lane.repoRoot), runRelDir: relDir,
      }),
      cwd: lane.repoRoot,
    }));
    if (e2e || apiHttp) {
      await api.comment(row.itemId, successComment({ number: row.number, branch: row.branch, sha, plan, e2e, apiHttp, prUrl, runRelDir: relDir }));
    }
    // 路径出口通知(YPJ-483):PR 已建/已存在 → 下一动作在用户(审阅合并)
    await notify(cfg, {
      title: `${row.number} PR 已建,待审阅`,
      lines: [row.title, prUrl],
    }).catch(() => {});
    return done("create-pr");
  } catch (e) {
    return recordAnomaly({ api, cfg, state, row, log, relDir, done }, { step: "create-pr", detail: e.message });
  }
}

/**
 * YPJ-547(spec 0318):异常唯一出口 —— run.log + 票面 comment + 通知 + 本轮不再重试;
 * 同一票同类连续达 ANOMALY_LIMIT → 回派 In Progress(不继续循环)。
 */
async function recordAnomaly({ api, cfg, state, row, log, relDir, done }, { step, detail }) {
  log(`动作失败:${step} ${detail}`);
  try {
    await api.comment(row.itemId, anomalyComment({ number: row.number, step, detail, runRelDir: relDir }));
  } catch (e) {
    log(`回写失败 comment 失败(不阻断):${e.message}`);
  }
  await notify(cfg, { title: `${row.number} 动作失败:${step}`, lines: [detail] }).catch(() => {});
  const strikes = bumpAnomaly(state, row.itemId, step);
  if (strikes >= ANOMALY_LIMIT) {
    try {
      await sendBack(api, cfg, row, IN_PROGRESS, `${step} 连续异常 ${strikes} 次`);
    } catch (e) {
      log(`回派失败(不阻断):${e.message}`);
    }
  }
  done?.(`anomaly-${step}`);
}

/** F7:回派原开发者 + 通知用户 + 列顶(YPJ-483:决策 1/2)。置顶失败不阻断——状态迁移优先。 */
async function sendBack(api, cfg, row, statusName, reason) {
  const project = await api.project(cfg.project);
  const sid = project.statuses.find((s) => s.name === statusName)?.statusId;
  if (sid) await api.setStatus(row.itemId, sid);
  if (row.developer?.memberId) await api.assign(row.itemId, row.developer.memberId);
  else await notify(cfg, { title: `${row.number} 原开发者未知`, lines: ["需人工指派回开发"] }).catch(() => {});
  await notify(cfg, {
    title: `${row.number} QA 退回`,
    lines: [row.title, reason, `已回 ${statusName}(置顶)`],
  }).catch(() => {});
  await pinTop(api, cfg, row, statusName);
}

/** 打回票列顶:board → 同列剔除本票按 boardOrder 升序 → apply [本票, ...余序](spec 0169 宽容语义)。 */
async function pinTop(api, cfg, row, statusName) {
  try {
    const b = await api.board(cfg.project);
    const rest = b.items
      .filter((i) => i.status === statusName && i.itemId !== row.itemId)
      .sort((a, b2) => (a.boardOrder ?? Number.MAX_SAFE_INTEGER) - (b2.boardOrder ?? Number.MAX_SAFE_INTEGER))
      .map((i) => i.itemId);
    await api.applyBoardOrder(cfg.project, [row.itemId, ...rest]);
  } catch (e) {
    qlog(`${row.number} 置顶失败(不阻断):${e.message}`);
  }
}

async function assignTo(api, cfg, row, target, label) {
  try {
    const members = await api.members(cfg.project);
    const hit = members.find((m) => m.memberId === target || m.displayName === target);
    if (!hit) throw new Error(`找不到成员 ${target}`);
    await api.assign(row.itemId, hit.memberId);
  } catch (e) {
    await notify(cfg, { title: `${row.number} 指派失败(${label})`, lines: [e.message] }).catch(() => {});
  }
}

/** F5:环境故障——comment + 不改状态不改指派 + 通知用户;并记入 attempted 退避(YPJ-528:1/3/9 分钟,耗尽才拉黑)。 */
async function alertEnv(api, cfg, row, me, title, detail) {
  const rec = recordEnvFailure(row.laneAttempted, row.itemId); // spec 0299/0315:全部环境故障出口记账
  const retry = rec.nextAt === null
    ? `重试耗尽(${rec.attempts} 次),本进程不再跑该票`
    : `第 ${rec.attempts} 次,约 ${Math.round((rec.nextAt - Date.now()) / 60000)} 分钟后重试`;
  await api.comment(row.itemId, failureComment({
    number: row.number, branch: row.branch, sha: "", verdict: "alert-env", e2e: null, apiHttp: null,
    runRelDir: "", extra: `${title}\n${detail ?? ""}`,
  }));
  await notify(cfg, { title: `${row.number} QA 环境故障`, lines: [title] }).catch(() => {});
  qerr(`${row.number} 环境故障:${title}(${retry})`);
}

// MIANYANG-74:main-guard —— 被单测 import 时不自启主循环
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(async (e) => {
    qerr(`致命:${e.stack ?? e.message}`);
    // YPJ-562(spec 0331):致命出口清自己的锁,免得下个启动者探活误判(锁文件本就支持死 PID 自愈,这里清是省一轮)
    try {
      releaseLock(path.join(loadConfig().lanes.qa.runsDir, "worker.lock"), process.pid);
    } catch {}
    process.exit(1);
  });
}
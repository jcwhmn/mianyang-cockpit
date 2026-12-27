// YPJ-481(spec 0292):QA Runner 配置。env 优先,默认值对齐本机拓扑;凭据来自 QA 账号文件。
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const SLACK_WEBHOOK_FILE = "D:/data/mianyang/slack-webhook.txt";

const DEFAULTS = {
  baseUrl: "http://localhost:8080", // prod(票务真相);不碰 dev
  project: "YPJ",
  repoRoot: "D:/code/yangzhou-qa", // QA worktree(main 归老二 worktree)
  mainRepoRoot: "D:/code/yangzhou", // 主 checkout:仅用于取 compose .env 等被 gitignore 的本机配置
  credentialsFile: path.join(os.homedir(), ".yangzhou", "qa-agent.json"),
  pollIntervalMs: 60_000,
  apiUrl: "http://127.0.0.1:8082", // 唯一允许的自动化目标
  e2eFrontPort: 3004, // 专用端口:防复用人工 3003 的旧构建(假绿)
  e2eWorkers: 2, // 与 CI 同档;本机 8 worker 在门禁场景偶发抖红
  notifyMember: "me", // Manual Test / 环境告警接收人(显示名或 memberId)
  toast: true,
  runsDir: ".qa-runs",
  // MIANYANG-74:双 lane —— qa 跑 QA 列(8082),mt 跑 Manual Test 列(3001/8081,yangzhou-mt 检出)。
  // 顶层 repoRoot/apiUrl/runsDir 为 qa lane 的别名(向后兼容),mt lane 独立一套。
  lanes: {
    qa: {
      statusName: "QA",
      repoRoot: "D:/code/yangzhou-qa",
      apiUrl: "http://127.0.0.1:8082",
      runsDir: ".qa-runs",
    },
    mt: {
      statusName: "Manual Test",
      repoRoot: "D:/code/yangzhou-mt",
      apiUrl: "http://127.0.0.1:8081",
      runsDir: ".mt",
    },
  },
  timeouts: {
    fetch: 120_000,
    build: 600_000,
    compose: 900_000,
    install: 300_000,
    health: 180_000,
    e2e: 1_800_000,
    apiHttp: 1_500_000,
    lock: 600_000,
    pr: 120_000,
  },
  envRetries: 3,
};

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** env 覆盖(扁平名 YZ_QA_*),credentials 提供 server/用户名/密码。 */
export function loadConfig(env = process.env) {
  const file = env.YZ_QA_CREDENTIALS ?? DEFAULTS.credentialsFile;
  const cred = JSON.parse(readFileSync(file, "utf8"));
  const cfg = {
    ...DEFAULTS,
    timeouts: { ...DEFAULTS.timeouts },
    lanes: JSON.parse(JSON.stringify(DEFAULTS.lanes)), // 深拷贝:DEFAULTS.lanes 是模块级共享对象,浅拷贝会被多次 loadConfig 互写
    baseUrl: env.YZ_QA_BASE_URL ?? cred.server ?? DEFAULTS.baseUrl,
    project: env.YZ_QA_PROJECT ?? DEFAULTS.project,
    repoRoot: env.YZ_QA_REPO ?? DEFAULTS.repoRoot,
    mainRepoRoot: env.YZ_QA_MAIN_REPO ?? DEFAULTS.mainRepoRoot,
    credentialsFile: file,
    username: cred.username,
    password: cred.password,
    pollIntervalMs: num(env.YZ_QA_POLL_MS, DEFAULTS.pollIntervalMs),
    apiUrl: env.YZ_QA_API_URL ?? DEFAULTS.apiUrl,
    e2eFrontPort: num(env.YZ_QA_E2E_FRONT_PORT, DEFAULTS.e2eFrontPort),
    e2eWorkers: num(env.YZ_QA_E2E_WORKERS, DEFAULTS.e2eWorkers),
    notifyMember: env.YZ_QA_NOTIFY_MEMBER ?? DEFAULTS.notifyMember,
    slackWebhookUrl:
      env.YZ_QA_SLACK_WEBHOOK ??
      // 用户的 Slack 出口已建好(mianyang 项目,URL 落盘不进 git):文件存在即读
      (existsSync(SLACK_WEBHOOK_FILE) ? readFileSync(SLACK_WEBHOOK_FILE, "utf8").trim() : ""),
    toast: env.YZ_QA_TOAST !== "0",
    runsDir: path.resolve(DEFAULTS.repoRoot, DEFAULTS.runsDir),
  };
  // MIANYANG-74:mt lane env 覆盖(repo/api 运行态可挪,状态列名不动)
  cfg.lanes.mt.repoRoot = env.YZ_QA_MT_REPO ?? DEFAULTS.lanes.mt.repoRoot;
  cfg.lanes.mt.apiUrl = env.YZ_QA_MT_API_URL ?? DEFAULTS.lanes.mt.apiUrl;
  cfg.lanes.mt.runsDir = path.resolve(cfg.lanes.mt.repoRoot, DEFAULTS.lanes.mt.runsDir);
  cfg.lanes.qa.runsDir = path.resolve(cfg.lanes.qa.repoRoot, DEFAULTS.lanes.qa.runsDir);
  // 守卫按 lane:qa 只许 8082,mt 只许 8081;prod(8080)任何 lane 都拒
  for (const [name, lane] of Object.entries(cfg.lanes)) {
    if (lane.apiUrl.includes(":8080")) {
      throw new Error(`拒绝启动:${name} lane apiUrl 指向 prod(${lane.apiUrl})`);
    }
    const expect = name === "qa" ? "8082" : "8081";
    if (!lane.apiUrl.includes(`:${expect}`)) {
      throw new Error(`拒绝启动:${name} lane apiUrl 必须指向 :${expect}(现为 ${lane.apiUrl})`);
    }
  }
  return cfg;
}
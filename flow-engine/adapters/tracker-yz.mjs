// MIANYANG-23/24(spec flow-engine-S3/S4):tracker-yz 适配器 —— 读接口 + 24 所需写接口。
import { readFileSync } from "node:fs";
import os from "node:os";
import { execFile } from "node:child_process";

export const expandHome = (p) => (p ? String(p).replace(/^~(?=$|[\\/])/, os.homedir()) : p);

// Windows:`yz` 是 .cmd shim,execFile 直调 → ENOENT/EINVAL(Node 20+ 禁直调 .cmd),统一交给 cmd.exe。
const viaCmd = (cmd) => process.platform === "win32" && !/\.(exe|com)$/i.test(cmd);

function defaultExec(cmd, args) {
  const file = viaCmd(cmd) ? process.env.ComSpec || "cmd.exe" : cmd;
  const argv = viaCmd(cmd) ? ["/d", "/s", "/c", cmd, ...args] : args;
  return new Promise((resolve, reject) => {
    // MIANYANG-61:boss 无控制台,cmd.exe 子进程默认新建可见窗口 → 必须 windowsHide
    execFile(file, argv, { timeout: 120_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} ${args.join(" ")} 失败: ${String(stderr || err.message).trim()}`));
      else resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** MIANYANG-77:拉未读通知源(原 wake-watcher fetchUnread 同接口);cfg = cfg.tracker 段。 */
export async function fetchNotifications(cfg, fetchImpl = fetch, read = readFileSync) {
  const server = String(cfg?.server ?? "").replace(/\/$/, "");
  if (!server) throw new Error("fetchNotifications: 缺 tracker.server");
  const token = JSON.parse(read(expandHome(cfg?.sessionFile))).token;
  const r = await fetchImpl(`${server}/api/notifications`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`/api/notifications ${r.status}`);
  return r.json();
}

export function createTracker(cfg, deps = {}) {
  const fetchImpl = deps.fetch ?? fetch;
  const read = deps.readFile ?? ((file) => readFileSync(file, "utf8"));
  const server = String(cfg.tracker?.server ?? "").replace(/\/$/, "");
  const projectKey = cfg.tracker?.projectKey;
  const sessionFile = expandHome(cfg.tracker?.sessionFile);
  let token = deps.token ?? null;
  const getToken = () => {
    if (!token) token = JSON.parse(read(sessionFile)).token;
    return token;
  };
  async function request(method, apiPath, body) {
    if (!server) throw new Error("tracker-yz: 缺 tracker.server");
    const headers = { Authorization: `Bearer ${getToken()}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const r = await fetchImpl(`${server}${apiPath}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (!r.ok) throw new Error(`tracker-yz ${method} ${apiPath} → HTTP ${r.status}`);
    return r.status === 204 ? null : r.json();
  }
  async function statusIdByName(name) {
    const project = await request("GET", `/api/projects/${projectKey}`);
    const hit = (project.statuses ?? []).find((s) => s.name === name);
    if (!hit) throw new Error(`项目 ${projectKey} 无状态列「${name}」`);
    return hit.statusId;
  }
  const notImplemented = (name) => async () => {
    throw new Error(`tracker-yz.${name}: 执行层未实现(后续票)`);
  };
  return {
    kind: "yz-rest",
    projectKey,
    listTickets: () => request("GET", `/api/projects/${projectKey}/items`),
    getItem: (itemId) => request("GET", `/api/items/${itemId}`),
    listComments: (itemId) => request("GET", `/api/items/${itemId}/comments`),
    listActivity: (itemId) => request("GET", `/api/items/${itemId}/activity`),
    /** MIANYANG-90:入队即标读(语义=已送达引擎;投递由引擎队列负责)。 */
    markNotificationRead: (notificationId) => request("PUT", `/api/notifications/${encodeURIComponent(notificationId)}/read`),
    project: () => request("GET", `/api/projects/${projectKey}`),
    async setStatusByName(itemId, statusName) {
      const statusItemId = await statusIdByName(statusName);
      return request("PATCH", `/api/items/${itemId}`, { statusItemId });
    },
    comment: (itemId, body) => request("POST", `/api/items/${itemId}/comments`, { body }),
    /** MIANYANG-34:level-1 组(= sprint 语义);看板过滤靠 active 状态判定。 */
    listSprints: () => request("GET", `/api/projects/${projectKey}/groups?level=1`),
    async assign(itemId, displayName) {
      const members = (await request("GET", "/api/members")) ?? [];
      const hit = members.find((m) => m.displayName === displayName);
      if (!hit) throw new Error(`tracker-yz.assign: 成员不存在「${displayName}」`);
      return request("PUT", `/api/items/${itemId}/assignee`, { assigneeItemId: hit.memberId });
    },
    applyBoardOrder: notImplemented("applyBoardOrder"),
    /** MIANYANG-33:建分支必须经 yz(票面 gitRefs 才不断链;全局硬门禁 `git checkout -b`)。 */
    async createBranch(itemIdOrNumber, branch, base = "main") {
      const bin = cfg.tracker?.bin ?? "yz";
      const exec = deps.exec ?? defaultExec;
      const r = await exec(bin, ["items", "branch", String(itemIdOrNumber), branch, "--base", base]);
      return { branch, base, stdout: String(r.stdout ?? "").trim() };
    },
  };
}

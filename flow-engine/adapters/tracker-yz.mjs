// MIANYANG-23(spec flow-engine-S3-skeleton.md §6):tracker-yz 适配器(只读;写方法留待 MIANYANG-24)。
import { readFileSync } from "node:fs";
import os from "node:os";

export const expandHome = (p) => (p ? String(p).replace(/^~(?=$|[\\/])/, os.homedir()) : p);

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
  const notImplemented = (name) => async () => {
    throw new Error(`tracker-yz.${name}: 执行层留空(MIANYANG-24)`);
  };
  return {
    kind: "yz-rest",
    projectKey,
    listTickets: () => request("GET", `/api/projects/${projectKey}/items`),
    getItem: (itemId) => request("GET", `/api/items/${itemId}`),
    listComments: (itemId) => request("GET", `/api/items/${itemId}/comments`),
    listActivity: (itemId) => request("GET", `/api/items/${itemId}/activity`),
    project: () => request("GET", `/api/projects/${projectKey}`),
    setStatus: notImplemented("setStatus"),
    comment: notImplemented("comment"),
    assign: notImplemented("assign"),
    applyBoardOrder: notImplemented("applyBoardOrder"),
  };
}

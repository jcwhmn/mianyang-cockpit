// YPJ-481(spec 0292):yangzhou REST 客户端(API-first;Node 内置 fetch,零依赖)。
/** YPJ-558(spec 0329):网络级失败(fetch reject)重试 3 次 1s/4s/16s + 30s 超时;HTTP 状态错不重试(ApiError 照旧)。 */
const RETRY_DELAYS_MS = [1_000, 4_000, 16_000];
export async function fetchRetry(url, init, { delays = RETRY_DELAYS_MS, sleepMs = (ms) => new Promise((r) => setTimeout(r, ms)), doFetch = fetch } = {}) {
  for (let i = 0; ; i++) {
    try {
      return await doFetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      if (i >= delays.length) throw e;
      await sleepMs(delays[i]);
    }
  }
}

export class ApiError extends Error {
  constructor(status, path, payload) {
    const msg = payload?.message ?? payload?.code ?? `HTTP ${status}`;
    super(`${path} → ${status} ${msg}`);
    this.status = status;
    this.path = path;
    this.payload = payload;
  }
}

export class YzApi {
  #token = null;

  constructor({ baseUrl, username, password }) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.username = username;
    this.password = password;
  }

  async login() {
    const r = await fetchRetry(`${this.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: this.username, password: this.password, clientType: "cli" }),
    });
    if (!r.ok) throw new ApiError(r.status, "/api/auth/login", await safeJson(r));
    this.#token = (await r.json()).token;
    return this.#token;
  }

  /** 401 自动重登一次(TTL 24h,常驻进程必然跨过期)。 */
  async request(method, path, body) {
    if (!this.#token) await this.login();
    let r = await this.#send(method, path, body);
    if (r.status === 401) {
      await this.login();
      r = await this.#send(method, path, body);
    }
    if (!r.ok) throw new ApiError(r.status, path, await safeJson(r));
    return r.status === 204 ? null : r.json();
  }

  #send(method, path, body) {
    return fetchRetry(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.#token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  // —— 业务读 ——
  project(key) {
    return this.request("GET", `/api/projects/${key}`);
  }
  listItems(key) {
    return this.request("GET", `/api/projects/${key}/items`);
  }
  /** gitRefs 只在详情端点填充(list 恒空),取分支必须走这里。 */
  item(itemId) {
    return this.request("GET", `/api/items/${itemId}`);
  }
  activity(itemId) {
    return this.request("GET", `/api/items/${itemId}/activity`);
  }
  /** MIANYANG-74:票面 comment —— 注意 yz API 返回「最新在前」,顺序归一见 handoff.mjs ordered()。 */
  async comments(itemId) {
    const r = await this.request("GET", `/api/items/${itemId}/comments`);
    return Array.isArray(r) ? r : (Array.isArray(r?.comments) ? r.comments : []);
  }
  /** MIANYANG-75:票面 label(读 mt:human 定 mode);labels 在 item 详情端点(body.labels),无 → 空数组不炸。 */
  async labels(itemId) {
    const detail = await this.item(itemId); // 失败上抛:由调用方显式降级并留日志,不能静默当「无 label」
    return Array.isArray(detail?.labels) ? detail.labels : [];
  }
  members(key) {
    return this.request("GET", `/api/projects/${key}/members`);
  }
  /** 看板列(spec 0166/0169):active sprint 成员平铺,带 status + boardOrder(打回置顶用)。 */
  board(key) {
    return this.request("GET", `/api/projects/${key}/board`);
  }

  // —— 业务写 ——
  comment(itemId, body) {
    return this.request("POST", `/api/items/${itemId}/comments`, { body });
  }
  setStatus(itemId, statusItemId) {
    return this.request("PATCH", `/api/items/${itemId}`, { statusItemId });
  }
  assign(itemId, memberId) {
    return this.request("PUT", `/api/items/${itemId}/assignee`, { assigneeItemId: memberId });
  }
  /** 整列重排(spec 0169 宽容语义):同列列出项在前、未列入按原序接后;跨列逐列独立。 */
  applyBoardOrder(key, itemIds) {
    return this.request("POST", `/api/projects/${key}/board-order/apply`, { itemIds });
  }
}

async function safeJson(r) {
  try {
    return await r.json();
  } catch {
    return null;
  }
}
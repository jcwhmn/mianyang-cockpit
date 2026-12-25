/** 后端只读 API(端口 8090)。单机单人:环境变量可覆盖。 */
export const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? 'http://localhost:8090';

export type AutoModelConfigView = {
  chain: string[];
  timeWindows: Array<{ from: number; to: number; chain: string[] }>;
  models: Record<string, string>;
  cooldownMs: number;
  cooldownEscalatedMs: number;
  neverAutoSelect: string[];
};
/** MIANYANG-29:config = 生效值(文件缺失/非法时回内置默认,后者带 error),raw = 文件原文。 */
export type AutoModelSettingsView = {
  path: string; exists: boolean; raw?: string; error?: string; config: AutoModelConfigView;
};

export type ProjectSummary = { project: string; sessions: number; records: number; lastTs: string | null; cost: number };
export type SessionSummary = {
  sessionHash: string; startedAt: string; endedAt: string; turns: number; cost: number; models: string[];
};
export type TimelineMessage = {
  recordId: number; ts: string; role: 'in' | 'out' | 'tool' | string; tier: 'overview' | 'detail' | string;
  body: string; chars: number | null; model: string | null; modelChanged: boolean; hasDetail: boolean;
  toolName: string | null; labels: string[];
};
export type TimelineTurn = {
  turnFile: string; sessionHash: string; startedAt: string;
  summary: { tools: number; cost: number; models: string[] };
  messages: TimelineMessage[];
};
export type SessionTimeline = {
  sessionHash: string; project: string; startedAt: string; endedAt: string; turns: TimelineTurn[];
  since: string | null; earlierTurns: number;
  offset: number; totalTurns: number; hasOlder: boolean; hasNewer: boolean;
};
/** 第三列视图:increment = 这次调用新增的对话,request = 发出去的 payload,tools = 该轮全部底层记录(分页)。 */
export type ViewMode = 'increment' | 'request' | 'tools';
/** 第三列「工具链」一页:wire 的 body 为 null,点开走 /raw(MIANYANG-12)。 */
export type DetailRow = {
  recordId: number; role: string; toolName: string | null; ts: string;
  chars: number | null; error: boolean | null; body: string | null;
};
export type TurnDetails = {
  recordId: number; turnFile: string; injected: string | null;
  records: DetailRow[]; offset: number; total: number; hasMore: boolean;
};
export type RecordDetail = {
  recordId: number; fileName: string; ts: string; seq: number; role: string; tier: string;
  model: string | null; provider: string | null; toolName: string | null; error: boolean | null;
  tokensIn: number | null; tokensOut: number | null; cost: number | null;
  thinkingLevel: string | null; chars: number | null; extraJson: string | null; body: string;
  view: ViewMode; viewBody: string; wireRecordId: number | null; labels: string[];
};
export type SearchHit = {
  recordId: number; ts: string; role: string; toolName: string | null; error: boolean | null;
  snippet: string; labels: string[];
};
export type SearchTurn = { turnKey: string; hits: SearchHit[] };
export type SearchSession = { sessionHash: string; project: string; turns: SearchTurn[] };
export type SearchResponse = { query: string; total: number; sessions: SearchSession[] };
export type LabelRow = { id: number; name: string; createdAt: string; records: number };
export type StatsDay = {
  day: string; project: string; cost: number; tokens: number; turns: number; toolCalls: number; errRate: number;
};
export type StatsModel = { project: string; model: string; cost: number; tokens: number; turns: number };
export type StatsResponse = { from: string | null; to: string | null; days: StatsDay[]; models: StatsModel[] };
export type TicketSession = {
  sessionId: string; sessionHash: string; project: string;
  startedAt: string | null; endedAt: string | null; turns: number; cost: number; models: string[];
};
export type TicketEvent = {
  ts: string | null; source: 'session' | 'flow' | 'qa' | string; kind: string | null; ticket: string;
  sessionHash?: string | null; recordId?: number | null; role?: string | null; toolName?: string | null;
  model?: string | null; title?: string | null; detail?: string | null;
  tokensIn?: number | null; tokensOut?: number | null; cost?: number | null; blobId?: number | null;
  tier?: string | null; result?: string | null; revert?: string | null;
  verdict?: string | null; headSha?: string | null; buildMs?: number | null; e2eMs?: number | null;
};
export type TicketResponse = { ticket: string; sessions: TicketSession[]; events: TicketEvent[] };
export type EngineCycle = {
  id: number; project: string | null; ts: string | null; ms: number | null;
  tickets: number | null; board: number | null; backlog: number | null; planned: number | null;
  findings: { total: number | null; bySubstate: Record<string, number> | null } | null;
  executed: unknown[] | null; cards: unknown[] | null; receipts: unknown[] | null;
  signals: Record<string, unknown> | null; woken: Record<string, unknown> | null; warnings: unknown[] | null;
  rawJson: string | null; blobId: number | null;
};

export type SearchParams = {
  q: string; project?: string; role?: string; isError?: string; label?: string;
  from?: string; to?: string;
};

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} — ${path}`);
  return (await res.json()) as T;
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    cache: 'no-store',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} — ${path}`);
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

export const api = {
  projects: () => get<ProjectSummary[]>('/api/projects'),
  sessions: (project: string) => get<SessionSummary[]>(`/api/projects/${encodeURIComponent(project)}/sessions`),
  timeline: (hash: string, opts?: { since?: string; all?: boolean }) => {
    const qs = new URLSearchParams();
    if (opts?.since) qs.set('since', opts.since);
    if (opts?.all) qs.set('all', 'true');
    return get<SessionTimeline>(
      `/api/sessions/${encodeURIComponent(hash)}/timeline${qs.size ? `?${qs}` : ''}`,
    );
  },
  projectTimeline: (
    project: string,
    opts?: { offset?: number; limit?: number; turn?: string; session?: string },
  ) => {
    const qs = new URLSearchParams();
    if (opts?.offset) qs.set('offset', String(opts.offset));
    if (opts?.limit) qs.set('limit', String(opts.limit));
    if (opts?.turn) qs.set('turn', opts.turn);
    if (opts?.session) qs.set('session', opts.session);
    return get<SessionTimeline>(
      `/api/projects/${encodeURIComponent(project)}/timeline${qs.size ? `?${qs}` : ''}`,
    );
  },
  detail: (id: number, view: ViewMode = 'increment') =>
    get<RecordDetail>(`/api/records/${id}/detail?view=${view}`),
  turnDetails: (id: number, offset = 0, limit = 10, includeSys = false) =>
    get<TurnDetails>(`/api/records/${id}/details?offset=${offset}&limit=${limit}&includeSys=${includeSys}`),
  rawRecord: async (id: number) => {
    const res = await fetch(`${API_BASE}/api/records/${id}/raw`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} — /api/records/${id}/raw`);
    return res.text();
  },
  search: (p: SearchParams) =>
    get<SearchResponse>(
      '/api/search?' +
        new URLSearchParams(
          Object.entries(p).filter(([, v]) => v !== undefined && v !== '') as [string, string][],
        ).toString(),
    ),
  autoModelSettings: () => get<AutoModelSettingsView>('/api/settings/auto-model'),
  /** 400 时把后端给的校验原因透出来(否则用户只看到 "400 Bad Request")。 */
  saveAutoModelSettings: async (body: unknown) => {
    const res = await fetch(`${API_BASE}/api/settings/auto-model`, {
      method: 'PUT', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok) throw new Error((payload as { message?: string; error?: string } | null)?.message ?? `HTTP ${res.status}`);
    return payload as AutoModelSettingsView;
  },
  resetAutoModelSettings: () => send<AutoModelSettingsView>('DELETE', '/api/settings/auto-model'),
  labels: () => get<LabelRow[]>('/api/labels'),
  createLabel: (name: string) => send<LabelRow>('POST', '/api/labels', { name }),
  renameLabel: (id: number, name: string) => send<LabelRow>('PUT', `/api/labels/${id}`, { name }),
  deleteLabel: (id: number) => send<void>('DELETE', `/api/labels/${id}`),
  attachLabel: (recordId: number, labelId: number) => send<void>('PUT', `/api/records/${recordId}/labels/${labelId}`),
  detachLabel: (recordId: number, labelId: number) =>
    send<void>('DELETE', `/api/records/${recordId}/labels/${labelId}`),
  attachTurnLabel: (sessionHash: string, turnKey: string, labelId: number) =>
    send<{ affected: number }>(
      'POST',
      `/api/sessions/${encodeURIComponent(sessionHash)}/turns/${encodeURIComponent(turnKey)}/labels/${labelId}`,
    ),
  ticket: (ticket: string) => get<TicketResponse>(`/api/tickets/${encodeURIComponent(ticket)}`),
  stats: (from?: string, to?: string) => {
    const qs = new URLSearchParams();
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    return get<StatsResponse>(`/api/stats${qs.size ? `?${qs}` : ''}`);
  },
  engineCycles: (project?: string, limit?: number) => {
    const qs = new URLSearchParams();
    if (project) qs.set('project', project);
    if (limit) qs.set('limit', String(limit));
    return get<EngineCycle[]>(`/api/engine/cycles${qs.size ? `?${qs}` : ''}`);
  },
};

/** 后端只读 API(端口 8090)。单机单人:环境变量可覆盖。 */
const BASE = process.env.NEXT_PUBLIC_API_BASE ?? 'http://localhost:8090';

export type ProjectSummary = { project: string; sessions: number; records: number; lastTs: string | null; cost: number };
export type SessionSummary = {
  sessionHash: string; startedAt: string; endedAt: string; turns: number; cost: number; models: string[];
};
export type TimelineMessage = {
  recordId: number; ts: string; role: 'in' | 'out' | string; body: string; chars: number | null;
  model: string | null; modelChanged: boolean; hasDetail: boolean;
};
export type TimelineTurn = {
  turnFile: string; startedAt: string;
  summary: { tools: number; cost: number; models: string[] };
  messages: TimelineMessage[];
};
export type SessionTimeline = {
  sessionHash: string; project: string; startedAt: string; endedAt: string; turns: TimelineTurn[];
};
export type RecordDetail = {
  recordId: number; fileName: string; ts: string; seq: number; role: string; tier: string;
  model: string | null; provider: string | null; toolName: string | null; isError: boolean | null;
  tokensIn: number | null; tokensOut: number | null; cost: number | null;
  thinkingLevel: string | null; chars: number | null; extraJson: string | null; body: string;
};

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} — ${path}`);
  return (await res.json()) as T;
}

export const api = {
  projects: () => get<ProjectSummary[]>('/api/projects'),
  sessions: (project: string) => get<SessionSummary[]>(`/api/projects/${encodeURIComponent(project)}/sessions`),
  timeline: (hash: string) => get<SessionTimeline>(`/api/sessions/${encodeURIComponent(hash)}/timeline`),
  detail: (id: number) => get<RecordDetail>(`/api/records/${id}/detail`),
};

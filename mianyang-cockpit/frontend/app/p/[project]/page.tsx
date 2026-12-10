import { Alert, Container } from '@mui/material';
import { api, type SessionSummary, type SessionTimeline } from '@/lib/api';
import { TimelineBoard } from '@/components/timeline/TimelineBoard';

export const dynamic = 'force-dynamic';

type Raw = Record<string, string | string[] | undefined>;

/** 项目 = 一张跨会话时间线表。初始窗口 server 渲染;上/下滚动与「更早/更新」由 TimelineBoard 增量加载(MIANYANG-10)。 */
export default async function ProjectTimelinePage({
  params,
  searchParams,
}: {
  params: Promise<{ project: string }>;
  searchParams: Promise<Raw>;
}) {
  const { project } = await params;
  const raw = await searchParams;
  const one = (k: string) => {
    const v = raw[k];
    return (Array.isArray(v) ? v[0] : v) ?? '';
  };
  // 默认「工具链」:整轮底层记录原文全出(含 wire = agent↔model 原始会话),不做增量/折叠处理
  const view = (['increment', 'request', 'tools'] as const).find((v) => v === one('view')) ?? 'tools';
  const num = (k: string) => {
    const n = Number(one(k));
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  const rawLimit = num('limit');
  const limit = rawLimit && [3, 5, 10].includes(rawLimit) ? rawLimit : 3;
  const turn = one('turn') || undefined;
  const session = one('session') || undefined;
  const sys = one('sys') === '1';

  let tl: SessionTimeline | null = null;
  let sessions: SessionSummary[] = [];
  let error: string | null = null;
  try {
    [tl, sessions] = await Promise.all([
      api.projectTimeline(project, { turn, session, limit }),
      api.sessions(project),
    ]);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  if (error) {
    return (
      <Container maxWidth={false} sx={{ py: 4 }}>
        <Alert severity="error">{error}</Alert>
      </Container>
    );
  }
  if (!tl) {
    return (
      <Container maxWidth={false} sx={{ py: 4 }}>
        <Alert severity="info">空</Alert>
      </Container>
    );
  }

  // key:直达参数/开关变化时重置累积窗口(直达=清屏;滚动增量在组件内部,不换 URL)
  return (
    <TimelineBoard
      key={`${session ?? ''}|${turn ?? ''}|${view}|${limit}`}
      project={project}
      initial={tl}
      sessions={sessions}
      view={view}
      limit={limit}
      session={session}
      turn={turn}
      sys={sys}
    />
  );
}

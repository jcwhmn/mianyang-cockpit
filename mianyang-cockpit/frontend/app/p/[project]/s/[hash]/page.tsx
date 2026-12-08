import Link from 'next/link';
import { Alert, Box, Container, Divider, Paper, Stack, Typography } from '@mui/material';
import { api, type SessionTimeline, type ViewMode } from '@/lib/api';
import { rowsWithDateHeaders, shiftDay, todayYmd, weekday, ymd } from '@/lib/time';
import { RestartDivider, TimelineRow, TurnSummary } from '@/components/timeline/TimelineRow';
import { ReloadButton } from '@/components/ReloadButton';

export const dynamic = 'force-dynamic';

type Raw = Record<string, string | string[] | undefined>;

export default async function TimelinePage({
  params,
  searchParams,
}: {
  params: Promise<{ project: string; hash: string }>;
  searchParams: Promise<Raw>;
}) {
  const { project, hash } = await params;
  const raw = await searchParams;
  const one = (k: string) => {
    const v = raw[k];
    return (Array.isArray(v) ? v[0] : v) ?? '';
  };
  const all = one('all') === '1' || one('all') === 'true';
  const since = one('since');
  const view = (['increment', 'request', 'tools'] as const).find((v) => v === one('view')) ?? 'increment';
  let tl: SessionTimeline | null = null;
  let error: string | null = null;
  try {
    tl = await api.timeline(hash, { since, all });
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  if (error) {
    return (
      <Container maxWidth="lg" sx={{ py: 4 }}>
        <Alert severity="error">{error}</Alert>
      </Container>
    );
  }
  if (!tl) {
    return (
      <Container maxWidth="lg" sx={{ py: 4 }}>
        <Alert severity="info">空</Alert>
      </Container>
    );
  }

  const rows = rowsWithDateHeaders(tl.turns);
  const base = `/p/${project}/s/${hash}`;
  /** 带上当前 since/all/view 的页内链接(切换视图不丢窗口)。 */
  const href = (o: { since?: string | null; all?: boolean; view?: string }) => {
    const q = new URLSearchParams();
    const s = o.since !== undefined ? o.since : since;
    if (s) q.set('since', s);
    if (o.all ?? all) q.set('all', '1');
    q.set('view', o.view ?? view);
    return `${base}?${q}`;
  };
  const VIEWS: { v: ViewMode; label: string }[] = [
    { v: 'increment', label: '增量' },
    { v: 'request', label: '请求' },
    { v: 'tools', label: '工具链' },
  ];
  const earliest = tl.turns.length > 0 ? ymd(tl.turns[0].startedAt) : tl.since;
  const older = earliest ? shiftDay(earliest, -1) : null;

  return (
    <Container maxWidth={false} sx={{ py: 4 }}>
      <Typography variant="overline" color="text.secondary">
        <Link href={`/p/${project}`} style={{ color: 'inherit' }}>← {project} 会话</Link>
      </Typography>
      <Typography variant="h6" gutterBottom>
        {hash} · {tl.turns.length} 轮
      </Typography>

      <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 1 }}>
        <Typography variant="caption" color="text.secondary">起始时间:</Typography>
        <Link href={href({ since: todayYmd() })} style={{ fontSize: 13 }}>今天</Link>
        <Link href={href({ since: shiftDay(todayYmd(), -1) })} style={{ fontSize: 13 }}>昨天</Link>
        <Box component="form" method="get" action={base} sx={{ display: 'flex', gap: 0.5, alignItems: 'center' }}>
          <input name="since" type="date" defaultValue={tl.since ?? ''} style={{ fontSize: 12, padding: '2px 4px' }} />
          <input name="view" type="hidden" value={view} />
          <Box component="button" type="submit" sx={{ fontSize: 12, cursor: 'pointer' }}>定位</Box>
        </Box>
        <Link href={href({ all: true })} style={{ fontSize: 13 }}>全部</Link>
        {/* 刷新 = 整页 reload(展开会收起;滚动位置由浏览器恢复);不重启进程。普通 <a> 会被客户端路由接管成软导航,所以用 ReloadButton */}
        <ReloadButton />
        <Typography variant="caption" color="text.secondary" sx={{ ml: 'auto' }}>第三列:</Typography>
        {VIEWS.map(({ v, label }) => (
          <Link
            key={v}
            href={href({ view: v })}
            style={{ fontSize: 13, fontWeight: v === view ? 700 : 400, textDecoration: v === view ? 'none' : 'underline' }}
          >
            {label}
          </Link>
        ))}
      </Stack>

      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 2 }}>
        {tl.since ? `显示 ${tl.since} 起的轮` : '显示全部轮'}
        {tl.earlierTurns > 0 ? `;更早还有 ${tl.earlierTurns} 轮` : ''}
        {tl.since ? '' : ` · 会话起 ${ymd(tl.startedAt)}`}
      </Typography>

      {tl.earlierTurns > 0 && older && tl.turns.length > 0 && (
        <Box sx={{ mb: 2 }}>
          <Link href={href({ since: older })} style={{ fontSize: 13 }}>
            ↑ 再往前看(从 {older} 起)
          </Link>
        </Box>
      )}

      {tl.turns.length === 0 && (
        <Alert severity="info">
          这个日期之后没有轮。
          {older && <Link href={href({ since: older })} style={{ marginLeft: 8 }}>← 看 {older} 及更早</Link>}
        </Alert>
      )}

      <Paper variant="outlined" sx={{ p: 2 }}>
        <Stack spacing={0}>
          {rows.map((row) =>
            row.kind === 'date' ? (
              <Box key={row.key} sx={{ pt: 2, pb: 1 }}>
                <Typography variant="subtitle2" color="text.secondary">
                  {row.date} {weekday(tl.startedAt)}
                </Typography>
                <Divider />
              </Box>
            ) : (
              <Box key={row.key}>
                <TimelineRow msg={tl.turns[row.turnIndex].messages[row.msgIndex]} view={view} />
                {row.msgIndex === tl.turns[row.turnIndex].messages.length - 1 && (
                  <TurnSummary turn={tl.turns[row.turnIndex]} sessionHash={tl.sessionHash} />
                )}
              </Box>
            ),
          )}
        </Stack>
      </Paper>

      <Box sx={{ mt: 2 }}>
        <Typography variant="caption" color="text.secondary">
          会话起止:{ymd(tl.startedAt)} — {ymd(tl.endedAt)}。重启线在会话切换处显示。
        </Typography>
        {tl.earlierTurns > 0 && older && (
          <Box sx={{ mt: 1 }}>
            <Link href={href({ since: older })} style={{ fontSize: 13 }}>
              ↑ 再往前看(从 {older} 起,还有 {tl.earlierTurns} 轮)
            </Link>
          </Box>
        )}
      </Box>
    </Container>
  );
}

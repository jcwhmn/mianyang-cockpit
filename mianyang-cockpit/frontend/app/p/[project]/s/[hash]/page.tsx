import Link from 'next/link';
import { Alert, Box, Container, Divider, Paper, Stack, Typography } from '@mui/material';
import { api, type SessionTimeline } from '@/lib/api';
import { rowsWithDateHeaders, shiftDay, todayYmd, weekday, ymd } from '@/lib/time';
import { RestartDivider, TimelineRow, TurnSummary } from '@/components/timeline/TimelineRow';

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
  const earliest = tl.turns.length > 0 ? ymd(tl.turns[0].startedAt) : tl.since;
  const older = earliest ? shiftDay(earliest, -1) : null;

  return (
    <Container maxWidth="lg" sx={{ py: 4 }}>
      <Typography variant="overline" color="text.secondary">
        <Link href={`/p/${project}`} style={{ color: 'inherit' }}>← {project} 会话</Link>
      </Typography>
      <Typography variant="h6" gutterBottom>
        {hash} · {tl.turns.length} 轮
      </Typography>

      <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 1 }}>
        <Typography variant="caption" color="text.secondary">起始时间:</Typography>
        <Link href={`${base}?since=${todayYmd()}`} style={{ fontSize: 13 }}>今天</Link>
        <Link href={`${base}?since=${shiftDay(todayYmd(), -1)}`} style={{ fontSize: 13 }}>昨天</Link>
        <Box component="form" method="get" action={base} sx={{ display: 'flex', gap: 0.5, alignItems: 'center' }}>
          <input name="since" type="date" defaultValue={tl.since ?? ''} style={{ fontSize: 12, padding: '2px 4px' }} />
          <Box component="button" type="submit" sx={{ fontSize: 12, cursor: 'pointer' }}>定位</Box>
        </Box>
        <Link href={`${base}?all=1`} style={{ fontSize: 13 }}>全部</Link>
      </Stack>

      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 2 }}>
        {tl.since ? `显示 ${tl.since} 起的轮` : '显示全部轮'}
        {tl.earlierTurns > 0 ? `;更早还有 ${tl.earlierTurns} 轮` : ''}
        {tl.since ? '' : ` · 会话起 ${ymd(tl.startedAt)}`}
      </Typography>

      {tl.earlierTurns > 0 && older && tl.turns.length > 0 && (
        <Box sx={{ mb: 2 }}>
          <Link href={`${base}?since=${older}`} style={{ fontSize: 13 }}>
            ↑ 再往前看(从 {older} 起)
          </Link>
        </Box>
      )}

      {tl.turns.length === 0 && (
        <Alert severity="info">
          这个日期之后没有轮。
          {older && <Link href={`${base}?since=${older}`} style={{ marginLeft: 8 }}>← 看 {older} 及更早</Link>}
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
                <TimelineRow msg={tl.turns[row.turnIndex].messages[row.msgIndex]} />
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
            <Link href={`${base}?since=${older}`} style={{ fontSize: 13 }}>
              ↑ 再往前看(从 {older} 起,还有 {tl.earlierTurns} 轮)
            </Link>
          </Box>
        )}
      </Box>
    </Container>
  );
}

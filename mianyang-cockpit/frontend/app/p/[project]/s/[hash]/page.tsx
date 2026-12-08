import Link from 'next/link';
import { Alert, Box, Container, Divider, Paper, Stack, Typography } from '@mui/material';
import { api, type SessionTimeline } from '@/lib/api';
import { rowsWithDateHeaders, weekday, ymd } from '@/lib/time';
import { RestartDivider, TimelineRow, TurnSummary } from '@/components/timeline/TimelineRow';

export const dynamic = 'force-dynamic';

export default async function TimelinePage({
  params,
}: {
  params: Promise<{ project: string; hash: string }>;
}) {
  const { project, hash } = await params;
  let tl: SessionTimeline | null = null;
  let error: string | null = null;
  try {
    tl = await api.timeline(hash);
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

  return (
    <Container maxWidth="lg" sx={{ py: 4 }}>
      <Typography variant="overline" color="text.secondary">
        <Link href={`/p/${project}`} style={{ color: 'inherit' }}>← {project} 会话</Link>
      </Typography>
      <Typography variant="h6" gutterBottom>
        {hash} · {tl.turns.length} 轮
      </Typography>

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
      </Box>
    </Container>
  );
}

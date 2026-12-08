import Link from 'next/link';
import { Alert, Box, Container, Stack, Typography } from '@mui/material';
import { api, type SessionSummary } from '@/lib/api';
import { hhmm, ymd } from '@/lib/time';
import { RestartDivider } from '@/components/timeline/TimelineRow';

export const dynamic = 'force-dynamic';

export default async function SessionsPage({ params }: { params: Promise<{ project: string }> }) {
  const { project } = await params;
  let sessions: SessionSummary[] = [];
  let error: string | null = null;
  try {
    sessions = await api.sessions(project);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  return (
    <Container maxWidth="lg" sx={{ py: 4 }}>
      <Typography variant="overline" color="text.secondary">
        <Link href="/" style={{ color: 'inherit' }}>← 项目</Link>
      </Typography>
      <Typography variant="h5" gutterBottom>{project} · 会话</Typography>

      {error && <Alert severity="error">{error}(后端 8090 起了吗?)</Alert>}
      {!error && sessions.length === 0 && (
        <Alert severity="info">没有会话。先让后端摄取(D:/data/mianyang 下要有记录 md)。</Alert>
      )}

      {/* 每个会话 = 一次 pi 启动;会话之间画重启线(用户需求:一眼看出这里重启过) */}
      {!error && sessions.map((s) => (
        <Box key={s.sessionHash}>
          <RestartDivider at={`${ymd(s.startedAt)} ${hhmm(s.startedAt)}`} source={s.models[0]} />
          <Stack direction="row" spacing={2} sx={{ px: 0.5, alignItems: 'baseline' }}>
            <Link href={`/p/${project}/s/${s.sessionHash}`} style={{ fontWeight: 600 }}>
              {s.sessionHash}
            </Link>
            <Typography variant="caption" color="text.secondary">
              {hhmm(s.startedAt)} → {hhmm(s.endedAt)} · {s.turns} 轮 · ${s.cost.toFixed(6)}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {s.models.join(' → ')}
            </Typography>
          </Stack>
        </Box>
      ))}

      <Box sx={{ mt: 3 }}>
        <Typography variant="caption" color="text.secondary">
          每条分隔线 = 一次 pi 会话启动(新进程 = 新会话)。
        </Typography>
      </Box>
    </Container>
  );
}

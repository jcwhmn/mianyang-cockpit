import Link from 'next/link';
import { Alert, Card, CardContent, Container, Grid, Stack, Typography } from '@mui/material';
import { api, type ProjectSummary } from '@/lib/api';
import { ymd } from '@/lib/time';

export const dynamic = 'force-dynamic';

export default async function Home() {
  let projects: ProjectSummary[] = [];
  let error: string | null = null;
  try {
    projects = await api.projects();
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  return (
    <Container maxWidth="lg" sx={{ py: 6 }}>
      <Typography variant="h4" gutterBottom>mianyang cockpit</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
        pi 会话记录驾驶舱 · 原型 v0.1
      </Typography>

      {error && <Alert severity="error">读不到后端:{error}(先起 `./gradlew :api:bootRun`,端口 8090)</Alert>}
      {!error && projects.length === 0 && <Alert severity="info">还没有记录。让后端跑一轮摄取。</Alert>}

      <Grid container spacing={2}>
        {projects.map((p) => (
          <Grid size={{ xs: 12, sm: 6, md: 4 }} key={p.project}>
            <Card variant="outlined">
              <Link href={`/p/${p.project}`} style={{ textDecoration: 'none', color: 'inherit', display: 'block' }}>
                <CardContent>
                  <Typography variant="h6">{p.project}</Typography>
                  <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
                    <Typography variant="caption" color="text.secondary">{p.sessions} 会话</Typography>
                    <Typography variant="caption" color="text.secondary">·</Typography>
                    <Typography variant="caption" color="text.secondary">{p.records} 条记录</Typography>
                  </Stack>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                    最近 {p.lastTs ? ymd(p.lastTs) : '—'} · ${p.cost.toFixed(4)}
                  </Typography>
                </CardContent>
              </Link>
            </Card>
          </Grid>
        ))}
      </Grid>
    </Container>
  );
}

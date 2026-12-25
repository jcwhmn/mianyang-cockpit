import Link from 'next/link';
import {
  Alert,
  Box,
  Button,
  Container,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { api, type TicketResponse } from '@/lib/api';

export const dynamic = 'force-dynamic';

type Raw = Record<string, string | string[] | undefined>;

/** 按票聚合(MIANYANG-20):?ticket=YPJ-214 → 该票全部 session + session/flow/qa 三路时间线。 */
export default async function TicketsPage({ searchParams }: { searchParams: Promise<Raw> }) {
  const raw = await searchParams;
  const one = (k: string) => {
    const v = raw[k];
    return (Array.isArray(v) ? v[0] : v) ?? '';
  };
  const ticket = one('ticket').trim();
  let data: TicketResponse | null = null;
  let error: string | null = null;
  if (ticket) {
    try {
      data = await api.ticket(ticket);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  return (
    <Container maxWidth="lg" sx={{ py: 3 }}>
      <Typography variant="h5" sx={{ mb: 2 }}>按票聚合</Typography>
      <Box component="form" action="/tickets" method="get" sx={{ mb: 3 }}>
        <Stack direction="row" spacing={2}>
          <TextField name="ticket" size="small" label="票号" defaultValue={ticket} placeholder="如 YPJ-214 / MIANYANG-20" />
          <Button type="submit" variant="contained">查看</Button>
        </Stack>
      </Box>
      {error && <Alert severity="error">{error}</Alert>}
      {data && (
        <>
          <Typography variant="h6" sx={{ mb: 1 }}>{data.ticket} · sessions ({data.sessions.length})</Typography>
          {data.sessions.length === 0 ? (
            <Typography color="text.secondary" sx={{ mb: 2 }}>无 session(需要 dev-&lt;票&gt; / mt-&lt;票&gt; 的 pi session)</Typography>
          ) : (
            <Stack spacing={1} sx={{ mb: 3 }}>
              {data.sessions.map((s) => (
                <Paper key={s.sessionHash} sx={{ p: 1.5 }}>
                  <Link href={`/p/${s.project}?session=${s.sessionHash}`} style={{ color: 'inherit' }}>
                    {s.sessionHash} · {s.project} · {s.turns} 轮 · ${s.cost.toFixed(4)} · {s.models.join(', ') || '?'}
                  </Link>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                    {s.sessionId} · {s.startedAt} ~ {s.endedAt}
                  </Typography>
                </Paper>
              ))}
            </Stack>
          )}
          <Typography variant="h6" sx={{ mb: 1 }}>三路时间线 ({data.events.length})</Typography>
          <TableContainer component={Paper} sx={{ maxHeight: 640 }}>
            <Table size="small" stickyHeader>
              <TableHead>
                <TableRow>
                  <TableCell>时间</TableCell>
                  <TableCell>来源</TableCell>
                  <TableCell>角色/类型</TableCell>
                  <TableCell>标题</TableCell>
                  <TableCell>详情</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {data.events.map((e, i) => (
                  <TableRow key={`${e.source}-${e.recordId ?? i}`}>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>{e.ts ?? '—'}</TableCell>
                    <TableCell>{e.source}</TableCell>
                    <TableCell>{e.kind ?? '—'}</TableCell>
                    <TableCell>{e.title ?? '—'}</TableCell>
                    <TableCell sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{e.detail ?? '—'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        </>
      )}
    </Container>
  );
}

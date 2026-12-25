import {
  Alert,
  Box,
  Container,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import { api, type EngineCycle } from '@/lib/api';
import { briefItems, findingsSummary, fmtCycleTs } from '@/lib/engine';
export const dynamic = 'force-dynamic';
type Raw = Record<string, string | string[] | undefined>;
const fieldSx = {
  px: 1, py: 0.5, borderRadius: 1, border: 1, borderColor: 'divider', bgcolor: 'background.paper',
  fontSize: 13, fontFamily: 'inherit',
};
const LIMITS = [10, 20, 50, 100, 200];
export default async function EnginePage({ searchParams }: { searchParams: Promise<Raw> }) {
  const raw = await searchParams;
  const one = (k: string) => {
    const v = raw[k];
    return (Array.isArray(v) ? v[0] : v) ?? '';
  };
  const project = one('project').trim();
  const requested = Number(one('limit') || '20');
  const limit = LIMITS.includes(requested) ? requested : 20;
  let cycles: EngineCycle[] | null = null;
  let error: string | null = null;
  try {
    cycles = await api.engineCycles(project || undefined, limit);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  return (
    <Container maxWidth="lg" sx={{ py: 4 }}>
      <Typography variant="h6" gutterBottom>引擎周期 · boss cycle.jsonl</Typography>
      <Box component="form" method="get" action="/engine" sx={{ mb: 2, display: 'flex', gap: 1, alignItems: 'center' }}>
        <input name="project" defaultValue={project} placeholder="项目(留空=全部)" style={fieldSx} />
        <select name="limit" defaultValue={String(limit)} style={fieldSx}>
          {LIMITS.map((n) => (
            <option key={n} value={n}>{n} 轮</option>
          ))}
        </select>
        <Box component="button" type="submit" sx={{ ...fieldSx, cursor: 'pointer', border: 1 }}>应用</Box>
        <Typography variant="caption" color="text.secondary">只读 · 时间倒序 · 最多 200 轮</Typography>
      </Box>
      {error && <Alert severity="error">读不到引擎周期:{error}</Alert>}
      {cycles && (
        <Paper variant="outlined">
          <TableContainer>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>时间</TableCell>
                  <TableCell>项目</TableCell>
                  <TableCell>票数(看板/backlog)</TableCell>
                  <TableCell>findings(子状态)</TableCell>
                  <TableCell>执行</TableCell>
                  <TableCell>卡片</TableCell>
                  <TableCell align="right">耗时</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {cycles.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                      {fmtCycleTs(c.ts)}
                    </TableCell>
                    <TableCell>{c.project ?? '—'}</TableCell>
                    <TableCell>
                      {c.tickets ?? '—'} ({c.board ?? '—'}/{c.backlog ?? '—'})
                    </TableCell>
                    <TableCell sx={{ fontSize: 12, color: 'text.secondary' }}>
                      {findingsSummary(c.findings)}
                    </TableCell>
                    <TableCell sx={{ fontSize: 12 }}>{briefItems(c.executed)}</TableCell>
                    <TableCell sx={{ fontSize: 12 }}>
                      {briefItems(c.cards)}
                      {Array.isArray(c.receipts) && c.receipts.length > 0 ? ` · 回执 ${c.receipts.length}` : ''}
                    </TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                      {c.ms != null ? `${c.ms} ms` : '—'}
                    </TableCell>
                  </TableRow>
                ))}
                {cycles.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={7}>
                      <Typography variant="body2" color="text.secondary">暂无周期记录</Typography>
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </TableContainer>
        </Paper>
      )}
    </Container>
  );
}

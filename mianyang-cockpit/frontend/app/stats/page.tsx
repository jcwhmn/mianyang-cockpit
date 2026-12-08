import { Alert, Box, Container, Paper, Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { api, type StatsResponse } from '@/lib/api';

export const dynamic = 'force-dynamic';

type Raw = Record<string, string | string[] | undefined>;

const fieldSx = {
  px: 1, py: 0.5, borderRadius: 1, border: 1, borderColor: 'divider', bgcolor: 'background.paper',
  fontSize: 13, fontFamily: 'inherit',
};

export default async function StatsPage({ searchParams }: { searchParams: Promise<Raw> }) {
  const raw = await searchParams;
  const one = (k: string) => {
    const v = raw[k];
    return (Array.isArray(v) ? v[0] : v) ?? '';
  };
  const from = one('from') || undefined;
  const to = one('to') || undefined;

  let stats: StatsResponse | null = null;
  let error: string | null = null;
  try {
    stats = await api.stats(from, to);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  const maxCost = Math.max(0, ...(stats?.days.map((d) => d.cost) ?? [0]));
  const totals = (stats?.days ?? []).reduce(
    (acc, d) => ({
      cost: acc.cost + d.cost,
      tokens: acc.tokens + d.tokens,
      turns: acc.turns + d.turns,
      toolCalls: acc.toolCalls + d.toolCalls,
    }),
    { cost: 0, tokens: 0, turns: 0, toolCalls: 0 },
  );

  return (
    <Container maxWidth="lg" sx={{ py: 4 }}>
      <Typography variant="h6" gutterBottom>统计 · 日 × 项目</Typography>

      <Box component="form" method="get" action="/stats" sx={{ mb: 2, display: 'flex', gap: 1, alignItems: 'center' }}>
        <input name="from" type="date" defaultValue={from} style={fieldSx} />
        <input name="to" type="date" defaultValue={to} style={fieldSx} />
        <Box component="button" type="submit" sx={{ ...fieldSx, cursor: 'pointer', border: 1 }}>应用</Box>
      </Box>

      {error && <Alert severity="error">读不到统计:{error}</Alert>}
      {stats && (
        <>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
            合计 ${totals.cost.toFixed(6)} · {totals.tokens} tokens · {totals.turns} 轮 · {totals.toolCalls} 次工具调用
          </Typography>

          <Paper variant="outlined">
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>日</TableCell>
                  <TableCell>项目</TableCell>
                  <TableCell align="right">cost</TableCell>
                  <TableCell>cost 占比</TableCell>
                  <TableCell align="right">tokens</TableCell>
                  <TableCell align="right">轮数</TableCell>
                  <TableCell align="right">工具调用</TableCell>
                  <TableCell align="right">失败率</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {stats.days.map((d) => (
                  <TableRow key={`${d.day}-${d.project}`}>
                    <TableCell>{d.day}</TableCell>
                    <TableCell>{d.project}</TableCell>
                    <TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                      ${d.cost.toFixed(6)}
                    </TableCell>
                    <TableCell sx={{ minWidth: 120 }}>
                      <Box sx={{ height: 6, bgcolor: 'grey.100', borderRadius: 1 }}>
                        <Box
                          sx={{
                            width: `${maxCost > 0 ? Math.round((d.cost / maxCost) * 100) : 0}%`,
                            height: '100%', bgcolor: 'primary.main', borderRadius: 1,
                          }}
                        />
                      </Box>
                    </TableCell>
                    <TableCell align="right">{d.tokens}</TableCell>
                    <TableCell align="right">{d.turns}</TableCell>
                    <TableCell align="right">{d.toolCalls}</TableCell>
                    <TableCell align="right">
                      {d.toolCalls > 0 ? `${(d.errRate * 100).toFixed(1)}%` : '—'}
                    </TableCell>
                  </TableRow>
                ))}
                {stats.days.length === 0 && (
                  <TableRow><TableCell colSpan={8}>该范围没有记录。</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </Paper>

          <Typography variant="subtitle2" sx={{ mt: 4, mb: 1 }}>模型分布(仅 out)</Typography>
          <Paper variant="outlined">
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>项目</TableCell>
                  <TableCell>模型</TableCell>
                  <TableCell align="right">cost</TableCell>
                  <TableCell align="right">tokens</TableCell>
                  <TableCell align="right">轮数</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {stats.models.map((m) => (
                  <TableRow key={`${m.project}-${m.model}`}>
                    <TableCell>{m.project}</TableCell>
                    <TableCell>{m.model}</TableCell>
                    <TableCell align="right">${m.cost.toFixed(6)}</TableCell>
                    <TableCell align="right">{m.tokens}</TableCell>
                    <TableCell align="right">{m.turns}</TableCell>
                  </TableRow>
                ))}
                {stats.models.length === 0 && (
                  <TableRow><TableCell colSpan={5}>无 out 记录。</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </Paper>
        </>
      )}
    </Container>
  );
}
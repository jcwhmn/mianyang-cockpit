import Link from 'next/link';
import { Alert, Box, Chip, Container, Divider, Grid, Paper, Stack, Typography } from '@mui/material';
import { api, type LabelRow, type ProjectSummary, type SearchParams, type SearchResponse } from '@/lib/api';
import { snippetSegments } from '@/lib/snippet';
import { hhmm, ymd } from '@/lib/time';

export const dynamic = 'force-dynamic';

type Raw = Record<string, string | string[] | undefined>;

const fieldSx = {
  px: 1, py: 0.5, borderRadius: 1, border: 1, borderColor: 'divider', bgcolor: 'background.paper',
  fontSize: 13, fontFamily: 'inherit', width: '100%',
};

export default async function SearchPage({ searchParams }: { searchParams: Promise<Raw> }) {
  const raw = await searchParams;
  const one = (k: string) => {
    const v = raw[k];
    return (Array.isArray(v) ? v[0] : v) ?? '';
  };
  const params: SearchParams = {
    q: one('q'), project: one('project'), role: one('role'), isError: one('isError'),
    label: one('label'), from: one('from'), to: one('to'),
  };

  let projects: ProjectSummary[] = [];
  let labels: LabelRow[] = [];
  try {
    [projects, labels] = await Promise.all([api.projects(), api.labels()]);
  } catch {
    /* 过滤项取不到不该挡住搜索 */
  }

  let result: SearchResponse | null = null;
  let error: string | null = null;
  if (params.q.trim()) {
    try {
      result = await api.search(params);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  return (
    <Container maxWidth="lg" sx={{ py: 4 }}>
      <Typography variant="h6" gutterBottom>全文搜索</Typography>
      <Typography variant="caption" color="text.secondary">
        正文 + 工具参数/结果(不含 wire);中文 ≥3 字走索引,两字词退化为 LIKE。
      </Typography>

      <Grid container spacing={3} sx={{ mt: 1 }}>
        <Grid size={{ xs: 12, md: 3 }}>
          <Box component="form" method="get" action="/search">
            <Stack spacing={1.5}>
              <input name="q" defaultValue={params.q} placeholder="关键词" style={fieldSx as object} />
              <select name="project" defaultValue={params.project} style={fieldSx as object}>
                <option value="">全部项目</option>
                {projects.map((p) => <option key={p.project} value={p.project}>{p.project}</option>)}
              </select>
              <select name="role" defaultValue={params.role} style={fieldSx as object}>
                <option value="">全部 role</option>
                {['in', 'out', 'tool', 'sys'].map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
              <select name="isError" defaultValue={params.isError} style={fieldSx as object}>
                <option value="">不论成败</option>
                <option value="false">仅成功</option>
                <option value="true">仅失败</option>
              </select>
              <select name="label" defaultValue={params.label} style={fieldSx as object}>
                <option value="">全部 label</option>
                {labels.map((l) => <option key={l.id} value={l.name}>{l.name} ({l.records})</option>)}
              </select>
              <Box component="label" sx={{ fontSize: 12, color: 'text.secondary' }}>起(含)</Box>
              <input name="from" type="date" defaultValue={params.from} style={fieldSx as object} />
              <Box component="label" sx={{ fontSize: 12, color: 'text.secondary' }}>止(含)</Box>
              <input name="to" type="date" defaultValue={params.to} style={fieldSx as object} />
              <Box component="button" type="submit" sx={{ ...fieldSx, cursor: 'pointer' }}>搜索</Box>
              <Link href="/search" style={{ fontSize: 13, color: 'inherit' }}>清除条件</Link>
            </Stack>
          </Box>
        </Grid>

        <Grid size={{ xs: 12, md: 9 }}>
          {error && <Alert severity="error">搜索失败:{error}</Alert>}
          {!params.q.trim() && <Alert severity="info">输入关键词开始搜索。</Alert>}
          {result && (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
              命中 {result.total} 条,按会话/轮分组{result.total > 200 ? '(仅展示前 200 条)' : ''}
            </Typography>
          )}
          {result?.total === 0 && <Alert severity="info">没有命中。两字中文词会退化为逐字包含匹配。</Alert>}

          {result?.sessions.map((s) => (
            <Paper key={s.sessionHash} variant="outlined" sx={{ p: 2, mb: 2 }}>
              <Stack direction="row" spacing={1} sx={{ alignItems: 'baseline' }}>
                <Typography variant="subtitle2">{s.project}</Typography>
                <Link href={`/p/${s.project}/s/${s.sessionHash}`} style={{ fontSize: 12, color: 'inherit' }}>
                  {s.sessionHash} · 打开时间线 →
                </Link>
              </Stack>
              {s.turns.map((t) => (
                <Box key={t.turnKey} sx={{ mt: 1.5 }}>
                  <Typography variant="caption" color="text.secondary">{t.turnKey}</Typography>
                  <Divider sx={{ mb: 1 }} />
                  <Stack spacing={1}>
                    {t.hits.map((h) => (
                      <Box key={h.recordId}>
                        <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                          <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                            {ymd(h.ts)} {hhmm(h.ts)}
                          </Typography>
                          <Chip size="small" label={h.role} color={h.role === 'in' ? 'primary' : 'default'}
                            variant={h.role === 'in' ? 'filled' : 'outlined'} />
                          {h.toolName && <Chip size="small" label={h.toolName} />}
                          {h.error && <Chip size="small" color="error" label="error" />}
                          {h.labels.map((l) => <Chip key={l} size="small" color="secondary" variant="outlined" label={l} />)}
                        </Stack>
                        <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', mt: 0.5 }}>
                          {snippetSegments(h.snippet).map((seg, i) =>
                            seg.hit ? (
                              <Box key={i} component="span" sx={{ bgcolor: 'warning.light', px: 0.25 }}>{seg.text}</Box>
                            ) : (
                              <span key={i}>{seg.text}</span>
                            ),
                          )}
                        </Typography>
                      </Box>
                    ))}
                  </Stack>
                </Box>
              ))}
            </Paper>
          ))}
        </Grid>
      </Grid>
    </Container>
  );
}
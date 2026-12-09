import Link from 'next/link';
import { Alert, Box, Container, Divider, Paper, Stack, Typography } from '@mui/material';
import { api, type SessionTimeline, type SessionSummary } from '@/lib/api';
import { rowsWithDateHeaders, weekday, ymd, hhmm } from '@/lib/time';
import { RestartDivider, TimelineRow, TurnSummary } from '@/components/timeline/TimelineRow';
import { ReloadButton } from '@/components/ReloadButton';
import { JumpSelect } from '@/components/JumpSelect';

export const dynamic = 'force-dynamic';

type Raw = Record<string, string | string[] | undefined>;

/** 项目 = 一张跨会话时间线表,按轮分页(每页默认 3 轮);工具栏直达 session/轮。 */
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
  const view = (['increment', 'request', 'tools'] as const).find((v) => v === one('view')) ?? 'increment';
  const num = (k: string) => {
    const n = Number(one(k));
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  const offset = num('offset');
  // 每页轮数:用户可选 3/5/10,缺省 3(后端 cap 1..50)
  const limitRaw = num('limit');
  const limit = limitRaw && [3, 5, 10].includes(limitRaw) ? limitRaw : 3;
  const turn = one('turn') || undefined;
  const session = one('session') || undefined;

  let tl: SessionTimeline | null = null;
  let sessions: SessionSummary[] = [];
  let error: string | null = null;
  try {
    [tl, sessions] = await Promise.all([
      api.projectTimeline(project, { offset, limit, turn, session }),      api.sessions(project),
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

  const rows = rowsWithDateHeaders(tl.turns);
  const base = `/p/${project}`;
  /** 窗口链接:换 offset/定位参数,保留当前视图与每页轮数。 */
  const href = (o: { offset?: number; turn?: string; session?: string; view?: string; limit?: number }) => {
    const q = new URLSearchParams({ view: o.view ?? view, limit: String(o.limit ?? limit) });
    if (o.offset) q.set('offset', String(o.offset));
    else if (o.turn) q.set('turn', o.turn);
    else if (o.session) q.set('session', o.session);
    return `${base}?${q}`;
  };
  const VIEWS: { v: 'increment' | 'request' | 'tools'; label: string }[] = [
    { v: 'increment', label: '增量' },
    { v: 'request', label: '请求' },
    { v: 'tools', label: '工具链' },
  ];

  // session 边界:轮的 sessionHash 与上一轮不同 → 画重启线(按行 key 标记)
  const sessionOf = (turnIndex: number) => tl.turns[turnIndex].sessionHash;
  const sessionStartRows = new Set<string>();
  rows.forEach((row, i) => {
    if (
      row.kind === 'msg' &&
      row.msgIndex === 0 &&
      (row.turnIndex === 0 || sessionOf(row.turnIndex) !== sessionOf(row.turnIndex - 1))
    ) {
      sessionStartRows.add(row.key);
    }
  });
  const sessionOptions = sessions.map((s) => ({
    value: s.sessionHash,
    label: `${ymd(s.startedAt)} ${hhmm(s.startedAt)} · ${s.sessionHash} · ${s.turns} 轮`,
    href: href({ session: s.sessionHash }),
  }));
  const turnOptions = tl.turns.map((t) => ({
    value: t.turnFile,
    label: `${ymd(t.startedAt)} ${hhmm(t.startedAt)} · ${t.messages[0]?.body.slice(0, 24) ?? ''}`,
    href: href({ turn: t.turnFile }),
  }));
  const pageFrom = tl.totalTurns - tl.offset; // 新→旧编号:窗口第一轮是第几轮
  const pageTo = pageFrom - tl.turns.length + 1;

  return (
    <Container maxWidth={false} sx={{ py: 4 }}>
      <Typography variant="overline" color="text.secondary">
        <Link href="/" style={{ color: 'inherit' }}>← 项目</Link>
      </Typography>
      <Typography variant="h6" gutterBottom>
        {project} · 第 {pageTo}–{pageFrom} 轮 / 共 {tl.totalTurns} 轮
      </Typography>

      <Stack
        direction="row"
        spacing={1.5}
        sx={{
          alignItems: 'center',
          flexWrap: 'wrap',
          mb: 1,
          // 吸顶:滚内容时工具栏(更新/翻页/视图开关)始终可见
          position: 'sticky',
          top: 0,
          zIndex: 10,
          bgcolor: 'background.paper',
          py: 1,
        }}
      >
        {/* 到最新页时「更新 →」就是重新读库:有新轮即拉出(不用 SSE) */}
        {tl.hasOlder && (
          <Link href={href({ offset: tl.offset + tl.turns.length })} style={{ fontSize: 13 }}>← 更早</Link>
        )}
        <Link href={href({ offset: Math.max(0, tl.offset - tl.turns.length) })} style={{ fontSize: 13 }}>
          更新 →
        </Link>
        {!tl.hasNewer && (
          <Typography variant="caption" color="text.secondary">(已是最新;点「更新 →」重查库)</Typography>
        )}
        <ReloadButton />
        {/* 每页轮数:切了之后回最新页(offset 不保留,窗口大小变了页边界也变) */}
        <Typography variant="caption" color="text.secondary">每页:</Typography>
        {[3, 5, 10].map((n) => (
          <Link
            key={n}
            href={href({ limit: n })}
            style={{ fontSize: 13, fontWeight: n === limit ? 700 : 400, textDecoration: n === limit ? 'none' : 'underline' }}
          >
            {n}
          </Link>
        ))}
        {tl.offset > 0 && (
          <Link href={href({})} style={{ fontSize: 13 }}>
            ⇱ 最新
          </Link>
        )}
        <Typography variant="caption" color="text.secondary">第三列:</Typography>
        {VIEWS.map(({ v, label }) => (
          <Link
            key={v}
            href={href({ view: v })}
            style={{ fontSize: 13, fontWeight: v === view ? 700 : 400, textDecoration: v === view ? 'none' : 'underline' }}
          >
            {label}
          </Link>
        ))}
        {sessionOptions.length > 0 && <JumpSelect label="session…" value="" options={sessionOptions} />}
        {turnOptions.length > 0 && <JumpSelect label="对话…" value="" options={turnOptions} />}
      </Stack>

      {tl.turns.length === 0 && <Alert severity="info">这个位置没有轮。</Alert>}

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
                {sessionStartRows.has(row.key) && (
                  <RestartDivider
                    at={`${ymd(tl.turns[row.turnIndex].startedAt)} ${hhmm(tl.turns[row.turnIndex].startedAt)}`}
                    source={tl.turns[row.turnIndex].summary.models[0]}
                  />
                )}
                <TimelineRow msg={tl.turns[row.turnIndex].messages[row.msgIndex]} view={view} />
                {row.msgIndex === tl.turns[row.turnIndex].messages.length - 1 && (
                  <TurnSummary turn={tl.turns[row.turnIndex]} />
                )}
              </Box>
            ),
          )}
        </Stack>
      </Paper>
    </Container>
  );
}
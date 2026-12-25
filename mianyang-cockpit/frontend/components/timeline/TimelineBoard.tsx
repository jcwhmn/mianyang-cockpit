'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Box, Chip, CircularProgress, Container, Divider, Link, Paper, Stack, Typography } from '@mui/material';
import type { SessionSummary, SessionTimeline, TimelineTurn, ViewMode } from '@/lib/api';
import { api } from '@/lib/api';
import { weekday, ymd, hhmm } from '@/lib/time';
import { RestartDivider, TurnRow, TurnSummary } from '@/components/timeline/TimelineRow';
import { ReloadButton } from '@/components/ReloadButton';
import { JumpSelect } from '@/components/JumpSelect';

/**
 * MIANYANG-10 无限滚动时间线:客户端持累积 turns 数组。
 * - 下滚/「← 更早」:更早的轮追加到下方,不清屏;
 * - 上滚/「更新 →」:更新的轮插到上方并校正滚动位置,不清屏;
 * - 直达(⇱最新/session 下拉/对话下拉/视图/每页轮数)仍走 URL,整页重置(父组件用 key 控制)。
 */
export function TimelineBoard({
  project, initial, sessions, view, limit, session, turn, sys: sysInitial,
}: {
  project: string;
  initial: SessionTimeline;
  sessions: SessionSummary[];
  view: ViewMode;
  limit: number;
  session?: string;
  turn?: string;
  /** 第三列含 sys(MIANYANG-13);工具栏开关切换,URL 仅记忆不导航(不清已渲染内容)。 */
  sys?: boolean;
}) {
  // 渲染统一为「新在上、旧在下」:下滚追加更早到下方、上滚插更新到上方才自洽
  // (API 窗口内是旧→新升序,这里统一 reverse)
  const [turns, setTurns] = useState<TimelineTurn[]>(() => [...initial.turns].reverse());
  // turns[0](最新一端)距最新轮的偏移;totalTurns 随重查更新
  const [newestOffset, setNewestOffset] = useState(initial.offset);
  const [totalTurns, setTotalTurns] = useState(initial.totalTurns);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<'old' | 'new' | null>(null);
  const loading = useRef<'old' | 'new' | null>(null);
  const seen = useRef(new Set(initial.turns.map((t) => t.turnFile)));
  const prependPending = useRef(false); // 插入后校正 scrollTop
  const prevHeight = useRef(0);

  const [sys, setSys] = useState(sysInitial == true);

  const base = `/p/${project}`;
  /** 直达/开关链接:不带 offset(累积窗口不进 URL);sys 记住但不触发导航。 */
  const href = (o: { turn?: string; session?: string; view?: string; limit?: number }) => {
    const q = new URLSearchParams({ view: o.view ?? view, limit: String(o.limit ?? limit) });
    if (sys) q.set('sys', '1');
    if (o.turn) q.set('turn', o.turn);
    else if (o.session) q.set('session', o.session);
    return `${base}?${q}`;
  };

  /** sys 开关:只改状态 + replaceState 记忆 URL,不导航(已渲染内容保留)。 */
  const toggleSys = () => {
    const next = !sys;
    setSys(next);
    const url = new URL(window.location.href);
    if (next) url.searchParams.set('sys', '1');
    else url.searchParams.delete('sys');
    window.history.replaceState(null, '', url);
  };

  const oldestOffsetEnd = newestOffset + turns.length; // 已加载更早一端的下一偏移
  const hasOlder = oldestOffsetEnd < totalTurns;
  const pageFrom = totalTurns - newestOffset;
  const pageTo = pageFrom - turns.length + 1;

  /** 请求一批并合并;merge 返回是否取到新轮。 */
  const fetchBatch = useCallback(
    async (dir: 'old' | 'new') => {
      if (loading.current) return;
      loading.current = dir;
      setBusy(dir);
      setNote(null);
      try {
        let res: SessionTimeline;
        if (dir === 'old') {
          res = await api.projectTimeline(project, { offset: oldestOffsetEnd, limit });
        } else if (newestOffset > 0) {
          const fetchOffset = Math.max(0, newestOffset - limit);
          res = await api.projectTimeline(project, { offset: fetchOffset, limit: newestOffset - fetchOffset });
        } else {
          // 已在最新端:重查库,看有没有新轮(不用 SSE 的手動刷新路径)
          res = await api.projectTimeline(project, { offset: 0, limit: Math.max(turns.length, limit) });
        }
        const fresh = res.turns.filter((t) => !seen.current.has(t.turnFile));
        if (fresh.length === 0) {
          setNote(dir === 'old' ? '没有更早的轮了' : '没有更新的轮');
          return;
        }
        fresh.forEach((t) => seen.current.add(t.turnFile));
        setTotalTurns(res.totalTurns);
        if (dir === 'old') {
          setTurns((prev) => [...prev, ...[...fresh].reverse()]);
        } else {
          prependPending.current = true;
          prevHeight.current = document.documentElement.scrollHeight;
          setNewestOffset(Math.min(newestOffset, res.offset));
          setTurns((prev) => [...[...fresh].reverse(), ...prev]);
        }
      } catch (e) {
        setNote(e instanceof Error ? e.message : String(e));
      } finally {
        loading.current = null;
        setBusy(null);
      }
    },
    [project, limit, oldestOffsetEnd, newestOffset, turns.length],
  );

  // 向上插入后校正滚动位置,视口不跳
  useLayoutEffect(() => {
    if (!prependPending.current) return;
    prependPending.current = false;
    window.scrollBy(0, document.documentElement.scrollHeight - prevHeight.current);
  }, [turns]);

  // 滚动/滚轮触发:到底继续滚=加载更早,到顶继续滚=加载更新
  useEffect(() => {
    const nearBottom = () =>
      window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 600;
    const nearTop = () => window.scrollY <= 80;
    const onScroll = () => {
      if (loading.current) return;
      if (nearBottom() && hasOlder) fetchBatch('old');
    };
    const onWheel = (e: WheelEvent) => {
      if (loading.current) return;
      if (e.deltaY > 0 && nearBottom() && hasOlder) fetchBatch('old');
      // 到顶继续上滚一律查新(fetchBatch('new') 在 offset=0 时重查库);newestOffset>0 只在直达旧轮时成立
      else if (e.deltaY < 0 && nearTop()) fetchBatch('new');
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('wheel', onWheel, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('wheel', onWheel);
    };
  }, [fetchBatch, hasOlder]);

  // 逐轮渲染:跨日插日期行,session 变化插重启线
  const rows: Array<
    | { kind: 'date'; key: string; date: string; at: string }
    | { kind: 'restart'; key: string; at: string; source?: string }
    | { kind: 'turn'; key: string; turn: TimelineTurn }
  > = [];
  let lastDate = '';
  let lastSession = '';
  turns.forEach((t) => {
    const date = ymd(t.startedAt);
    if (date !== lastDate) {
      rows.push({ kind: 'date', key: `date-${date}`, date, at: t.startedAt });
      lastDate = date;
    }
    if (!lastSession || t.sessionHash !== lastSession) {
      rows.push({ kind: 'restart', key: `rs-${t.turnFile}`, at: `${ymd(t.startedAt)} ${hhmm(t.startedAt)}`, source: t.summary.models[0] });
      lastSession = t.sessionHash;
    }
    rows.push({ kind: 'turn', key: t.turnFile, turn: t });
  });

  const sessionOptions = sessions.map((s) => ({
    value: s.sessionHash,
    label: `${ymd(s.startedAt)} ${hhmm(s.startedAt)} · ${s.sessionHash} · ${s.turns} 轮`,
    href: href({ session: s.sessionHash }),
  }));
  const turnOptions = turns.map((t) => ({
    value: t.turnFile,
    label: `${ymd(t.startedAt)} ${hhmm(t.startedAt)} · ${t.messages[0]?.body.slice(0, 24) ?? ''}`,
    href: href({ turn: t.turnFile }),
  }));

  return (
    <Container maxWidth={false} sx={{ py: 4 }}>
      <Typography variant="overline" color="text.secondary">
        <Link href="/" style={{ color: 'inherit' }}>← 项目</Link>
      </Typography>
      <Typography variant="h6" gutterBottom>
        {project} · 第 {pageTo}–{pageFrom} 轮 / 共 {totalTurns} 轮
      </Typography>

      <Stack
        direction="row"
        spacing={1.5}
        sx={{
          alignItems: 'center', flexWrap: 'wrap', mb: 1,
          position: 'sticky', top: 0, zIndex: 10, bgcolor: 'background.paper', py: 1,
        }}
      >
        {hasOlder && (
          <Link component="button" onClick={() => fetchBatch('old')} style={{ fontSize: 13 }}>← 更早</Link>
        )}
        <Link component="button" onClick={() => fetchBatch('new')} style={{ fontSize: 13 }}>更新 →</Link>
        {busy && <CircularProgress size={14} />}
        {note && <Typography variant="caption" color="text.secondary">{note}</Typography>}
        <ReloadButton />
        <Link href={href({})} style={{ fontSize: 13 }}>⇱ 最新</Link>
        <Typography variant="caption" color="text.secondary">第三列:</Typography>
        {([['increment', '增量'], ['request', '请求'], ['tools', '工具链']] as const).map(([v, label]) => (
          <Link
            key={v}
            href={href({ view: v })}
            style={{ fontSize: 13, fontWeight: v === view ? 700 : 400, textDecoration: v === view ? 'none' : 'underline' }}
          >
            {label}
          </Link>
        ))}
        <Link component="button" onClick={toggleSys} style={{ fontSize: 13, fontWeight: sys ? 700 : 400 }}>
          sys{sys ? ' ✓' : ''}
        </Link>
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
        {sessionOptions.length > 0 && <JumpSelect label="session…" value="" options={sessionOptions} />}
        {turnOptions.length > 0 && <JumpSelect label="对话…" value="" options={turnOptions} />}
      </Stack>

      <Paper variant="outlined" sx={{ p: 2 }}>
        <Stack spacing={0}>
          {rows.map((row) =>
            row.kind === 'date' ? (
              <Box key={row.key} sx={{ pt: 2, pb: 1 }}>
                <Typography variant="subtitle2" color="text.secondary">
                  {row.date} {weekday(row.at)}
                </Typography>
                <Divider />
              </Box>
            ) : row.kind === 'restart' ? (
              <RestartDivider key={row.key} at={row.at} source={row.source} />
            ) : (
              <Box key={row.key}>
                <TurnRow turn={row.turn} view={view} includeSys={sys} />
                <TurnSummary turn={row.turn} />
              </Box>
            ),
          )}
        </Stack>
      </Paper>
      {turns.length === 0 && <Alert severity="info">这个位置没有轮。</Alert>}
    </Container>
  );
}

'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Box, Button, Chip, CircularProgress, Link, Menu, MenuItem, Select, Stack, Typography } from '@mui/material';
import type { DetailRow, LabelRow, RecordDetail, TimelineMessage, TimelineTurn, TurnDetails, ViewMode } from '@/lib/api';
import { api, API_BASE } from '@/lib/api';
import { hhmm } from '@/lib/time';

/** 表格三列:时间+操作 | 主题(消息本身) | 细节(第二列:第三列 = 1:2)。列宽固定,展开不改变排版。 */
const GRID = '120px minmax(0, 1fr) minmax(0, 2fr)';

/** label 菜单:取全量 label,点击即标整轮(写操作后 router.refresh())。 */
function TurnLabelMenu({ turn, onDone }: { turn: TimelineTurn; onDone: () => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [all, setAll] = useState<LabelRow[]>([]);

  const open = async (e: React.MouseEvent<HTMLElement>) => {
    setAnchor(e.currentTarget);
    try {
      setAll(await api.labels());
    } catch {
      setAll([]);
    }
  };

  const pick = async (l: LabelRow) => {
    setAnchor(null);
    try {
      await api.attachTurnLabel(turn.sessionHash, turn.turnFile, l.id);
      onDone();
    } catch {
      /* 错误由后端日志与下次刷新体现;前端不静默改状态 */
    }
  };

  return (
    <>
      <Button size="small" onClick={open} sx={{ minWidth: 0, px: 0.5, py: 0, fontSize: 12 }}>＋ label</Button>
      <Menu anchorEl={anchor} open={anchor != null} onClose={() => setAnchor(null)}>
        {all.map((l) => (
          <MenuItem key={l.id} onClick={() => pick(l)}>{l.name} ({l.records})</MenuItem>
        ))}
        {all.length === 0 && <MenuItem disabled>先去 label 页创建</MenuItem>}
      </Menu>
    </>
  );
}

/** 第三列正文:小于 200k 用 pre(随行拉伸、排版好);超大文本(可达 10MB)用只读 textarea + 内部滚动——内容一字不改,只换渲染器。 */
function RawBody({ text }: { text: string }) {
  const big = text.length > 200_000;
  const base = {
    m: 0, p: 1.5, borderRadius: 1, bgcolor: 'grey.50', border: 'none',
    fontSize: 12, fontFamily: 'monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
    width: '100%',
  } as const;
  return big ? (
    <Box
      component="textarea"
      readOnly
      value={text}
      sx={{ ...base, height: '70vh', resize: 'vertical', overflow: 'auto' }}
    />
  ) : (
    <Box component="pre" sx={{ ...base, flex: '1 1 auto', minHeight: 96, overflowX: 'auto' }}>{text}</Box>
  );
}

/** 角色着色(MIANYANG-13):第三列行头与中列芯片同一套,一眼分清 in/out/tool/wire/sys。 */
const ROLE_COLOR: Record<string, string> = {
  in: 'primary.main',
  out: 'success.main',
  tool: 'warning.main',
  wire: 'secondary.main',
  sys: 'text.secondary',
};

/** 本地 HH:mm:ss(与后端 DetailView 标题行同一口径)。 */
function hms(ts: string): string {
  const d = new Date(ts);
  return isNaN(d.getTime()) ? ts.slice(11, 19) : d.toTimeString().slice(0, 8);
}

/**
 * 第三列「工具链」分页(MIANYANG-12):一轮 detail 记录 10 条/页,wire 正文点开才取。
 * 改动前是后端把整轮拼成一段文本一次下发——最大一轮 87MB、排版 4 秒。
 */
/** 每次取几条:10 默认,50 = 后端 `limit.coerceIn(1,50)` 上限。 */
const STEP_CHOICES = [10, 20, 50] as const;

/** 跳末尾的 offset:取最后一段;总条数不足一段时退回 0。 */
export function tailOffset(total: number, step: number): number {
  return Math.max(0, total - step);
}

/** 「更多」的续翻位置:跳末尾省略掉的条数 + 已渲染条数,不重取不跳条。 */
export function nextOffset(skipped: number, rendered: number): number {
  return skipped + rendered;
}

function DetailPager({ entryId, includeSys }: { entryId: number; includeSys: boolean }) {
  const [head, setHead] = useState<TurnDetails | null>(null);
  const [rows, setRows] = useState<DetailRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [step, setStep] = useState<number>(STEP_CHOICES[0]);
  // 「跳到末尾」时被略过的条数(显示成一行,不静默丢历史);后续「更多」从 skipped+rows.length 续
  const [skipped, setSkipped] = useState(0);

  const load = async (offset: number, sys: boolean, size = step, replace = false) => {
    setLoading(true);
    try {
      const d = await api.turnDetails(entryId, offset, size, sys);
      setHead(d);
      setRows((prev) => (offset === 0 || replace ? d.records : [...prev, ...d.records]));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  /** 直接翻到最后一段:替换成尾部窗口 + 记下省略数。 */
  const jumpToTail = async () => {
    if (!head) return;
    const off = tailOffset(head.total, step);
    await load(off, includeSys, step, true);
    setSkipped(off);
  };

  // 换轮 → 重置重取;sys 开 → 重取已载入区间(带上 sys,已显示内容不丢,只是多出 sys 行);
  // sys 关 → 已渲染的保留,后续「更多」用 includeSys=false(MIANYANG-13)
  const rowsLen = useRef(0);
  rowsLen.current = rows.length;
  // entryId 初始置 null:首次挂载必走「换轮」分支发首屏请求(MIANYANG-13 曾因此空第三列)
  const prev = useRef<{ entryId: number | null; includeSys: boolean }>({ entryId: null, includeSys });
  useEffect(() => {
    const p = prev.current;
    prev.current = { entryId, includeSys };
    if (p.entryId !== entryId) {
      setHead(null);
      setRows([]);
      setSkipped(0);
      void load(0, includeSys);
    } else if (includeSys && !p.includeSys && rowsLen.current > 0) {
      void load(0, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryId, includeSys]);

  return (
    <Stack spacing={1} sx={{ mt: 0.5 }}>
      {error && (
        <Typography variant="caption" color="error">
          加载失败:{error}
        </Typography>
      )}
      {head?.injected && (
        <Box>
          <Typography variant="caption" color="text.secondary">
            ── 我 · harness 注入({head.injected.length} 字)
          </Typography>
          <RawBody text={head.injected} />
        </Box>
      )}
      {skipped > 0 && (
        <Typography variant="caption" color="text.secondary">
          …前 {skipped} 条已省略…
        </Typography>
      )}
      {rows.map((r) => (
        <DetailBlock key={r.recordId} row={r} />
      ))}
      {!head && loading && <CircularProgress size={16} />}
      {head && head.hasMore && (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Typography
            component="span"
            variant="caption"
            sx={{ cursor: 'pointer', color: 'primary.main', userSelect: 'none' }}
            onClick={() => void load(nextOffset(skipped, rows.length), includeSys)}
          >
            {loading ? '载入中…' : `更多 ↓（已 ${rows.length} / ${head.total}）`}
          </Typography>
          <Select
            size="small"
            variant="standard"
            value={step}
            onChange={(e) => setStep(Number(e.target.value))}
            sx={{ fontSize: 12, '& .MuiSelect-select': { py: 0 } }}
            inputProps={{ 'aria-label': '每次条数' }}
          >
            {STEP_CHOICES.map((n) => (
              <MenuItem key={n} value={n} sx={{ fontSize: 12 }}>每次 {n} 条</MenuItem>
            ))}
          </Select>
          <Typography
            component="span"
            variant="caption"
            sx={{ cursor: 'pointer', color: 'primary.main', userSelect: 'none' }}
            onClick={() => void jumpToTail()}
          >
            跳到末尾 →
          </Typography>
        </Stack>
      )}
      {head && !head.hasMore && head.total > 0 && (
        <Typography variant="caption" color="text.secondary">
          共 {head.total} 条
        </Typography>
      )}
    </Stack>
  );
}

/** 一条底层记录:标题行 + 正文;wire 的 body 不下发,点开才 /raw。 */
function DetailBlock({ row }: { row: DetailRow }) {
  const [open, setOpen] = useState(row.body != null);
  const [text, setText] = useState<string | null>(row.body);
  const [error, setError] = useState<string | null>(null);

  const expand = async () => {
    setOpen(!open);
    if (text != null) return;
    try {
      setText(await api.rawRecord(row.recordId));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Box>
      <Typography
        variant="caption"
        component="span"
        sx={{ cursor: row.body == null ? 'pointer' : 'default', color: ROLE_COLOR[row.role] ?? 'text.secondary', userSelect: 'none' }}
        onClick={row.body == null ? () => void expand() : undefined}
      >
        ── {row.role}
        {row.toolName ? ` · ${row.toolName}` : ''}
        {row.error ? ' · error' : ''}
        {row.chars != null ? ` · ${row.chars} 字` : ''}
        {` · ${hms(row.ts)}`}
        {row.body == null ? (open ? '  收起 ↑' : '  展开 ↓') : ''}
      </Typography>
      {open && text != null && <RawBody text={text} />}
      {error && <Typography variant="caption" color="error">加载失败:{error}</Typography>}
    </Box>
  );
}

/** 单条消息块(第二列):我/agent 芯片 + model 徽章 + 正文。每轮最多 in+out 两块。 */
function MessageBlock({ msg }: { msg: TimelineMessage }) {
  const model = msg.role === 'out' ? msg.model : null;
  return (
    <Box sx={msg.role === 'out' ? { mt: 1.5 } : undefined}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <Chip
          size="small"
          label={msg.role === 'in' ? '我' : 'agent'}
          color={msg.role === 'in' ? 'primary' : 'success'}
          variant={msg.role === 'in' ? 'outlined' : 'filled'}
        />
        {model && (
          <Chip
            size="small"
            label={model}
            variant="outlined"
            color={msg.modelChanged ? 'warning' : 'default'}
            title={msg.modelChanged ? '这一条起切换了 model' : undefined}
          />
        )}
      </Stack>
      <Typography
        variant="body2"
        sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'inherit', mt: 0.5 }}
      >
        {msg.body}
      </Typography>
    </Box>
  );
}

/**
 * 每轮一行(MIANYANG-9):第一列 时间+label | 第二列 in→out 全部消息块 | 第三列 展开细节(懒加载)。
 * 展开后第三列显示该轮的中间内容(out 的增量视图 / 请求原文 / 工具链,由页面视图开关决定)。
 */
export function TurnRow({ turn, view, includeSys }: { turn: TimelineTurn; view: ViewMode; includeSys: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<RecordDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 细节以 out 行为入口(无 out 的进行中轮退回 in 行);视图内容覆盖整轮
  const detailId = (turn.messages.find((m) => m.role === 'out') ?? turn.messages[0])?.recordId;
  const hasDetail = turn.messages.some((m) => m.hasDetail);

  useEffect(() => {
    if (!open || detailId == null || view === 'tools') return;
    let live = true;
    setDetail(null);
    setError(null);
    api
      .detail(detailId, view)
      .then((d) => live && setDetail(d))
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [open, view, detailId]);

  // 轮级标签 = 各条消息标签的并集(点击芯片 = 从对应记录上摘除)
  const labeled = turn.messages.flatMap((m) => m.labels.map((l) => ({ l, recordId: m.recordId })));
  const applied = [...new Set(labeled.map((x) => x.l))];
  const detach = async (name: string) => {
    const hit = labeled.find((x) => x.l === name);
    if (hit) {
      try {
        await api.detachLabel(hit.recordId, (await api.labels()).find((x) => x.name === name)?.id ?? -1);
        router.refresh();
      } catch { /* 同上 */ }
    }
  };

  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: GRID, columnGap: 2, py: 1, alignItems: 'start' }}>
      <Stack spacing={0.5} sx={{ alignItems: 'flex-start' }}>
        <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
          {hhmm(turn.startedAt)}
        </Typography>
        {labeled.map(({ l }) => (
          <Chip
            key={l}
            size="small"
            color="secondary"
            variant="outlined"
            label={l}
            onClick={() => detach(l)}
            sx={{ cursor: 'pointer', maxWidth: '100%' }}
          />
        ))}
        <TurnLabelMenu turn={turn} onDone={() => router.refresh()} />
      </Stack>

      <Box sx={{ minWidth: 0 }}>
        {turn.messages.map((m) => (
          <MessageBlock key={m.recordId} msg={m} />
        ))}
      </Box>

      {/* 第三列 = 细节;列边界就是表格分割线;「展开细节」也放在这一列顶部 */}
      <Box
        sx={{
          borderLeft: 1, borderColor: 'divider', pl: 2, minWidth: 0,
          alignSelf: 'stretch', display: 'flex', flexDirection: 'column',
        }}
      >
        {hasDetail && (
          <Typography
            component="span"
            variant="caption"
            sx={{ cursor: 'pointer', color: 'primary.main', userSelect: 'none' }}
            onClick={() => setOpen(!open)}
          >
            {open ? '收起细节 ↑' : '展开细节 ↓'}
          </Typography>
        )}
        {open && view === 'tools' && detailId != null && <DetailPager entryId={detailId} includeSys={includeSys} />}
        {open && view !== 'tools' && (
          <>
            {error && (
              <Typography variant="caption" color="error">
                加载失败:{error}
              </Typography>
            )}
            {!detail && !error && <CircularProgress size={16} />}
            {detail && (
              <Stack spacing={0.5} sx={{ height: '100%', mt: 0.5 }}>
                <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
                  <Chip size="small" label={`${detail.role}/${detail.tier}`} />
                  {detail.toolName && <Chip size="small" label={detail.toolName} />}
                  {detail.error && <Chip size="small" color="error" label="error" />}
                  {detail.tokensIn != null && <Chip size="small" label={`in ${detail.tokensIn}`} />}
                  {detail.tokensOut != null && <Chip size="small" label={`out ${detail.tokensOut}`} />}
                  {detail.cost != null && <Chip size="small" label={`$${detail.cost}`} />}
                  {detail.chars != null && <Chip size="small" label={`${detail.chars} 字`} />}
                </Stack>
                <RawBody text={detail.viewBody} />
                {detail.view === 'request' && detail.wireRecordId != null && (
                  <Link
                    href={`${API_BASE}/api/records/${detail.wireRecordId}/raw`}
                    target="_blank"
                    rel="noreferrer"
                    variant="caption"
                  >
                    打开原文 ↗
                  </Link>
                )}
                {detail.extraJson && (
                  <Typography variant="caption" color="text.secondary">
                    额外字段:{detail.extraJson}
                  </Typography>
                )}
              </Stack>
            )}
          </>
        )}
      </Box>
    </Box>
  );
}

/** 每轮摘要行:第二列摘要文本,与轮行同列宽。 */
export function TurnSummary({ turn }: { turn: TimelineTurn }) {
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: GRID, columnGap: 2, py: 0.5, alignItems: 'start' }}>
      <Box />
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="caption" color="text.secondary">
          {turn.summary.tools} 次工具 · ${turn.summary.cost.toFixed(6)} · {turn.summary.models.join(' → ') || '无模型'}
        </Typography>
      </Box>
      <Box />
    </Box>
  );
}

/** 会话边界(重启线):session 变化处插一条;id 供 session 下拉锚点直达。 */
export function RestartDivider({ at, source, id }: { at: string; source?: string; id?: string }) {
  return (
    <Box id={id} sx={{ display: 'flex', alignItems: 'center', gap: 1, my: 2 }}>
      <Box sx={{ flex: 1, height: '1px', bgcolor: 'divider' }} />
      <Typography variant="caption" color="text.secondary">
        pi 重启 · {at}{source ? ` · ${source}` : ''}
      </Typography>
      <Box sx={{ flex: 1, height: '1px', bgcolor: 'divider' }} />
    </Box>
  );
}

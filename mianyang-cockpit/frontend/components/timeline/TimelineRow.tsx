'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Box, Button, Chip, CircularProgress, Link, Menu, MenuItem, Stack, Typography } from '@mui/material';
import type { LabelRow, RecordDetail, TimelineMessage, TimelineTurn, ViewMode } from '@/lib/api';
import { api, API_BASE } from '@/lib/api';
import { hhmm } from '@/lib/time';

/** 表格三列:时间+操作 | 主题(消息本身) | 细节(第二列:第三列 = 1:2)。列宽固定,展开不改变排版。 */
const GRID = '120px minmax(0, 1fr) minmax(0, 2fr)';

/** label 菜单:取全量 label,点击即挂/摘(写操作后 router.refresh())。 */
function LabelMenu({
  label, recordId, turn, sessionHash, applied,
}: { label: string; recordId?: number; turn?: string; sessionHash?: string; applied: string[] }) {
  const router = useRouter();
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
      if (turn && sessionHash) await api.attachTurnLabel(sessionHash, turn, l.id);
      else if (recordId != null) {
        if (applied.includes(l.name)) await api.detachLabel(recordId, l.id);
        else await api.attachLabel(recordId, l.id);
      }
      router.refresh();
    } catch {
      /* 错误由后端日志与下次刷新体现;前端不静默改状态 */
    }
  };

  return (
    <>
      <Chip size="small" variant="outlined" label={label} onClick={open} sx={{ cursor: 'pointer', maxWidth: '100%' }} />
      <Menu anchorEl={anchor} open={anchor != null} onClose={() => setAnchor(null)}>
        {all.map((l) => (
          <MenuItem key={l.id} onClick={() => pick(l)} selected={applied.includes(l.name)}>
            {l.name} ({l.records})
          </MenuItem>
        ))}
        {all.length === 0 && <MenuItem disabled>先去 label 页创建</MenuItem>}
      </Menu>
    </>
  );
}

/** 每条消息:第一列 时:分 + 展开/label | 第二列 主题 | 第三列 细节(懒加载,视图由页面开关决定)。 */
export function TimelineRow({ msg, view }: { msg: TimelineMessage; view: ViewMode }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<RecordDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const model = msg.role === 'out' ? msg.model : null;
  const switched = msg.modelChanged;

  useEffect(() => {
    if (!open || !msg.hasDetail) return;
    let live = true;
    setDetail(null);
    setError(null);
    api
      .detail(msg.recordId, view)
      .then((d) => live && setDetail(d))
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [open, view, msg.recordId, msg.hasDetail]);

  const toggle = () => setOpen(!open);

  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: GRID, columnGap: 2, py: 1, alignItems: 'start' }}>
      <Stack spacing={0.5} sx={{ alignItems: 'flex-start' }}>
        <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
          {hhmm(msg.ts)}
        </Typography>
        {msg.hasDetail && (
          <Typography
            component="span"
            variant="caption"
            sx={{ cursor: 'pointer', color: 'primary.main', userSelect: 'none' }}
            onClick={toggle}
          >
            {open ? '收起细节 ↑' : '展开细节 ↓'}
          </Typography>
        )}
        {msg.labels.map((l) => (
          <Chip key={l} size="small" color="secondary" variant="outlined" label={l} sx={{ maxWidth: '100%' }} />
        ))}
        <LabelMenu label="＋ label" recordId={msg.recordId} applied={msg.labels} />
      </Stack>

      <Box sx={{ minWidth: 0 }}>
        <Chip
          size="small"
          label={
            msg.role === 'in'
              ? '我'
              : msg.role === 'tool'
                ? `tool${msg.toolName ? ` · ${msg.toolName}` : ''}`
                : msg.tier === 'detail'
                  ? 'agent · 工具调用'
                  : 'agent'
          }
          color={msg.role === 'in' ? 'primary' : msg.role === 'tool' ? 'warning' : 'default'}
          variant={msg.role === 'in' || msg.role === 'tool' || msg.tier === 'detail' ? 'outlined' : 'filled'}
        />
        {model && (
          <Chip
            size="small"
            sx={{ ml: 1 }}
            label={switched ? `切换 → ${model}` : model}
            color={switched ? 'warning' : 'default'}
            variant={switched ? 'filled' : 'outlined'}
          />
        )}
        <Typography
          variant="body2"
          sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'inherit', mt: 0.5 }}
        >
          {msg.body}
        </Typography>
      </Box>

      {/* 第三列 = 细节;列边界就是表格分割线,收起时也是空的同宽列 */}
      <Box
        sx={{
          borderLeft: 1, borderColor: 'divider', pl: 2, minWidth: 0,
          alignSelf: 'stretch', display: 'flex', flexDirection: 'column',
        }}
      >
        {open && (
          <>
            {error && (
              <Typography variant="caption" color="error">
                加载失败:{error}
              </Typography>
            )}
            {!detail && !error && <CircularProgress size={16} />}
            {detail && (
              <Stack spacing={0.5} sx={{ height: '100%' }}>
                <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
                  <Chip size="small" label={`${detail.role}/${detail.tier}`} />
                  {detail.toolName && <Chip size="small" label={detail.toolName} />}
                  {detail.error && <Chip size="small" color="error" label="error" />}
                  {detail.tokensIn != null && <Chip size="small" label={`in ${detail.tokensIn}`} />}
                  {detail.tokensOut != null && <Chip size="small" label={`out ${detail.tokensOut}`} />}
                  {detail.cost != null && <Chip size="small" label={`$${detail.cost}`} />}
                  {detail.chars != null && <Chip size="small" label={`${detail.chars} 字`} />}
                </Stack>
                <Box
                  component="pre"
                  sx={{
                    m: 0, p: 1.5, borderRadius: 1, bgcolor: 'grey.50',
                    fontSize: 12, overflowX: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                    flex: '1 1 auto', minHeight: 96,
                  }}
                >
                  {detail.viewBody}
                </Box>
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

/** 每轮摘要行:第一列「标整轮」,第二列摘要文本;与消息同列宽。标整轮用轮自己的 sessionHash。 */
export function TurnSummary({ turn }: { turn: TimelineTurn }) {
  const router = useRouter();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [all, setAll] = useState<LabelRow[]>([]);
  const [result, setResult] = useState<string | null>(null);

  const open = async (e: React.MouseEvent<HTMLElement>) => {
    setAnchor(e.currentTarget);
    try {
      setAll(await api.labels());
    } catch {
      setAll([]);
    }
  };

  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: GRID, columnGap: 2, py: 0.5, alignItems: 'start' }}>
      <Box>
        <Button size="small" onClick={open} sx={{ minWidth: 0, px: 0.5, py: 0, fontSize: 12 }}>标整轮</Button>
      </Box>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="caption" color="text.secondary">
          {turn.summary.tools} 次工具 · ${turn.summary.cost.toFixed(6)} · {turn.summary.models.join(' → ') || '无模型'}
          {result ? ` · ${result}` : ''}
        </Typography>
      </Box>
      <Box />
      <Menu anchorEl={anchor} open={anchor != null} onClose={() => setAnchor(null)}>
        {all.map((l) => (
          <MenuItem
            key={l.id}
            onClick={async () => {
              setAnchor(null);
              try {
                const r = await api.attachTurnLabel(turn.sessionHash, turn.turnFile, l.id);
                setResult(`已标「${l.name}」${r.affected} 条`);
                router.refresh();
              } catch (e) {
                setResult(e instanceof Error ? e.message : String(e));
              }
            }}
          >
            {l.name}
          </MenuItem>
        ))}
        {all.length === 0 && <MenuItem disabled>先去 label 页创建</MenuItem>}
      </Menu>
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
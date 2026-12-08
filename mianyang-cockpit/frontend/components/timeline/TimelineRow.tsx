'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Box, Button, Chip, CircularProgress, Menu, MenuItem, Stack, Typography } from '@mui/material';
import type { LabelRow, RecordDetail, TimelineMessage, TimelineTurn } from '@/lib/api';
import { api } from '@/lib/api';
import { hhmm } from '@/lib/time';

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
      <Chip size="small" variant="outlined" label={label} onClick={open} sx={{ cursor: 'pointer' }} />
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

/** 每条消息:左 hh:mm | 中 正文 | 展开 → 右 detail(懒加载)。 */
export function TimelineRow({ msg }: { msg: TimelineMessage }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<RecordDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const model = msg.role === 'out' ? msg.model : null;
  const switched = msg.modelChanged;

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (next && !detail && msg.hasDetail) {
      try {
        setDetail(await api.detail(msg.recordId));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    }
  };

  return (
    <Box
      sx={{
        display: 'grid',
        // 收起:时:分 | 消息 | 操作;展开:消息与细节并排各占一半(顶部对齐),别丢最右操作列
        gridTemplateColumns: open ? '64px minmax(0, 1fr) minmax(0, 1.2fr) 140px' : '64px minmax(0, 1fr) 140px',
        columnGap: 2,
        rowGap: 1,
        py: 1,
        alignItems: 'start',
      }}
    >
      <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums', pt: 0.5 }}>
        {hhmm(msg.ts)}
      </Typography>

      <Box>
        <Chip
          size="small"
          label={msg.role === 'in' ? '我' : 'agent'}
          color={msg.role === 'in' ? 'primary' : 'default'}
          variant={msg.role === 'in' ? 'filled' : 'outlined'}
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

      {/* 细节与消息并排(右侧一列),顶部平齐,不压正文 */}
      {open && (
        <Box sx={{ borderLeft: 3, borderColor: 'divider', pl: 2, py: 0.5, minWidth: 0 }}>
          {error && (
            <Typography variant="caption" color="error">
              加载失败:{error}
            </Typography>
          )}
          {!detail && !error && <CircularProgress size={16} />}
          {detail && (
            <Stack spacing={0.5}>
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
                  maxHeight: 480, overflowY: 'auto',
                }}
              >
                {detail.body}
              </Box>
              {detail.extraJson && (
                <Typography variant="caption" color="text.secondary">
                  额外字段:{detail.extraJson}
                </Typography>
              )}
            </Stack>
          )}
        </Box>
      )}
      {/* 第三列只放操作/标注,不混正文 */}
      <Stack spacing={0.5} sx={{ alignItems: 'flex-start' }}>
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
        <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>
          {msg.labels.map((l) => (
            <Chip key={l} size="small" color="secondary" variant="outlined" label={l} />
          ))}
          <LabelMenu label="＋ label" recordId={msg.recordId} applied={msg.labels} />
        </Box>
      </Stack>

    </Box>
  );
}

/** 每轮摘要行:工具数 / 费用 / 模型 + 标整轮。 */
export function TurnSummary({ turn, sessionHash }: { turn: TimelineTurn; sessionHash: string }) {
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
    <Stack direction="row" spacing={1} sx={{ pl: '64px', alignItems: 'center', flexWrap: 'wrap' }}>
      <Typography variant="caption" color="text.secondary">
        {turn.summary.tools} 次工具 · ${turn.summary.cost.toFixed(6)} · {turn.summary.models.join(' → ') || '无模型'}
      </Typography>
      <Button size="small" onClick={open} sx={{ minWidth: 0, py: 0, fontSize: 12 }}>标整轮</Button>
      {result && <Typography variant="caption" color="text.secondary">{result}</Typography>}
      <Menu anchorEl={anchor} open={anchor != null} onClose={() => setAnchor(null)}>
        {all.map((l) => (
          <MenuItem
            key={l.id}
            onClick={async () => {
              setAnchor(null);
              try {
                const r = await api.attachTurnLabel(sessionHash, turn.turnFile, l.id);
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
    </Stack>
  );
}

/** 会话边界(重启线):session 变化处插一条。 */
export function RestartDivider({ at, source }: { at: string; source?: string }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, my: 2 }}>
      <Box sx={{ flex: 1, height: '1px', bgcolor: 'divider' }} />
      <Typography variant="caption" color="text.secondary">
        pi 重启 · {at}{source ? ` · ${source}` : ''}
      </Typography>
      <Box sx={{ flex: 1, height: '1px', bgcolor: 'divider' }} />
    </Box>
  );
}

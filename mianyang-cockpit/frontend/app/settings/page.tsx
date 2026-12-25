'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Chip, Container, IconButton, Paper, Stack, Table, TableBody, TableCell, TableHead,
  TableRow, TextField, Typography,
} from '@mui/material';
import { api, type AutoModelConfigView, type AutoModelSettingsView } from '@/lib/api';
import {
  type TimeWindow, DEFAULT_CONFIG, cloneConfig, addItem, moveItem, removeItem, validateConfig, windowLabel,
} from '@/lib/autoModelConfig';

/** MIANYANG-29:auto-model 可视化配置。改的是扩展自己读的那个文件(设计文档 §3.1),保存后下一次选型生效。 */
export default function SettingsPage() {
  const [view, setView] = useState<AutoModelSettingsView | null>(null);
  const [cfg, setCfg] = useState<AutoModelConfigView>(DEFAULT_CONFIG);
  const [newProvider, setNewProvider] = useState('');
  const [newNever, setNewNever] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  const load = useCallback(async () => {
    try {
      const v = await api.autoModelSettings();
      setView(v);
      setCfg(v.config);
      setError(null);
      setDirty(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const patch = (next: Partial<AutoModelConfigView>) => {
    setCfg((cur) => ({ ...cur, ...next }));
    setDirty(true);
    setSaved(null);
  };

  const patchWindow = (i: number, next: Partial<TimeWindow>) => {
    const list = cfg.timeWindows.map((w, idx) => (idx === i ? { ...w, ...next } : w));
    patch({ timeWindows: list });
  };

  const save = async () => {
    const reason = validateConfig(cfg);
    if (reason) {
      setError(reason);
      return;
    }
    try {
      const v = await api.saveAutoModelSettings(cfg);
      setView(v);
      setCfg(v.config);
      setError(null);
      setSaved(`已写入 ${v.path}`);
      setDirty(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const reset = async () => {
    if (!window.confirm('删除配置文件,回到内置默认(扩展下次选型生效)?')) return;
    try {
      const v = await api.resetAutoModelSettings();
      setView(v);
      setCfg(v.config);
      setError(null);
      setSaved('已删除配置文件,恢复内置默认');
      setDirty(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const days = (ms: number) => `${(ms / 3_600_000).toFixed(1)}h`;

  return (
    <Container maxWidth="md" sx={{ py: 4 }}>
      <Typography variant="h6">auto-model 配置</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        真相源 = <code>{view?.path ?? '~/.pi/agent/auto-model-config.json'}</code>
        {view ? (view.exists ? '(已存在)' : '(不存在 = 内置默认)') : ''}。保存后<strong>下一次选型</strong>生效,不影响当前会话。
      </Typography>

      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}
      {saved && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setSaved(null)}>{saved}</Alert>}
      {view?.error && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          文件当前非法,扩展已回退内置默认:{view.error}
        </Alert>
      )}

      <Paper sx={{ p: 2, mb: 2 }}>
        <Stack direction="row" spacing={1} sx={{ mb: 1, alignItems: 'center' }}>
          <Typography variant="subtitle2">默认链(按顺序尝试)</Typography>
          {dirty && <Chip size="small" label="未保存" color="warning" />}
        </Stack>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell width={40}>#</TableCell>
              <TableCell>provider(登录名)</TableCell>
              <TableCell width={150}>排序</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {cfg.chain.map((p, i) => (
              <TableRow key={`${p}-${i}`}>
                <TableCell>{i + 1}</TableCell>
                <TableCell>{p}</TableCell>
                <TableCell>
                  <IconButton size="small" disabled={i === 0} onClick={() => patch({ chain: moveItem(cfg.chain, i, -1) })} title="上移">↑</IconButton>
                  <IconButton size="small" disabled={i === cfg.chain.length - 1} onClick={() => patch({ chain: moveItem(cfg.chain, i, 1) })} title="下移">↓</IconButton>
                  <IconButton size="small" disabled={cfg.chain.length <= 1} onClick={() => patch({ chain: removeItem(cfg.chain, i) })} title="删">×</IconButton>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
          <TextField size="small" label="加 provider" value={newProvider} onChange={(e) => setNewProvider(e.target.value)} />
          <Button
            onClick={() => {
              patch({ chain: addItem(cfg.chain, newProvider) });
              setNewProvider('');
            }}
          >
            加入链尾
          </Button>
        </Stack>
      </Paper>

      <Paper sx={{ p: 2, mb: 2 }}>
        <Stack direction="row" spacing={1} sx={{ mb: 1, alignItems: 'center' }}>
          <Typography variant="subtitle2">时段链(本地小时 [from,to) 覆盖默认链)</Typography>
          <Button size="small" onClick={() => patch({ timeWindows: [...cfg.timeWindows, { from: 0, to: 8, chain: [...cfg.chain] }] })}>
            加时段
          </Button>
        </Stack>
        {cfg.timeWindows.length === 0 && (
          <Typography variant="body2" color="text.secondary">空 = 全天用上面的默认链。</Typography>
        )}
        {cfg.timeWindows.map((w, i) => (
          <Stack key={i} direction="row" spacing={1} sx={{ mb: 1, flexWrap: 'wrap', alignItems: 'center' }}>
            <TextField size="small" type="number" label="from" value={w.from} onChange={(e) => patchWindow(i, { from: Number(e.target.value) })} sx={{ width: 90 }} />
            <TextField size="small" type="number" label="to" value={w.to} onChange={(e) => patchWindow(i, { to: Number(e.target.value) })} sx={{ width: 90 }} />
            <TextField
              size="small"
              label="chain(逗号分隔)"
              value={w.chain.join(',')}
              onChange={(e) => patchWindow(i, { chain: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })}
              sx={{ minWidth: 260 }}
            />
            <Typography variant="caption" color="text.secondary">{windowLabel(w)}</Typography>
            <Button size="small" color="error" onClick={() => patch({ timeWindows: removeItem(cfg.timeWindows, i) })}>删</Button>
          </Stack>
        ))}
      </Paper>

      <Paper sx={{ p: 2, mb: 2 }}>
        <Typography variant="subtitle2" sx={{ mb: 1 }}>冷却与永不自动选</Typography>
        <Stack direction="row" spacing={2} sx={{ mb: 1, flexWrap: 'wrap' }}>
          <TextField
            size="small" type="number" label="冷却(h)" value={cfg.cooldownMs / 3_600_000}
            onChange={(e) => patch({ cooldownMs: Math.round(Number(e.target.value) * 3_600_000) })}
            sx={{ width: 140 }} helperText={`= ${days(cfg.cooldownMs)}`}
          />
          <TextField
            size="small" type="number" label="再犯升级(h)" value={cfg.cooldownEscalatedMs / 3_600_000}
            onChange={(e) => patch({ cooldownEscalatedMs: Math.round(Number(e.target.value) * 3_600_000) })}
            sx={{ width: 150 }} helperText={`= ${days(cfg.cooldownEscalatedMs)}`}
          />
        </Stack>
        <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', mb: 1, alignItems: 'center' }}>
          {cfg.neverAutoSelect.map((p, i) => (
            <Chip key={`${p}-${i}`} label={p} onDelete={() => patch({ neverAutoSelect: removeItem(cfg.neverAutoSelect, i) })} />
          ))}
          <TextField size="small" label="加 provider" value={newNever} onChange={(e) => setNewNever(e.target.value)} sx={{ width: 140 }} />
          <Button
            onClick={() => {
              patch({ neverAutoSelect: addItem(cfg.neverAutoSelect, newNever) });
              setNewNever('');
            }}
          >
            加入
          </Button>
        </Stack>
        <Typography variant="caption" color="text.secondary">
          这些 provider 会被从链里过滤掉,限额后也不会自动换到它们(如 deepseek 按量)。
        </Typography>
      </Paper>

      <Paper sx={{ p: 2, mb: 2 }}>
        <Typography variant="subtitle2" sx={{ mb: 1 }}>model 映射(provider → model id)</Typography>
        {Object.entries(cfg.models).map(([provider, model]) => (
          <Stack key={provider} direction="row" spacing={1} sx={{ mb: 1, alignItems: 'center' }}>
            <Typography variant="body2" sx={{ width: 110 }}>{provider}</Typography>
            <TextField
              size="small" fullWidth value={model}
              onChange={(e) => patch({ models: { ...cfg.models, [provider]: e.target.value } })}
            />
          </Stack>
        ))}
      </Paper>

      {view?.raw && (
        <Paper sx={{ p: 2, mb: 2 }}>
          <Typography variant="subtitle2" sx={{ mb: 1 }}>文件原文</Typography>
          <Box component="pre" sx={{ m: 0, fontSize: 12, overflowX: 'auto' }}>{view.raw}</Box>
        </Paper>
      )}

      <Stack direction="row" spacing={1}>
        <Button variant="contained" onClick={() => void save()}>保存</Button>
        <Button onClick={() => void load()}>重新读取</Button>
        <Button onClick={() => setCfg(cloneConfig(DEFAULT_CONFIG))}>表单填默认值</Button>
        <Button color="error" onClick={() => void reset()}>删除文件(恢复默认)</Button>
      </Stack>
    </Container>
  );
}
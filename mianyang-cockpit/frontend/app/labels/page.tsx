'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Container, Paper, Stack, Table, TableBody, TableCell,
  TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import { api, type LabelRow } from '@/lib/api';

/** W5:label CRUD(创建/改名/删除;改名按 id 级联到已有标注)。 */
export default function LabelsPage() {
  const [labels, setLabels] = useState<LabelRow[]>([]);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setLabels(await api.labels());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
      await load();
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Container maxWidth="md" sx={{ py: 4 }}>
      <Typography variant="h6" gutterBottom>label 管理</Typography>
      <Typography variant="caption" color="text.secondary">
        打标只打在 record 上;「标整轮」在时间线里一键展开到该轮全部 record。
      </Typography>

      {error && <Alert severity="error" sx={{ my: 2 }}>操作失败:{error}</Alert>}

      <Box component="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          void run(async () => {
            await api.createLabel(name.trim());
            setName('');
          });
        }}
        sx={{ display: 'flex', gap: 1, my: 2 }}>
        <TextField size="small" label="新 label" value={name} onChange={(e) => setName(e.target.value)} />
        <Button type="submit" variant="contained">创建</Button>
      </Box>

      <Paper variant="outlined">
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>label</TableCell>
              <TableCell align="right">记录数</TableCell>
              <TableCell>创建</TableCell>
              <TableCell align="right">操作</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {labels.map((l) => (
              <TableRow key={l.id}>
                <TableCell>
                  {editing?.id === l.id ? (
                    <TextField
                      size="small" value={editing.name} autoFocus
                      onChange={(e) => setEditing({ id: l.id, name: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && editing.name.trim()) {
                          void run(async () => {
                            await api.renameLabel(l.id, editing.name.trim());
                            setEditing(null);
                          });
                        }
                        if (e.key === 'Escape') setEditing(null);
                      }}
                    />
                  ) : (
                    l.name
                  )}
                </TableCell>
                <TableCell align="right">{l.records}</TableCell>
                <TableCell>{l.createdAt.slice(0, 10)}</TableCell>
                <TableCell align="right">
                  <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
                    {editing?.id === l.id ? (
                      <Button size="small" onClick={() => {
                        if (!editing.name.trim()) return;
                        void run(async () => {
                          await api.renameLabel(l.id, editing.name.trim());
                          setEditing(null);
                        });
                      }}>保存</Button>
                    ) : (
                      <Button size="small" onClick={() => setEditing({ id: l.id, name: l.name })}>改名</Button>
                    )}
                    <Button size="small" color="error" onClick={() => {
                      if (!confirm(`删除 label「${l.name}」及其 ${l.records} 条标注?`)) return;
                      void run(() => api.deleteLabel(l.id));
                    }}>删除</Button>
                  </Stack>
                </TableCell>
              </TableRow>
            ))}
            {labels.length === 0 && (
              <TableRow><TableCell colSpan={4}>还没有 label。</TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </Paper>
    </Container>
  );
}
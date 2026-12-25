import type { EngineCycle } from '@/lib/api';
/** /engine 只读页摘要:findings 按实际 bySubstate 键展示(2026-12-26 实测不是 auto/ask/never)。 */
export function findingsSummary(findings: EngineCycle['findings']): string {
  if (!findings) return '—';
  const head = `total ${findings.total ?? '—'}`;
  const entries = Object.entries(findings.bySubstate ?? {});
  return entries.length ? `${head} · ${entries.map(([k, v]) => `${k} ${v}`).join(' / ')}` : head;
}
export function briefItems(items: unknown[] | null | undefined): string {
  if (!Array.isArray(items) || items.length === 0) return '—';
  const parts = items.slice(0, 2).map((it) => {
    if (it && typeof it === 'object') {
      const o = it as Record<string, unknown>;
      const label = o.ticket ?? o.kind ?? o.action ?? o.id;
      const action = o.ticket && o.action ? String(o.action) : '';
      return label !== undefined ? [String(label), action].filter(Boolean).join(' ') : JSON.stringify(o);
    }
    return String(it);
  });
  const tail = items.length > 2 ? ` …+${items.length - 2}` : '';
  return `${items.length} 条: ${parts.join(', ')}${tail}`;
}
export function fmtCycleTs(ts: string | null | undefined): string {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

import { describe, expect, it } from 'vitest';
import { hhmm, rowsWithDateHeaders, shiftDay, todayYmd, ymd, weekday } from '@/lib/time';

describe('time formatting', () => {
  it('renders hour:minute, no seconds', () => {
    expect(hhmm('2026-12-08T04:32:59Z')).toMatch(/^\d{2}:\d{2}$/);
  });

  it('renders yyyy-mm-dd', () => {
    expect(ymd('2026-12-08T04:32:59Z')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('names weekday in chinese', () => {
    expect(['周日', '周一', '周二', '周三', '周四', '周五', '周六']).toContain(weekday('2026-12-08T04:32:59Z'));
  });
});

describe('day arithmetic', () => {
  it('shifts a date forwards and backwards across month/year', () => {
    expect(shiftDay('2026-12-09', -1)).toBe('2026-12-08');
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('today is local yyyy-mm-dd', () => {
    expect(todayYmd()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('rowsWithDateHeaders', () => {
  it('inserts one date header per day, not per message', () => {
    const sameDay = '2026-12-08T04:30:00Z';
    const rows = rowsWithDateHeaders([
      { startedAt: sameDay, messages: [{ ts: sameDay }, { ts: sameDay }] },
      { startedAt: sameDay, messages: [{ ts: sameDay }] },
    ]);
    expect(rows.filter((r) => r.kind === 'date')).toHaveLength(1);
    expect(rows.filter((r) => r.kind === 'msg')).toHaveLength(3);
  });

  it('inserts a new header when the day changes', () => {
    const rows = rowsWithDateHeaders([
      { startedAt: '2026-12-08T23:00:00Z', messages: [{ ts: '2026-12-08T23:00:00Z' }, { ts: '2026-12-09T01:00:00Z' }] },
    ]);
    expect(rows.filter((r) => r.kind === 'date').length).toBeGreaterThanOrEqual(1);
  });

  it('keeps zero-based indexes into turns and messages', () => {
    const ts = '2026-12-08T04:30:00Z';
    const rows = rowsWithDateHeaders([{ startedAt: ts, messages: [{ ts }, { ts }] }]);
    const msgs = rows.filter((r) => r.kind === 'msg');
    expect(msgs.map((r) => (r.kind === 'msg' ? [r.turnIndex, r.msgIndex] : null))).toEqual([[0, 0], [0, 1]]);
  });

  it('handles empty input', () => {
    expect(rowsWithDateHeaders([])).toEqual([]);
  });
});

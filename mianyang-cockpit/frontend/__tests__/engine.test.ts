import { expect, test } from 'vitest';
import { briefItems, findingsSummary } from '@/lib/engine';
test('findingsSummary 展示 total + 实际 bySubstate 键', () => {
  expect(findingsSummary({ total: 11, bySubstate: { unassigned: 3, blocked: 7, 'green-ready': 1 } }))
    .toBe('total 11 · unassigned 3 / blocked 7 / green-ready 1');
  expect(findingsSummary({ total: 0, bySubstate: {} })).toBe('total 0');
  expect(findingsSummary(null)).toBe('—');
});
test('briefItems 摘要执行/卡片数组,空数组为破折号', () => {
  expect(briefItems([{ ticket: 'YPJ-1', action: 'create-pr' }, { ticket: 'YPJ-2', action: 'merge' }, { ticket: 'YPJ-3' }]))
    .toBe('3 条: YPJ-1 create-pr, YPJ-2 merge …+1');
  expect(briefItems([{ ticket: 'YPJ-2', kind: 'ask' }])).toBe('1 条: YPJ-2');
  expect(briefItems([])).toBe('—');
  expect(briefItems(null)).toBe('—');
});

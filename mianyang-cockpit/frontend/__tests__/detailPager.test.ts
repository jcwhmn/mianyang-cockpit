import { expect, test } from 'vitest';
import { nextOffset, tailOffset } from '@/components/timeline/TimelineRow';

test('跳到末尾取最后一段:offset = total - step', () => {
  expect(tailOffset(232, 10)).toBe(222);
  expect(tailOffset(232, 50)).toBe(182);
});

test('总条数不足一段时退回 0,不产生负 offset', () => {
  expect(tailOffset(3, 10)).toBe(0);
  expect(tailOffset(0, 50)).toBe(0);
});

test('跳末尾后「更多」从 省略数+已渲染 续,不重取不跳条', () => {
  expect(nextOffset(222, 10)).toBe(232);
  expect(nextOffset(182, 50)).toBe(232);
  expect(nextOffset(0, 10)).toBe(10);
});
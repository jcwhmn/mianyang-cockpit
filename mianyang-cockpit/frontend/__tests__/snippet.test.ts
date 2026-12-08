import { expect, test } from 'vitest';
import { snippetSegments } from '@/lib/snippet';

test('splits highlighted spans into segments', () => {
  expect(snippetSegments('请转到<mark>正确的分支</mark>。')).toEqual([
    { text: '请转到', hit: false },
    { text: '正确的分支', hit: true },
    { text: '。', hit: false },
  ]);
});

test('multiple marks and no marks', () => {
  expect(snippetSegments('<mark>a</mark>b<mark>c</mark>')).toEqual([
    { text: 'a', hit: true },
    { text: 'b', hit: false },
    { text: 'c', hit: true },
  ]);
  expect(snippetSegments('plain')).toEqual([{ text: 'plain', hit: false }]);
});
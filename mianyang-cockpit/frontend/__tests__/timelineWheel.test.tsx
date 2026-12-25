import { act, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const { projectTimeline } = vi.hoisted(() => ({ projectTimeline: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { projectTimeline }, API_BASE: '' }));

import { TimelineBoard } from '@/components/timeline/TimelineBoard';

const initial = {
  sessionHash: 'h', project: 'mianyang', startedAt: '', endedAt: '', turns: [],
  since: null, earlierTurns: 0, offset: 0, totalTurns: 5, hasOlder: true, hasNewer: false,
};

afterEach(() => vi.clearAllMocks());

test('已在最新端时向上滚轮也会重查库(不再是死路径)', async () => {
  projectTimeline.mockResolvedValue({ ...initial });
  render(<TimelineBoard project="mianyang" initial={initial} sessions={[]} view="tools" limit={3} />);
  await act(async () => {
    window.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
  });
  expect(projectTimeline).toHaveBeenCalledWith('mianyang', { offset: 0, limit: 3 });
});

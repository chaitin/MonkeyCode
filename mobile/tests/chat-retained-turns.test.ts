import { recentTurnStart } from '../src/lib/chat-transcript';
import type { ChatMessage } from '../src/types';

it('按用户轮次分段，保留同一轮的多条回复和未完成的最后一轮', () => {
  const rows: ChatMessage[] = Array.from({ length: 12 }, (_, turn) =>
    (turn === 11 ? ['user'] as const : ['user', 'assistant', 'assistant'] as const)
      .map((role, i) => ({ id: turn + ':' + i, at: turn, role, parts: [] })),
  ).flat();
  const first = recentTurnStart(rows);
  expect(rows[first].id).toBe('7:0');
  const previous = recentTurnStart(rows, first);
  expect(rows[previous].id).toBe('2:0');
  expect(recentTurnStart(rows, previous)).toBe(0);
  expect(recentTurnStart([])).toBe(0);
});

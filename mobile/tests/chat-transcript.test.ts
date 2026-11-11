import { chatTranscript } from '../src/lib/chat-transcript';
import type { ChatMessage, MessagePart } from '../src/types';

const assistant = (id: string, parts: MessagePart[]): ChatMessage => ({
  id,
  role: 'assistant',
  at: 1,
  parts,
});
const tool = (toolCallId: string): MessagePart => ({
  type: 'tool_call',
  toolCallId,
});

it('joins consecutive tool records into one batch without changing source history', () => {
  const first = assistant('first', [tool('a'), tool('b')]);
  const latest = { ...assistant('latest', [tool('c')]), streaming: true };
  const history = Object.freeze([first, latest]);
  const rows = chatTranscript(history);
  expect(rows).toEqual([
    { ...first, parts: [tool('a'), tool('b'), tool('c')], streaming: true },
  ]);
  expect(first.parts).toEqual([tool('a'), tool('b')]);
  expect(latest.parts).toEqual([tool('c')]);
});

it('keeps the row ID and tool batch when the latest record adds prose and finishes', () => {
  const first = { ...assistant('first', [tool('a')]), endedAt: 2 };
  const latest = { ...assistant('latest', [tool('b')]), streaming: true };
  const streaming = chatTranscript([first, latest]);
  expect(streaming[0].endedAt).toBeUndefined();
  const finished = chatTranscript([
    first,
    {
      ...latest,
      parts: [...latest.parts, { type: 'text', text: '完成' }],
      endedAt: 3,
      streaming: false,
    },
  ]);
  expect(finished).toHaveLength(1);
  expect(finished[0].id).toBe(streaming[0].id);
  expect(finished[0].parts).toEqual([
    ...streaming[0].parts,
    { type: 'text', text: '完成' },
  ]);
  expect(finished[0].endedAt).toBe(3);
  expect(finished[0].streaming).toBe(false);
});

it.each<MessagePart>([
  { type: 'text', text: '中途说明' },
  { type: 'file', name: 'result.txt', uri: 'file:///result.txt' },
  { type: 'error', reason: 'engine_cancelled' },
])('preserves the $type boundary between tool batches', boundary => {
  const first = assistant('first', [tool('a'), boundary]);
  const second = assistant('second', [tool('b')]);
  expect(chatTranscript([first, second])).toEqual([first, second]);
  const leadingBoundary = assistant('second', [boundary, tool('b')]);
  const tools = assistant('first', [tool('a')]);
  expect(chatTranscript([tools, leadingBoundary])).toEqual([
    tools,
    leadingBoundary,
  ]);
});

it('never joins tools across user messages, including a queued local message', () => {
  const first = assistant('first', [tool('a')]);
  const user: ChatMessage = {
    id: 'user',
    role: 'user',
    at: 2,
    pending: true,
    parts: [],
  };
  const second = assistant('second', [tool('b')]);
  expect(chatTranscript([first, user, second])).toEqual([first, user, second]);
});

it('ignores hidden-only records between tools without losing the source records', () => {
  const first = assistant('first', [tool('a')]);
  const hidden = assistant('hidden', [
    { type: 'thought', text: '思考' },
    { type: 'compaction', kind: 'auto' },
    { type: 'text', text: ' \n ' },
  ]);
  const second = assistant('second', [tool('b')]);
  expect(chatTranscript([first, hidden, second])).toEqual([
    { ...first, parts: [tool('a'), tool('b')] },
  ]);
  expect(hidden.parts).toHaveLength(3);
});

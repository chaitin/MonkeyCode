import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { MessagePart } from '@monkeyai/protocol'
import { groupAssistantParts } from '../src/features/sessions/message-blocks.ts'

test('adjacent thoughts and tools form one process block while prose keeps its chronological position', () => {
  const parts: MessagePart[] = [
    { type: 'thought', text: 'Initial plan' },
    { type: 'text', text: 'I will inspect the project.' },
    { type: 'tool_call', toolCallId: 'list' },
    { type: 'tool_call', toolCallId: 'glob' },
    { type: 'thought', text: 'Review the files' },
    { type: 'tool_call', toolCallId: 'read' },
    { type: 'text', text: 'Here are the findings.' },
  ]
  const before = structuredClone(parts)
  const blocks = groupAssistantParts(parts, { list: { name: 'Bash' }, glob: { name: 'Glob' }, read: { name: 'Read' } })
  assert.deepEqual(
    blocks.map((block) => [block.type, block.index]),
    [
      ['process', 0],
      ['text', 1],
      ['process', 2],
      ['text', 6],
    ],
  )
  assert.deepEqual(
    blocks.flatMap((block): unknown[] => (block.type === 'process' ? block.steps.map((step) => step.part) : block.type === 'compaction' ? [block.part] : [{ type: 'text', text: block.text }])),
    parts,
  )
  assert.deepEqual(parts, before)
})

test('hidden plan tools and whitespace do not leave empty disclosure blocks or split adjacent activity', () => {
  const parts: MessagePart[] = [
    { type: 'tool_call', toolCallId: 'plan' },
    { type: 'text', text: '\n' },
    { type: 'thought', text: 'Plan' },
    { type: 'tool_call', toolCallId: 'missing' },
    { type: 'tool_call', toolCallId: 'read' },
  ]
  const calls = { plan: { name: 'TodoWrite' }, read: { name: 'Read' } }
  assert.deepEqual(groupAssistantParts(parts, calls), [
    {
      type: 'process',
      index: 2,
      steps: [
        { index: 2, part: parts[2] },
        { index: 4, part: parts[4] },
      ],
    },
  ])
  assert.deepEqual(groupAssistantParts(parts.slice(0, 2), calls), [])
})

test('streaming steps keep their disclosure key and tool results do not change ordering', () => {
  const parts: MessagePart[] = [
    { type: 'thought', text: 'Plan' },
    { type: 'tool_call', toolCallId: 'first' },
  ]
  const calls = { first: { name: 'Bash' }, second: { name: 'Read' } }
  const first = groupAssistantParts(parts, calls)
  const extended = groupAssistantParts([...parts, { type: 'thought', text: 'Continue' }, { type: 'tool_call', toolCallId: 'second' }], calls)
  assert.equal(first[0].index, extended[0].index)
  assert.equal(extended.length, 1)
  assert.deepEqual(groupAssistantParts(parts, { ...calls, first: { name: 'Bash', status: 'completed', output: 'Result' } } as typeof calls), first)
})

test('compaction records form their own block between text and activity without merging into either', () => {
  const compaction = { type: 'compaction' as const, kind: 'auto', tokensSaved: 300 }
  const blocks = groupAssistantParts([{ type: 'thought', text: 'a' }, compaction, { type: 'thought', text: 'b' }, { type: 'text', text: 'done' }], {})
  assert.deepEqual(
    blocks.map((block) => [block.type, block.index]),
    [
      ['process', 0],
      ['compaction', 1],
      ['process', 2],
      ['text', 3],
    ],
  )
  assert.deepEqual(blocks[1], { type: 'compaction', index: 1, part: compaction })
})

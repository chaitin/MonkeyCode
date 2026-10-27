import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { MessagePart } from '@monkeyai/protocol'
import { groupAssistantParts, visibleExecutionSteps } from '../src/features/sessions/message-blocks.ts'

test('interleaved inner calls preserve the full event order without moving under their programs', () => {
  const toolCalls = {
    first: { name: 'ExecuteCode' }, second: { name: 'ExecuteCode' },
    read: { name: 'Read', parentToolCallId: 'first' },
    grep: { name: 'Grep', parentToolCallId: 'second' },
    glob: { name: 'Glob', parentToolCallId: 'first' },
    orphan: { name: 'Read', parentToolCallId: 'missing' },
    direct: { name: 'Bash' },
  }
  const steps = ['first', 'second', 'grep', 'read', 'glob', 'orphan', 'direct'].map((toolCallId, index) => ({ index, part: { type: 'tool_call' as const, toolCallId } }))
  const before = structuredClone(steps)
  const groups = visibleExecutionSteps(steps, toolCalls)
  assert.deepEqual(groups.map(group => group.index), [2, 3, 4, 5, 6])
  assert.deepEqual(steps, before, 'grouping does not rewrite the transcript')
  assert.deepEqual(visibleExecutionSteps([steps[3]], toolCalls).map(group => group.index), [3], 'a parent in another process block cannot hide its child')
})

test('program errors remain visible alongside inner calls and thoughts keep their position', () => {
  const calls = { program: { name: 'ExecuteCode', status: 'failed' }, read: { name: 'Read', parentToolCallId: 'program' }, grep: { name: 'Grep', parentToolCallId: 'program' } }
  const parts: MessagePart[] = [{ type: 'tool_call', toolCallId: 'program' }, { type: 'tool_call', toolCallId: 'read' }, { type: 'thought', text: 'Continue' }, { type: 'tool_call', toolCallId: 'grep' }]
  const steps = parts.map((part, index) => ({ index, part: part as Extract<MessagePart, { type: 'thought' | 'tool_call' }> }))
  assert.deepEqual(visibleExecutionSteps(steps, calls), steps)
  assert.deepEqual(visibleExecutionSteps(steps, { ...calls, program: { ...calls.program, status: 'completed' } }), steps.slice(1))
})

test('duplicate call IDs are removed across prose without merging independent uses of the same tool', () => {
  const parts: MessagePart[] = [{ type: 'tool_call', toolCallId: 'one' }, { type: 'text', text: 'Keep this explanation' }, { type: 'tool_call', toolCallId: 'one' }, { type: 'tool_call', toolCallId: 'two' }]
  const blocks = groupAssistantParts(parts, { one: { name: 'Read' }, two: { name: 'Read' } })
  assert.deepEqual(blocks.map(block => [block.type, block.index]), [['process', 0], ['text', 1], ['process', 3]])
})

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
    blocks.flatMap((block): unknown[] => (block.type === 'process' ? block.steps.map((step) => step.part) : block.type === 'compaction' || block.type === 'error' ? [block.part] : [{ type: 'text', text: block.text }])),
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

test('tool batches stay in one process block and the heading follows the newest summary', () => {
  const parts: MessagePart[] = [
    { type: 'thought', text: 'Look at auth' },
    { type: 'tool_call', toolCallId: 'read' },
    { type: 'tool_call', toolCallId: 'grep' },
    { type: 'tool_call', toolCallId: 'test' },
  ]
  // 第一批拿到小结、第二批还在跑：仍然是一段，标题先停在已经做完的那句上
  const mid = groupAssistantParts(parts, {
    read: { name: 'Read', summary: '检查了认证实现' },
    grep: { name: 'Grep', summary: '检查了认证实现' },
    test: { name: 'Bash' },
  })
  assert.equal(mid.length, 1)
  assert.equal(mid[0].type === 'process' && mid[0].summary, '检查了认证实现')
  assert.deepEqual(mid[0].type === 'process' && mid[0].steps.map((s) => s.index), [0, 1, 2, 3])

  // 第二批的小结到了，标题就地往前刷，段和展开状态都不动
  const settled = groupAssistantParts(parts, {
    read: { name: 'Read', summary: '检查了认证实现' },
    grep: { name: 'Grep', summary: '检查了认证实现' },
    test: { name: 'Bash', summary: '运行了测试' },
  })
  assert.equal(settled.length, 1)
  assert.equal(settled[0].index, mid[0].index, '段的 key 不变，折叠状态不会被重挂载')
  assert.equal(settled[0].type === 'process' && settled[0].summary, '运行了测试')
})

test('a batch whose summary never arrived does not blank out the heading or split the block', () => {
  // 引擎生成小结失败时静默不发（tool_use_summary.go:280），后一批照常有小结：
  // 标题停在最后拿到的那句，不会因为中间缺一批就清空或拆段
  const blocks = groupAssistantParts(
    [{ type: 'tool_call', toolCallId: 'a1' }, { type: 'tool_call', toolCallId: 'b1' }, { type: 'tool_call', toolCallId: 'c1' }],
    { a1: { name: 'Read', summary: '检查了认证实现' }, b1: { name: 'Grep' }, c1: { name: 'Bash' } },
  )
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type === 'process' && blocks[0].summary, '检查了认证实现')
})

test('tools without any batch summary group exactly as before and keep the generic heading', () => {
  const parts: MessagePart[] = [{ type: 'tool_call', toolCallId: 'a' }, { type: 'tool_call', toolCallId: 'b' }]
  const blocks = groupAssistantParts(parts, { a: { name: 'Read' }, b: { name: 'Read' } })
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type === 'process' && blocks[0].summary, undefined)
})

/**
 * [INPUT]: 消息分片、工具与执行过程分组。
 * [OUTPUT]: 验证正文、文件及过程块的类型投影与原有事件顺序，任务更新保留为真实操作，其他计划噪声仍隐藏。
 * [POS]: 助手消息的纯分组回归；文件入口交互由 file-entry.test.ts 覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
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
    blocks.flatMap((block): unknown[] => (block.type === 'process' ? block.steps.map((step) => step.part) : block.type === 'compaction' || block.type === 'error' || block.type === 'file' ? [block.part] : [{ type: 'text', text: block.text }])),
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

test('任务更新保留在普通与代码模式执行过程中，其他计划内容仍由右栏呈现', () => {
  const parts: MessagePart[] = [
    { type: 'tool_call', toolCallId: 'create' },
    { type: 'tool_call', toolCallId: 'direct' },
    { type: 'tool_call', toolCallId: 'batch' },
    { type: 'tool_call', toolCallId: 'get' },
    { type: 'tool_call', toolCallId: 'update' },
    { type: 'tool_call', toolCallId: 'list' },
  ]
  const calls = {
    create: { name: 'TaskCreate' }, direct: { name: 'TaskUpdate' }, batch: { name: 'ExecuteCode' },
    get: { name: 'TaskGet' }, update: { name: 'TaskUpdate' }, list: { name: 'TaskList' },
  }
  const before = structuredClone(parts)
  assert.deepEqual(groupAssistantParts(parts, calls), [{
    type: 'process', index: 1,
    steps: [1, 2, 4].map(index => ({ index, part: parts[index] })),
  }])
  assert.deepEqual(parts, before)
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

test('compaction records keep their chronological position and token counts', () => {
  for (const kind of ['auto', 'manual', 'context_overflow', 'local_fallback', 'context_overflow_local']) {
    const compaction = { type: 'compaction' as const, kind, tokensSaved: 300 }
    const parts: MessagePart[] = [{ type: 'thought', text: 'a' }, compaction, { type: 'thought', text: 'b' }, { type: 'text', text: 'done' }]
    const before = structuredClone(parts)
    const blocks = groupAssistantParts(parts, {})
    assert.deepEqual(blocks.map(block => [block.type, block.index]), [['process', 0], ['compaction', 1], ['process', 2], ['text', 3]])
    assert.deepEqual(blocks[1], { type: 'compaction', index: 1, part: compaction })
    assert.equal(groupAssistantParts([compaction, compaction], {}).length, 2)
    assert.deepEqual(parts, before)
    const error = { type: 'error' as const, reason: 'compaction failed' }
    assert.deepEqual(groupAssistantParts([compaction, error], {}), [{ type: 'compaction', index: 0, part: compaction }, { type: 'error', index: 1, part: error }])
  }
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

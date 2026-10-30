/**
 * [INPUT]: 依赖 features/sessions/reply-activity 的 replyActivity 与真实的工具动作描述。
 * [OUTPUT]: 验证活动行的可见条件、阶段、工具在跑的判断与已输出字数。
 * [POS]: 回复末尾活动行数据推导的单元测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'

const loader = createSourceLoader({})
const { hasReplyActivity, replyActivity } = loader.load(loader.source('features/sessions/reply-activity.ts'))

test('reply activity stays in the latest running turn and yields to a normal submission', () => {
  const view = { status: 'running', newerCursor: null, queue: { paused: false, messages: [] } }
  assert.equal(hasReplyActivity(view), true)
  for (const status of ['idle', 'error', 'interrupted']) assert.equal(hasReplyActivity({ ...view, status }), false)
  assert.equal(hasReplyActivity({ ...view, newerCursor: 'newer' }), false)
  const message = { id: 'q', text: 'Next request', attachments: [] }
  const queue = { paused: false, submittingId: 'q', messages: [message] }
  assert.equal(hasReplyActivity({ ...view, queue }), false)
  assert.equal(hasReplyActivity({ ...view, queue: { ...queue, messages: [{ ...message, steer: true }] } }), true, '补充消息不隐藏当前活动行')
})

const call = (id: string, name: string, status: string) => ({ id, name, title: name, status, input: name === 'Bash' ? { command: 'npm test' } : { file_path: '/w/a.md' } })

test('the phase follows the latest part, and a running tool takes precedence', () => {
  assert.deepEqual(replyActivity([], {}), { phase: { kind: 'working' }, busy: false, chars: 0 }, '一段内容都还没有：正在调用模型')
  assert.deepEqual(replyActivity([{ type: 'thought', text: '先想想' }], {}).phase, { kind: 'thinking' })
  assert.deepEqual(replyActivity([{ type: 'thought', text: '先想想' }, { type: 'text', text: '好的' }], {}).phase, { kind: 'replying' })
  const done = { read: call('read', 'Read', 'completed') }
  const finished = replyActivity([{ type: 'text', text: '先看看' }, { type: 'tool_call', toolCallId: 'read' }], done)
  assert.deepEqual(finished.phase, { kind: 'working' }, '工具跑完、下一段还没来：正在调用模型')
  assert.equal(finished.busy, false)
  // 并行调用：后一个已经完成，前一个还在跑，照样算有工具在跑
  const calls = { bash: call('bash', 'Bash', 'in_progress'), read: call('read', 'Read', 'completed') }
  const running = replyActivity([{ type: 'tool_call', toolCallId: 'bash' }, { type: 'tool_call', toolCallId: 'read' }], calls)
  assert.deepEqual(running.phase, { kind: 'tool', action: 'command' })
  assert.equal(running.busy, true)
})

test('output counts the reply and thinking text, not tool calls', () => {
  const activity = replyActivity([
    { type: 'thought', text: '先看一眼工作区' },
    { type: 'tool_call', toolCallId: 'read' },
    { type: 'text', text: 'Done.' },
  ], { read: call('read', 'Read', 'completed') })
  assert.equal(activity.chars, '先看一眼工作区'.length + 'Done.'.length)
})

/**
 * [INPUT]: 依赖 features/sessions/reply-activity 的 replyActivity 与真实的工具动作描述。
 * [OUTPUT]: 验证活动行的可见条件、阶段、实际操作、代码模式子调用与已输出字数。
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
  assert.deepEqual(replyActivity([], {}), { phase: { kind: 'working' }, busy: false, chars: 0 }, '一段内容都还没有：正在处理')
  assert.deepEqual(replyActivity([{ type: 'thought', text: '先想想' }], {}).phase, { kind: 'thinking' })
  assert.deepEqual(replyActivity([{ type: 'thought', text: '先想想' }, { type: 'text', text: '好的' }], {}).phase, { kind: 'replying' })
  const done = { read: call('read', 'Read', 'completed') }
  const finished = replyActivity([{ type: 'text', text: '先看看' }, { type: 'tool_call', toolCallId: 'read' }], done)
  assert.deepEqual(finished.phase, { kind: 'working' }, '工具跑完、下一段还没来：正在处理')
  assert.equal(finished.busy, false)
  // 并行调用：后一个已经完成，前一个还在跑，照样算有工具在跑
  const calls = { bash: call('bash', 'Bash', 'in_progress'), read: call('read', 'Read', 'completed') }
  const running = replyActivity([{ type: 'tool_call', toolCallId: 'bash' }, { type: 'tool_call', toolCallId: 'read' }], calls)
  assert.deepEqual(running.phase, { kind: 'tool', action: 'command' })
  assert.equal(running.busy, true)
})

test('video checks expose their real purpose and retain it after the tool completes', () => {
  const parts = [{ type: 'tool_call', toolCallId: 'check' }]
  const check = { ...call('check', 'Bash', 'in_progress'), input: { command: 'ffprobe video.mp4 && ffmpeg -i video.mp4 contact.jpg', description: '检查视频时长并抽帧核对画面' } }
  const active = replyActivity(parts, { check })
  assert.equal(active.operation.text, '检查视频时长并抽帧核对画面')
  assert.equal(active.operation.status, 'in_progress')
  assert.equal(active.busy, true)
  const finished = replyActivity(parts, { check: { ...check, status: 'completed' } })
  assert.equal(finished.operation.text, active.operation.text)
  assert.equal(finished.operation.status, 'completed')
  assert.equal(finished.busy, false, '保留最近操作不代表检查工具仍在运行')
  assert.equal(replyActivity([...parts, { type: 'text', text: '检查完成' }], { check }).operation, undefined, '后续回复不继续显示旧操作')
  assert.equal(replyActivity([], { check }).operation, undefined, '不从其他轮次的工具推断当前操作')
})

test('code mode reports the actual child action instead of the orchestration program', () => {
  const parts = [{ type: 'tool_call', toolCallId: 'program' }, { type: 'tool_call', toolCallId: 'check' }]
  const calls = {
    program: { ...call('program', 'ExecuteCode', 'in_progress'), input: { code: 'private program' } },
    check: { ...call('check', 'Bash', 'in_progress'), parentToolCallId: 'program', input: { description: '检查生成的视频', command: 'private command' } },
  }
  assert.equal(replyActivity(parts, calls).operation.text, '检查生成的视频')
  const finished = replyActivity(parts, { ...calls, check: { ...calls.check, status: 'completed' } })
  assert.equal(finished.operation.text, '检查生成的视频')
  assert.equal(finished.operation.status, 'completed', '子操作完成不能被仍在收尾的程序冒充成执行中')
  assert.equal(finished.busy, true)
})

test('operation feedback follows concurrent tools, summaries and failures without exposing commands', () => {
  const parts = [{ type: 'tool_call', toolCallId: 'check' }, { type: 'tool_call', toolCallId: 'read' }]
  const check = { ...call('check', 'Bash', 'in_progress'), input: { command: 'private command', description: '抽帧检查视频' } }
  const read = call('read', 'Read', 'completed')
  assert.equal(replyActivity(parts, { check, read }).operation.text, '抽帧检查视频', '并行中已完成的后一个工具不覆盖仍在执行的检查')
  const failed = replyActivity(parts.slice(0, 1), { check: { ...check, status: 'failed' } })
  assert.equal(failed.operation.status, 'failed')
  const noDescription = replyActivity(parts.slice(0, 1), { check: { ...check, input: { command: 'private command' } } })
  assert.equal(noDescription.operation.text, undefined)
  assert.equal(noDescription.operation.target, '', '不拿命令正文冒充进度')
  const summary = replyActivity(parts.slice(0, 1), { check: { ...check, status: 'completed', summary: '视频画面核对', input: {} } })
  assert.equal(summary.operation.text, '视频画面核对')
  const file = replyActivity(parts.slice(1), { read })
  assert.equal(file.operation.action, 'read')
  assert.equal(file.operation.target, 'a.md', '外部文件只显示文件名')
  assert.equal(replyActivity([{ type: 'tool_call', toolCallId: 'plan' }], { plan: call('plan', 'TaskUpdate', 'completed') }).operation, undefined)
})

test('output counts the reply and thinking text, not tool calls', () => {
  const activity = replyActivity([
    { type: 'thought', text: '先看一眼工作区' },
    { type: 'tool_call', toolCallId: 'read' },
    { type: 'text', text: 'Done.' },
  ], { read: call('read', 'Read', 'completed') })
  assert.equal(activity.chars, '先看一眼工作区'.length + 'Done.'.length)
})

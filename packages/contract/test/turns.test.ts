import { test } from 'node:test'
import assert from 'node:assert/strict'
import { expectGolden } from '../src/golden.ts'
import { channels, client, newSession, prompt, scenario, transcript, turnStarted } from '../src/harness.ts'

// 一轮对话里客户端要参与的部分：工具审批（放行、拒绝）、引擎提问、取消、出错收尾，以及待发送队列。
// 引擎的行为由假引擎的剧本决定（packages/runtime/src/test-helpers/fake-engine.ts 开头的说明）。

test('approvals are asked in default mode and the answer decides the tool outcome', { timeout: 60_000 }, async (t) => {
  const { rt, n } = await scenario(t)
  const wire = await client(rt)
  let decision = 'allow'
  wire.handle('session/request_permission', () => ({ outcome: { outcome: 'selected', optionId: decision } }))
  const sessionId = await newSession(wire, rt)
  await wire.request('session/set_mode', { sessionId, modeId: 'default' })
  const from = wire.frames.length
  await prompt(wire, sessionId, 'tool:Bash:listed files')
  decision = 'reject'
  await prompt(wire, sessionId, 'tool:Write')
  expectGolden('turn-approval', transcript(wire, n, from))
})

test('the engine asks the user a question and continues with the answer', { timeout: 60_000 }, async (t) => {
  const { rt, n } = await scenario(t)
  const wire = await client(rt)
  wire.handle('_monkeyai/session/question', (params) => {
    const [question] = params.questions as { header: string; question: string }[]
    return { answers: [{ header: question!.header, question: question!.question, selected: ['乙'] }] }
  })
  const sessionId = await newSession(wire, rt)
  const from = wire.frames.length
  await prompt(wire, sessionId, 'question:选择|要哪一个？|甲,乙')
  expectGolden('turn-question', transcript(wire, n, from))
})

test('a cancelled turn and an engine error both end the prompt with a stop reason', { timeout: 60_000 }, async (t) => {
  const { rt, n } = await scenario(t)
  const wire = await client(rt)
  const sessionId = await newSession(wire, rt)
  const from = wire.frames.length
  const hanging = prompt(wire, sessionId, 'hang')
  await turnStarted(wire, sessionId)
  wire.notify('session/cancel', { sessionId })
  assert.equal((await hanging).stopReason, 'cancelled')
  await wire.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'error:模型服务不可用' }] })
  expectGolden('turn-cancel-error', transcript(wire, n, from))
})

test('messages queued during a turn are sent after it, in order, and can be removed before that', { timeout: 60_000 }, async (t) => {
  const { rt, n } = await scenario(t)
  const wire = await client(rt)
  const sessionId = await newSession(wire, rt)
  const from = wire.frames.length
  const running = prompt(wire, sessionId, 'slow:1500')
  await turnStarted(wire, sessionId)
  await wire.request('_monkeyai/session/queue', { sessionId, action: 'add', id: 'first', text: 'echo:排队的第一条' })
  await wire.request('_monkeyai/session/queue', { sessionId, action: 'add', id: 'second', text: 'echo:会被删掉' })
  await wire.request('_monkeyai/session/queue', { sessionId, action: 'remove', id: 'second' })
  await wire.request('_monkeyai/session/queue', { sessionId, action: 'get' })
  await running
  await wire.until(() => wire.notifications('_monkeyai/session/state').filter((params) => (params.state as { status?: string }).status === 'idle').length >= 2, 'queued turn finished')
  await wire.request('_monkeyai/session/queue', { sessionId, action: 'get' })
  // 排队的消息由 runtime 自己发出，它的状态事件与引擎事件交错：只比各条流内的先后
  expectGolden('turn-queue', channels(wire, n, from))
})

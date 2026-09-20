import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as acp from '@agentclientprotocol/sdk'
import type { SessionHistoryPage, SessionTask, SessionTaskResponse } from '@monkeyai/protocol'
import { startRuntime, until as waitFor } from '../test-helpers/runtime-harness.ts'

/** 这里的等待都卡在假引擎的定时器和通知续跑上，整套测试并发跑时机器很慢，给足预算 */
const until = (check: () => boolean, what: string, ms = 20000) => waitFor(check, what, ms)

// 子代理是会话：前台和后台的 Agent 调用都在父会话的任务列表里登记，过程记录在子会话里；后台命令只在任务列表里。
// 引擎不持久化子会话，运行时靠自己的日志保存它们，引擎退出时一律中断。

const page = (c: ReturnType<Awaited<ReturnType<typeof startRuntime>>['client']>, sessionId: string) =>
  c.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId })
const task = async (c: ReturnType<Awaited<ReturnType<typeof startRuntime>>['client']>, sessionId: string, predicate: (task: SessionTask) => boolean): Promise<SessionTask> => {
  const found = (await page(c, sessionId)).session.tasks?.find(predicate)
  assert.ok(found, 'task recorded')
  return found
}

/** 任务通知会让引擎自己续跑一轮：从 mark 之后先看到 running、再看到 idle 收尾，才算这一轮结束；否则下一条会撞上 busy */
const notificationTurn = async (c: ReturnType<Awaited<ReturnType<typeof startRuntime>>['client']>, sessionId: string, mark: number): Promise<void> => {
  await until(() => {
    const states = c.received.states.slice(mark).filter((state) => state.sessionId === sessionId && state.state.status)
    const started = states.findIndex((state) => state.state.status === 'running')
    return started >= 0 && states.slice(started + 1).some((state) => state.state.status === 'idle' && state.finish)
  }, 'notification turn ended')
}

test('a foreground sub-agent becomes a child session linked from the parent task, hidden from nothing but deleted with its parent', { timeout: 20000 }, async (t) => {
  const h = await startRuntime(t)
  const c = h.client('one')
  await c.init()
  const sid = await c.newSession()
  assert.equal((await c.prompt(sid, 'agent:review the sidebar:looks fine')).stopReason, 'end_turn')
  const agent = await task(c, sid, (item) => item.type === 'agent')
  assert.equal(agent.status, 'completed')
  assert.equal(agent.subject, 'review the sidebar')
  assert.equal(agent.background, false)
  assert.equal(agent.agentType, 'explore')
  assert.ok(agent.agentId && agent.sessionId && agent.finishedAt)
  const parentTool = c.toolCalls(sid).find((call) => call.name === 'Agent')
  assert.equal(parentTool?.status, 'completed', 'the Agent tool call itself completed')

  const listed = (await c.agent.request(acp.methods.agent.session.list, {})).sessions.find((s) => s.sessionId === agent.sessionId)
  assert.deepEqual(listed?._meta?.parent, { sessionId: sid, toolCallId: agent.toolCallId }, 'the child is listed with its parent link')
  assert.deepEqual(listed?._meta?.agent, { type: 'explore', name: 'explorer', description: 'review the sidebar' })
  assert.ok(c.received.states.some((state) => state.sessionId === agent.sessionId && state.state.parent?.sessionId === sid), 'the child was announced to clients')

  const child = await page(c, agent.sessionId!)
  assert.equal(child.session.status, 'idle')
  assert.equal(child.session.title, 'review the sidebar')
  assert.equal(child.session.cwd, h.workspace)
  assert.deepEqual(child.messages.map((m) => m.role), ['user', 'assistant'])
  assert.deepEqual(child.messages[0].parts, [{ type: 'text', text: 'do review the sidebar' }])
  const childTool = child.messages[1].parts.find((part) => part.type === 'tool_call')
  assert.ok(childTool && childTool.type === 'tool_call' && child.toolCalls[childTool.toolCallId].name === 'Read', 'the child transcript has its own tool calls')
  assert.deepEqual(child.messages[1].parts.filter((part) => part.type === 'text'), [{ type: 'text', text: 'looks fine' }])
  const parentTexts = (await page(c, sid)).messages.filter((m) => m.role === 'assistant').flatMap((m) => m.parts).flatMap((part) => (part.type === 'text' ? [part.text] : []))
  assert.deepEqual(parentTexts, ['delegated: looks fine'], 'child output never enters the parent transcript')

  await c.agent.request(acp.methods.agent.session.delete, { sessionId: sid })
  await until(() => c.received.deleted.includes(agent.sessionId!) && c.received.deleted.includes(sid), 'parent and child deleted')
  assert.equal((await c.agent.request(acp.methods.agent.session.list, {})).sessions.some((s) => s.sessionId === agent.sessionId), false)
})

test('background commands and agents outlive the turn, finish through task notifications, expose live output and can be stopped', { timeout: 20000 }, async (t) => {
  const h = await startRuntime(t)
  const c = h.client('one')
  await c.init()
  const sid = await c.newSession()
  const prompt = async (text: string) => {
    try { return await c.prompt(sid, text) }
    catch (cause) {
      throw new Error('Task lifecycle prompt failed: ' + text, { cause })
    }
  }
  await prompt('background:build docs:2000')
  const running = await task(c, sid, (item) => item.type === 'process')
  assert.equal(running.status, 'running')
  assert.equal(running.subject, 'build docs')
  assert.equal(running.command, 'sleep 1')
  const launched = c.received.states.find(state => state.sessionId === sid && state.state.tasks?.some(item => item.id === running.id && item.status === 'running'))
  assert.ok(launched, 'the initial running task notification was received')
  assert.equal(c.toolCalls(sid).find((call) => call.name === 'Bash')?.status, 'completed', 'launching succeeded even though the process keeps running')
  const live = await c.agent.request<SessionTaskResponse>('_monkeyai/session/task', { sessionId: sid, taskId: running.id, action: 'get' })
  assert.equal(live.output, 'partial output of build docs', 'running output comes from the engine')
  await until(() => c.received.states.some((state) => state.sessionId === sid && state.state.tasks?.some((item) => item.id === running.id && item.status === 'completed')), 'task completed')
  const afterBuild = c.received.states.findIndex(state => state.sessionId === sid && state.state.tasks?.some(item => item.id === running.id && item.status === 'completed'))
  const done = await task(c, sid, (item) => item.id === running.id)
  assert.equal(done.exitCode, 0)
  assert.ok(done.finishedAt)
  assert.equal(launched.state.tasks?.find(item => item.id === running.id)?.status, 'running', 'later projection must not mutate an earlier state notification')
  await until(() => c.text(sid).includes('noticed build docs'), 'the notification turn ran')
  await notificationTurn(c, sid, afterBuild)
  assert.equal((await c.agent.request<SessionTaskResponse>('_monkeyai/session/task', { sessionId: sid, taskId: running.id, action: 'get' })).output, 'output of build docs')

  await prompt('background:serve:5000')
  const serving = await task(c, sid, (item) => item.type === 'process' && item.subject === 'serve')
  const cancelled = await c.agent.request<SessionTaskResponse>('_monkeyai/session/task', { sessionId: sid, taskId: serving.id, action: 'cancel' })
  assert.equal(cancelled.stopped, true)
  await until(() => c.received.states.some((state) => state.sessionId === sid && state.state.tasks?.some((item) => item.id === serving.id && item.status === 'stopped')), 'task stopped')
  // The launch turn's notifications can still be in transit when its prompt
  // reply arrives. Start at this task's stop notification, not before cancel.
  const afterServe = c.received.states.findIndex(state => state.sessionId === sid && state.state.tasks?.some(item => item.id === serving.id && item.status === 'stopped'))
  await notificationTurn(c, sid, afterServe)
  await assert.rejects(c.agent.request('_monkeyai/session/task', { sessionId: sid, taskId: 'missing', action: 'get' }))

  await prompt('bgagent:index code')
  const background = await task(c, sid, (item) => item.type === 'agent')
  assert.equal(background.background, true)
  assert.ok(background.agentId && background.sessionId)
  // 读一页成为子会话的观察者；此刻它可能还在跑，也可能已经完成、正在等引擎给的答复收尾
  const observedChild = await page(c, background.sessionId!)
  assert.equal(observedChild.session.parent?.sessionId, sid)
  await until(() => c.received.states.some((state) => state.sessionId === sid && state.state.tasks?.some((item) => item.id === background.id && item.status === 'completed')), 'background agent completed')
  // The 80 ms task may complete while the history request is in flight. Anchor
  // the notification turn to its completion event, not a later array length.
  const afterIndex = c.received.states.findIndex(state => state.sessionId === sid && state.state.tasks?.some(item => item.id === background.id && item.status === 'completed'))
  await notificationTurn(c, sid, afterIndex)
  // A watcher registered before completion receives the terminal update. A
  // watcher registered afterwards already has the terminal history snapshot.
  if (observedChild.session.status !== 'idle') await until(() => c.received.states.some((state) => state.sessionId === background.sessionId && state.state.status === 'idle'), 'child finalized')
  const finished = await page(c, background.sessionId!)
  assert.equal(finished.session.status, 'idle', 'the child session is finalized by the notification')
  assert.deepEqual(finished.messages[1].parts.filter((part) => part.type === 'text'), [{ type: 'text', text: 'background result' }])
  await assert.rejects(c.agent.request('_monkeyai/session/task', { sessionId: sid, taskId: background.id, action: 'get' }), 'agents are not processes')

  // 停止后台子代理走标准 cancel：运行时转成引擎的 subagent/cancel，子会话被通知收尾
  await prompt('bgagent:long job:5000')
  const long = await task(c, sid, (item) => item.type === 'agent' && item.subject === 'long job')
  assert.equal(long.status, 'running')
  // 子会话的状态只发给打开了它的客户端：先读一页，成为它的观察者
  assert.equal((await page(c, long.sessionId!)).session.status, 'running')
  await c.cancel(long.sessionId!)
  await until(() => c.received.states.some((state) => state.sessionId === sid && state.state.tasks?.some((item) => item.id === long.id && item.status === 'stopped')), 'background agent stopped')
  await until(() => c.received.states.some((state) => state.sessionId === long.sessionId && state.state.status === 'interrupted'), 'child interrupted')
  assert.ok(h.engineLog().some((entry) => entry.direction === 'in' && (entry.message as { method?: string }).method === 'subagent/cancel'), 'the engine was asked to stop the agent')
})

test('SendMessage resumes one existing task, updates its child session and can be stopped again', { timeout: 20000 }, async t => {
  const h = await startRuntime(t)
  const c = h.client('one')
  await c.init()
  const sid = await c.newSession()
  const completionAfter = async (mark: number) => {
    let completed = -1
    await until(() => {
      completed = c.received.states.findIndex((state, index) => index >= mark && state.sessionId === sid && state.state.tasks?.some(item => item.type === 'agent' && item.status === 'completed'))
      return completed >= 0
    }, 'background completion notification')
    await notificationTurn(c, sid, completed)
  }
  const initial = c.received.states.length
  await c.prompt(sid, 'bgagent:review code')
  await completionAfter(initial)
  const original = await task(c, sid, item => item.type === 'agent')
  assert.equal(original.status, 'completed')
  assert.ok(original.finishedAt)
  assert.equal((await page(c, original.sessionId!)).session.status, 'idle')

  const mark = c.received.states.length
  await c.prompt(sid, `resumeagent:${original.agentId}:1500`)
  const parent = await page(c, sid)
  const resumed = parent.session.tasks!.find(item => item.id === original.id)!
  assert.equal(parent.session.status, 'idle', 'the parent turn ended while the resumed background task continues')
  assert.equal(parent.session.tasks?.length, 1, 'the same agent is not duplicated in the task bar')
  assert.equal(resumed.status, 'running')
  assert.equal(resumed.background, true)
  assert.equal(resumed.sessionId, original.sessionId)
  assert.equal(resumed.toolCallId, original.toolCallId)
  assert.ok(resumed.lastToolCallId)
  assert.ok(resumed.startedAt > original.finishedAt!)
  assert.equal(resumed.finishedAt, undefined)
  assert.equal(resumed.subject, 'recheck review code')
  await until(() => c.received.states.slice(mark).some(state => state.sessionId === sid && state.state.tasks?.some(item => item.id === original.id && item.status === 'running')), 'resumed task broadcast to the task bar')
  await until(() => c.received.states.slice(mark).some(state => state.sessionId === original.sessionId && state.state.status === 'running'), 'resumed child status broadcast')
  assert.equal((await page(c, original.sessionId!)).session.status, 'running')
  await completionAfter(mark)
  assert.equal((await task(c, sid, item => item.id === original.id)).status, 'completed')
  const child = await page(c, original.sessionId!)
  assert.equal(child.session.status, 'idle')
  assert.equal(child.messages.filter(message => message.role === 'user').length, 2, 'the original child transcript is retained across continuation')

  await c.prompt(sid, `resumeagent:${original.agentId}:5000`)
  const again = await task(c, sid, item => item.id === original.id)
  assert.notEqual(again.lastToolCallId, resumed.lastToolCallId)
  await c.cancel(original.sessionId!)
  await until(() => c.received.states.some(state => state.sessionId === sid && state.state.tasks?.some(item => item.id === original.id && item.lastToolCallId === again.lastToolCallId && item.status === 'stopped')), 'resumed task cancelled')
  assert.equal((await page(c, original.sessionId!)).session.status, 'interrupted')
})

test('an engine exit stops every running task and interrupts running child sessions; a running background agent counts as running for restart', { timeout: 20000 }, async (t) => {
  const h = await startRuntime(t)
  const c = h.client('one')
  await c.init()
  const sid = await c.newSession()
  await c.prompt(sid, 'bgagent:slow agent:5000')
  const running = await task(c, sid, (item) => item.type === 'agent')
  assert.equal(running.status, 'running')
  assert.equal((await page(c, running.sessionId!)).session.status, 'running')
  await assert.rejects(c.agent.request('_monkeyai/runtime/restart', {}), (error: { data?: { reason?: string } }) => error.data?.reason === 'sessions_running')
  await c.prompt(sid, 'crash').catch(() => {})
  await until(() => c.received.states.some((state) => state.sessionId === sid && state.state.tasks?.some((item) => item.id === running.id && item.status === 'stopped')), 'task stopped by the engine exit')
  await until(() => c.received.states.some((state) => state.sessionId === running.sessionId && state.state.status === 'interrupted'), 'child interrupted')
  assert.equal((await page(c, running.sessionId!)).session.status, 'interrupted')
  assert.equal((await c.agent.request<SessionTaskResponse>('_monkeyai/session/task', { sessionId: sid, taskId: running.id, action: 'get' }).catch(() => null)), null, 'agent tasks have no process output')
})

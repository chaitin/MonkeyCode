import { test } from 'node:test'
import assert from 'node:assert/strict'
import { expectGolden } from '../src/golden.ts'
import { client, newSession, prompt, scenario, transcript } from '../src/harness.ts'

// 会话的一生：新建、对话、列表、历史、大纲、改名、置顶、换模式、关闭，另一个客户端载入回放并接着对话，最后删除。
// 两个连接各自的往来都入金样：广播给其他客户端的通知也是契约。

test('a session from creation to deletion, seen from two clients', { timeout: 60_000 }, async (t) => {
  const { rt, n } = await scenario(t)
  const first = await client(rt)
  const sessionId = await newSession(first, rt)
  assert.equal((await prompt(first, sessionId, 'echo:hello world')).stopReason, 'end_turn')
  await first.call('session/list', {})
  await first.call('_monkeyai/session/messages', { sessionId, limit: 10 })
  await first.call('_monkeyai/session/outline', { sessionId })
  await first.call('_monkeyai/session/rename', { sessionId, title: '  改个名字 🎉  ' })
  await first.call('_monkeyai/session/flags', { sessionId, pinned: true })
  await first.call('session/set_mode', { sessionId, modeId: 'plan' })
  await first.call('session/close', { sessionId })
  const before = first.frames.length

  const second = await client(rt)
  const from = second.frames.length
  await second.call('session/load', { sessionId, cwd: rt.workspace, mcpServers: [] })
  assert.equal((await prompt(second, sessionId, 'echo:again')).stopReason, 'end_turn')
  await second.call('session/list', {})
  await second.call('session/delete', { sessionId })
  await second.call('session/list', {})
  await first.until(() => first.notifications('_monkeyai/session/deleted').length > 0, 'deletion broadcast')

  expectGolden('session-lifecycle', {
    first: transcript(first, n, 0, before),
    firstWhileSecondWorks: transcript(first, n, before),
    second: transcript(second, n, from),
  })
})

test('archiving stops the current session and its background work', { timeout: 60_000 }, async t => {
  const { rt } = await scenario(t)
  const wire = await client(rt)
  const sessionId = await newSession(wire, rt)
  await prompt(wire, sessionId, 'background:serve:5000')
  await prompt(wire, sessionId, 'bgagent:long job:5000')
  type Task = { id: string; type: string; status: string; sessionId?: string }
  const tasks = async () => (await wire.request<{ session: { tasks?: Task[] } }>('_monkeyai/session/messages', { sessionId, limit: 10 })).session.tasks ?? []
  assert.equal((await tasks()).filter(task => task.status === 'running').length, 2)

  const archived = await wire.request<{ archivedAt: string | null }>('_monkeyai/session/flags', { sessionId, archived: true })
  assert.ok(archived.archivedAt)
  assert.ok((await tasks()).every(task => task.status !== 'running'))
  const methods = rt.engineLog().filter(entry => entry.direction === 'in').map(entry => entry.message.method)
  assert.ok(methods.includes('task/cancel'))
  assert.ok(methods.includes('subagent/cancel'))
})

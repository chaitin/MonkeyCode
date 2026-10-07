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

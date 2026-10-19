import { test } from 'node:test'
import assert from 'node:assert/strict'
import { expectGolden } from '../src/golden.ts'
import { channels, client, newSession, prompt, scenario, transcript, turnStarted } from '../src/harness.ts'

// 一个客户端在跑的会话，另一个客户端中途载入：先收到回放，再跟上实时更新；取消后两边都看到收尾。
// 引擎重启：能力收到 reset，换凭据重新注册，恢复的会话拿到新凭据。

test('loading a running session replays what happened and then follows it live', { timeout: 60_000 }, async (t) => {
  const { rt, n } = await scenario(t)
  const first = await client(rt)
  const sessionId = await newSession(first, rt)
  await prompt(first, sessionId, 'echo:第一轮')
  const started = first.frames.length
  const hanging = prompt(first, sessionId, 'hang')
  await turnStarted(first, sessionId, started)
  const second = await client(rt)
  const from = second.frames.length
  await second.request('session/load', { sessionId, cwd: rt.workspace, mcpServers: [] })
  first.notify('session/cancel', { sessionId })
  assert.equal((await hanging).stopReason, 'cancelled')
  await second.until(() => second.notifications('_monkeyai/session/state').some((params) => (params.state as { status?: string }).status === 'interrupted'), 'interruption seen by the second client')
  // 回放与实时更新来自不同来源：只比各条流内的先后
  expectGolden('load-running', channels(second, n, from))
})

test('an engine restart resets capabilities: they re-register with new credentials and resumed sessions get them', { timeout: 60_000 }, async (t) => {
  const { rt, n } = await scenario(t)
  let bearer = 'bearer-1'
  const manifest = () => ({
    schema_version: 1, kind: 'capability', id: 'contract', version: '1.0.0', lifecycle: true,
    provides: { mcp: [{ name: 'contract-tools', url: 'http://127.0.0.1:1/mcp/tools', headers: { Authorization: `Bearer ${bearer}` }, agent: true, tools: ['echo'] }] },
    session: { auto: true, profiles: { default: { preload_tools: ['mcp__contract-tools__echo'] } } },
  })
  const capability = await client(rt, { capability: true })
  capability.handle('_monkeyai/capability/session', () => ({}))
  capability.handle('_monkeyai/capability/reset', async () => {
    bearer = 'bearer-2'
    await capability.request('_monkeyai/capabilities/register', { manifest: manifest() })
    return {}
  })
  await capability.request('_monkeyai/capabilities/register', { manifest: manifest() })
  const page = await client(rt)
  const sessionId = await newSession(page, rt)
  await prompt(page, sessionId, 'echo:重启前')
  const from = capability.frames.length
  await page.request('_monkeyai/runtime/restart', {})
  await capability.until(() => capability.requests('_monkeyai/capability/reset').length > 0, 'reset request')
  await page.request('_monkeyai/capabilities/list', {})
  await prompt(page, sessionId, 'echo:重启后')
  const created = rt.engineLog().filter((entry) => entry.direction === 'in' && entry.message.method === 'session/create').map((entry) => (entry.message.params as { resource_config: { mcp_config: { servers: { name: string; headers?: Record<string, string> }[] } } }).resource_config.mcp_config.servers.find((server) => server.name === 'contract-tools')?.headers?.Authorization ?? null)
  expectGolden('engine-restart', { capability: transcript(capability, n, from), engineBearers: created })
})

// 轮次刚开始、回复还没有任何内容时读历史：占位的回复消息 parts 必须是 []，客户端对它直接 .some/.at
test('history read at the start of a turn shows the pending reply with empty parts', { timeout: 60_000 }, async (t) => {
  const { rt } = await scenario(t)
  const wire = await client(rt)
  const sessionId = await newSession(wire, rt)
  const started = wire.frames.length
  const hanging = prompt(wire, sessionId, 'hang')
  await turnStarted(wire, sessionId, started)
  const page = await wire.request<{ messages: { id: string; role: string; at: number; startedAt?: number; parts: unknown[] }[] }>('_monkeyai/session/messages', { sessionId, limit: 50 })
  const reply = page.messages.find((message) => message.role === 'assistant')
  assert.ok(reply && Number.isInteger(reply.at), 'the reply placeholder exists as soon as the turn starts')
  assert.ok(Number.isInteger(reply.startedAt), 'the placeholder carries the start of the reply from the moment the turn begins')
  assert.deepEqual({ ...reply, at: 0, startedAt: 0 }, { id: 'a-turn-1', role: 'assistant', at: 0, startedAt: 0, parts: [] }, 'the placeholder reply is an empty array, never null')
  assert.ok((page.messages.find((message) => message.role === 'user')?.parts.length ?? 0) > 0)
  wire.notify('session/cancel', { sessionId })
  assert.equal((await hanging).stopReason, 'cancelled')
})

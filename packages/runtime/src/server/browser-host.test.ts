import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import type { BrowserHostDescriptor, BrowserHostRequest, BrowserRuntimeHost, BrowserSessionRegistration, BrowserSessionState } from '@monkeyai/protocol/browser'
import { DESIGN_CANVAS_TOOLS } from '@monkeyai/protocol'
import { MEDIA_MCP_TOOLS } from '../media/media-mcp.ts'
import { startRuntime, until } from '../test-helpers/runtime-harness.ts'

test('browser resources follow real session IDs, cancellation, mode changes, restart, restoration and deletion', { timeout: 20000 }, async t => {
  let descriptor: BrowserHostDescriptor = { revision: 1, runtimeEpoch: 'runtime', engineGeneration: 1, endpoint: 'http://127.0.0.1:12345/mcp/browser', bearer: 'first-browser-secret' }
  const requests: BrowserHostRequest[] = [], registrations = new Map<string, BrowserSessionRegistration>()
  const host: BrowserRuntimeHost = {
    descriptor: () => descriptor,
    onChanged: () => () => {},
    request: async <T>(request: BrowserHostRequest): Promise<T> => {
      requests.push(structuredClone(request))
      if (request.action === 'register') registrations.set(request.registration.sessionId, structuredClone(request.registration))
      if (request.action === 'revoke') registrations.delete(request.sessionId)
      if (request.action === 'reset') { registrations.clear(); descriptor = { ...descriptor, revision: descriptor.revision + 1, engineGeneration: descriptor.engineGeneration + 1, bearer: 'replacement-browser-secret' }; return descriptor as T }
      if (request.action === 'state') return { sessionId: request.sessionId, instance: descriptor.runtimeEpoch, stateVersion: descriptor.revision, available: registrations.has(request.sessionId), enabled: registrations.get(request.sessionId)?.enabled ?? false, tabs: [] } as T
      return {} as T
    },
  }
  const h = await startRuntime(t, { browserHost: host })
  const c = h.client('browser-client')
  await c.init()
  const sid = await c.newSession()
  const set = (enabled: boolean) => c.agent.request('_monkeyai/session/resources/set', { sessionId: sid, change: { kind: 'resource', id: 'mcp/monkeyai_browser', enabled } })
  // Connecting the extension is the authorization, so a new conversation has it.
  assert.equal(registrations.get(sid)?.enabled, true)
  const firstCreate = h.engineLog().find(entry => entry.direction === 'in' && entry.message.method === 'session/create')!
  assert.ok(JSON.stringify(firstCreate.message.params?.resource_config).includes('first-browser-secret'), 'the engine receives the ephemeral host configuration before preloading')
  assert.deepEqual(firstCreate.message.params?.preload_tools, ['mcp__monkeyai_browser__browser_tabs'])
  const view = await c.agent.request('_monkeyai/config/get', {})
  assert.ok(!JSON.stringify(view).includes('first-browser-secret'))
  assert.equal((await c.agent.request<BrowserSessionState>('_monkeyai/session/browser/state', { sessionId: sid })).enabled, true)

  const pending = c.prompt(sid, 'hang')
  await until(() => c.received.states.some(state => state.sessionId === sid && state.state.status === 'running'), 'turn running')
  await c.cancel(sid)
  await pending
  assert.equal(registrations.get(sid)?.stopped, true)
  await c.agent.request(acp.methods.agent.session.setMode, { sessionId: sid, modeId: 'bypassPermissions' })
  assert.equal(registrations.get(sid)?.stopped, true, 'changing permissions does not resume a cancelled browser task')
  await c.prompt(sid, 'continue')
  assert.equal(registrations.get(sid)?.stopped, false)
  await set(false)
  assert.equal(registrations.get(sid)?.enabled, false)
  await set(true)
  await h.runtime.restartEngine()
  await until(() => descriptor.engineGeneration === 2, 'host engine epoch reset')
  const creates = () => h.engineLog().filter(entry => entry.direction === 'in' && entry.message.method === 'session/create')
  const count = creates().length
  await c.agent.request('_monkeyai/session/browser/state', { sessionId: sid })
  await c.agent.request('_monkeyai/session/browser/operation', { sessionId: sid, toolCallId: 'historical-call' })
  assert.equal(creates().length, count, 'browser history inspection does not resume the engine or browser')
  await set(true)
  assert.ok(JSON.stringify(creates().at(-1)!.message.params?.resource_config).includes('replacement-browser-secret'), 'restoration preloads against the current host credentials')
  assert.deepEqual(creates().at(-1)!.message.params?.preload_tools, ['mcp__monkeyai_browser__browser_tabs'])
  assert.equal(registrations.get(sid)?.enabled, true)
  const history = readFileSync(join(h.root, 'runtime/sessions', sid, 'events.jsonl'), 'utf8')
  assert.ok(!history.includes('browser-secret'), 'host credentials are not conversation history')
  await c.agent.request(acp.methods.agent.session.delete, { sessionId: sid })
  assert.ok(requests.some(request => request.action === 'revoke' && request.sessionId === sid && request.remove))
  assert.equal(registrations.has(sid), false)
})

test('slide deck sessions preload hidden web research alongside canvas tools', async t => {
  const host: BrowserRuntimeHost = {
    descriptor: () => ({ revision: 1, runtimeEpoch: 'runtime', engineGeneration: 1, endpoint: 'http://127.0.0.1:12345/mcp/browser', bearer: 'slide-browser-secret' }),
    onChanged: () => () => {},
    request: async <T,>(): Promise<T> => ({} as T),
  }
  const h = await startRuntime(t, { browserHost: host })
  const c = h.client('slide-browser')
  await c.init()
  const sid = await c.newSession({ design: { designType: 'slide_deck', designTypeSource: 'user', templateRef: null, designSystemRef: null, mediaModelId: null } })
  const created = h.engineLog().find(entry => entry.direction === 'in' && entry.message.method === 'session/create' && entry.message.params?.session_id === sid)
  assert.ok(created?.message.params?.preload_tools?.includes('mcp__monkeyai_browser__browser_research'))
  assert.ok(DESIGN_CANVAS_TOOLS.every(name => created?.message.params?.preload_tools?.includes(`mcp__monkeyai-canvas__${name}`)))
  assert.ok(MEDIA_MCP_TOOLS.every(name => created?.message.params?.preload_tools?.includes(`mcp__monkeyai-media__${name}`)))
  await h.runtime.restartEngine()
  await c.prompt(sid, 'continue')
  const restored = h.engineLog().filter(entry => entry.direction === 'in' && entry.message.method === 'session/create').at(-1)
  assert.ok(restored?.message.params?.preload_tools?.includes('mcp__monkeyai_browser__browser_research'), 'restoring a slide deck still preloads web research')
})

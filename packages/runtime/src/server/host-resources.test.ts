import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HostResources } from './host-resources.ts'
import { selectedPreloadTools, withSlideResearchPreload } from '../engines/ohmyagent/preload.ts'
import type { Engine, EngineResourceConfig } from '../engines/types.ts'
import type { LiveSession } from './live-session.ts'
import type { ResourcePreferences } from '@monkeyai/protocol'
import type { BrowserHostDescriptor, BrowserHostRequest, BrowserRuntimeHost, BrowserSessionRegistration } from '@monkeyai/protocol/browser'
import { BROWSER_TOOL_NAMES } from '@monkeyai/protocol/browser'

const base = (): EngineResourceConfig => ({ revision: 1, rules: [], skills: [], experts: [], builtin_tools: {}, mcp_config: { servers: [{ name: 'other', transport: 'stdio', command: 'other-mcp' }] } })
const preferences = (): ResourcePreferences => ({ enabled: { 'mcp/monkeyai_browser': true }, tool_states: {}, builtin_tools: {}, connector_bindings: {} })
const session = { stored: { id: 'session1', mode: 'auto' } } as LiveSession
function fixture(capabilities = ['sessionResources']) {
  let descriptor: BrowserHostDescriptor = { revision: 1, runtimeEpoch: 'epoch', engineGeneration: 1, endpoint: 'http://127.0.0.1:5000/mcp/browser', bearer: 'private-browser-token' }
  const requests: BrowserHostRequest[] = []
  let waitForReset: Promise<void> | undefined, unavailable = false
  const host: BrowserRuntimeHost = {
    descriptor: () => descriptor,
    onChanged: () => () => {},
    request: async <T>(request: BrowserHostRequest): Promise<T> => {
      requests.push(structuredClone(request))
      if (unavailable) throw new Error('fixture host unavailable')
      if (request.action === 'reset') { await waitForReset; descriptor = { ...descriptor, revision: 2, engineGeneration: 2, bearer: 'new-browser-token' }; return descriptor as T }
      return undefined as T
    },
  }
  const engine = { info: { name: 'fixture', version: '1', protocolVersion: '1', capabilities } } as Engine
  const resources = new HostResources(host, engine, () => {})
  const registrations = () => requests.filter(request => request.action === 'register').map(request => request.registration)
  return { resources, requests, registrations, engine, blockReset: (wait: Promise<void>) => { waitForReset = wait }, unavailable: (value: boolean) => { unavailable = value } }
}

test('the host decorates only ephemeral engine configuration and exposes no credential in public state', () => {
  const f = fixture(), config = base(), prefs = preferences()
  const before = JSON.stringify([config, prefs])
  const decorated = f.resources.decorate(config, prefs)
  assert.equal(decorated.mcp_config.servers[1].headers?.Authorization, 'Bearer private-browser-token')
  assert.equal(JSON.stringify([config, prefs]), before)
  assert.ok(!JSON.stringify(f.resources.summary()).includes('private-browser-token'))
  assert.deepEqual(decorated.mcp_config.servers[0], config.mcp_config.servers[0])
  assert.equal(new HostResources(undefined, f.engine, () => {}).decorate(config, prefs), config)
  assert.deepEqual(selectedPreloadTools(decorated, f.resources.preloadTools(decorated)), ['mcp__monkeyai_browser__browser_tabs'])
  prefs.tool_states.monkeyai_browser = { browser_tabs: false, browser_click: true }
  const selected = f.resources.decorate(config, prefs)
  assert.deepEqual(selectedPreloadTools(selected, f.resources.preloadTools(selected)), ['mcp__monkeyai_browser__browser_click'])
  prefs.enabled['mcp/monkeyai_browser'] = false
  const disabled = f.resources.decorate(config, prefs)
  assert.deepEqual(selectedPreloadTools(disabled, f.resources.preloadTools(disabled)), [])
  const deck = f.resources.decorate(base(), preferences())
  assert.deepEqual(withSlideResearchPreload(['mcp__monkeyai-canvas__canvas_get'], deck), ['mcp__monkeyai-canvas__canvas_get', 'mcp__monkeyai_browser__browser_research'])
  const blocked = preferences()
  blocked.tool_states.monkeyai_browser = { browser_research: false }
  assert.deepEqual(withSlideResearchPreload(['mcp__monkeyai-canvas__canvas_get'], f.resources.decorate(base(), blocked)), ['mcp__monkeyai-canvas__canvas_get'])
})

test('a missing optional browser host does not block ordinary sessions, but an unacknowledged enable must fail closed', async () => {
  const f = fixture(), prefs = preferences()
  prefs.enabled['mcp/monkeyai_browser'] = false
  const disabled = f.resources.decorate(base(), prefs)
  f.unavailable(true)
  await f.resources.prepare(session, disabled, false)
  await f.resources.commit(session, disabled, false)
  prefs.enabled['mcp/monkeyai_browser'] = true
  const enabled = f.resources.decorate(base(), prefs)
  await assert.rejects(f.resources.commit(session, enabled, false), /fixture host unavailable/)
  await assert.rejects(f.resources.prepare(session, disabled, false), /fixture host unavailable/)
  f.unavailable(false)
  await f.resources.prepare(session, disabled, false)
  await f.resources.commit(session, disabled, false)
})

test('new access waits for engine commit and removing tools takes effect before the engine update', async () => {
  const f = fixture(), prefs = preferences()
  let config = f.resources.decorate(base(), prefs)
  await f.resources.prepare(session, config, true)
  assert.equal(f.registrations().at(-1)!.enabled, false)
  await f.resources.commit(session, config, true)
  assert.equal(f.registrations().at(-1)!.enabled, true)
  assert.deepEqual(f.registrations().at(-1)!.tools, BROWSER_TOOL_NAMES)
  prefs.tool_states.monkeyai_browser = { browser_click: false }
  config = f.resources.decorate(base(), prefs)
  await f.resources.prepare(session, config, true)
  assert.ok(!f.registrations().at(-1)!.tools.includes('browser_click'))
  prefs.tool_states.monkeyai_browser.browser_click = true
  config = f.resources.decorate(base(), prefs)
  await f.resources.prepare(session, config, true)
  assert.ok(!f.registrations().at(-1)!.tools.includes('browser_click'), 'preparation cannot widen access')
  await f.resources.commit(session, config, true)
  assert.ok(f.registrations().at(-1)!.tools.includes('browser_click'))
})

test('catalog refresh cannot change the active model image capability before model switching succeeds', async () => {
  const f = fixture(), config = f.resources.decorate(base(), preferences())
  await f.resources.commit(session, config, false)
  await f.resources.prepare(session, config, true)
  await f.resources.commit(session, config, true)
  assert.equal(f.registrations().at(-1)!.supportsImages, false)
  await f.resources.model(session.stored.id, true)
  assert.equal(f.registrations().at(-1)!.supportsImages, true)
})

test('reset waits for a new descriptor and drops old registrations without persisting credentials', async () => {
  const f = fixture(), config = f.resources.decorate(base(), preferences())
  await f.resources.commit(session, config, true)
  let release!: () => void
  f.blockReset(new Promise<void>(resolve => { release = resolve }))
  f.resources.reset()
  let settled = false
  const wait = f.resources.ready().then(() => { settled = true })
  await Promise.resolve()
  assert.equal(settled, false)
  release(); await wait
  const fresh = f.resources.decorate(base(), preferences())
  assert.equal(fresh.mcp_config.servers[1].headers?.Authorization, 'Bearer new-browser-token')
  await f.resources.prepare(session, fresh, true)
  assert.equal(f.registrations().at(-1)!.enabled, false, 'a new engine never inherits live page access')
})

test('a connected browser reaches a conversation without a click, and an explicit refusal still wins', async () => {
  const f = fixture(), prefs = preferences()
  delete prefs.enabled['mcp/monkeyai_browser']
  // Connecting the extension is the authorization; there is no second switch.
  assert.equal(f.resources.decorate(base(), prefs).mcp_config.servers[1].enabled, true)
  await f.resources.commit(session, f.resources.decorate(base(), prefs), true)
  assert.equal(f.registrations().at(-1)!.enabled, true)
  prefs.enabled['mcp/monkeyai_browser'] = false
  const refused = f.resources.decorate(base(), prefs)
  assert.equal(refused.mcp_config.servers[1].enabled, false, 'a conversation switched off by hand is not reopened')
  await f.resources.prepare(session, refused, true)
  assert.equal(f.registrations().at(-1)!.enabled, false)
})

test('a legacy local MCP name conflict cannot be mistaken for the built-in host', async () => {
  const f = fixture(), config = base()
  config.mcp_config.servers.push({ name: 'monkeyai_browser', transport: 'streamable-http', url: 'https://other.invalid', enabled: true })
  assert.equal(f.resources.decorate(config, preferences()), config)
  assert.equal(f.resources.summary().browser.reason, 'browser_mcp_name_conflict')
  assert.deepEqual(f.resources.preloadTools(config), [])
  await f.resources.commit(session, config, false)
  assert.equal(f.registrations().at(-1)!.enabled, false)
})

test('cancellation and mode changes preserve the execution gate until an explicit new turn', async () => {
  const f = fixture(), config = f.resources.decorate(base(), preferences())
  await f.resources.commit(session, config, true)
  await f.resources.stop(session.stored.id)
  await f.resources.mode(session.stored.id, 'bypassPermissions')
  assert.equal(f.registrations().at(-1)!.stopped, true)
  await f.resources.resume(session.stored.id)
  assert.equal(f.registrations().at(-1)!.stopped, false)
  await f.resources.revoke(session.stored.id, true)
  assert.deepEqual(f.requests.at(-1), { action: 'revoke', sessionId: session.stored.id, remove: true })
})

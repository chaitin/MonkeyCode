import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentContext } from '@agentclientprotocol/sdk'
import { CAPABILITY_SESSION_HEADER, parseCapabilityManifest, type CapabilityManifest, type CapabilitySessionRequest, type ResourcePreferences } from '@monkeyai/protocol'
import { BROWSER_TOOL_NAMES } from '@monkeyai/protocol/browser'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { selectedPreloadTools } from '../engines/ohmyagent/preload.ts'
import type { Engine, EngineResourceConfig } from '../engines/types.ts'
import type { LiveSession } from '../server/live-session.ts'
import { ClientRegistry } from '../server/client-registry.ts'
import { CapabilityConflictError, CapabilityRegistry } from './registry.ts'
import { CapabilitySessions } from './sessions.ts'

const base = (): EngineResourceConfig => ({ revision: 1, rules: [], skills: [], experts: [], builtin_tools: {}, mcp_config: { servers: [{ name: 'other', transport: 'stdio', command: 'other-mcp' }] } })
const preferences = (): ResourcePreferences => ({ enabled: { 'mcp/monkeyai_browser': true }, tool_states: {}, builtin_tools: {}, connector_bindings: {} })
const session = { stored: { id: 'session1', mode: 'auto', cwd: '/work' } } as LiveSession
const scope = { id: 'session1', cwd: '/work' }
const browser = (bearer = 'private-browser-token'): CapabilityManifest => parseCapabilityManifest({
  schema_version: 1, kind: 'capability', id: 'browser', version: '1',
  provides: { mcp: [{ name: 'monkeyai_browser', url: 'http://127.0.0.1:5000/mcp/browser', headers: { Authorization: 'Bearer ' + bearer }, agent: true, tools: BROWSER_TOOL_NAMES }] },
  lifecycle: true,
  session: { auto: true, profiles: { default: { preload_tools: ['mcp__monkeyai_browser__browser_tabs'] } } },
})

function fixture(options: { started?: boolean } = {}) {
  const registry = new CapabilityRegistry()
  const requests: { method: string; params: CapabilitySessionRequest }[] = []
  let unavailable = false, alive = true, waitForReset: Promise<void> | undefined
  const owner = {
    request: async (method: string, params: CapabilitySessionRequest) => {
      requests.push({ method, params: structuredClone(params) })
      if (unavailable) throw new Error('fixture capability unavailable')
      if (method === M.capabilityReset.name) { await waitForReset; registry.register(browser('new-browser-token'), owner, 'owner') }
      return {}
    },
  } as unknown as AgentContext
  registry.register(browser(), owner, 'owner')
  const engine = { info: options.started === false ? null : { name: 'fixture', version: '1', protocolVersion: '1', capabilities: [] } } as unknown as Engine
  const sessions = new CapabilitySessions({ registry, engine, alive: () => alive, log: () => {} })
  const registrations = () => requests.filter(request => request.method === M.capabilitySession.name).map(request => request.params)
  return { registry, sessions, requests, registrations, owner, unavailable: (value: boolean) => { unavailable = value }, gone: () => { alive = false }, blockReset: (wait: Promise<void>) => { waitForReset = wait } }
}

test('manifests are validated and normalized before the runtime trusts them', () => {
  const valid = browser()
  assert.equal(valid.provides.mcp![0].agent, true)
  const bad = (patch: Record<string, unknown>) => assert.throws(() => parseCapabilityManifest({ ...structuredClone(valid), ...patch }), /invalid_capability/)
  bad({ id: '../escape' })
  bad({ provides: { mcp: [{ ...valid.provides.mcp![0], url: 'https://remote.example/mcp' }] } })
  bad({ provides: { mcp: [{ ...valid.provides.mcp![0], headers: { 'X-Bad': 'a\r\nb' } }] } })
  bad({ session: { profiles: { default: { mcp: { not_provided: {} } } } } })
  bad({ session: { profiles: { default: { mcp: { monkeyai_browser: { whitelist: ['not_a_tool_of_it'] } } } } } })
})

test('server names are unique across capabilities and an owner disconnect unregisters its capabilities', () => {
  const f = fixture()
  const other = { ...browser(), id: 'other' }
  assert.throws(() => f.registry.register(other, f.owner, 'someone-else'), CapabilityConflictError)
  const revision = f.registry.revision
  f.registry.register(browser(), f.owner, 'owner')
  assert.equal(f.registry.revision, revision, 'registering the same manifest again is not a change')
  assert.equal(f.registry.unregister('browser', 'someone-else'), false, 'only the owner may unregister')
  f.registry.dropOwner('owner')
  assert.equal(f.registry.get('browser'), undefined)
  assert.equal(f.registry.revision, revision + 1)
})

test('capabilities decorate only ephemeral engine configuration and expose no credential in public state', () => {
  const f = fixture(), config = base(), prefs = preferences()
  const before = JSON.stringify([config, prefs])
  const decorated = f.sessions.decorate(config, prefs, scope)
  assert.equal(decorated.mcp_config.servers[1].headers?.Authorization, 'Bearer private-browser-token')
  assert.equal(decorated.mcp_config.servers[1].headers?.[CAPABILITY_SESSION_HEADER], undefined, 'auto capabilities are not told the session through a header')
  assert.equal(JSON.stringify([config, prefs]), before)
  assert.ok(!JSON.stringify(f.sessions.summary()).includes('private-browser-token'))
  assert.deepEqual(decorated.mcp_config.servers[0], config.mcp_config.servers[0])
  assert.deepEqual(selectedPreloadTools(decorated, f.sessions.preloadTools(decorated, scope)), ['mcp__monkeyai_browser__browser_tabs'])
  prefs.tool_states.monkeyai_browser = { browser_tabs: false, browser_click: true }
  const selected = f.sessions.decorate(config, prefs, scope)
  assert.deepEqual(selectedPreloadTools(selected, f.sessions.preloadTools(selected, scope)), ['mcp__monkeyai_browser__browser_click'])
  prefs.enabled['mcp/monkeyai_browser'] = false
  const disabled = f.sessions.decorate(config, prefs, scope)
  assert.deepEqual(selectedPreloadTools(disabled, f.sessions.preloadTools(disabled, scope)), [])
  f.gone()
  assert.equal(f.sessions.decorate(base(), preferences(), scope).mcp_config.servers.length, 1, 'a capability whose process left is not installed')
  assert.deepEqual(f.sessions.summary().browser, { available: false, reason: 'capability_unavailable', servers: ['monkeyai_browser'], auto: true })
  assert.equal(fixture({ started: false }).sessions.decorate(base(), preferences(), scope).mcp_config.servers.length, 1, 'nothing is installed before the engine runs')
})

test('named capabilities get the session header, profile rules, tool whitelists and variant preloads', () => {
  const registry = new CapabilityRegistry()
  const owner = { request: async () => ({}) } as unknown as AgentContext
  registry.register(parseCapabilityManifest({
    schema_version: 1, kind: 'capability', id: 'design', version: '1',
    provides: { mcp: [{ name: 'monkeyai-canvas', url: 'http://127.0.0.1:6000/mcp', agent: true, tools: ['canvas_get', 'canvas_apply'] }, { name: 'monkeyai-canvas-ui', url: 'http://127.0.0.1:6000/ui', tools: ['canvas_get'] }] },
    session: { profiles: { default: { rules: [{ id: 'task', path: '${cwd}/.design/${capability.canvasId}/TASK.md' }], mcp: { 'monkeyai-canvas': { whitelist: ['canvas_get'] } }, builtin_tools: { whitelist: ['Read', 'Write'] }, preload_tools: ['mcp__monkeyai-canvas__canvas_get'], variants: [{ when: { designType: 'deck' }, preload_tools: ['mcp__monkeyai-canvas__canvas_apply'] }] } } },
  }), owner, 'owner')
  const engine = { info: { name: 'fixture' } } as unknown as Engine
  const sessions = new CapabilitySessions({ registry, engine, alive: () => true, log: () => {} })
  assert.equal(sessions.decorate(base(), preferences(), scope).mcp_config.servers.length, 1, 'a capability without auto only joins sessions that name it')
  const named = { ...scope, capabilities: { design: { canvasId: 'c1', designType: 'deck' } } }
  const config = { ...base(), builtin_tools: { whitelist: ['Read', 'Bash'] } }
  const decorated = sessions.decorate(config, preferences(), named)
  const canvas = decorated.mcp_config.servers.find(server => server.name === 'monkeyai-canvas')!
  assert.equal(canvas.headers?.[CAPABILITY_SESSION_HEADER], 'session1')
  assert.deepEqual(canvas.tool_filter?.whitelist, ['canvas_get'])
  assert.ok(!decorated.mcp_config.servers.some(server => server.name === 'monkeyai-canvas-ui'), 'interface-only servers stay out of the engine')
  assert.deepEqual(decorated.rules, [{ id: 'capability/design/task', path: '/work/.design/c1/TASK.md', version: 'missing', enabled: true }], 'a rule file that does not exist yet gets a fixed version; the engine reports it unavailable')
  // 规则文件的版本跟着内容走：引擎按 path+version 记规则，版本不变内容变了会被它丢掉
  const dir = mkdtempSync(join(tmpdir(), 'monkeyai-capability-rule-'))
  try {
    mkdirSync(join(dir, '.design', 'c1'), { recursive: true })
    const versioned = (text: string) => { writeFileSync(join(dir, '.design', 'c1', 'TASK.md'), text); return sessions.decorate(base(), preferences(), { ...scope, cwd: dir, capabilities: { design: { canvasId: 'c1' } } }).rules[0]!.version }
    const first = versioned('first')
    assert.equal(first, createHash('sha256').update('first').digest('hex'))
    assert.notEqual(versioned('second'), first)
  } finally { rmSync(dir, { recursive: true, force: true }) }
  assert.deepEqual(decorated.builtin_tools.whitelist, ['Read'])
  // 变体要预加载的 canvas_apply 不在这份配置的白名单里，引擎用不了，不预加载
  assert.deepEqual(sessions.preloadTools(decorated, named), ['mcp__monkeyai-canvas__canvas_get'])
  const wider = sessions.decorate(config, preferences(), named)
  wider.mcp_config.servers.find(server => server.name === 'monkeyai-canvas')!.tool_filter = { whitelist: ['canvas_get', 'canvas_apply'] }
  assert.deepEqual(sessions.preloadTools(wider, named), ['mcp__monkeyai-canvas__canvas_get', 'mcp__monkeyai-canvas__canvas_apply'], 'variants add preloads by payload field')
  assert.deepEqual(sessions.decorate(base(), preferences(), { ...scope, capabilities: { design: {} } }).rules, [], 'a rule whose path needs a missing value is skipped')
})

test('naming a profile the manifest lacks installs nothing instead of everything', () => {
  const registry = new CapabilityRegistry()
  const logs: string[] = []
  registry.register(parseCapabilityManifest({
    schema_version: 1, kind: 'capability', id: 'design', version: '1',
    provides: { mcp: [{ name: 'monkeyai-canvas', url: 'http://127.0.0.1:6000/mcp', agent: true, tools: ['canvas_get'] }] },
    session: { profiles: { default: { rules: [{ id: 'task', path: '${cwd}/TASK.md' }] }, 'layer-agent': { mcp: { 'monkeyai-canvas': { whitelist: ['canvas_get'] } } } } },
  }), { request: async () => ({}) } as unknown as AgentContext, 'owner')
  const sessions = new CapabilitySessions({ registry, engine: { info: { name: 'fixture' } } as unknown as Engine, alive: () => true, log: line => logs.push(line) })
  const typo = { ...scope, capabilities: { design: { profile: 'layer_agent' } } }
  assert.deepEqual(sessions.unknownProfile(typo), { capability: 'design', profile: 'layer_agent' })
  assert.equal(sessions.unknownProfile({ ...scope, capabilities: { design: { profile: 'layer-agent' } } }), undefined)
  assert.equal(sessions.unknownProfile({ ...scope, capabilities: { design: {} } }), undefined)
  const decorated = sessions.decorate(base(), preferences(), typo)
  assert.equal(decorated.mcp_config.servers.length, 1)
  assert.deepEqual(decorated.rules, [])
  assert.deepEqual(sessions.preloadTools(decorated, typo), [])
  sessions.decorate(base(), preferences(), typo)
  assert.equal(logs.filter(line => line.includes('layer_agent')).length, 1, 'logged once')
})

test('a capability that comes back in a new process is told about active sessions again', async () => {
  const f = fixture()
  const config = f.sessions.decorate(base(), preferences(), scope)
  await f.sessions.commit(session, config, true)
  assert.equal(f.registrations().length, 1)
  await f.sessions.commit(session, config, true)
  assert.equal(f.registrations().length, 1, 'an unchanged registration is not resent to the same process')
  f.registry.dropOwner('owner')
  f.registry.register(browser('restarted-token'), f.owner, 'restarted-owner')
  await f.sessions.commit(session, f.sessions.decorate(base(), preferences(), scope), true)
  assert.equal(f.registrations().length, 2)
  assert.equal(f.registrations()[1].phase, 'active')
})

test('a named capability can narrow other servers it recognizes, but never its own', () => {
  const registry = new CapabilityRegistry()
  const owner = { request: async () => ({}) } as unknown as AgentContext
  registry.register(parseCapabilityManifest({
    schema_version: 1, kind: 'capability', id: 'design', version: '1',
    provides: { mcp: [{ name: 'monkeyai-canvas', url: 'http://127.0.0.1:6000/mcp', agent: true, tools: ['get_design_brief_schema', 'create_design_session', 'canvas_get'] }] },
    session: { profiles: { default: { restrict_servers: [{ match: ['get_design_brief_schema', 'create_design_session'], whitelist: ['get_design_brief_schema'] }] } } },
  }), owner, 'owner')
  const engine = { info: { name: 'fixture' } } as unknown as Engine
  const sessions = new CapabilitySessions({ registry, engine, alive: () => true, log: () => {} })
  const config = { ...base(), mcp_config: { servers: [
    { name: 'ohmydesign', transport: 'streamable-http' as const, url: 'https://design.example/mcp', tool_filter: { whitelist: ['get_design_brief_schema', 'create_design_session', 'list'] } },
    { name: 'unrelated', transport: 'streamable-http' as const, url: 'https://other.example/mcp', tool_filter: { whitelist: ['get_design_brief_schema'] } },
  ] } }
  const decorated = sessions.decorate(config, preferences(), { ...scope, capabilities: { design: {} } })
  assert.deepEqual(decorated.mcp_config.servers.find(server => server.name === 'ohmydesign')?.tool_filter?.whitelist, ['get_design_brief_schema'])
  assert.deepEqual(decorated.mcp_config.servers.find(server => server.name === 'unrelated')?.tool_filter?.whitelist, ['get_design_brief_schema'])
  assert.deepEqual(decorated.mcp_config.servers.find(server => server.name === 'monkeyai-canvas')?.tool_filter?.whitelist, ['get_design_brief_schema', 'create_design_session', 'canvas_get'], 'its own server keeps its tools')
  assert.deepEqual(sessions.decorate(config, preferences(), scope).mcp_config.servers.find(server => server.name === 'ohmydesign')?.tool_filter?.whitelist, ['get_design_brief_schema', 'create_design_session', 'list'], 'sessions that do not name it are untouched')
})

test('a missing optional capability does not block ordinary sessions, but an unacknowledged enable must fail closed', async () => {
  const f = fixture(), prefs = preferences()
  prefs.enabled['mcp/monkeyai_browser'] = false
  const disabled = f.sessions.decorate(base(), prefs, scope)
  f.unavailable(true)
  await f.sessions.prepare(session, disabled, false)
  await f.sessions.commit(session, disabled, false)
  prefs.enabled['mcp/monkeyai_browser'] = true
  const enabled = f.sessions.decorate(base(), prefs, scope)
  await assert.rejects(f.sessions.commit(session, enabled, false), /fixture capability unavailable/)
  await assert.rejects(f.sessions.prepare(session, disabled, false), /fixture capability unavailable/)
  f.unavailable(false)
  await f.sessions.prepare(session, disabled, false)
  await f.sessions.commit(session, disabled, false)
})

test('new access waits for engine commit and removing tools takes effect before the engine update', async () => {
  const f = fixture(), prefs = preferences()
  const access = () => f.registrations().at(-1)!.servers.monkeyai_browser
  let config = f.sessions.decorate(base(), prefs, scope)
  await f.sessions.prepare(session, config, true)
  assert.equal(access().enabled, false)
  assert.equal(f.registrations().at(-1)!.phase, 'preparing')
  await f.sessions.commit(session, config, true)
  assert.equal(access().enabled, true)
  assert.deepEqual(access().tools, BROWSER_TOOL_NAMES)
  prefs.tool_states.monkeyai_browser = { browser_click: false }
  config = f.sessions.decorate(base(), prefs, scope)
  await f.sessions.prepare(session, config, true)
  assert.ok(!access().tools.includes('browser_click'))
  prefs.tool_states.monkeyai_browser.browser_click = true
  config = f.sessions.decorate(base(), prefs, scope)
  await f.sessions.prepare(session, config, true)
  assert.ok(!access().tools.includes('browser_click'), 'preparation cannot widen access')
  await f.sessions.commit(session, config, true)
  assert.ok(access().tools.includes('browser_click'))
})

test('catalog refresh cannot change the active model image capability before model switching succeeds', async () => {
  const f = fixture(), config = f.sessions.decorate(base(), preferences(), scope)
  await f.sessions.commit(session, config, false)
  await f.sessions.prepare(session, config, true)
  await f.sessions.commit(session, config, true)
  assert.equal(f.registrations().at(-1)!.model.supportsImages, false)
  await f.sessions.model(session.stored.id, true)
  assert.equal(f.registrations().at(-1)!.model.supportsImages, true)
})

test('reset waits for the capability to re-register and drops old access without persisting credentials', async () => {
  const f = fixture(), config = f.sessions.decorate(base(), preferences(), scope)
  await f.sessions.commit(session, config, true)
  let release!: () => void
  f.blockReset(new Promise<void>(resolve => { release = resolve }))
  f.sessions.reset()
  let settled = false
  const wait = f.sessions.ready().then(() => { settled = true })
  await Promise.resolve()
  assert.equal(settled, false)
  release(); await wait
  const fresh = f.sessions.decorate(base(), preferences(), scope)
  assert.equal(fresh.mcp_config.servers[1].headers?.Authorization, 'Bearer new-browser-token')
  await f.sessions.prepare(session, fresh, true)
  assert.equal(f.registrations().at(-1)!.servers.monkeyai_browser.enabled, false, 'a new engine never inherits live access')
})

test('a capability that fails to reset is reported unresponsive until it registers again', async () => {
  const f = fixture()
  f.unavailable(true)
  f.sessions.reset()
  await f.sessions.ready()
  assert.deepEqual(f.sessions.summary().browser.reason, 'capability_unresponsive')
  assert.equal(f.sessions.decorate(base(), preferences(), scope).mcp_config.servers.length, 1)
  f.unavailable(false)
  f.registry.register(browser('after-failure'), f.owner, 'owner')
  f.sessions.registered('browser')
  assert.equal(f.sessions.summary().browser.available, true)
})

test('a local MCP name conflict cannot be mistaken for the capability', async () => {
  const f = fixture(), config = base()
  config.mcp_config.servers.push({ name: 'monkeyai_browser', transport: 'streamable-http', url: 'https://other.invalid', enabled: true })
  assert.deepEqual(f.sessions.decorate(config, preferences(), scope), { ...config, rules: [], builtin_tools: {}, mcp_config: { servers: config.mcp_config.servers } })
  assert.equal(f.sessions.summary().browser.reason, 'mcp_name_conflict')
  assert.deepEqual(f.sessions.preloadTools(config, scope), [])
  await f.sessions.commit(session, config, false)
  assert.equal(f.registrations().at(-1)!.servers.monkeyai_browser.enabled, false)
})

test('cancellation and mode changes preserve the execution gate until an explicit new turn; deletion releases access', async () => {
  const f = fixture(), config = f.sessions.decorate(base(), preferences(), scope)
  await f.sessions.commit(session, config, true)
  await f.sessions.stop(session.stored.id)
  await f.sessions.mode(session.stored.id, 'bypassPermissions')
  assert.equal(f.registrations().at(-1)!.stopped, true)
  assert.equal(f.registrations().at(-1)!.phase, 'stopped')
  await f.sessions.resume(session.stored.id)
  assert.equal(f.registrations().at(-1)!.stopped, false)
  await f.sessions.revoke(session.stored.id, true, scope)
  assert.deepEqual([f.registrations().at(-1)!.phase, f.registrations().at(-1)!.servers], ['released', {}])
  assert.equal(f.sessions.stopped(session.stored.id), false)
})

test('the client registry never treats a capability process as the latest interface', () => {
  const registry = new ClientRegistry()
  const ui = { connectionContext: 'ui', notify: async () => {} } as unknown as AgentContext
  const capability = { connectionContext: 'capability', notify: async () => {} } as unknown as AgentContext
  registry.add(ui, new Promise(() => {}))
  registry.add(capability, new Promise(() => {}))
  registry.setCapabilityClient(capability, true)
  assert.equal(registry.latest(), ui)
  assert.equal(registry.pick('unknown-session'), ui)
})

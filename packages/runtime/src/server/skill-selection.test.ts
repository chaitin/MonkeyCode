import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import type { LocalExpertDefinition, SessionQueueResponse, SessionQueueSnapshot, SessionResourceState, SessionStateNotification } from '@monkeyai/protocol'
import type { Engine, EngineCreateSessionParams, EngineResourceConfig } from '../engines/types.ts'
import { Runtime } from '../runtime.ts'
import { LocalConfig } from '../store/local-config.ts'
import { SessionStore } from '../store/sessions.ts'
import { setExperts } from '../engines/ohmyagent/config.ts'
import { createSkillPackage } from '../store/skill-package.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { ResourceSync } from '../sync/resources.ts'
import { AgentApi } from './api.ts'
import { resourceReads } from '../test-helpers/resource-reads.ts'

function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r }); return { promise, resolve } }
// Poll real I/O even when a test advances the preparation deadlines with mock timers.
const poll = setTimeout
async function until(check: () => boolean) {
  for (let i = 0; i < 300; i++) { if (check()) return; await new Promise(r => poll(r, 10)) }
  assert.fail('Expected skill preparation to complete')
}

async function fixture(t: TestContext, legacyEnabled?: Record<string, boolean>, options: { expert?: LocalExpertDefinition } = {}) {
  const profileDir = mkdtempSync(join(tmpdir(), 'monkeyai-skill-selection-'))
  const data = Array.from({ length: 201 }, (_, i) => {
    const id = 'skill' + i, body = createSkillPackage({ name: id, description: 'Selected skill', content: 'Instructions for ' + id })
    return { body, row: { id, name: id, description: 'Selected skill', ownership_type: 'system', package_sha256: createHash('sha256').update(body).digest('hex'), download_path: '/packages/' + id } }
  })
  const downloads: string[] = [], failed = new Set<string>(), failOnce = new Set<string>(), removed = new Set<string>(), stale = new Set<string>()
  const catalogs: string[] = [], logs: string[] = [], sent: string[] = []
  const gates = new Map<string, ReturnType<typeof deferred>>()
  const sends = new Map<string, ReturnType<typeof deferred>>()
  const streams = new Map<string, ReadableStream<Uint8Array>>()
  const network = { offline: false }
  t.mock.method(globalThis, 'fetch', async (value: string) => {
    const url = new URL(value), path = url.pathname
    if (network.offline) throw new TypeError('fetch failed')
    if (path.startsWith('/packages/')) {
      const id = path.slice('/packages/'.length)
      downloads.push(id)
      await gates.get(id)?.promise
      if (failOnce.delete(id)) throw new TypeError('fetch failed')
      if (stale.has(id) && !url.searchParams.has('version')) return new Response(null, { status: 404 })
      if (streams.has(id)) return new Response(streams.get(id))
      return failed.has(id) ? new Response(null, { status: 503 }) : new Response(new Uint8Array(data.find(entry => entry.row.id === id)!.body))
    }
    const kind = path.split('/').at(-1)!
    catalogs.push(kind)
    const page = Number(url.searchParams.get('page')), size = Number(url.searchParams.get('page_size'))
    assert.equal(size, 100)
    const model = { id: 'model', model: 'model', display_name: 'Model', protocol: 'openai_responses', ownership_type: 'system', user: { id: 'owner', name: 'Owner' }, context_window_tokens: 32000, max_output_tokens: 2000, supports_vision: false, credit_multiplier: 1 }
    const rows = kind === 'skills' ? data.map(entry => entry.row).filter(row => !removed.has(row.id)) : kind === 'models' ? [model] : []
    return Response.json({ version: kind + page, [kind]: rows.slice((page - 1) * size, page * size), total_count: rows.length, page, page_size: size,
      ...(kind === 'models' ? { model_gateway: { base_url: 'https://gateway.invalid', authentication: 'api_key' } } : {}) })
  })
  const api = new AgentApi('https://server.invalid', async () => 'token')
  const resources = new ResourceSync({ profileDir, userId: 'owner', api })
  const config = new ConfigSync({ api, userId: 'owner', deviceName: 'fixture', resources, keys: {
    get: () => ({ id: 'key', api_key: 'fixture', key_prefix: 'key', scopes: [], expires_at: null }), set: async () => {},
  } })
  await config.refresh()
  const local = new LocalConfig(profileDir, Buffer.alloc(32)), configured = new Map<string, EngineResourceConfig>()
  if (options.expert) setExperts(profileDir, [options.expert])
  if (legacyEnabled) new SessionStore(profileDir).create({ id: 'legacy-session', cwd: profileDir, model: 'model', ...(options.expert ? { expertId: options.expert.id } : {}), mode: 'auto', status: 'idle', createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z', resourcePreferences: { enabled: legacyEnabled, tool_states: {}, builtin_tools: {}, connector_bindings: {} } })
  let stateVersion = 0
  const snapshot = (id: string) => ({ revision: configured.get(id)!.revision, state_version: ++stateVersion, items: configured.get(id)!.skills.map(skill => ({ id: skill.id, kind: 'skill' as const, name: skill.id, version: skill.version, enabled: skill.enabled, available: true, status: 'ready' })) })
  const info = { name: 'fixture', version: 'latest', protocolVersion: '1', capabilities: ['sessionResources'] }
  const events = new EventEmitter()
  const engine = Object.assign(events, {
    info, start: async () => info, stop: async () => {}, destroySession: async () => {},
    createSession: async (params: EngineCreateSessionParams) => {
      const id = params.resume ?? randomUUID()
      configured.set(id, params.resourceConfig)
      return { sessionId: id, model: params.model, resources: snapshot(id) }
    },
    updateResources: async (id: string, value: EngineResourceConfig) => { configured.set(id, value) },
    listResources: async (id: string) => snapshot(id),
    sendMessage: async (sessionId: string) => { sent.push(sessionId); await sends.get(sessionId)?.promise; queueMicrotask(() => events.emit('turnStopped', { sessionId, stopReason: 'complete' })) },
  }) as unknown as Engine
  const runtime = new Runtime({ profileDir, local, resourceSync: resources, configSync: config, engine, log: line => logs.push(line) })
  const states: SessionResourceState[] = []
  const queues: SessionQueueSnapshot[] = []
  const connection = acp.client({ name: 'skill-selection' })
    .onNotification('_monkeyai/session/resources/changed', p => p as SessionResourceState, ({ params }) => { states.push(params) })
    .onNotification('_monkeyai/session/state', p => p as SessionStateNotification, ({ params }) => { if (params.queue) queues.push(params.queue) })
    .connect(runtime.app)
  t.after(async () => { for (const gate of [...gates.values(), ...sends.values()]) gate.resolve(); connection.close(); await runtime.shutdown(); rmSync(profileDir, { recursive: true, force: true }) })
  const create = (id?: string) => connection.agent.request(acp.methods.agent.session.new, { cwd: profileDir, mcpServers: [], _meta: { model: 'model', ...(id ? { resourceChanges: [{ kind: 'resource', id: 'skill/server/' + id, enabled: true }] } : {}) } })
  const choose = (sessionId: string, id: string, enabled = true) => connection.agent.request<SessionResourceState>('_monkeyai/session/resources/set', { sessionId, change: { kind: 'resource', id: 'skill/server/' + id, enabled } })
  const prompt = (sessionId: string) => connection.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'Continue' }] })
  return { network, runtime, connection, create, choose, prompt, local, profileDir, configured, downloads, gates, sends, streams, states, queues, failed, failOnce, removed, stale, data, catalogs, logs, sent, resources }
}

test('later messages reuse ready skills even when unrelated downloads occupy every worker', { timeout: 10000 }, async t => {
  const f = await fixture(t, { 'skill/server/skill200': true })
  await f.prompt('legacy-session')
  // Finish the first download's deferred index write before measuring the next message.
  await until(() => existsSync(join(f.profileDir, 'runtime', 'ohmyagent', 'skills', '.packages.json')))
  const state = f.resources.skillStates(['skill/server/skill200'])[0]
  const prepare = t.mock.method(f.resources.packages, 'ensure')
  const blocked = Array.from({ length: 4 }, (_, i) => {
    f.gates.set('skill' + i, deferred())
    return f.resources.ensureSkill('skill' + i)
  })
  const settled = Promise.allSettled(blocked)
  await until(() => f.downloads.length === 5)
  const reads = resourceReads(t, [join(f.profileDir, 'runtime', 'ohmyagent', 'skills'), join(f.profileDir, 'runtime', 'ohmyagent', 'experts')])
  const prompt = f.prompt('legacy-session')
  void prompt.catch(() => {})
  await until(() => f.sent.length === 2)
  await prompt
  assert.equal(prepare.mock.callCount(), 4, 'continuing a ready session does not enter the package queue')
  assert.deepEqual(reads, [], 'continuing a ready session does not inspect package files')
  assert.deepEqual(f.resources.skillStates(['skill/server/skill200'])[0], state)
  for (const gate of f.gates.values()) gate.resolve()
  await settled
})

test('changed versions and explicit cache retries prepare only the selected skill', { timeout: 10000 }, async t => {
  const f = await fixture(t, { 'skill/server/skill200': true })
  await f.prompt('legacy-session')
  f.data[200].body = createSkillPackage({ name: 'skill200', description: 'Updated', content: 'New instructions' })
  f.data[200].row.package_sha256 = createHash('sha256').update(f.data[200].body).digest('hex')
  await f.resources.refresh(['skills'])
  await f.prompt('legacy-session')
  const skill = f.configured.get('legacy-session')!.skills[0]
  assert.equal(skill.version, f.data[200].row.package_sha256)
  assert.equal(f.downloads.length, 2)
  rmSync(skill.path, { recursive: true, force: true })
  await f.resources.retrySkill('skill200')
  await f.prompt('legacy-session')
  assert.ok(existsSync(join(skill.path, 'SKILL.md')))
  assert.equal(f.downloads.length, 3)
  f.removed.add('skill200')
  await f.resources.refresh(['skills'])
  await f.prompt('legacy-session')
  assert.equal(f.sent.length, 4, 'a confirmed removal is cleared instead of blocking the conversation')
  assert.deepEqual(f.configured.get('legacy-session')!.skills, [], 'a cached package cannot bypass removal from the directory')
})

test('the queue distinguishes restoring a conversation from sending its next message', { timeout: 10000 }, async t => {
  const f = await fixture(t, { 'skill/server/skill200': true }), download = deferred(), send = deferred()
  f.gates.set('skill200', download)
  const read = async () => (await f.connection.agent.request<SessionQueueResponse>('_monkeyai/session/queue', { sessionId: 'legacy-session', action: 'get' })).queue
  await f.connection.agent.request('_monkeyai/session/queue', { sessionId: 'legacy-session', action: 'add', id: 'first', text: 'First', sendIfIdle: true })
  await until(() => f.downloads.length === 1)
  assert.equal((await read()).preparing, true)
  download.resolve()
  await until(() => f.sent.length === 1)
  assert.equal((await read()).submittingId, undefined)
  f.sends.set('legacy-session', send)
  const before = f.queues.length
  await f.connection.agent.request('_monkeyai/session/queue', { sessionId: 'legacy-session', action: 'add', id: 'next', text: 'Next', sendIfIdle: true })
  await until(() => f.sent.length === 2)
  const sending = await read()
  assert.equal(sending.submittingId, 'next')
  assert.equal(sending.preparing, undefined)
  const submissions = f.queues.slice(before).filter(queue => queue.submittingId === 'next')
  assert.ok(submissions.length)
  assert.ok(submissions.every(queue => !queue.preparing), 'a warm send must never briefly announce preparation')
  assert.deepEqual(f.downloads, ['skill200'])
  send.resolve()
  assert.equal((await read()).submittingId, undefined)
  const nextSkill = deferred()
  f.gates.set('skill199', nextSkill)
  await f.choose('legacy-session', 'skill199')
  await until(() => f.downloads.length === 2)
  await f.connection.agent.request('_monkeyai/session/queue', { sessionId: 'legacy-session', action: 'add', id: 'changed', text: 'Changed skills', sendIfIdle: true })
  assert.equal((await read()).preparing, true, 'new resource choices still announce real preparation')
  nextSkill.resolve()
  await until(() => f.sent.length === 3)
})

test('a historical conversation recovers a temporary preparation failure without changing its saved skill choices', { timeout: 10000 }, async t => {
  const enabled = { 'skill/server/skill199': true, 'skill/server/skill200': true, 'skill/server/skill0': false }
  const f = await fixture(t, enabled)
  f.local.setResourcePreferences({ ...f.local.resourcePreferences(), enabled: { 'skill/server/skill1': true } })
  f.failOnce.add('skill200')
  const state = await f.connection.agent.request<SessionResourceState>('_monkeyai/session/resources', { sessionId: 'legacy-session' })
  assert.deepEqual(state.preferences.enabled, enabled)
  assert.deepEqual(f.downloads, [], 'browsing a historical conversation must not prepare skills')
  await f.prompt('legacy-session')
  assert.deepEqual(f.sent, ['legacy-session'])
  assert.deepEqual([...f.downloads].sort(), ['skill199', 'skill200', 'skill200'], 'successful sibling packages are reused during recovery')
  assert.deepEqual(f.configured.get('legacy-session')!.skills.map(skill => skill.id), ['skill/server/skill199', 'skill/server/skill200'])
  const after = await f.connection.agent.request<SessionResourceState>('_monkeyai/session/resources', { sessionId: 'legacy-session' })
  assert.deepEqual(after.preferences.enabled, enabled)
  assert.equal(after.error, null)
  await f.prompt('legacy-session')
  assert.equal(f.downloads.length, 3, 'later messages reuse both prepared packages')
})

test('a historical conversation refreshes a stale package descriptor before resuming', { timeout: 10000 }, async t => {
  const f = await fixture(t, { 'skill/server/skill200': true })
  f.stale.add('skill200')
  f.data[200].body = createSkillPackage({ name: 'skill200', description: 'Updated skill', content: 'Updated instructions' })
  f.data[200].row.package_sha256 = createHash('sha256').update(f.data[200].body).digest('hex')
  f.data[200].row.download_path += '?version=2'
  const reads = f.catalogs.length
  await f.prompt('legacy-session')
  assert.deepEqual(f.sent, ['legacy-session'])
  assert.deepEqual(f.downloads, ['skill200', 'skill200'])
  assert.equal(f.configured.get('legacy-session')!.skills[0].version, f.data[200].row.package_sha256)
  assert.deepEqual(f.catalogs.slice(reads), ['skills', 'skills', 'skills'], 'only the skill directory needs refreshing')
})

test('a historical skill removed from a successfully synced directory is cleared and the message is sent', { timeout: 10000 }, async t => {
  const f = await fixture(t, { 'skill/server/skill200': true })
  f.data[200].row.name = 'Release notes'
  await f.resources.refresh(['skills'])
  f.removed.add('skill200')
  f.stale.add('skill200')
  await f.prompt('legacy-session')
  assert.deepEqual(f.sent, ['legacy-session'])
  assert.deepEqual(f.downloads, ['skill200'], 'a missing resource is not downloaded repeatedly')
  assert.equal(f.states.at(-1)?.preferences.enabled['skill/server/skill200'], undefined, 'only an ID remains, so the choice is removed rather than left for the user to find')
  assert.equal(f.states.at(-1)?.error, null)
  assert.ok(f.logs.some(line => line.includes('skill/server/skill200') && line.includes('404')), 'the failing identity and underlying reason remain diagnosable')
  assert.ok(f.logs.some(line => line.includes('removed skills no longer in the directory: skill/server/skill200')))
  const notice = f.states.at(-1)?.removedSkills
  assert.deepEqual(notice?.skills, [{ id: 'skill/server/skill200', name: 'Release notes' }], 'the user is told which skill was removed, by name')
  assert.ok(notice && Date.now() - notice.at < 60_000)
})

test('a local expert whose skill was removed names the expert and the skill instead of a bare ID', { timeout: 10000 }, async t => {
  const expert = { id: 'writer', name: 'Writer', description: '', prompt: 'Write.', default_model: '', builtin_tools: {}, skill_ids: ['skill/server/skill7'], rule_ids: [], connectors: [] }
  const f = await fixture(t, {}, { expert })
  f.data[7].row.name = 'Style guide'
  await f.resources.refresh(['skills'])
  f.removed.add('skill7')
  await f.resources.refresh(['skills'])
  await assert.rejects(f.prompt('legacy-session'), error => error instanceof acp.RequestError && /专家「Writer」依赖的技能「Style guide」已被删除或不再对你可见/.test(JSON.stringify(error.data)))
  assert.deepEqual(f.sent, [])
  const config = await f.connection.agent.request<{ expertMissingSkills: Record<string, unknown> }>('_monkeyai/config/get', {})
  assert.deepEqual(config.expertMissingSkills, { writer: [{ id: 'skill/server/skill7', name: 'Style guide' }] })
  f.network.offline = true
  await f.resources.refresh(['skills'])
  const offline = await f.connection.agent.request<{ expertMissingSkills: Record<string, unknown> }>('_monkeyai/config/get', {})
  assert.deepEqual(offline.expertMissingSkills, {}, 'an unsynced directory does not declare dependencies removed')
})

test('a historical skill missing from a directory that cannot be synced keeps its selection', { timeout: 10000 }, async t => {
  const f = await fixture(t, { 'skill/server/skill200': true })
  f.removed.add('skill200')
  await f.resources.refresh(['skills'])
  f.network.offline = true
  await assert.rejects(f.prompt('legacy-session'), error => error instanceof acp.RequestError && /技能列表未能同步/.test(JSON.stringify(error.data)))
  assert.deepEqual(f.sent, [])
  assert.equal(f.states.at(-1)?.preferences.enabled['skill/server/skill200'], true, 'an unconfirmed absence never clears the choice')
  f.network.offline = false
  await f.prompt('legacy-session')
  assert.deepEqual(f.sent, ['legacy-session'], 'once the directory syncs, the confirmed removal is cleared')
})

test('a listed historical skill that cannot be downloaded reports the network instead of removal', { timeout: 10000 }, async t => {
  const f = await fixture(t, { 'skill/server/skill200': true })
  f.network.offline = true
  await assert.rejects(f.prompt('legacy-session'), error => error instanceof acp.RequestError && /网络连接失败/.test(JSON.stringify(error.data)))
  assert.equal(f.states.at(-1)?.preferences.enabled['skill/server/skill200'], true)
  f.failed.add('skill200')
  f.network.offline = false
  await assert.rejects(f.prompt('legacy-session'), error => error instanceof acp.RequestError && /服务暂时不可用/.test(JSON.stringify(error.data)))
  assert.equal(f.states.at(-1)?.preferences.enabled['skill/server/skill200'], true)
})

test('a historical skill absent from the loaded directory is reported by its display name', { timeout: 10000 }, async t => {
  const f = await fixture(t, { 'skill/server/skill200': true })
  f.data[200].row.name = 'Release notes'
  f.removed.add('skill200')
  await f.resources.refresh(['skills'])
  f.removed.delete('skill200')
  assert.ok(!f.resources.serverSkills().some(skill => skill.id === 'skill200'), 'the saved choice is not in the loaded directory')
  f.failed.add('skill200')
  await assert.rejects(f.prompt('legacy-session'), error => error instanceof acp.RequestError && /技能「Release notes」暂时无法使用/.test(JSON.stringify(error.data)))
  assert.deepEqual(f.sent, [])
  assert.match(f.states.at(-1)!.error!, /Release notes/)
  assert.doesNotMatch(f.states.at(-1)!.error!, /skill200/)
})

test('cancelling a historical message during recovery never retries its package or sends the message', { timeout: 10000 }, async t => {
  const f = await fixture(t, { 'skill/server/skill200': true }), refreshing = deferred(), resume = deferred()
  const refresh = f.resources.refresh.bind(f.resources)
  t.mock.method(f.resources, 'refresh', async (...args: Parameters<typeof refresh>) => { refreshing.resolve(); await resume.promise; return refresh(...args) })
  f.failOnce.add('skill200')
  const prompt = f.prompt('legacy-session')
  await refreshing.promise
  await f.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: 'legacy-session' })
  assert.equal((await prompt).stopReason, 'cancelled')
  resume.resolve()
  await until(() => f.states.some(state => !state.updating))
  assert.deepEqual(f.downloads, ['skill200'])
  assert.deepEqual(f.sent, [])
  assert.equal(f.states.at(-1)!.error, null)
  assert.equal(f.states.at(-1)!.preferences.enabled['skill/server/skill200'], true)
})

test('one preparation deadline releases a queued historical message even when many packages are waiting', { timeout: 10000 }, async t => {
  const enabled = Object.fromEntries(Array.from({ length: 26 }, (_, i) => ['skill/server/skill' + i, true]))
  const f = await fixture(t, enabled), gate = deferred()
  for (let i = 0; i < 26; i++) f.gates.set('skill' + i, gate)
  const schedule = setTimeout
  let expire!: () => void
  t.mock.method(globalThis, 'setTimeout', (...args: Parameters<typeof setTimeout>) => {
    const [callback, delay, ...values] = args
    if (delay === 30_000) expire = () => callback(...values)
    return schedule(...args)
  })
  await f.connection.agent.request('_monkeyai/session/queue', { sessionId: 'legacy-session', action: 'add', id: 'waiting', text: 'Continue', sendIfIdle: true })
  await until(() => f.downloads.length === 4)
  assert.equal(f.downloads.length, 4)
  expire()
  // A slow fetch implementation must not hold the queue's submitting state.
  let queue: { submittingId?: string; paused: boolean; messages: { id: string }[] } | undefined
  for (let i = 0; i < 100; i++) {
    queue = (await f.connection.agent.request<{ queue: NonNullable<typeof queue> }>('_monkeyai/session/queue', { sessionId: 'legacy-session', action: 'get' })).queue
    if (!queue.submittingId) break
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.equal(queue?.submittingId, undefined)
  assert.equal(queue?.paused, true)
  assert.deepEqual(queue?.messages.map(message => message.id), ['waiting'])
  assert.deepEqual(f.sent, [])
  assert.match(f.states.at(-1)!.error!, /资源准备超时/)
  assert.deepEqual(f.states.at(-1)!.preferences.enabled, enabled)
  gate.resolve()
  await until(() => f.resources.skillStates().every(state => !['queued', 'downloading'].includes(state.status)))
  assert.equal(f.downloads.length, 4, 'the abandoned selection must not keep downloading queued packages')
  assert.deepEqual(f.sent, [], 'late responses cannot send the timed-out message')
})

test('a historical conversation keeps preparing while its selected package batches make progress', { timeout: 10000 }, async t => {
  const enabled = Object.fromEntries(Array.from({ length: 26 }, (_, i) => ['skill/server/skill' + i, true]))
  const f = await fixture(t, enabled)
  for (let i = 0; i < 26; i++) f.gates.set('skill' + i, deferred())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const prompt = f.prompt('legacy-session')
  void prompt.catch(() => {})
  for (let start = 0; start < 26; start += 4) {
    await until(() => f.downloads.length === Math.min(start + 4, 26))
    t.mock.timers.tick(20_000)
    assert.deepEqual(f.logs, [], 'ongoing preparation must not expire after 30 seconds in total')
    for (let i = start; i < Math.min(start + 4, 26); i++) f.gates.get('skill' + i)!.resolve()
  }
  await prompt
  assert.deepEqual(f.sent, ['legacy-session'])
  assert.equal(f.configured.get('legacy-session')!.skills.length, 26)
  assert.deepEqual(f.states.at(-1)!.preferences.enabled, enabled)
})

test('download bytes keep a historical selection alive until the package completes', { timeout: 10000 }, async t => {
  const f = await fixture(t, { 'skill/server/skill200': true })
  let stream!: ReadableStreamDefaultController<Uint8Array>
  f.streams.set('skill200', new ReadableStream({ start(controller) { stream = controller } }))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const prompt = f.prompt('legacy-session')
  void prompt.catch(() => {})
  await until(() => f.downloads.length === 1)
  const body = f.data[200].body
  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(20_000)
    stream.enqueue(new Uint8Array(body.subarray(i, i + 1)))
    await until(() => f.resources.skillStates(['skill/server/skill200'])[0].downloadedBytes === i + 1)
    t.mock.timers.tick(100)
  }
  stream.enqueue(new Uint8Array(body.subarray(2)))
  stream.close()
  await prompt
  assert.deepEqual(f.sent, ['legacy-session'])
  assert.deepEqual(f.downloads, ['skill200'])
})

test('unrelated skill preparation cannot extend a stalled historical message deadline', { timeout: 10000 }, async t => {
  const f = await fixture(t, { 'skill/server/skill200': true }), gate = deferred()
  f.gates.set('skill200', gate)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const rejected = assert.rejects(f.prompt('legacy-session'), error => error instanceof acp.RequestError && /资源准备超时/.test(JSON.stringify(error.data)))
  await until(() => f.downloads.length === 1)
  t.mock.timers.tick(20_000)
  await f.resources.ensureSkill('skill0')
  t.mock.timers.tick(10_000)
  await rejected
  assert.deepEqual(f.sent, [])
  gate.resolve()
  await until(() => f.resources.skillStates().every(state => !['queued', 'downloading'].includes(state.status)))
})

test('continuous download progress remains bounded by a total deadline and releases its observer', { timeout: 10000 }, async t => {
  const f = await fixture(t, { 'skill/server/skill200': true })
  let stream!: ReadableStreamDefaultController<Uint8Array>
  f.streams.set('skill200', new ReadableStream({ start(controller) { stream = controller } }))
  const listeners = f.resources.packages.listenerCount('changed')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const rejected = assert.rejects(f.prompt('legacy-session'), error => error instanceof acp.RequestError && /资源准备超时/.test(JSON.stringify(error.data)))
  await until(() => f.downloads.length === 1)
  for (let i = 0; i < 14; i++) {
    t.mock.timers.tick(20_000)
    stream.enqueue(new Uint8Array(f.data[200].body.subarray(i, i + 1)))
    await until(() => f.resources.skillStates(['skill/server/skill200'])[0].downloadedBytes === i + 1)
    t.mock.timers.tick(100)
    assert.deepEqual(f.logs, [], 'download progress should renew the idle deadline')
  }
  t.mock.timers.tick(20_000)
  await rejected
  assert.deepEqual(f.sent, [])
  assert.equal(f.resources.packages.listenerCount('changed'), listeners)
  stream.close()
  await until(() => f.resources.skillStates().every(state => !['queued', 'downloading'].includes(state.status)))
})

test('composer preparation and new-session selection share a single download for a skill beyond page one', { timeout: 10000 }, async t => {
  const f = await fixture(t), gate = deferred()
  assert.equal(f.resources.serverSkills().length, 201)
  assert.deepEqual(f.downloads, [], 'catalog pagination must not prepare packages')
  f.gates.set('skill200', gate)
  const prepare = f.connection.agent.request('_monkeyai/resources/skills/prepare', { id: 'skill200' })
  await until(() => f.downloads.length === 1)
  const session = f.create('skill200')
  assert.deepEqual(f.local.resourcePreferences().enabled, {})
  gate.resolve()
  await prepare
  const created = await session
  const skills = f.configured.get(created.sessionId)!.skills
  assert.deepEqual(skills.map(skill => skill.id), ['skill/server/skill200'])
  assert.ok(existsSync(join(skills[0].path, 'SKILL.md')))
  assert.deepEqual(f.downloads, ['skill200'])
  assert.deepEqual(f.local.resourcePreferences().enabled, {})
})

test('a default-enabled skill removed from the directory is skipped instead of blocking new conversations', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  f.local.setResourcePreferences({ enabled: { 'skill/server/skill3': true, 'skill/server/skill4': true }, tool_states: {}, builtin_tools: {}, connector_bindings: {} })
  f.removed.add('skill3')
  await f.resources.refresh(['skills'])
  const created = await f.create() as { sessionId: string }
  assert.deepEqual(f.configured.get(created.sessionId)!.skills.map(skill => skill.id), ['skill/server/skill4'])
  assert.deepEqual(f.downloads, ['skill4'], 'the removed default is never requested')
  assert.equal(f.local.resourcePreferences().enabled['skill/server/skill3'], true, 'the saved default is kept in case the skill is shared again')
})

test('an unchanged catalog refresh keeps the execution revision so active conversations are not re-resolved', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  const library = (f.runtime as any).library as { revision: number; refresh(): void }
  await f.resources.ensureSkill('skill0')
  library.refresh()
  const revision = library.revision
  library.refresh()
  await f.resources.refresh(['skills'])
  library.refresh()
  assert.equal(library.revision, revision)
  f.removed.add('skill0')
  await f.resources.refresh(['skills'])
  library.refresh()
  assert.ok(library.revision > revision, 'a real directory change still advances the revision')
})

test('existing conversations download on selection, apply the result, and leave other conversations unchanged', { timeout: 10000 }, async t => {
  const f = await fixture(t), gate = deferred()
  const first = await f.create(), other = await f.create()
  f.gates.set('skill200', gate)
  const selected = await f.choose(first.sessionId, 'skill200')
  assert.equal(selected.preferences.enabled['skill/server/skill200'], true)
  assert.equal(selected.updating, true)
  await until(() => f.downloads.length === 1)
  assert.deepEqual(f.configured.get(first.sessionId)!.skills, [])
  gate.resolve()
  await until(() => f.configured.get(first.sessionId)!.skills.some(skill => skill.id === 'skill/server/skill200'))
  assert.deepEqual(f.configured.get(other.sessionId)!.skills, [])
  assert.deepEqual(f.local.resourcePreferences().enabled, {})
  await f.choose(first.sessionId, 'skill200', false)
  await until(() => !f.configured.get(first.sessionId)!.skills.length)
})

test('existing-conversation preparation failures are reported and the retry action prepares again', { timeout: 10000 }, async t => {
  const f = await fixture(t), first = await f.create()
  f.failed.add('skill200')
  await f.choose(first.sessionId, 'skill200')
  await until(() => f.states.some(state => Boolean(state.error)))
  const failed = [...f.states].reverse().find(state => state.error)!
  assert.match(failed.error!, /skill200.*暂时无法使用/)
  assert.equal(failed.updating, false)
  f.failed.clear()
  await f.connection.agent.request('_monkeyai/session/resources', { sessionId: first.sessionId })
  await until(() => f.configured.get(first.sessionId)!.skills.length === 1)
  assert.equal(f.downloads.length, 3)
  assert.equal(f.states.at(-1)!.error, null)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import type { GatewayKey } from '@monkeyai/protocol'
import { AgentApi } from '../server/api.ts'
import { createSkillPackage } from '../store/skill-package.ts'
import { expertSkillFolder, resourceFolder, resourceRoot } from '../store/resource-paths.ts'
import { writeJson } from '../store/files.ts'
import { ResourceLibrary } from './resource-library.ts'
import { LocalConfig } from '../store/local-config.ts'
import { ModelRegistry } from '../models.ts'
import { SkillPackages, type PackageSource } from './skill-packages.ts'
import { ResourceSync } from './resources.ts'
import { ConfigSync } from './config-sync.ts'
import { resourceReads } from '../test-helpers/resource-reads.ts'

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r }); return { promise, resolve } }
const body = createSkillPackage({ name: 'review', description: 'Review code', content: 'Review carefully.' })
const hash = createHash('sha256').update(body).digest('hex')
const source = (id: string): PackageSource => ({ id, name: id, category: 'team', storageId: id, resourceId: 'skill/server/' + id, package_sha256: hash, download_path: '/package/' + id })
const expertSource = (expertId: string): PackageSource => ({ ...source('review'), expertId, storageId: 'expert-' + createHash('sha256').update(expertId + '/review').digest('hex'), resourceId: 'expert/' + expertId + '/review' })
function legacyCache(root: string, owner = 'expert') {
  const entry = expertSource(owner), key = 'team/' + entry.storageId + '/' + hash
  const path = join(resourceFolder(root, 'skills', 'team', entry.storageId), hash)
  mkdirSync(join(path, 'references'), { recursive: true })
  writeFileSync(join(path, 'SKILL.md'), '---\nname: review\ndescription: Review code\n---\nReview carefully.')
  writeFileSync(join(path, 'references', 'notes.md'), 'Bundled reference')
  writeJson(join(resourceRoot(root), 'skills', '.packages.json'), { [key]: { version: hash, commandName: 'review', invokable: true, relativePath: relative(resourceRoot(root), path) } })
  return { entry, key, path }
}

test('expert private packages and their index live under experts and stay isolated across experts', async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-expert-private-cache-'))
  let downloads = 0
  t.mock.method(globalThis, 'fetch', async () => { downloads++; return new Response(new Uint8Array(body)) })
  const manager = new SkillPackages(root, new AgentApi('https://server.invalid', async () => 'token'), () => true)
  t.after(() => { manager.stop(); rmSync(root, { recursive: true, force: true }) })
  const first = await manager.ensure(expertSource('first'))
  const second = await manager.ensure(expertSource('second'))
  assert.equal(first.path, join(expertSkillFolder(root, 'team', 'first', 'review'), hash))
  assert.equal(second.path, join(expertSkillFolder(root, 'team', 'second', 'review'), hash))
  assert.equal(existsSync(join(resourceRoot(root), 'skills')), false, 'private dependencies must not create a top-level skills cache')
  await manager.ensure(source('review'))
  manager.stop()
  const publicIndex = JSON.parse(readFileSync(join(resourceRoot(root), 'skills', '.packages.json'), 'utf8'))
  const privateIndex = JSON.parse(readFileSync(join(resourceRoot(root), 'experts', '.skill-packages.json'), 'utf8'))
  assert.deepEqual(Object.keys(publicIndex), ['team/review/' + hash])
  assert.equal(Object.keys(privateIndex).length, 2)
  assert.equal(downloads, 3)
  const reads = resourceReads(t, [first.path, second.path])
  const restarted = new SkillPackages(root, new AgentApi('https://server.invalid', async () => 'token'), () => true)
  t.after(() => restarted.stop())
  assert.deepEqual(restarted.cached(expertSource('first')), first)
  assert.deepEqual(await restarted.ensure(expertSource('first')), first)
  assert.equal(downloads, 3, 'restarting reuses the expert-owned cache')
  assert.deepEqual(reads, [], 'a persisted version index avoids reading or checking package files after restart')
})

test('legacy private caches migrate without downloading and old files survive persisted session references', async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-expert-cache-migration-'))
  const legacy = legacyCache(root)
  writeJson(join(resourceRoot(root), 'experts', '.packages.json'), [{ ...legacy.entry, expert_id: 'expert', package_dir: legacy.path }])
  t.mock.method(globalThis, 'fetch', async (value: string) => {
    const path = new URL(value).pathname
    if (path === '/manifest') return Response.json({ expert_id: 'expert', version: 'v1', prompt: 'Expert instructions', available: true, rules: [], skills: [source('review')], connectors: [], issues: [] })
    const kind = path.split('/').at(-1)!
    assert.ok(['skills', 'experts', 'rules', 'connectors'].includes(kind), 'migration must not request a package')
    return Response.json({ version: 'v1', [kind]: kind === 'experts' ? [{ id: 'expert', name: 'Expert', version: 'v1', manifest_path: '/manifest', available: true, issues: [] }] : [] })
  })
  const resources = new ResourceSync({ profileDir: root, userId: 'owner', api: new AgentApi('https://server.invalid', async () => 'token') })
  t.after(() => { resources.stop(); rmSync(root, { recursive: true, force: true }) })
  await resources.refresh()
  const local = new LocalConfig(root, Buffer.alloc(32))
  let library = new ResourceLibrary(root, local, resources)
  library.refresh()
  library.retain('old-session', { revision: 1, rules: [], skills: [{ id: 'old-private-reference', path: legacy.path, version: hash, enabled: true }], experts: [], builtin_tools: {}, mcp_config: { servers: [] } })
  await resources.ensureExpert('expert')
  const current = resources.expertSkillPackages()[0].package_dir
  assert.equal(current, join(expertSkillFolder(root, 'team', 'expert', 'review'), hash))
  assert.equal(readFileSync(join(current, 'references', 'notes.md'), 'utf8'), 'Bundled reference')
  library.refresh()
  assert.ok(existsSync(legacy.path), 'copying must not move a live source out from under the engine')
  library.release('old-session')
  assert.ok(existsSync(legacy.path), 'releasing a transient lease does not drop the stored session reference')
  library = new ResourceLibrary(root, local, resources)
  library.refresh()
  assert.ok(existsSync(legacy.path), 'references protect the old location after a restart too')
  library.forgetSession('old-session')
  assert.equal(existsSync(legacy.path), false)
  assert.equal(existsSync(dirname(legacy.path)), false, 'the empty legacy expert folder is removed')
  assert.ok(existsSync(current))
  assert.equal(resources.expertPrepared('expert'), true, 'collecting a retired location must preserve the migrated package')
  resources.stop()
  assert.deepEqual(JSON.parse(readFileSync(join(resourceRoot(root), 'skills', '.packages.json'), 'utf8')), {})
  const retained = JSON.parse(readFileSync(join(resourceRoot(root), 'experts', '.skill-packages.json'), 'utf8'))[legacy.key]
  assert.ok(retained)
  assert.equal(retained.legacyRelativePath, undefined, 'a collected retired path is removed from the index')
  assert.deepEqual(resources.serverSkills(), [])
})

test('unsafe legacy private caches are not copied and are repaired through the authorized download', { skip: process.platform === 'win32' }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-unsafe-expert-cache-'))
  const legacy = legacyCache(root), external = join(root, 'private.txt')
  writeFileSync(external, 'Do not copy this file')
  symlinkSync(external, join(legacy.path, 'linked.txt'))
  let downloads = 0
  t.mock.method(globalThis, 'fetch', async () => { downloads++; return new Response(new Uint8Array(body)) })
  const manager = new SkillPackages(root, new AgentApi('https://server.invalid', async () => 'token'), () => true)
  t.after(() => { manager.stop(); rmSync(root, { recursive: true, force: true }) })
  const prepared = await manager.ensure(legacy.entry)
  assert.equal(downloads, 1)
  assert.equal(existsSync(join(prepared.path, 'linked.txt')), false)
  assert.equal(readFileSync(external, 'utf8'), 'Do not copy this file')
  assert.ok(existsSync(legacy.path))
})

test('models, credentials and rules publish while a large skill catalog is still pending; refresh never downloads packages', { timeout: 5000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-skills-startup-'))
  const gate = deferred<Response>(), requests: string[] = []
  let key: GatewayKey | null = null
  t.mock.method(globalThis, 'fetch', async (value: string) => {
    const path = new URL(value).pathname
    requests.push(path)
    if (path === '/api/v1/skills') return gate.promise
    if (path === '/api/v1/models') return Response.json({ version: 'models', model_gateway: { authentication: 'api_key', base_url: 'https://gateway.invalid/v1' }, models: [{ id: 'model', model: 'model', display_name: 'Model', protocol: 'openai_responses', ownership_type: 'system', user: { id: 'owner', name: 'Owner' }, context_window_tokens: 32000, max_output_tokens: 2000, supports_vision: false, credit_multiplier: 1 }] })
    if (path === '/api/v1/api-keys') return Response.json({ id: 'key', api_key: 'fixture', key_prefix: 'key', expires_at: null, scopes: [] })
    const kind = path.split('/').at(-1)!
    assert.ok(['rules', 'experts', 'connectors'].includes(kind), 'no package or expert manifest requests at startup')
    return Response.json({ version: kind, [kind]: [] })
  })
  const api = new AgentApi('https://server.invalid', async () => 'token')
  const resources = new ResourceSync({ profileDir: root, userId: 'owner', api })
  const config = new ConfigSync({ api, resources, userId: 'owner', deviceName: 'test', keys: { get: () => key, set: async value => { key = value } } })
  const modelChanged = once(config, 'changed')
  let finished = false
  const refresh = config.refresh().then(() => { finished = true })
  t.after(async () => { gate.resolve(Response.json({ version: 'empty', skills: [] })); await refresh; config.stop(); rmSync(root, { recursive: true, force: true }) })
  await modelChanged
  assert.equal(finished, false)
  assert.ok(new ModelRegistry(new LocalConfig(root, Buffer.alloc(32)), config).runtimeConfig('model'))
  assert.equal(resources.rulesReady(), true)
  gate.resolve(Response.json({ version: 'skills', skills: Array.from({ length: 5000 }, (_, i) => ({ ...source('skill' + i), description: 'Review' })) }))
  await refresh
  assert.equal(resources.serverSkills().length, 5000)
  assert.ok(resources.serverSkills().every(skill => !skill.package_dir))
  assert.equal(requests.filter(path => path.startsWith('/package')).length, 0)
})

test('shared demand downloads once, cancellation releases one waiter, and cached packages avoid another request', { timeout: 5000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-skills-demand-'))
  const gate = deferred<void>(), entered = deferred<void>()
  let requests = 0
  t.mock.method(globalThis, 'fetch', async () => { requests++; entered.resolve(); await gate.promise; return new Response(new Uint8Array(body)) })
  const manager = new SkillPackages(root, new AgentApi('https://server.invalid', async () => 'token'), () => true)
  t.after(() => { manager.stop(); rmSync(root, { recursive: true, force: true }) })
  const cancelled = new AbortController()
  const first = manager.ensure(source('review'), cancelled.signal)
  const second = manager.ensure(source('review'))
  const rejection = assert.rejects(first, /cancelled/)
  await entered.promise
  cancelled.abort(new Error('cancelled'))
  await rejection
  gate.resolve()
  const result = await second
  assert.equal(requests, 1)
  assert.equal(result.commandName, 'review')
  assert.equal(manager.state(source('review')).status, 'ready')
  const state = manager.state(source('review'))
  assert.deepEqual(await manager.ensure(source('review')), result)
  assert.equal(manager.state(source('review')), state, 'ready packages must not transition back through the preparation queue')
  assert.equal(requests, 1)
})

test('collecting one version clears its in-memory and persisted state while preserving a newer version', async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-collected-version-'))
  const updated = createSkillPackage({ name: 'review', description: 'Review code', content: 'Updated instructions.' })
  const oldSource = source('review')
  const newSource = { ...oldSource, package_sha256: createHash('sha256').update(updated).digest('hex'), download_path: '/package/updated' }
  let downloads = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    downloads++
    return new Response(new Uint8Array(new URL(url).pathname.endsWith('/updated') ? updated : body))
  })
  const api = new AgentApi('https://server.invalid', async () => 'token')
  const manager = new SkillPackages(root, api, () => true)
  t.after(() => { manager.stop(); rmSync(root, { recursive: true, force: true }) })
  const previous = await manager.ensure(oldSource), current = await manager.ensure(newSource)
  manager.forgetPaths([previous.path])
  assert.equal(manager.cached(oldSource), undefined)
  assert.equal(manager.state(oldSource).status, 'absent')
  assert.deepEqual(manager.states().map(state => state.packageVersion), [newSource.package_sha256])
  assert.equal(manager.ready(newSource), true)
  rmSync(previous.path, { recursive: true, force: true })
  manager.stop()
  const restarted = new SkillPackages(root, api, () => true)
  t.after(() => restarted.stop())
  assert.equal(restarted.cached(oldSource), undefined)
  assert.deepEqual(await restarted.ensure(newSource), current)
  assert.equal(downloads, 2, 'the retained version remains a cache hit')
  assert.deepEqual(await restarted.ensure(oldSource), previous)
  assert.ok(existsSync(join(previous.path, 'SKILL.md')))
  assert.equal(downloads, 3, 'rolling back to the collected version downloads it again')
})

test('package concurrency is bounded and late revoked results never publish a ready package', { timeout: 5000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-skills-concurrency-'))
  const release = deferred<void>(), four = deferred<void>()
  let active = 0, peak = 0, allowed = true
  t.mock.method(globalThis, 'fetch', async () => {
    peak = Math.max(peak, ++active)
    if (active === 4) four.resolve()
    await release.promise
    active--
    return new Response(new Uint8Array(body))
  })
  const manager = new SkillPackages(root, new AgentApi('https://server.invalid', async () => 'token'), () => allowed)
  t.after(() => { manager.stop(); rmSync(root, { recursive: true, force: true }) })
  const tasks = Array.from({ length: 9 }, (_, i) => manager.ensure(source('skill' + i)))
  const settled = Promise.allSettled(tasks)
  await four.promise
  assert.equal(peak, 4)
  allowed = false
  manager.invalidate()
  release.resolve()
  assert.ok((await settled).every(result => result.status === 'rejected'))
  assert.ok(manager.states().every(state => state.status !== 'ready'))
  assert.ok(readdirSync(root, { recursive: true }).every(path => !String(path).includes('.tmp-')))
  assert.ok(readdirSync(root, { recursive: true }).every(path => !String(path).endsWith('SKILL.md')))
})

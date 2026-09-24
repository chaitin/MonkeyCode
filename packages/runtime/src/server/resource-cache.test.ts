import { expertSkillFolder, resourceFolder } from '../store/resource-paths.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Engine } from '../engines/types.ts'
import { Runtime } from '../runtime.ts'
import { LocalConfig } from '../store/local-config.ts'
import { createSkillPackage } from '../store/skill-package.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { ResourceSync } from '../sync/resources.ts'
import { ResourceLibrary } from '../sync/resource-library.ts'
import { AgentApi } from './api.ts'

function fixture(t: TestContext) {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-resource-cache-'))
  const runtimes: Runtime[] = []
  const packages = ['normal', 'expert-only'].map((name) => {
    const bytes = createSkillPackage({ name, description: name, content: `${name} instructions` })
    const hash = createHash('sha256').update(bytes).digest('hex')
    const folder = name === 'normal' ? resourceFolder(profile, 'skills', 'team', name) : expertSkillFolder(profile, 'team', 'expert', name)
    return { bytes, skill: { id: name, name, description: name, package_sha256: hash, download_path: `/packages/${name}` }, path: join(folder, hash, 'SKILL.md') }
  })
  const rule = { id: '33333333-3333-4333-8333-333333333333', name: 'Team', content: 'TEAM_RULE', sha256: createHash('sha256').update('TEAM_RULE').digest('hex'), required: true, ownership_type: 'system' as const, user: null }
  let downloads = 0, manifests = 0, failedCatalog = '', failManifest = false, removed = false, skillsRemoved = false, connectorsChanged = false
  t.mock.method(globalThis, 'fetch', async (value: string, options: RequestInit = {}) => {
    const path = new URL(value).pathname
    const item = packages.find((item) => item.skill.download_path === path)
    if (item) {
      downloads++
      return new Response(new Uint8Array(item.bytes))
    }
    if (path === '/api/v1/experts/expert/manifest') {
      manifests++
      if (failManifest) return new Response(null, { status: 503 })
      return Response.json({ expert_id: 'expert', name: 'Expert', version: 'v1', prompt: '', available: true, issues: [], rules: [], skills: [packages[1].skill], connectors: [] })
    }
    const kind = path.split('/').at(-1)!
    if (kind === failedCatalog) return new Response(null, { status: 503 })
    const version = removed ? 'v2' : skillsRemoved ? 'v3' : connectorsChanged && kind === 'connectors' ? 'v4' : 'v1'
    if (new Headers(options.headers).get('if-none-match') === version) return new Response(null, { status: 304 })
    const data: Record<string, unknown[]> = {
      models: [], connectors: connectorsChanged ? [{ id: '44444444-4444-4444-8444-444444444444', name: 'Connector', authorization_mode: 'none', capabilities: [], ownership_type: 'system', user: null }] : [],
      rules: removed ? [] : [rule],
      skills: removed || skillsRemoved ? [] : [packages[0].skill],
      experts: removed ? [] : [{ id: 'expert', name: 'Expert', version: 'v1', manifest_path: '/api/v1/experts/expert/manifest', available: true, issues: [] }],
    }
    assert.ok(kind in data, `Unexpected fixture request: ${path}`)
    return Response.json({ version, [kind]: data[kind], ...(kind === 'models' ? { model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' } } : {}) }, { headers: { etag: version } })
  })
  function boot() {
    const logs: string[] = []
    const api = new AgentApi('https://server.invalid', async () => 'fixture-token')
    const resources = new ResourceSync({ userId: 'owner', profileDir: profile, api, log: (line) => logs.push(line) })
    const catalog = new ConfigSync({
      api, resources, userId: 'owner', deviceName: 'test',
      keys: { get: () => ({ id: 'key', api_key: 'fixture-key', key_prefix: 'test', scopes: [], expires_at: null }), set: async () => {} },
    })
    const engine = Object.assign(new EventEmitter(), { info: null, stop: async () => {}, listExperts: async () => [] }) as unknown as Engine
    // Match production startup: construct Runtime before starting the first catalog refresh.
    const runtime = new Runtime({ profileDir: profile, engine, local: new LocalConfig(profile, Buffer.alloc(32, 1)), configSync: catalog, resourceSync: resources })
    runtimes.push(runtime)
    const prepare = async () => {
      await resources.ensureSkill('normal')
      await resources.ensureExpert('expert')
      ;(runtime as any).library.refresh()
    }
    return { runtime, catalog, resources, logs, prepare, refresh: () => (runtime as any).library.refresh() }
  }
  t.after(async () => {
    for (const runtime of runtimes) await runtime.shutdown()
    rmSync(profile, { recursive: true, force: true })
  })
  return {
    boot, packages, rule, profile, downloads: () => downloads, manifests: () => manifests,
    changeConnectors: () => { connectorsChanged = true },
    setFailedCatalog: (value: string) => { failedCatalog = value },
    setFailedManifest: (value: boolean) => { failManifest = value },
    removeResources: () => { removed = true },
    restoreResources: () => { removed = false },
    removeSkills: () => { skillsRemoved = true },
  }
}

test('restarting the runtime keeps existing skill caches and does not download identical packages again', async (t) => {
  const f = fixture(t)
  const first = f.boot()
  await first.catalog.refresh()
  await first.prepare()
  assert.equal(f.downloads(), 2)
  await first.runtime.shutdown()
  const second = f.boot()
  assert.ok(f.packages.every((item) => existsSync(item.path)), 'startup must not treat an unloaded catalog as an empty catalog')
  await second.catalog.refresh()
  assert.equal(f.downloads(), 2)
  assert.ok(second.logs.every((line) => !line.endsWith('downloaded')))
  assert.equal(second.resources.serverSkills()[0].package_dir, join(f.packages[0].path, '..'))
})

for (const restartBeforeRestoring of [false, true]) {
  test(`collected public and expert skill versions prepare again when shared again${restartBeforeRestoring ? ' after another restart' : ''}`, async t => {
    const f = fixture(t), first = f.boot()
    await first.catalog.refresh()
    await first.prepare()
    await first.runtime.shutdown()
    const second = f.boot()
    await second.catalog.refresh()
    assert.equal(second.resources.packages.states().length, 0, 'the restarted runtime uses persisted indexes without download tasks')
    f.removeResources()
    await second.catalog.refresh()
    assert.ok(f.packages.every(item => !existsSync(item.path)))
    const skills = JSON.parse(readFileSync(join(f.profile, 'runtime/ohmyagent/skills/.packages.json'), 'utf8'))
    const experts = JSON.parse(readFileSync(join(f.profile, 'runtime/ohmyagent/experts/.skill-packages.json'), 'utf8'))
    assert.deepEqual(skills, {}, 'collection also removes the public package index')
    assert.deepEqual(experts, {}, 'collection also removes the expert dependency index')
    let restored = second
    if (restartBeforeRestoring) { await second.runtime.shutdown(); restored = f.boot() }
    f.restoreResources()
    await restored.catalog.refresh()
    assert.equal(restored.resources.skillPrepared('normal'), false)
    await restored.prepare()
    assert.ok(f.packages.every(item => existsSync(item.path)))
    assert.equal(f.downloads(), 4, 'each collected package is downloaded again exactly once')
  })
}

test('collection leaves package files in place when their index cannot be updated', async t => {
  const f = fixture(t), first = f.boot()
  await first.catalog.refresh()
  await first.prepare()
  await first.runtime.shutdown()
  const second = f.boot()
  await second.catalog.refresh()
  const index = join(f.profile, 'runtime/ohmyagent/skills/.packages.json')
  rmSync(index)
  mkdirSync(index)
  f.removeResources()
  await second.catalog.refresh()
  assert.throws(() => second.refresh(), /EISDIR|ENOTEMPTY|EEXIST|EPERM/)
  assert.ok(f.packages.every(item => existsSync(item.path)), 'a failed index write must not precede deleting usable files')
  rmSync(index, { recursive: true })
  second.refresh()
  assert.ok(f.packages.every(item => !existsSync(item.path)))
  assert.deepEqual(JSON.parse(readFileSync(index, 'utf8')), {})
})

test('a local-only runtime preserves server caches until an authoritative directory can collect them', async t => {
  const f = fixture(t), first = f.boot()
  await first.catalog.refresh()
  await first.prepare()
  await first.runtime.shutdown()
  const library = new ResourceLibrary(f.profile, new LocalConfig(f.profile, Buffer.alloc(32, 1)), null)
  library.refresh()
  assert.ok(f.packages.every(item => existsSync(item.path)))
  const second = f.boot()
  await second.catalog.refresh()
  await second.prepare()
  assert.equal(f.downloads(), 2)
})

for (const kind of ['skills', 'experts']) {
  test(`an unavailable initial ${kind} catalog cannot delete cached packages`, async (t) => {
    const f = fixture(t)
    const first = f.boot()
    await first.catalog.refresh()
  await first.prepare()
    await first.runtime.shutdown()
    f.setFailedCatalog(kind)
    const second = f.boot()
    await second.catalog.refresh()
    assert.equal(second.resources.status()[kind].state, 'error')
    assert.equal(second.catalog.status().state, 'ok', 'resource failure does not mark models unavailable')
    assert.ok(f.packages.every((item) => existsSync(item.path)))
    f.setFailedCatalog('')
    await second.catalog.refresh()
    assert.equal(f.downloads(), 2)
    assert.equal(second.catalog.status().state, 'ok')
  })
}

test('failed expert manifests preserve private skill caches, while confirmed removal still prunes them', async (t) => {
  const f = fixture(t)
  const first = f.boot()
  await first.catalog.refresh()
  await first.prepare()
  await first.runtime.shutdown()
  f.setFailedManifest(true)
  // 没有可复用的清单缓存时才会真正去拉取
  rmSync(join(f.profile, 'runtime/ohmyagent/experts/.manifests.json'))
  const second = f.boot()
  await second.catalog.refresh()
  await assert.rejects(second.resources.ensureExpert('expert'), /503/)
  assert.equal(second.resources.serverExperts()[0].prepared, false)
  assert.ok(f.packages.every((item) => existsSync(item.path)))
  f.setFailedManifest(false)
  await second.catalog.refresh()
  await second.resources.ensureExpert('expert')
  assert.equal(second.resources.serverExperts()[0].available, true)
  assert.equal(f.downloads(), 2)
  f.removeResources()
  await second.catalog.refresh()
  assert.ok(f.packages.every((item) => !existsSync(item.path)), 'a confirmed empty catalog must still remove obsolete packages')
})

test('restarting the runtime reuses the cached expert manifest until the connector directory changes', async (t) => {
  const f = fixture(t)
  const first = f.boot()
  await first.catalog.refresh()
  await first.prepare()
  assert.equal(f.manifests(), 1)
  await first.runtime.shutdown()
  const second = f.boot()
  await second.catalog.refresh()
  await second.resources.ensureExpert('expert')
  assert.equal(f.manifests(), 1, 'an unchanged expert version is prepared from the cached manifest')
  assert.equal(second.resources.expertPrepared('expert'), true)
  await second.resources.ensureExpert('expert')
  assert.equal(f.downloads(), 2, 'dependencies are reused from the package cache')
  await second.runtime.shutdown()
  f.changeConnectors()
  const third = f.boot()
  await third.catalog.refresh()
  await third.resources.ensureExpert('expert')
  assert.equal(f.manifests(), 2, 'availability in the manifest depends on connectors, so a changed directory fetches it again')
  const cached = JSON.parse(readFileSync(join(f.profile, 'runtime/ohmyagent/experts/.manifests.json'), 'utf8'))
  assert.deepEqual(Object.keys(cached.manifests), ['expert'])
})

test('a failed rules catalog falls back to the cached directory instead of forgetting the account rules', async (t) => {
  const f = fixture(t)
  const first = f.boot()
  await first.catalog.refresh()
  await first.prepare()
  assert.deepEqual(first.resources.serverRules().map((item) => item.content), ['TEAM_RULE'])
  await first.runtime.shutdown()
  f.setFailedCatalog('rules')
  const second = f.boot()
  await second.catalog.refresh()
  assert.equal(second.resources.status().rules.state, 'error', 'the failure is still reported independently')
  assert.equal(second.resources.rulesReady(), true, 'an unreachable directory is not the same as an account without rules')
  assert.deepEqual(second.resources.serverRules().map((item) => item.content), ['TEAM_RULE'], 'sessions keep applying the rules this machine already has')
  f.setFailedCatalog('')
  await second.catalog.refresh()
  assert.equal(second.catalog.status().state, 'ok')
})

test('a rules catalog that was never loaded still blocks instead of running without rules', async (t) => {
  const f = fixture(t)
  f.setFailedCatalog('rules')
  const boot = f.boot()
  await boot.catalog.refresh()
  assert.equal(boot.resources.rulesReady(), false, 'without any cache the runtime must not claim it knows the rules')
  assert.deepEqual(boot.resources.serverRules(), [])
})

test('an obsolete package is still collected while an expert manifest keeps failing', async (t) => {
  const f = fixture(t)
  const first = f.boot()
  await first.catalog.refresh()
  await first.prepare()
  assert.ok(f.packages.every((item) => existsSync(item.path)))
  await first.runtime.shutdown()
  f.setFailedManifest(true)
  f.removeSkills()
  const second = f.boot()
  await second.catalog.refresh()
  assert.equal(existsSync(f.packages[0].path), false, 'one broken manifest must not stall collection for every other package')
  assert.equal(existsSync(f.packages[1].path), true, 'the private package of the expert whose manifest failed is still protected')
})

test('an empty catalog recovered after a startup failure still triggers cache cleanup', async (t) => {
  const f = fixture(t)
  const first = f.boot()
  await first.catalog.refresh()
  await first.prepare()
  await first.runtime.shutdown()
  f.removeResources()
  f.setFailedCatalog('skills')
  const second = f.boot()
  await second.catalog.refresh()
  assert.ok(f.packages.every((item) => existsSync(item.path)))
  f.setFailedCatalog('')
  await second.catalog.refresh()
  assert.ok(f.packages.every((item) => !existsSync(item.path)))
  assert.equal(f.downloads(), 2)
})

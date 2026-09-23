import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Engine, EngineCreateSessionParams } from '../engines/types.ts'
import { setExperts } from '../engines/ohmyagent/config.ts'
import { ModelRegistry } from '../models.ts'
import { LocalConfig } from '../store/local-config.ts'
import { createSkillPackage } from '../store/skill-package.ts'
import { ResourceSync } from '../sync/resources.ts'
import { ResourceLibrary } from '../sync/resource-library.ts'
import { AgentApi } from './api.ts'
import { SessionResources } from './session-resources.ts'
import { newLiveSession } from './live-session.ts'
import { resourceReads } from '../test-helpers/resource-reads.ts'

async function fixture(t: TestContext, kind: 'private' | 'visible' | 'local') {
  const profileDir = mkdtempSync(join(tmpdir(), 'monkeyai-expert-preparation-'))
  let body = createSkillPackage({ name: 'review', description: 'Review code', content: 'Review instructions' })
  const skill = { id: 'review', name: 'review', description: 'Review code', package_sha256: createHash('sha256').update(body).digest('hex'), download_path: '/package' }
  const manifest = { expert_id: 'expert', name: 'Expert', version: 'v1', prompt: 'Expert instructions', available: true, issues: [], skills: [skill], rules: [], connectors: [] }
  let downloads = 0
  t.mock.method(globalThis, 'fetch', async (value: string) => {
    const path = new URL(value).pathname
    if (path === '/package') { downloads++; return new Response(new Uint8Array(body)) }
    if (path === '/manifest' || path === '/api/v1/resources/resolve') return Response.json(manifest)
    const directory = path.split('/').at(-1)!
    return Response.json({ version: 'v1', [directory]: directory === 'experts' && kind !== 'local'
      ? [{ id: 'expert', name: 'Expert', version: manifest.version, available: true, issues: [], manifest_path: '/manifest' }]
      : directory === 'skills' && kind !== 'private' ? [skill] : [] })
  })
  const source = new ResourceSync({ profileDir, userId: 'owner', api: new AgentApi('https://server.invalid', async () => 'token') })
  t.after(() => { source.stop(); rmSync(profileDir, { recursive: true, force: true }) })
  await source.refresh()
  if (kind === 'local') {
    setExperts(profileDir, [{ id: 'expert', name: 'Expert', description: '', prompt: 'Expert instructions', default_model: '', builtin_tools: {}, skill_ids: ['skill/server/review'], rule_ids: [], connectors: [] }])
    await source.ensureSkill('review')
  } else await source.ensureExpert('expert')
  const local = new LocalConfig(profileDir, Buffer.alloc(32)), library = new ResourceLibrary(profileDir, local, source)
  library.refresh()
  const session = newLiveSession({ id: 'old', cwd: profileDir, expertId: 'expert', model: 'model', mode: 'auto', status: 'idle', createdAt: '', updatedAt: '', resourcePreferences: { enabled: {}, tool_states: {}, builtin_tools: {}, connector_bindings: {} }, skillSelectionVersion: 2 })
  const dependency = kind === 'local' ? source.serverSkills()[0].package_dir! : source.expertSkillPackages()[0].package_dir
  const creations: EngineCreateSessionParams[] = []
  const engine = Object.assign(new EventEmitter(), {
    createSession: async (params: EngineCreateSessionParams) => {
      creations.push(params)
      return { sessionId: 'old', expertId: params.expertId, resources: { revision: params.resourceConfig.revision, state_version: 1, items: [] } }
    },
  }) as unknown as Engine
  const coordinator = new SessionResources({ engine, library, local, models: new ModelRegistry(local, null), resources: source, configSync: null, profileDir,
    closing: () => false, current: s => s === session, find: () => session, activeSessions: () => [], writeState: (s, state) => { Object.assign(s.stored, state) }, broadcast: () => {}, log: () => {} })
  const update = async () => {
    body = createSkillPackage({ name: 'review', description: 'Review code', content: 'Updated instructions' })
    skill.package_sha256 = createHash('sha256').update(body).digest('hex')
    manifest.version = 'v2'
    await source.refresh(['skills', 'experts'])
    coordinator.refreshCatalogs()
  }
  return { source, library, local, profileDir, session, coordinator, dependency, creations, update, downloads: () => downloads }
}

for (const kind of ['private', 'visible', 'local'] as const) {
  test(`restoring an expert reuses its unchanged ${kind} dependency without scanning or refreshing`, async t => {
    const f = await fixture(t, kind)
    assert.equal(f.coordinator.needsPreparation(f.session), false)
    const prepare = t.mock.method(f.source.packages, 'ensure')
    const refresh = t.mock.method(f.library, 'refresh')
    const reads = resourceReads(t, [join(f.profileDir, 'runtime', 'ohmyagent', 'skills'), join(f.profileDir, 'runtime', 'ohmyagent', 'experts')])
    await f.coordinator.prepareSkills(f.session)
    assert.equal(prepare.mock.callCount(), 0, 'intact expert dependencies are reused')
    await f.coordinator.activate(f.session, { model: 'model', modelConfig: { name: 'model', type: 'openai-responses', thinking: { enabled: false } } })
    assert.equal(f.creations.length, 1)
    assert.ok(f.creations[0].resourceConfig.experts.some(expert => expert.id === 'expert' && expert.enabled))
    assert.equal(f.downloads(), 1)
    assert.equal(refresh.mock.callCount(), 0)
    assert.deepEqual(reads, [])
    assert.equal(f.coordinator.needsPreparation(f.session), false)
    assert.deepEqual(f.session.stored.resourcePreferences!.enabled, {}, 'expert dependencies do not become independent selections')
  })
}

test('an expert remembered from an earlier engine instance prepares changed server versions before resuming', async t => {
  const f = await fixture(t, 'private')
  f.session.resourceExpert = f.library.expert('expert')
  await f.update()
  assert.equal(f.coordinator.needsPreparation(f.session), true)
  await f.coordinator.activate(f.session, { model: 'model', modelConfig: { name: 'model', type: 'openai-responses', thinking: { enabled: false } } })
  assert.equal(f.creations.length, 1)
  assert.equal(f.downloads(), 2)
})

test('a restarted library reuses the persisted expert build and rebuilds only changed inputs', async t => {
  const f = await fixture(t, 'private'), original = f.library.expert('expert')!
  const restarted = new ResourceLibrary(f.profileDir, f.local, f.source)
  const reads = resourceReads(t, [f.dependency])
  restarted.refresh()
  assert.equal(restarted.expert('expert')!.version, original.version)
  assert.equal(restarted.stats.packageReads, 0)
  assert.equal(restarted.stats.expertPacks, 0)
  assert.deepEqual(reads, [])
  await f.update()
  await f.source.ensureExpert('expert')
  restarted.refresh()
  assert.notEqual(restarted.expert('expert')!.version, original.version)
  assert.equal(restarted.stats.expertPacks, 1)
  assert.equal(f.downloads(), 2)
  assert.ok(existsSync(join(restarted.expert('expert')!.path, 'expert.json')))
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentApi } from '../server/api.ts'
import { ResourceSync } from './resources.ts'
import { engineDirOf, getMySkills } from '../engines/ohmyagent/config.ts'

test('resource catalogs are independent, retry assets after 304, and never overwrite local skill originals', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-resource-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const hash = 'a'.repeat(64)
  let attempts = 0
  let expertFails = true
  const seen = new Map<string, number>()
  t.mock.method(globalThis, 'fetch', async (value: string, options: RequestInit = {}) => {
    const path = new URL(value).pathname
    seen.set(path, (seen.get(path) ?? 0) + 1)
    if (path === '/skill.zip') {
      attempts++
      return new Response(null, { status: 503 })
    }
    if (path === '/expert.json')
      return expertFails
        ? new Response(null, { status: 503 })
        : Response.json({ expert_id: 'expert', version: 'v1', prompt: 'server prompt', available: true, rules: [], skills: [], providers: [], issues: [] })
    if (new Headers(options.headers).has('if-none-match')) return new Response(null, { status: 304 })
    const kind = path.split('/').at(-1)!
    const data = {
      rules: [{ id: 'rule', name: 'Rule', content: 'team rule', sha256: 'hash', required: true }],
      skills: [{ id: 'skill', name: 'same', description: '', package_sha256: hash, download_path: '/skill.zip' }],
      experts: [{ id: 'expert', name: 'Expert', version: 'v1', manifest_path: '/expert.json', available: true, issues: [] }],
      connectors: [],
    }
    assert.ok(kind in data)
    return Response.json({ version: 'v1', [kind]: data[kind as keyof typeof data] }, { headers: { etag: 'v1' } })
  })
  const resource = new ResourceSync({ profileDir: root, api: new AgentApi('https://server.invalid', async () => 'token') })
  await resource.refresh()
  assert.equal(resource.serverSkills()[0].package_dir, null)
  assert.equal(resource.serverExperts()[0].available, false)
  await resource.refresh()
  assert.equal(attempts, 2)
  assert.equal(seen.get('/expert.json'), 2)
  // 修复下载缓存后，目录仍然 304，下一轮应恢复使用。
  const packageDir = join(root, 'packages', 'skill', hash)
  mkdirSync(packageDir, { recursive: true })
  writeFileSync(join(packageDir, 'SKILL.md'), 'team skill')
  expertFails = false
  await resource.refresh()
  assert.equal(resource.serverSkills()[0].package_dir, packageDir)
  assert.equal(resource.serverExperts()[0].available, true)
  assert.equal(resource.lastError, null)
  const engine = engineDirOf(root)
  mkdirSync(join(engine, 'skills', 'same'), { recursive: true })
  writeFileSync(join(engine, 'skills', 'same', 'SKILL.md'), 'local original')
  resource.materialize(engine, 'my rule', () => undefined)
  assert.equal(readFileSync(join(engine, 'skills', 'same', 'SKILL.md'), 'utf8'), 'local original')
  assert.equal(existsSync(join(engine, 'experts', 'custom', 'expert.json')), true)
  assert.equal(existsSync(join(root, 'monkeyai.db')), false)
  assert.deepEqual(getMySkills(root).map((skill) => skill.name), ['same'])
})

test('ownership survives catalogs, asset hydration and 304 responses for every resource kind', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-resource-ownership-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const hash = 'b'.repeat(64)
  const owners = [
    { id: 'team', ownership_type: 'system', owner_user_id: 'admin', owner_name: 'Team' },
    { id: 'mine', ownership_type: 'user', owner_user_id: 'self', owner_name: 'Me' },
    { id: 'shared', ownership_type: 'user', owner_user_id: 'other', owner_name: 'Colleague' },
  ]
  for (const owner of owners) {
    const dir = join(root, 'packages', owner.id, hash)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'SKILL.md'), 'skill')
  }
  t.mock.method(globalThis, 'fetch', async (value: string, options: RequestInit = {}) => {
    const path = new URL(value).pathname
    if (path.startsWith('/manifest/')) {
      const id = path.split('/').at(-1)!
      return Response.json({ expert_id: id, version: 'v1', prompt: 'role', available: true, rules: [], skills: [], providers: [], issues: [] })
    }
    if (new Headers(options.headers).has('if-none-match')) return new Response(null, { status: 304 })
    const kind = path.split('/').at(-1)!
    const data = {
      rules: owners.map((owner) => ({ ...owner, name: owner.id, content: 'rule', sha256: hash, required: false })),
      skills: owners.map((owner) => ({ ...owner, name: owner.id, description: '', package_sha256: hash, download_path: '/unused.zip' })),
      experts: owners.map((owner) => ({ ...owner, name: owner.id, version: 'v1', manifest_path: '/manifest/' + owner.id, available: true, issues: [] })),
      connectors: owners.map((owner) => ({ ...owner, name: owner.id, provider_id: 'provider', authorization_status: 'authorized', tools: [] })),
    }
    assert.ok(kind in data)
    return Response.json({ version: 'v1', [kind]: data[kind as keyof typeof data] }, { headers: { etag: 'v1' } })
  })
  const resource = new ResourceSync({ profileDir: root, api: new AgentApi('https://server.invalid', async () => 'token') })
  for (let pass = 0; pass < 2; pass++) {
    await resource.refresh()
    for (const list of [resource.serverRules(), resource.serverSkills(), resource.serverExperts(), resource.connectors()]) {
      assert.deepEqual(list.map(({ id, ownership_type, owner_user_id, owner_name }) => ({ id, ownership_type, owner_user_id, owner_name })), owners)
    }
  }
  resource.materialize(engineDirOf(root), '', () => undefined)
  assert.deepEqual(getMySkills(root), [])
})

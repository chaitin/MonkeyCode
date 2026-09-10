import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentApi } from '../server/api.ts'
import { ResourceSync } from './resources.ts'
import { engineDirOf, getMySkills } from '../engines/ohmyagent/config.ts'

test('read-only skill instructions use visible resource IDs and reject missing, revoked or unsafe cached files', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-skill-content-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const hash = 'c'.repeat(64)
  let visible = true
  const rows = ['team', 'shared'].map((id) => ({
    id,
    name: 'same-name',
    description: 'Instructions',
    ownership_type: id === 'team' ? 'system' : 'user',
    owner_user_id: 'another-user',
    package_sha256: hash,
    download_path: '/unused.zip',
  }))
  for (const row of rows) {
    const directory = join(root, 'packages', row.id, hash)
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'SKILL.md'), `---\r\nname: same-name\r\ndescription: Instructions\r\n---\r\n\r\n# ${row.id} instructions\r\n`)
  }
  t.mock.method(globalThis, 'fetch', async (value: string) => {
    const kind = new URL(value).pathname.split('/').at(-1)!
    assert.ok(['rules', 'skills', 'experts', 'connectors'].includes(kind), 'Reading instructions must not call owner-only endpoints')
    return Response.json({ version: visible ? 'v1' : 'v2', [kind]: kind === 'skills' && visible ? rows : [] })
  })
  const resource = new ResourceSync({ profileDir: root, api: new AgentApi('https://server.invalid', async () => 'token') })
  await resource.refresh()
  assert.deepEqual(resource.skillContent('team'), { content: '# team instructions' })
  assert.deepEqual(resource.skillContent('shared'), { content: '# shared instructions' })
  assert.throws(() => resource.skillContent('same-name'), /skill_not_found/)
  assert.throws(() => resource.skillContent('../team'), /skill_not_found/)
  const path = join(root, 'packages', 'team', hash, 'SKILL.md')
  rmSync(path)
  assert.throws(() => resource.skillContent('team'), /skill_content_unavailable/)
  if (process.platform !== 'win32') {
    const external = join(root, 'private.md')
    writeFileSync(external, 'Private data')
    symlinkSync(external, path)
    assert.throws(() => resource.skillContent('team'), /skill_content_unavailable/)
    rmSync(path)
  }
  writeFileSync(path, 'x'.repeat(512 * 1024 + 1))
  assert.throws(() => resource.skillContent('team'), /skill_content_too_large/)
  visible = false
  await resource.refresh()
  assert.throws(() => resource.skillContent('shared'), /skill_not_found/)
})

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
  assert.deepEqual(
    getMySkills(root).map((skill) => skill.name),
    ['same'],
  )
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
  const sharedUsers = [{ id: 'recipient', name: 'Recipient', email: 'recipient@example.test' }]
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
    const entries = owners.map((owner) => ({ ...owner, ...(owner.id === 'mine' ? { shared_users: sharedUsers } : {}) }))
    const data = {
      rules: entries.map((owner) => ({ ...owner, name: owner.id, content: 'rule', sha256: hash, required: false })),
      skills: entries.map((owner) => ({ ...owner, name: owner.id, description: '', package_sha256: hash, download_path: '/unused.zip' })),
      experts: entries.map((owner) => ({ ...owner, name: owner.id, version: 'v1', manifest_path: '/manifest/' + owner.id, available: true, issues: [] })),
      connectors: entries.map((owner) => ({ ...owner, name: owner.id, provider_id: 'provider', authorization_status: 'authorized', tools: [] })),
    }
    assert.ok(kind in data)
    return Response.json({ version: 'v1', [kind]: data[kind as keyof typeof data] }, { headers: { etag: 'v1' } })
  })
  const resource = new ResourceSync({ profileDir: root, api: new AgentApi('https://server.invalid', async () => 'token') })
  for (let pass = 0; pass < 2; pass++) {
    await resource.refresh()
    for (const list of [resource.serverRules(), resource.serverSkills(), resource.serverExperts(), resource.connectors()]) {
      assert.deepEqual(
        list.map(({ id, ownership_type, owner_user_id, owner_name }) => ({ id, ownership_type, owner_user_id, owner_name })),
        owners,
      )
      assert.deepEqual(list.find((item) => item.id === 'mine')?.shared_users, sharedUsers)
      assert.equal(list.find((item) => item.id === 'shared')?.shared_users, undefined)
    }
  }
  resource.materialize(engineDirOf(root), '', () => undefined)
  assert.deepEqual(getMySkills(root), [])
})

test('expert-only skill packages are downloaded, retried after 304, materialized and removed with their expert', async (t) => {
  const { createHash } = await import('node:crypto')
  const { createSkillPackage } = await import('../store/skill-package.ts')
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-expert-skill-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bytes = createSkillPackage({ name: 'expert-skill', description: 'Private to an expert', content: 'Expert-only instructions.' })
  const hash = createHash('sha256').update(bytes).digest('hex')
  let fail = true,
    removed = false,
    attempts = 0
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit = {}) => {
    const path = new URL(url).pathname
    if (path === '/api/v1/experts/expert/skills/private/package') {
      attempts++
      return fail ? new Response(null, { status: 503 }) : new Response(new Uint8Array(bytes))
    }
    if (path === '/api/v1/experts/expert/manifest')
      return Response.json({
        expert_id: 'expert',
        name: 'Expert',
        version: 'v1',
        prompt: 'Use the private skill.',
        available: true,
        rules: [],
        skills: [
          { id: 'private', name: 'expert-skill', description: 'Private to an expert', package_sha256: hash, download_path: '/api/v1/experts/expert/skills/private/package' },
        ],
        providers: [],
        issues: [],
      })
    if (!removed && new Headers(options.headers).has('if-none-match')) return new Response(null, { status: 304 })
    const kind = path.split('/').at(-1)!
    return Response.json(
      {
        version: removed ? 'v2' : 'v1',
        [kind]:
          kind === 'experts' && !removed ? [{ id: 'expert', name: 'Expert', version: 'v1', manifest_path: '/api/v1/experts/expert/manifest', available: true, issues: [] }] : [],
      },
      { headers: { etag: removed ? 'v2' : 'v1' } },
    )
  })
  const sync = new ResourceSync({ profileDir: root, api: new AgentApi('https://server.invalid', async () => 'token') })
  await sync.refresh()
  assert.equal(sync.serverExperts()[0].available, false)
  fail = false
  await sync.refresh()
  assert.equal(attempts, 2)
  assert.equal(sync.serverExperts()[0].available, true)
  assert.deepEqual(sync.serverSkills(), [], 'an expert grant does not become a standalone personal skill')
  const engine = engineDirOf(root)
  sync.materialize(engine, '', () => undefined)
  assert.match(readFileSync(join(engine, 'skills', 'expert-skill', 'SKILL.md'), 'utf8'), /Expert-only instructions/)
  assert.deepEqual(JSON.parse(readFileSync(join(engine, 'experts', 'custom', 'expert.json'), 'utf8')).skills, ['expert-skill'])
  removed = true
  await sync.refresh()
  sync.materialize(engine, '', () => undefined)
  assert.equal(existsSync(join(engine, 'skills', 'expert-skill')), false)
  assert.equal(existsSync(join(engine, 'experts', 'custom', 'expert.json')), false)
  assert.equal(existsSync(join(root, 'packages', 'private', hash)), false)
})

test('oversized downloads stop reading before an archive is materialized', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-large-skill-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let cancelled = false
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const path = new URL(url).pathname
    if (path === '/large.zip')
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(20 * 1024 * 1024 + 1))
          },
          cancel() {
            cancelled = true
          },
        }),
      )
    const kind = path.split('/').at(-1)!
    return Response.json({
      version: 'v1',
      [kind]: kind === 'skills' ? [{ id: 'large', name: 'large', description: 'Large', package_sha256: 'a'.repeat(64), download_path: '/large.zip' }] : [],
    })
  })
  const sync = new ResourceSync({ profileDir: root, api: new AgentApi('https://server.invalid', async () => 'token') })
  await sync.refresh()
  assert.equal(cancelled, true)
  assert.equal(sync.serverSkills()[0].package_dir, null)
  assert.match(sync.lastError!, /20 MiB/)
})

test('expert MCP allowlists use the same short, distinct connector identities as session configuration', async (t) => {
  const { connectorName } = await import('./resources.ts')
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-expert-mcp-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const first = '11111111-1111-4111-8111-111111111111',
    second = '11111111-1111-4111-8111-111111111112'
  const connector = (id: string, authorization_status = 'authorized') => ({
    id,
    name: 'Same display name',
    provider_id: 'provider',
    authorization_status,
    capabilities: ['invoke'],
    mcp_gateway: { url: `https://server.invalid/mcp/connectors/${id}`, transport: 'streamable_http', authentication: 'api_key', required_scope: 'mcp:invoke' },
    tools: [{ name: 'read' }, { name: 'write' }, { name: 'delete' }],
  })
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const path = new URL(url).pathname
    if (path === '/manifest')
      return Response.json({
        expert_id: 'expert',
        name: 'Expert',
        version: 'v1',
        prompt: 'Use allowed tools.',
        available: true,
        rules: [],
        skills: [],
        issues: [],
        providers: [
          { provider_id: 'provider', tool_allowlist: ['read', 'write'], tool_denylist: ['write'], connectors: [connector(first), connector(second, 'authorization_required')] },
        ],
      })
    const kind = path.split('/').at(-1)!
    return Response.json({
      version: 'v1',
      [kind]: kind === 'experts' ? [{ id: 'expert', name: 'Expert', version: 'v1', manifest_path: '/manifest', available: true, issues: [] }] : [],
    })
  })
  const sync = new ResourceSync({ profileDir: root, api: new AgentApi('https://server.invalid', async () => 'token') })
  await sync.refresh()
  sync.materialize(engineDirOf(root), '', () => undefined)
  const expert = JSON.parse(readFileSync(join(engineDirOf(root), 'experts', 'custom', 'expert.json'), 'utf8'))
  assert.deepEqual(expert.mcp_tools, [`${connectorName(first)}/read`])
  assert.notEqual(connectorName(first), connectorName(second), 'common UUID prefixes must never merge two connectors')
  assert.match(connectorName(first), /^[a-z0-9]{1,26}$/)
  assert.ok(`mcp__${connectorName(first)}__docparse_get_parse_result`.length <= 64)
})

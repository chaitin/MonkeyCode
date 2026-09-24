import { installSkill } from '../test-helpers/skills.ts'
import { expertSkillFolder, resourceFolder, resourceRoot } from '../store/resource-paths.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentApi } from '../server/api.ts'
import { ResourceSync } from './resources.ts'
import { getMySkills } from '../engines/ohmyagent/config.ts'
import { ResourceLibrary } from './resource-library.ts'
import { LocalConfig } from '../store/local-config.ts'
import { createSkillPackage } from '../store/skill-package.ts'
import { BUILTIN_DESIGN_EXPERT_ID } from '../builtin/design-expert-resource.ts'

function prepare(root: string, source: ResourceSync) {
  const execution = new ResourceLibrary(root, new LocalConfig(root, Buffer.alloc(32)), source)
  execution.refresh()
  return execution
}

test('skill tags use the dedicated endpoint, coalesce requests, and revalidate their cached ETag', async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-skill-tags-'))
  let finish!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { finish = resolve })
  const requests: (string | null)[] = []
  let invalid = false, partial = false
  t.mock.method(globalThis, 'fetch', async (value: string, options: RequestInit) => {
    assert.equal(new URL(value).pathname, '/api/v1/skills/tags')
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer token')
    requests.push(new Headers(options.headers).get('if-none-match'))
    if (requests.length === 1) return pending
    if (invalid) return Response.json({ version: 'bad', tags: null }, { headers: { etag: '"bad"' } })
    if (partial) return Response.json({ version: 'partial', tags: [{ id: 'tag', name: 'One' }, { id: 'tag', name: 'Duplicate' }, { id: 'blank', name: ' ' }, null, { id: 'two', name: 'Two' }] }, { headers: { etag: '"partial"' } })
    return new Response(null, { status: 304 })
  })
  const resource = new ResourceSync({ profileDir: root, userId: 'owner', api: new AgentApi('https://server.invalid', async () => 'token') })
  t.after(() => { resource.stop(); rmSync(root, { recursive: true, force: true }) })
  const first = resource.skillTags(), second = resource.skillTags()
  const result = { version: 'tags-v1', tags: [{ id: 'tag', name: 'API tag' }] }
  finish(Response.json(result, { headers: { etag: '"tags-v1"' } }))
  assert.deepEqual(await Promise.all([first, second]), [result, result])
  assert.deepEqual(requests, [null])
  assert.deepEqual(await resource.skillTags(), result)
  assert.deepEqual(requests, [null, '"tags-v1"'])
  invalid = true
  await assert.rejects(resource.skillTags(), /Invalid skill tags/)
  invalid = false
  assert.deepEqual(await resource.skillTags(), result)
  assert.equal(requests.at(-1), '"tags-v1"', 'invalid tag data must not replace the cache')
  partial = true
  assert.deepEqual(await resource.skillTags(), { version: 'partial', tags: [{ id: 'tag', name: 'One' }, { id: 'two', name: 'Two' }] }, 'one malformed or duplicate tag drops only itself')
})

test('one malformed catalog row drops only itself, is logged once, and never relaxes package integrity', async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-resource-rows-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const hash = 'b'.repeat(64)
  const skill = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: id, description: id, ownership_type: 'system', package_sha256: hash, download_path: '/package/' + id, ...extra })
  const data: Record<string, unknown[]> = {
    rules: [{ id: 'nameless', content: 'x', sha256: 'h', required: false }, { id: 'rule', name: 'Rule', content: 'x', sha256: 'h', required: true }],
    skills: [skill('plain', { description: undefined }), skill('tagged', { tags: [{ id: 't', name: 'Tag' }, { id: 7 }] }), skill('tampered', { package_sha256: 'nope' }), skill('escape', { download_path: '//evil.invalid/x' })],
    experts: [],
    connectors: [{ id: 'future', name: 'Future', capabilities: ['invoke'], authorization_status: 'not_required', mcp_gateway: { url: 'https://mcp.invalid', transport: 'websocket', authentication: 'api_key', required_scope: 'mcp:invoke' } }],
  }
  t.mock.method(globalThis, 'fetch', async (value: string) => {
    const kind = new URL(value).pathname.split('/').at(-1)!
    return Response.json({ version: 'v1', [kind]: data[kind] })
  })
  const logs: string[] = []
  const resource = new ResourceSync({ userId: 'self', profileDir: root, api: new AgentApi('https://server.invalid', async () => 'token'), log: line => logs.push(line) })
  t.after(() => resource.stop())
  await resource.refresh()
  await resource.refresh()
  assert.deepEqual(resource.serverRules().map(r => r.id), ['rule'])
  assert.deepEqual(resource.serverSkills().map(s => [s.id, s.description, s.tags]), [['plain', '', []], ['tagged', 'tagged', [{ id: 't', name: 'Tag' }]]], 'optional fields default and malformed tags drop alone')
  assert.deepEqual(Object.values(resource.status()).map(s => s.error), [null, null, null, null])
  assert.deepEqual(logs.sort(), [
    '技能 tagged 的部分标签格式无效，已忽略',
    '资源目录跳过 rules nameless：name',
    '资源目录跳过 skills escape：download_path',
    '资源目录跳过 skills tampered：package_sha256',
    '连接器 future 不可调用：transport websocket',
  ], 'each problem is reported once across refreshes')
})

test('a legacy cache containing only page one cannot mark the rules catalog complete', async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-partial-rules-cache-'))
  const folder = join(resourceRoot(root), 'rules')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, '.directory.json'), JSON.stringify({ version: 'page-one', total_count: 201, page: 1, page_size: 20, rules: [{ id: 'first', name: 'First', content: 'Only one rule', sha256: 'hash', required: true }] }))
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
  const resources = new ResourceSync({ profileDir: root, userId: 'owner', api: new AgentApi('https://server.invalid', async () => 'token') })
  t.after(() => { resources.stop(); rmSync(root, { recursive: true, force: true }) })
  await resources.refresh(['rules'])
  assert.equal(resources.rulesReady(), false)
  assert.deepEqual(resources.serverRules(), [])
})

test('read-only skill instructions use visible resource IDs and reject missing, revoked or unsafe cached files', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-skill-content-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const hash = 'c'.repeat(64)
  let visible = true, downloads = 0
  const rows = ['team', 'shared'].map((id) => ({
    id,
    name: 'same-name',
    description: 'Instructions',
    ownership_type: id === 'team' ? 'system' : 'user',
    user: { id: 'another-user', name: 'Owner' },
    package_sha256: hash,
    download_path: '/unused.zip',
  }))
  for (const row of rows) {
    const directory = join(resourceFolder(root, 'skills', row.id === 'team' ? 'team' : 'shared', row.id), hash)
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'SKILL.md'), `---\r\nname: same-name\r\ndescription: Instructions\r\n---\r\n\r\n# ${row.id} instructions\r\n`)
  }
  t.mock.method(globalThis, 'fetch', async (value: string) => {
    if (new URL(value).pathname === '/unused.zip') { downloads++; return new Response(null, { status: 404 }) }
    const kind = new URL(value).pathname.split('/').at(-1)!
    assert.ok(['rules', 'skills', 'experts', 'connectors'].includes(kind), 'Reading instructions must not call owner-only endpoints')
    return Response.json({ version: visible ? 'v1' : 'v2', [kind]: kind === 'skills' && visible ? rows : [] })
  })
  const resource = new ResourceSync({ userId: 'self', profileDir: root, api: new AgentApi('https://server.invalid', async () => 'token') })
  t.after(() => resource.stop())
  await resource.refresh()
  if (visible) await Promise.all(rows.map(row => resource.ensureSkill(row.id)))
  assert.deepEqual(await resource.skillContent('team'), { content: '# team instructions' })
  assert.deepEqual(await resource.skillContent('shared'), { content: '# shared instructions' })
  await assert.rejects(() => resource.skillContent('same-name'), /skill_not_found/)
  await assert.rejects(() => resource.skillContent('../team'), /skill_not_found/)
  const path = join(resourceFolder(root, 'skills', 'team', 'team'), hash, 'SKILL.md')
  rmSync(path)
  await assert.rejects(() => resource.skillContent('team'), /skill_content_unavailable/)
  assert.equal(downloads, 1, 'missing cached instructions trigger preparation of this skill only')
  if (process.platform !== 'win32') {
    const external = join(root, 'private.md')
    writeFileSync(external, 'Private data')
    symlinkSync(external, path)
    await assert.rejects(() => resource.skillContent('team'), /skill_content_unavailable/)
    rmSync(path)
  }
  writeFileSync(path, 'x'.repeat(512 * 1024 + 1))
  await assert.rejects(() => resource.skillContent('team'), /skill_content_too_large/)
  visible = false
  await resource.refresh()
  if (visible) await Promise.all(rows.map(row => resource.ensureSkill(row.id)))
  await assert.rejects(() => resource.skillContent('shared'), /skill_not_found/)
})

test('opening uncached skill details prepares only that package, coalesces reads and preserves default choices', { timeout: 5000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-skill-preview-'))
  const body = createSkillPackage({ name: 'review', description: 'Review code', content: '# Review instructions' })
  const hash = createHash('sha256').update(body).digest('hex')
  const rows = ['review', 'unopened'].map(id => ({ id, name: id, description: 'Review code', ownership_type: 'system', package_sha256: hash, download_path: '/packages/' + id }))
  let release!: () => void, entered!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { entered = resolve })
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (value: string) => {
    const path = new URL(value).pathname
    requests.push(path)
    if (path === '/api/v1/skills') return Response.json({ version: 'v1', skills: rows })
    if (path === '/packages/review') { entered(); await gate; return new Response(new Uint8Array(body)) }
    assert.fail('Unexpected preview request: ' + path)
  })
  const resource = new ResourceSync({ userId: 'self', profileDir: root, api: new AgentApi('https://server.invalid', async () => 'token') })
  t.after(() => { release(); resource.stop(); rmSync(root, { recursive: true, force: true }) })
  const local = new LocalConfig(root, Buffer.alloc(32)), defaults = local.resourcePreferences()
  await resource.refresh(['skills'])
  assert.deepEqual(requests, ['/api/v1/skills'], 'browsing the catalog does not download')
  const first = resource.skillContent('review'), second = resource.skillContent('review')
  await started
  await resource.refresh(['skills']) // Replace catalog rows while the shared download is pending.
  release()
  assert.deepEqual(await Promise.all([first, second]), [{ content: '# Review instructions' }, { content: '# Review instructions' }])
  assert.deepEqual(await resource.skillContent('review'), { content: '# Review instructions' })
  assert.equal(requests.filter(path => path.startsWith('/packages/')).length, 1)
  assert.equal(resource.serverSkills().find(skill => skill.id === 'unopened')!.package_dir, null)
  const library = prepare(root, resource)
  assert.deepEqual(local.resourcePreferences(), defaults)
  assert.deepEqual(library.capturePreferences().enabled, defaults.enabled)
  assert.deepEqual(library.configuration(1, undefined).skills, [], 'previewing must not enable the skill for execution')
  rmSync(resource.serverSkills().find(skill => skill.id === 'review')!.package_dir!, { recursive: true })
  assert.deepEqual(await resource.skillContent('review'), { content: '# Review instructions' })
  assert.equal(requests.filter(path => path.startsWith('/packages/')).length, 2, 'an evicted cache can be prepared again')
})

test('detail preparation fails safely when visibility or package version changes during download', async t => {
  for (const change of ['revoked', 'updated']) await t.test(change, { timeout: 5000 }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'monkeyai-skill-preview-race-'))
    const body = createSkillPackage({ name: 'review', description: 'Review code', content: 'Old instructions' })
    const hash = createHash('sha256').update(body).digest('hex')
    let changed = false, release!: () => void, entered!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const started = new Promise<void>(resolve => { entered = resolve })
    t.mock.method(globalThis, 'fetch', async (value: string) => {
      const path = new URL(value).pathname
      if (path === '/api/v1/skills') return Response.json({ version: changed ? 'v2' : 'v1', skills: changed && change === 'revoked' ? [] : [{ id: 'review', name: 'review', description: 'Review code', ownership_type: 'system', package_sha256: changed ? 'd'.repeat(64) : hash, download_path: '/package' }] })
      assert.equal(path, '/package')
      entered(); await gate
      return new Response(new Uint8Array(body))
    })
    const resource = new ResourceSync({ userId: 'self', profileDir: root, api: new AgentApi('https://server.invalid', async () => 'token') })
    t.after(() => { release(); resource.stop(); rmSync(root, { recursive: true, force: true }) })
    await resource.refresh(['skills'])
    const rejected = assert.rejects(resource.skillContent('review'), /skill_content_unavailable/)
    await started
    changed = true
    await resource.refresh(['skills'])
    release()
    await rejected
    assert.ok(resource.serverSkills().every(skill => !skill.package_dir))
    assert.equal(existsSync(join(resourceFolder(root, 'skills', 'team', 'review'), hash)), false)
  })
})

test('a failed detail download returns a safe error and a later detail request retries that package', { timeout: 5000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-skill-preview-retry-'))
  const body = createSkillPackage({ name: 'review', description: 'Review code', content: 'Recovered instructions' })
  const hash = createHash('sha256').update(body).digest('hex')
  let downloads = 0
  t.mock.method(globalThis, 'fetch', async (value: string) => {
    const path = new URL(value).pathname
    if (path === '/api/v1/skills') return Response.json({ version: 'v1', skills: [{ id: 'review', name: 'review', description: 'Review code', ownership_type: 'system', package_sha256: hash, download_path: '/package' }] })
    assert.equal(path, '/package')
    return ++downloads === 1 ? new Response(null, { status: 404 }) : new Response(new Uint8Array(body))
  })
  const resource = new ResourceSync({ userId: 'self', profileDir: root, api: new AgentApi('https://server.invalid', async () => 'token') })
  t.after(() => { resource.stop(); rmSync(root, { recursive: true, force: true }) })
  await resource.refresh(['skills'])
  await assert.rejects(resource.skillContent('review'), { message: 'skill_content_unavailable' })
  assert.deepEqual(await resource.skillContent('review'), { content: 'Recovered instructions' })
  assert.equal(downloads, 2)
})

test('catalogs never download packages; explicit preparation retries after 304 and preserves local originals', async (t) => {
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
        : Response.json({ expert_id: 'expert', version: 'v1', prompt: 'server prompt', available: true, rules: [], skills: [], connectors: [], issues: [] })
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
  const resource = new ResourceSync({ userId: 'self', profileDir: root, api: new AgentApi('https://server.invalid', async () => 'token') })
  await resource.refresh()
  assert.equal(resource.serverSkills()[0].package_dir, null)
  assert.equal(resource.serverExperts()[0].prepared, false)
  await resource.refresh()
  assert.equal(attempts, 0)
  assert.equal(seen.get('/expert.json'), undefined)
  await assert.rejects(resource.ensureSkill('skill'), /503/)
  await assert.rejects(resource.ensureExpert('expert'), /503/)
  // 修复下载缓存后，目录仍然 304，下一轮应恢复使用。
  const packageDir = join(resourceFolder(root, 'skills', 'team', 'skill'), hash)
  mkdirSync(packageDir, { recursive: true })
  writeFileSync(join(packageDir, 'SKILL.md'), '---\nname: same\ndescription: Team skill\n---\nteam skill')
  expertFails = false
  await resource.refresh()
  await resource.ensureSkill('skill')
  await resource.ensureExpert('expert')
  assert.equal(resource.serverSkills()[0].package_dir, packageDir)
  assert.equal(resource.serverExperts()[0].available, true)
  assert.equal(resource.lastError, null)
  const original = join(installSkill(root, '---\nname: same\ndescription: Local skill\n---\nlocal original').path, 'SKILL.md')
  const execution = prepare(root, resource)
  assert.match(readFileSync(original, 'utf8'), /local original/)
  assert.equal(existsSync(join(execution.experts[0].path, 'expert.json')), true)
  assert.equal(execution.skills.length, 2, 'same-name sources remain separate resources')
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
    { id: 'team', ownership_type: 'system', user: { id: 'admin', name: 'Team' } },
    { id: 'mine', ownership_type: 'user', user: { id: 'self', name: 'Me' } },
    { id: 'shared', ownership_type: 'user', user: { id: 'other', name: 'Colleague' } },
  ]
  const sharedUsers = [{ id: 'recipient', name: 'Recipient', email: 'recipient@example.test' }]
  for (const owner of owners) {
    const dir = join(resourceFolder(root, 'skills', owner.id as 'team' | 'mine' | 'shared', owner.id), hash)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'SKILL.md'), 'skill')
  }
  t.mock.method(globalThis, 'fetch', async (value: string, options: RequestInit = {}) => {
    const path = new URL(value).pathname
    if (path.startsWith('/manifest/')) {
      const id = path.split('/').at(-1)!
      return Response.json({ expert_id: id, version: 'v1', prompt: 'role', available: true, rules: [], skills: [], connectors: [], issues: [] })
    }
    if (new Headers(options.headers).has('if-none-match')) return new Response(null, { status: 304 })
    const kind = path.split('/').at(-1)!
    const entries = owners.map((owner) => ({ ...owner, ...(owner.id === 'mine' ? { shared_users: sharedUsers } : {}) }))
    const data = {
      rules: entries.map((owner) => ({ ...owner, name: owner.id, content: 'rule', sha256: hash, required: false })),
      skills: entries.map((owner) => ({ ...owner, name: owner.id, description: '', package_sha256: hash, download_path: '/unused.zip' })),
      experts: entries.map((owner) => ({ ...owner, name: owner.id, version: 'v1', manifest_path: '/manifest/' + owner.id, available: true, issues: [] })),
      connectors: entries.map((owner) => ({ ...owner, name: owner.id, description: 'Connect ' + owner.id, authorization_mode: 'none', capabilities: ['catalog', 'invoke'], authorization_status: 'not_required', tools: [] })),
    }
    assert.ok(kind in data)
    return Response.json({ version: 'v1', [kind]: data[kind as keyof typeof data] }, { headers: { etag: 'v1' } })
  })
  const resource = new ResourceSync({ userId: 'self', profileDir: root, api: new AgentApi('https://server.invalid', async () => 'token') })
  for (let pass = 0; pass < 2; pass++) {
    await resource.refresh()
    assert.deepEqual(resource.connectors().map(connector => connector.description), ['Connect team', 'Connect mine', 'Connect shared'], 'connector descriptions survive initial sync and a 304 refresh')
    for (const list of [resource.serverRules(), resource.serverSkills(), resource.serverExperts(), resource.connectors()]) {
      assert.deepEqual(
        list.map(({ id, ownership_type, user }) => ({ id, ownership_type, user })),
        owners.map(({ id, ownership_type, user }) => ({ id, ownership_type, user })),
      )
      assert.deepEqual(list.map(item => item.scope), ['team', 'mine', 'shared'])
      assert.ok(list.every(item => item.origin === 'server'))
      assert.deepEqual(list.find((item) => item.id === 'mine')?.shared_users, sharedUsers)
      assert.equal(list.find((item) => item.id === 'shared')?.shared_users, undefined)
    }
  }
  prepare(root, resource)
  assert.deepEqual(getMySkills(root), [])
})

test('expert-only packages prepare on demand, retry after 304, and are removed with their expert', async (t) => {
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
        connectors: [],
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
  const sync = new ResourceSync({ userId: 'self', profileDir: root, api: new AgentApi('https://server.invalid', async () => 'token') })
  await sync.refresh()
  assert.equal(attempts, 0)
  assert.equal(sync.serverExperts()[0].prepared, false)
  await assert.rejects(sync.ensureExpert('expert'), /503/)
  fail = false
  await sync.refresh()
  await sync.ensureExpert('expert')
  assert.equal(attempts, 2)
  assert.equal(sync.serverExperts()[0].available, true)
  assert.deepEqual(sync.serverSkills(), [], 'an expert grant does not become a standalone personal skill')
  const execution = prepare(root, sync)
  const expertPath = execution.experts.find(expert => expert.id === 'expert')!.path
  const privateSkillPath = sync.expertSkillPackages()[0].package_dir
  assert.equal(privateSkillPath, join(expertSkillFolder(root, 'team', 'expert', 'private'), hash))
  assert.match(readFileSync(join(expertPath, 'skills', '0', 'SKILL.md'), 'utf8'), /Expert-only instructions/)
  assert.deepEqual(JSON.parse(readFileSync(join(expertPath, 'expert.json'), 'utf8')).skills, [{ path: 'skills/0' }])
  removed = true
  await sync.refresh()
  execution.refresh()
  assert.deepEqual(execution.experts.map(expert => expert.id), [BUILTIN_DESIGN_EXPERT_ID])
  assert.equal(existsSync(expertPath), false)
  assert.equal(existsSync(privateSkillPath), false)
})

test('experts reuse independently visible skill versions while private dependencies stay under their expert', async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-expert-shared-cache-'))
  const data = ['shared', 'private'].map(id => {
    const bytes = createSkillPackage({ name: id, description: id + ' skill', content: id + ' instructions' })
    return { bytes, skill: { id, name: id, description: id + ' skill', ownership_type: 'system', package_sha256: createHash('sha256').update(bytes).digest('hex'), download_path: '/package/' + id } }
  })
  const downloads: string[] = []
  t.mock.method(globalThis, 'fetch', async (value: string) => {
    const path = new URL(value).pathname
    const asset = data.find(item => item.skill.download_path === path)
    if (asset) { downloads.push(asset.skill.id); return new Response(new Uint8Array(asset.bytes)) }
    if (path === '/manifest') return Response.json({ expert_id: 'expert', version: 'v1', prompt: 'Use both skills', available: true, rules: [], skills: data.map(item => item.skill), connectors: [], issues: [] })
    const kind = path.split('/').at(-1)!
    return Response.json({ version: 'v1', [kind]: kind === 'skills' ? [data[0].skill] : kind === 'experts' ? [{ id: 'expert', name: 'Expert', version: 'v1', manifest_path: '/manifest', available: true, issues: [] }] : [] })
  })
  const resources = new ResourceSync({ profileDir: root, userId: 'owner', api: new AgentApi('https://server.invalid', async () => 'token') })
  t.after(() => { resources.stop(); rmSync(root, { recursive: true, force: true }) })
  await resources.refresh()
  assert.deepEqual(downloads, [])
  await resources.ensureSkill('shared')
  const shared = resources.serverSkills()[0].package_dir
  await resources.ensureExpert('expert')
  assert.deepEqual(downloads, ['shared', 'private'])
  assert.equal(resources.expertSkillPackages().find(skill => skill.id === 'shared')!.package_dir, shared)
  assert.equal(resources.expertSkillPackages().find(skill => skill.id === 'private')!.package_dir, join(expertSkillFolder(root, 'team', 'expert', 'private'), data[1].skill.package_sha256))
  assert.equal(existsSync(expertSkillFolder(root, 'team', 'expert', 'shared')), false)
  assert.deepEqual(resources.serverSkills().map(skill => skill.id), ['shared'])
  const library = prepare(root, resources)
  assert.equal(library.experts[0].error, undefined)
  assert.equal(library.experts[0].skills.length, 2)
  assert.deepEqual(library.capturePreferences().enabled, {})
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
  const sync = new ResourceSync({ userId: 'self', profileDir: root, api: new AgentApi('https://server.invalid', async () => 'token') })
  await sync.refresh()
  await assert.rejects(sync.ensureSkill('large'), /20 MiB/)
  assert.equal(cancelled, true)
  assert.equal(sync.serverSkills()[0].package_dir, null)
  assert.match(sync.packages.states()[0].errorCode!, /20 MiB/)
  assert.equal(sync.lastError, null)
})

test('experts sharing a dependency ID keep their separately granted skill versions', async t => {
  const { createHash } = await import('node:crypto')
  const { createSkillPackage } = await import('../store/skill-package.ts')
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-expert-private-versions-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const packages = ['team-expert', 'shared-expert'].map(id => {
    const bytes = createSkillPackage({ name: 'private-skill', description: 'Private instructions', content: id + ' instructions' })
    return { id, bytes, version: createHash('sha256').update(bytes).digest('hex') }
  })
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const path = new URL(url).pathname
    const asset = packages.find(p => path === '/package/' + p.id)
    if (asset) return new Response(new Uint8Array(asset.bytes))
    const expert = packages.find(p => path === '/manifest/' + p.id)
    if (expert) return Response.json({ expert_id: expert.id, version: 'v1', prompt: 'Use your private instructions', available: true, rules: [], connectors: [], issues: [], skills: [
      { id: 'same-private-id', name: 'private-skill', description: 'Private instructions', package_sha256: expert.version, download_path: '/package/' + expert.id },
    ] })
    const kind = path.split('/').at(-1)!
    return Response.json({ version: 'v1', [kind]: kind === 'experts' ? packages.map((p, index) => ({ id: p.id, name: p.id, ownership_type: index ? 'user' : 'system', user: { id: 'other', name: 'Colleague' }, version: 'v1', manifest_path: '/manifest/' + p.id, available: true, issues: [] })) : [] })
  })
  const sync = new ResourceSync({ userId: 'self', profileDir: root, api: new AgentApi('https://server.invalid', async () => 'token') })
  await sync.refresh()
  for (const expert of sync.serverExperts()) await sync.ensureExpert(expert.id)
  const library = prepare(root, sync)
  const granted = library.experts.filter(expert => packages.some(item => item.id === expert.id))
  assert.deepEqual(granted.map(e => e.scope), ['team', 'shared'])
  assert.deepEqual(library.skills, [], 'expert-only grants never become standalone skills')
  for (const expert of granted) {
    assert.equal(sync.expertSkillPackages().find(skill => skill.expert_id === expert.id)!.package_dir, join(expertSkillFolder(root, expert.scope!, expert.id, 'same-private-id'), packages.find(p => p.id === expert.id)!.version))
    const markdown = readFileSync(join(expert.path, 'skills/0/SKILL.md'), 'utf8')
    assert.ok(markdown.includes(expert.id + ' instructions'))
    assert.ok(!markdown.includes(packages.find(p => p.id !== expert.id)!.id + ' instructions'))
  }
})

test('direct expert connector filters constrain the credential gateway and empty scopes never become unrestricted', async t => {
  const { connectorName } = await import('./resources.ts')
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-expert-mcp-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const id = '11111111-1111-4111-8111-111111111111'
  let revoked = false, empty = false
  const connector = () => ({ id, name: 'Tool', authorization_mode: 'centralized', authorization_status: revoked ? 'authorization_required' : 'authorized', capabilities: ['catalog', 'invoke'],
    credential_id: '22222222-2222-4222-8222-222222222222',
    mcp_gateway: { url: `https://server.invalid/mcp/connectors/${id}/credentials/22222222-2222-4222-8222-222222222222`, transport: 'streamable_http', authentication: 'api_key', required_scope: 'mcp:invoke' }, tools: [{ name: 'read' }, { name: 'write' }, { name: 'delete' }] })
  const manifest = () => ({ expert_id: 'expert', name: 'Expert', version: 'v1', prompt: 'Use allowed tools.', available: true, rules: [], skills: [], issues: [], connectors: [{ ...connector(), required: false, tool_allowlist: ['read', 'write'], tool_denylist: ['write'], tools: empty ? [] : [{ name: 'read' }] }] })
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const path = new URL(url).pathname
    if (path === '/manifest') return Response.json(manifest())
    if (path === '/api/v1/resources/resolve') return Response.json({ ...manifest(), connectors: revoked ? [] : manifest().connectors })
    const kind = path.split('/').at(-1)!
    return Response.json({ version: 'v1', [kind]: kind === 'experts' ? [{ id: 'expert', name: 'Expert', version: 'v1', manifest_path: '/manifest', available: true, issues: [] }] : kind === 'connectors' ? [connector()] : [] })
  })
  const sync = new ResourceSync({ userId: 'self', profileDir: root, api: new AgentApi('https://server.invalid', async () => 'token') })
  await sync.refresh()
  for (const expert of sync.serverExperts()) await sync.ensureExpert(expert.id)
  const execution = prepare(root, sync), activeExpert = execution.experts[0], prefs = execution.capturePreferences(activeExpert)
  const expert = JSON.parse(readFileSync(join(activeExpert.path, 'expert.json'), 'utf8'))
  assert.deepEqual(expert.connector_providers, [{ identifier: id, required: false, tool_filter: { whitelist: ['read', 'write'], blacklist: ['write'] } }])
  const resolved = await execution.resolveConnectors(prefs, activeExpert)
  const servers = execution.configuration(1, 'key', activeExpert, prefs, resolved.connectors).mcp_config.servers
  assert.equal(servers.length, 1)
  assert.equal(servers[0].name, connectorName(id))
  assert.deepEqual(servers[0].tool_filter, { whitelist: ['read'], blacklist: ['write'] })
  empty = true
  const noTools = await execution.resolveConnectors(prefs, activeExpert)
  assert.equal(execution.configuration(2, 'key', activeExpert, prefs, noTools.connectors).mcp_config.servers[0].enabled, false)
  revoked = true
  await sync.refresh()
  for (const expert of sync.serverExperts()) await sync.ensureExpert(expert.id); execution.refresh()
  const removed = await execution.resolveConnectors(prefs, activeExpert)
  assert.deepEqual(execution.configuration(3, 'key', activeExpert, prefs, removed.connectors).mcp_config.servers, [], 'live authorization overrides the active expert snapshot')
})

/**
 * [INPUT]: 依赖真实 runtime 进程、ACP 客户端和隔离控制面服务器。
 * [OUTPUT]: 验证六类资源的用户和分组共享、知识库授权零目录刷新、根组授权及无效输入零写入。
 * [POS]: 资源共享的进程级契约回归；知识库仅复用授权接口，不进入执行配置目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ResourceRecipients } from '@monkeyai/protocol'
import { jsonFile, type ServerResources } from '../src/control-plane.ts'
import { client, scenario } from '../src/harness.ts'

const ID = '11111111-1111-4111-8111-111111111111'
const USER = { id: '22222222-2222-4222-8222-222222222222', name: 'Alice', email: 'alice@example.test' }
const GROUP = { id: '33333333-3333-4333-8333-333333333333', name: 'Engineering', parent_id: '00000000-0000-0000-0000-000000000000' }
const MISSING = '44444444-4444-4444-8444-444444444444'
const OWNER = { id: 'owner', name: 'Owner' }
const kinds = ['model', 'rule', 'skill', 'connector', 'expert', 'kb'] as const
const common = { id: ID, name: 'Shared resource', revision: 1, ownership_type: 'user', user: OWNER, shared_users: [USER], shared_groups: [GROUP] }

test('all six resources preserve group metadata and send independent group and user grants through the runtime', { timeout: 90_000 }, async t => {
  const writes: { input: Record<string, unknown>; remove: boolean }[] = []
  const resources: Partial<ServerResources> = {
    rules: [{ ...common, content: 'Rule', sha256: 'a'.repeat(64), required: false }],
    skills: [{ ...common, description: 'Skill', package_sha256: 'b'.repeat(64), download_path: '/unused.zip', tags: [] }],
    connectors: [{ ...common, authorization_mode: 'none', capabilities: ['catalog', 'invoke'], tools: [] }],
    experts: [{ ...common, description: 'Expert', version: 'v1', available: false, issues: [], manifest_path: '/unused-manifest' }],
    files: {
      '/api/v1/groups': jsonFile({ groups: [GROUP] }),
      '/api/v1/models': jsonFile({ version: 'v1', model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' }, models: [{ ...common, model: 'model@' + ID, display_name: 'Model', protocol: 'anthropic', context_window_tokens: 2000, max_output_tokens: 1000, supports_vision: false, credit_multiplier: 1 }] }),
      ...Object.fromEntries(kinds.map(kind => [`/api/v1/${kind === 'kb' ? 'kb' : kind + 's'}/${ID}`, jsonFile({ ...common, grants: [{ user_id: USER.id }, { group_id: GROUP.id }, { group_id: MISSING }], authorization: { user_ids: [USER.id], group_ids: [GROUP.id, MISSING] } })])),
    },
    share: (input, remove) => { writes.push({ input, remove }) },
  }
  const { rt, cp } = await scenario(t, { resources })
  const page = await client(rt)
  assert.deepEqual(await page.request('_monkeyai/groups/search', { q: ' Engineering ', limit: 20 }), [GROUP])
  assert.equal(new URLSearchParams(cp!.requests.find(request => request.path === '/api/v1/groups')!.query).get('q'), 'Engineering')
  assert.deepEqual(await page.request('_monkeyai/groups/search', { q: '', limit: 100 }), [GROUP], 'an empty query lists groups')
  const listing = new URLSearchParams(cp!.requests.filter(request => request.path === '/api/v1/groups').at(-1)!.query)
  assert.equal(listing.has('q'), false, 'listing omits the keyword')
  assert.equal(listing.has('limit'), false, 'listing omits the search limit')
  const config = await page.request<{ models: { all: unknown[] }; server: Record<string, { shared_groups?: unknown[] }[]> }>('_monkeyai/config/get', {})
  const model = config.models.all[0] as { shared_groups: unknown[] }
  assert.deepEqual(model.shared_groups, [GROUP])
  for (const kind of kinds.filter(kind => kind !== 'model' && kind !== 'kb')) assert.deepEqual(config.server[kind + 's'][0].shared_groups, [GROUP], kind + ' catalog')

  for (const kind of kinds) {
    const before = cp!.requests.length
    const recipients = await page.request<ResourceRecipients>('_monkeyai/resources/recipients', { kind, id: ID })
    assert.deepEqual(recipients, { users: [USER], groups: [GROUP, { id: MISSING, name: MISSING }] }, kind)
    for (const targets of [{ group_ids: [GROUP.id] }, { user_ids: [USER.id], group_ids: [GROUP.id] }]) {
      await page.request('_monkeyai/resources/share', { kind, id: ID, ...targets })
      assert.deepEqual(writes.at(-1), { input: { resources: [{ type: kind, id: ID }], ...targets }, remove: false })
    }
    await page.request('_monkeyai/resources/share', { kind, id: ID, group_ids: [GROUP.id], remove: true })
    assert.deepEqual(writes.at(-1), { input: { resources: [{ type: kind, id: ID }], group_ids: [GROUP.id] }, remove: true })
    await page.request('_monkeyai/resources/share', { kind, id: ID, user_ids: [USER.id], remove: true })
    assert.deepEqual(writes.at(-1), { input: { resources: [{ type: kind, id: ID }], user_ids: [USER.id] }, remove: true })
    if (kind === 'kb') assert.deepEqual(cp!.requests.slice(before).map(request => request.path), [
      `/api/v1/kb/${ID}`,
      ...Array.from({ length: 4 }, () => [`/api/v1/kb/${ID}`, '/api/v1/resources/shares']).flat(),
    ], 'knowledge sharing does not refresh configuration catalogs')
  }
  assert.equal(writes.length, 24)
  await page.request('_monkeyai/resources/share', { kind: 'model', id: ID, group_ids: [GROUP.parent_id] })
  assert.deepEqual(writes.at(-1), { input: { resources: [{ type: 'model', id: ID }], group_ids: [GROUP.parent_id] }, remove: false }, 'the root group is passed through as a group grant for everyone')
  for (const params of [{}, { group_ids: 'bad' }, { user_ids: Array(100).fill(USER.id), group_ids: [GROUP.id] }]) {
    const result = await page.call('_monkeyai/resources/share', { kind: 'model', id: ID, ...params })
    assert.ok('error' in result)
  }
  assert.equal(writes.length, 25, 'invalid targets never reach the server')
  assert.deepEqual(await page.request('_monkeyai/config/models/recipients', { id: ID }), [USER], 'legacy user-only model method retains its response shape')
})

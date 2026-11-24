/**
 * [INPUT]: 依赖隔离的 Go runtime、控制面与引擎替身，通过公开 ACP 接口操作资源和会话。
 * [OUTPUT]: 验证两个客户端同时修改默认值的持久结果；验证资源目录、专家依赖与显式选择下发；目录新增连接器不影响旧会话；已选连接器失效后可关闭并继续对话。
 *           验证共享专家的私有技能从下载到引擎收到的包保留全部文件。
 * [POS]: 资源协议的进程级回归；金样冻结目录与配置，新建、热更新和恢复共享选择边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { GATEWAY_KEY, jsonFile, type ServerResources } from '../src/control-plane.ts'
import { expectGolden } from '../src/golden.ts'
import { client, newSession, prompt, scenario, transcript } from '../src/harness.ts'
import type { ResourcePreferences } from '@monkeyai/protocol'
import type { Wire } from '../src/wire.ts'
import { zip } from '../src/zip.ts'

// 服务端资源（docs/RESOURCE-CONFIG.md）：目录同步下来的规则、技能、专家与连接器，加上本机导入的规则与技能，
// 怎样变成会话的资源状态与引擎看到的 resource_config；技能包按 sha256 下载校验，坏的只跳过自己；
// 必选规则不能在会话里关掉；点名专家的会话带上它的清单依赖；连接器经网关接入时密钥只出现在引擎配置里。
// 目录的多语言文本、标签与头像图标原样带到界面：专家与连接器各有标签目录，头像按目录 id 代取成 data URL。

const RULE_TEAM = '11111111-1111-4111-8111-111111111111'
const RULE_MINE = '22222222-2222-4222-8222-222222222222'
const SKILL = '33333333-3333-4333-8333-333333333333'
const SKILL_BROKEN = '44444444-4444-4444-8444-444444444444'
const EXPERT = '55555555-5555-4555-8555-555555555555'
const CONNECTOR = '66666666-6666-4666-8666-666666666666'
const OWNER = { id: 'owner', name: 'Owner' }

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
/** 引擎里连接器服务的名字：由 id 派生，和 runtime 一样算（c + sha256 前 8 字节对 36^6 取模，补足 6 位） */
const connectorName = (id: string) => 'c' + (createHash('sha256').update(id.toLowerCase()).digest().readBigUInt64BE(0) % 36n ** 6n).toString(36).padStart(6, '0')
/** 旧版的服务名，也是旧版资源选择里连接器的键；只用来模拟升级前保存的默认选择 */
const legacyConnectorName = (id: string) => 'c' + BigInt('0x' + id.replaceAll('-', '')).toString(36)

const TEAM_RULE = '# 团队规则\n\n必须遵守。\n'
const MY_RULE = '# 我的规则\n\n随便改。\n'
const SKILL_MD = '---\nname: review\ndescription: Review code\n---\n\n# 审查\n\n先看 diff。\n'
const PACKAGE = zip({ 'SKILL.md': SKILL_MD, 'scripts/check.sh': '#!/bin/sh\necho ok\n' })
const SKILL_ROW = { id: SKILL, name: 'review', description: 'Review code', ownership_type: 'system', package_sha256: sha256(PACKAGE), package_size_bytes: PACKAGE.length, download_path: '/packages/review.zip', tags: [{ id: 'tag-code', name: 'Code' }],
  name_i18n: { 'zh-CN': '代码审查' }, description_i18n: { 'en-US': 'Review code', 'zh-CN': '审查代码', fr: 7 } }
/** 1×1 PNG：专家头像与连接器图标 */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const CONNECTOR_ROW = {
  id: CONNECTOR, name: '搜索', ownership_type: 'system', authorization_mode: 'centralized', authorization_method: 'http_header', authorization_status: 'authorized',
  name_i18n: { 'en-US': 'Search' }, tags: [{ id: 'tag-web', name: 'Web' }, { id: '', name: '无效' }], icon_path: `/api/v1/connectors/${CONNECTOR}/icon?v=1`,
  capabilities: ['catalog', 'invoke'], mcp_gateway: { url: 'https://gateway.invalid/mcp/search', transport: 'streamable_http', authentication: 'api_key', required_scope: 'mcp:invoke' },
  tools: [{ name: 'search', description: '搜一下', enabled: true }, { name: 'fetch', description: '抓网页', enabled: false }], tools_version: '1',
}
const MANIFEST_PATH = `/api/v1/experts/${EXPERT}/manifest`

const RESOURCES: Partial<ServerResources> = {
  rules: [
    { id: RULE_TEAM, name: '团队规则', content: TEAM_RULE, sha256: sha256(TEAM_RULE), required: true, ownership_type: 'system', revision: 1, name_i18n: { 'en-US': 'Team rule' }, description_i18n: { 'en-US': 'Must follow', 'zh-CN': '必须遵守' } },
    { id: RULE_MINE, name: '我的规则', content: MY_RULE, sha256: sha256(MY_RULE), required: false, ownership_type: 'user', user: OWNER, revision: 2 },
  ],
  skills: [SKILL_ROW, { id: SKILL_BROKEN, name: 'broken', description: '校验值不合法', ownership_type: 'system', package_sha256: 'nope', download_path: '/packages/broken.zip' }],
  experts: [{ id: EXPERT, name: '审查专家', description: '带规则、技能和连接器', version: 'v1', manifest_path: MANIFEST_PATH, available: true, issues: [], ownership_type: 'system',
    name_i18n: { en: 'Review expert' }, description_i18n: { en: 'Rules, skills and a connector' }, tags: [{ id: 'tag-review', name: '评审' }], avatar_path: `/api/v1/experts/${EXPERT}/avatar?v=1` }],
  connectors: [CONNECTOR_ROW],
  files: {
    '/packages/review.zip': { body: PACKAGE, headers: { 'content-type': 'application/zip' } },
    [`/api/v1/experts/${EXPERT}/avatar`]: { body: PNG, headers: { 'content-type': 'image/png' } },
    [`/api/v1/connectors/${CONNECTOR}/icon`]: { body: PNG, headers: { 'content-type': 'image/png' } },
    [MANIFEST_PATH]: jsonFile({
      expert_id: EXPERT, name: '审查专家', name_i18n: { en: 'Review expert' }, prompt: '你是审查专家。', version: 'v1', available: true,
      rules: [{ id: RULE_TEAM, name: '团队规则', content: TEAM_RULE, sha256: sha256(TEAM_RULE), required: true }],
      skills: [SKILL_ROW],
      connectors: [{ id: CONNECTOR, name: '搜索', name_i18n: { 'en-US': 'Search' }, required: true, tool_allowlist: ['search'], tool_denylist: [] }],
      issues: [],
    }),
    [`/api/v1/rules/${RULE_MINE}`]: jsonFile({ id: RULE_MINE, name: '我的规则', content: MY_RULE, revision: 2, ownership_type: 'user', user: OWNER, grants: [] }, { etag: '"2"' }),
    [`/api/v1/skills/${SKILL}/manifest`]: jsonFile({ name: 'review', description: 'Review code', content: SKILL_MD, revision: 1 }),
  },
  tags: {
    experts: { version: 'e1', tags: [{ id: 'tag-review', name: '评审' }, { id: 'tag-review', name: '重复' }] },
    connectors: { version: 'c1', tags: [{ id: 'tag-web', name: 'Web' }] },
  },
}

/** 资源变更是排队应用的：等到会话不再 updating */
async function settled(wire: Wire, sessionId: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const state = await wire.request<{ updating: boolean }>('_monkeyai/session/resources', { sessionId })
    if (!state.updating) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('session resources never settled')
}

test('server and local resources reach the session state and the engine configuration', { timeout: 90_000 }, async (t) => {
  const { rt, cp, n } = await scenario(t, { resources: RESOURCES })
  n.literal(GATEWAY_KEY, '<gateway-key>').literal(RULE_TEAM, '<rule-team>').literal(RULE_MINE, '<rule-mine>').literal(SKILL_BROKEN, '<skill-broken>').literal(SKILL, '<skill>').literal(EXPERT, '<expert>').literal(CONNECTOR, '<connector>').literal(connectorName(CONNECTOR), '<connector-name>').literal(legacyConnectorName(CONNECTOR), '<legacy-connector-name>')

  // 本机资源：导入一个技能目录、写本机规则；这条连接只做准备，不入金样
  const source = join(rt.root, 'skill-source')
  mkdirSync(source)
  writeFileSync(join(source, 'SKILL.md'), '---\nname: local-notes\ndescription: 本机技能\n---\n\n# 本机技能\n')
  const setup = await client(rt)
  await setup.request('_monkeyai/config/skills/import', { path: source })
  await setup.request('_monkeyai/config/rules/set', { content: '# 本机规则\n' })

  const page = await client(rt)
  const from = page.frames.length
  await page.call('_monkeyai/resources/skills/tags', {})
  await page.call('_monkeyai/resources/experts/tags', {})
  await page.call('_monkeyai/resources/connectors/tags', {})
  await page.call('_monkeyai/resources/image', { kind: 'expert', id: EXPERT })
  await page.call('_monkeyai/resources/image', { kind: 'connector', id: CONNECTOR })
  // 路径只取自目录：连接器目录里没有这个 id，不能借专家的头像路径去读
  await page.call('_monkeyai/resources/image', { kind: 'connector', id: EXPERT })
  await page.call('_monkeyai/resources/get', { kind: 'rule', id: RULE_MINE })
  await page.call('_monkeyai/resources/get', { kind: 'rule', id: RULE_TEAM })
  await page.call('_monkeyai/resources/experts/details', { id: EXPERT })
  await page.call('_monkeyai/resources/skills/manifest', { id: SKILL })
  await page.call('_monkeyai/resources/skills/prepare', { id: SKILL })
  await page.call('_monkeyai/resources/skills/prepare', { id: SKILL_BROKEN })
  await page.call('_monkeyai/resources/skills/packages', { ids: ['skill/server/' + SKILL, 'skill/server/' + SKILL_BROKEN] })
  await page.call('_monkeyai/resources/skills/content', { id: SKILL })
  // 升级前保存的默认选择按旧服务名记连接器；之后读出的都已迁到 mcp/server/<id>
  await page.call('_monkeyai/resources/preferences/set', { enabled: { ['skill/server/' + SKILL]: true, ['rule/server/' + RULE_MINE]: false, ['mcp/' + legacyConnectorName(CONNECTOR)]: true }, tool_states: {}, builtin_tools: {}, connector_bindings: {} })

  // 普通会话：默认选择加上本次的改动；必选规则关不掉，可选的能开
  const plain = await newSession(page, rt, { resourceChanges: [{ kind: 'builtin_tool', name: 'WebFetch', enabled: false }] })
  await settled(setup, plain)
  await page.call('_monkeyai/session/resources', { sessionId: plain })
  await page.call('_monkeyai/session/resources/set', { sessionId: plain, change: { kind: 'resource', id: 'rule/server/' + RULE_TEAM, enabled: false } })
  await page.call('_monkeyai/session/resources/set', { sessionId: plain, change: { kind: 'resource', id: 'rule/server/' + RULE_MINE, enabled: true } })
  await settled(setup, plain)
  await page.call('_monkeyai/session/resources', { sessionId: plain })

  // 专家会话：清单里的规则、技能与必需连接器一起进来
  const expert = await newSession(page, rt, { profile: EXPERT })
  await settled(setup, expert)
  await page.call('_monkeyai/session/resources', { sessionId: expert })
  await page.call('_monkeyai/session/workspace', { sessionId: expert })

  const engine = rt.engineLog().filter((entry) => entry.direction === 'in').map((entry) => entry.message)
  const created = engine.filter((message) => message.method === 'session/create').map((message) => {
    const params = message.params as Record<string, unknown>
    return { expert_id: params.expert_id ?? null, resource_config: params.resource_config, mcp_servers: params.mcp_servers ?? null }
  })
  const updated = engine.filter((message) => message.method === 'session/resources/update').map((message) => (message.params as Record<string, unknown>).resource_config)
  const server = cp!.requests.filter((request) => /\/resources\/resolve$|\/packages\/|\/manifest$|\/rules\//.test(request.path)).map(({ method, path, body }) => ({ method, path, ...(body ? { body: JSON.parse(body) as unknown } : {}) }))
  expectGolden('resources', {
    page: transcript(page, n, from),
    engine: n.value({ created, updated }),
    server: n.value(server),
  })
})

test('a shared expert starts with all 5001 files in its private skill', { timeout: 90_000 }, async (t) => {
  const files: Record<string, string> = { 'SKILL.md': SKILL_MD }
  for (let i = 1; i <= 5000; i++) files[`reference-${i}.txt`] = String(i)
  const archive = zip(files)
  const author = { id: 'expert-author', name: 'Expert Author' }
  const skill = { ...SKILL_ROW, ownership_type: 'user', user: author, package_sha256: sha256(archive), package_size_bytes: archive.length }
  const { rt } = await scenario(t, { resources: {
    experts: [{ id: EXPERT, name: '共享专家', version: 'v1', manifest_path: MANIFEST_PATH, available: true, ownership_type: 'user', user: author }],
    files: {
      [MANIFEST_PATH]: jsonFile({ expert_id: EXPERT, prompt: '检查参考资料', version: 'v1', available: true, skills: [skill], rules: [], connectors: [], issues: [] }),
      [skill.download_path]: { body: archive, headers: { 'content-type': 'application/zip' } },
    },
  } })
  // 首次准备会在同一请求中解包并编译 5001 个文件。
  const page = await client(rt, { timeoutMs: 60_000 })
  await newSession(page, rt, { profile: EXPERT })
  const create = rt.engineLog().find(({ direction, message }) => direction === 'in' && message.method === 'session/create')
  assert.ok(create, 'the runtime created the expert session')
  const params = create.message.params as { expert_id: string; resource_config: { experts: { id: string; path: string; enabled: boolean }[] } }
  assert.equal(params.expert_id, EXPERT)
  const expert = params.resource_config.experts.find(({ id }) => id === EXPERT)
  assert.ok(expert?.enabled)
  const manifest = JSON.parse(readFileSync(join(expert.path, 'expert.json'), 'utf8')) as { skills: { path: string }[] }
  const [compiledSkill] = manifest.skills
  assert.ok(compiledSkill)
  const directory = join(expert.path, compiledSkill.path)
  assert.deepEqual(readdirSync(directory).sort(), Object.keys(files).sort())
  assert.equal(readFileSync(join(directory, 'reference-5000.txt'), 'utf8'), '5000')
})

test('new catalog connectors and their authorization issues do not block existing sessions', { timeout: 60_000 }, async (t) => {
  const addedID = '77777777-7777-4777-8777-777777777777'
  const { rt, cp } = await scenario(t, { resources: { connectors: [CONNECTOR_ROW] } })
  const page = await client(rt)
  const sessionId = await newSession(page, rt, { resourceChanges: [{ kind: 'resource', id: 'mcp/server/' + CONNECTOR, enabled: true }] })
  const read = () => page.request<{ preferences: { enabled: Record<string, boolean> }; connectors: { id: string }[]; connectorIssues: unknown[]; error: string | null }>('_monkeyai/session/resources', { sessionId })
  const initial = await read()
  assert.equal(initial.preferences.enabled['mcp/server/' + CONNECTOR], true)

  const added = { id: addedID, name: 'Tavily 在线搜索', ownership_type: 'system', authorization_mode: 'independent', authorization_method: 'http_header', credentials: [], tools: [] }
  cp!.resources.connectors = [CONNECTOR_ROW, added]
  // 控制面返回未选中连接器的阻塞问题；运行时只能采用当前会话选择的连接器及问题。
  cp!.resources.resolve = () => ({ available: false, rules: [], skills: [], connectors: [CONNECTOR_ROW, added], issues: [{ connector_id: addedID, code: 'authorization_required', blocking: true }] })
  const requestStart = cp!.requests.length
  await page.request('_monkeyai/config/sync', {})
  await settled(page, sessionId)

  for (const restore of [false, true]) {
    if (restore) await page.request('session/close', { sessionId })
    assert.equal((await prompt(page, sessionId, 'echo:still available')).stopReason, 'end_turn')
    const state = await read()
    assert.deepEqual(state.preferences, initial.preferences, 'catalog refresh and restore preserve session choices')
    assert.deepEqual(state.connectors.map((connector) => connector.id), [CONNECTOR])
    assert.deepEqual(state.connectorIssues, [])
    assert.equal(state.error, null)
  }

  const requests = cp!.requests.slice(requestStart).filter((request) => request.path === '/api/v1/resources/resolve')
  assert.ok(requests.length >= 2, 'hot update and restoration both resolve resources')
  for (const request of requests) {
    const input = JSON.parse(request.body) as { connector_ids: string[] }
    assert.deepEqual(input.connector_ids, [CONNECTOR], 'new connector is never sent as a session selection')
  }
})

test('saved connector choices survive default changes and can be disabled after authorization expires', { timeout: 60_000 }, async (t) => {
  const { rt, cp } = await scenario(t, { resources: { connectors: [CONNECTOR_ROW] } })
  const page = await client(rt)
  const key = 'mcp/server/' + CONNECTOR
  const setDefault = (enabled: boolean) => page.request('_monkeyai/resources/preferences/set', { enabled: { [key]: enabled }, tool_states: {}, builtin_tools: {}, connector_bindings: {} })
  await setDefault(true)
  const sessionId = await newSession(page, rt)
  await setDefault(false)

  cp!.resources.connectors = [{ ...CONNECTOR_ROW, authorization_mode: 'independent', authorization_status: 'authorization_required', credentials: [], mcp_gateway: null, tools: [] }]
  cp!.resources.resolve = () => ({ available: false, rules: [], skills: [], connectors: [], issues: [{ connector_id: CONNECTOR, code: 'authorization_required', blocking: true, detail: 'PRIVATE_RESOLUTION_DETAIL' }] })
  await page.request('_monkeyai/config/sync', {})
  await settled(page, sessionId)
  await assert.rejects(prompt(page, sessionId, 'echo:blocked'), /需要配置或重新授权凭证/)
  const blocked = await page.request<{ preferences: { enabled: Record<string, boolean> } }>('_monkeyai/session/resources', { sessionId })
  assert.equal(blocked.preferences.enabled[key], true, 'changing defaults does not overwrite the existing session choice')
  assert.ok(rt.logs().includes(`connector_id="${CONNECTOR}" code="authorization_required" selected=true`))
  assert.ok(!rt.logs().includes('PRIVATE_RESOLUTION_DETAIL'), 'diagnostics omit server issue details')

  await page.request('_monkeyai/session/resources/set', { sessionId, change: { kind: 'resource', id: key, enabled: false } })
  assert.equal((await prompt(page, sessionId, 'echo:recovered')).stopReason, 'end_turn')
  const state = await page.request<{ error: string | null; connectorIssues: unknown[] }>('_monkeyai/session/resources', { sessionId })
  assert.equal(state.error, null)
  assert.deepEqual(state.connectorIssues, [])
})

test('两个设置窗口并发修改同一设备的默认资源时保留双方的选择', async t => {
  const { rt } = await scenario(t)
  const first = await client(rt), second = await client(rt)
  const getConfig = (wire: Wire) => wire.request<{ defaultResourceChanges: boolean; resourcePreferences: ResourcePreferences }>('_monkeyai/config/get', {})
  const [a, b] = await Promise.all([getConfig(first), getConfig(second)])
  assert.equal(a.defaultResourceChanges, true)
  assert.deepEqual(a.resourcePreferences, b.resourcePreferences)
  const setDefault = (wire: Wire, kind: string, id: string, enabled: boolean) =>
    wire.request('_monkeyai/resources/preferences/change', { change: { kind, id, enabled } })
  const kbA = '00000000-0000-4000-8000-000000000001', kbB = '00000000-0000-4000-8000-000000000002'
  await Promise.all([setDefault(first, 'resource', 'rule/server/first', true), setDefault(second, 'knowledge_base', kbA, true)])
  await Promise.all([setDefault(first, 'knowledge_base', kbB, true), setDefault(second, 'knowledge_base', kbA, true)])
  const saved = (await getConfig(first)).resourcePreferences
  assert.deepEqual([...(saved.knowledge_base_ids ?? [])].sort(), [kbA, kbB])
  assert.equal(saved.enabled['rule/server/first'], true)
  await setDefault(second, 'knowledge_base', kbA, false)
  assert.deepEqual((await getConfig(first)).resourcePreferences.knowledge_base_ids, [kbB])
})

/**
 * [INPUT]: 依赖连接器凭证解析、真实草稿偏好投影、按需读取的工具和会话工具快照。
 * [OUTPUT]: 验证授权与凭证不自动启用连接器，显式选择和专家必需依赖生效，失效绑定不回退；默认绑定提前更新时仍清除旧身份的草稿工具开关；长名称工具保持可选，字符问题单独提示；普通规则默认关闭，必选规则保持生效。
 * [POS]: 设置与会话的连接器选择回归；凭证决定工具目录，启用状态由资源偏好决定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as context from '../src/features/settings/connector-context.ts'
import * as skills from '../src/features/sessions/skill-commands.ts'
import { groupResources } from '../src/features/settings/resources.ts'
// 被测模块经共享错误码模块依赖 protocol 包，直接用真实实现
import * as protocol from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'
const localizedLoader = createSourceLoader({})
const localized = localizedLoader.load(localizedLoader.source('features/settings/localized.ts'))
const require = createRequire(import.meta.url), ts = require('typescript'), module = { exports: {} as any }
const code = ts.transpileModule(readFileSync(new URL('../src/widgets/capabilities/capability-choices.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
new Function('require', 'exports', 'module', code)((name: string) => {
  if (name === '@/features/settings/connector-context') return context
  if (name === '@/features/sessions/skill-commands') return skills
  if (name === '@/features/settings/localized') return localized
  if (name === '@monkeyai/protocol') return protocol
  throw new Error('Unexpected dependency: ' + name)
}, module.exports, module)
const { draftPreferences, toolChoices, replaceDraftChange } = module.exports
function fixture(): any {
  const gateway = { url: 'https://example.invalid/mcp', transport: 'streamable_http', authentication: 'api_key', required_scope: 'mcp:invoke' }
  const connector = { id: 'connector', runtimeName: 'workspace', name: 'Documents', authorization_mode: 'independent', capabilities: ['catalog', 'invoke'], credentials: ['a', 'b'].map(id => ({ id, name: id, authorization_status: 'authorized', tools: [{ name: id + '_read' }], mcp_gateway: gateway })) }
  return { resourcePreferences: { enabled: {}, tool_states: {}, builtin_tools: {}, connector_bindings: {} }, resourceSkills: [], resourceRules: [], mcp: [], server: { connectors: [connector] } }
}
test('only one valid credential is automatic; explicit selections never fall back', () => {
  const c = fixture().server.connectors[0]
  assert.equal(context.selectedCredential(c, {}), undefined)
  // 记住的凭证只决定用哪份，失效时不回退到另一份。
  assert.equal(context.selectedCredential(c, { connector: 'b' })?.id, 'b')
  assert.equal(context.selectedCredential(c, { connector: 'gone' }), undefined)
  c.credentials = c.credentials.slice(0, 1)
  assert.equal(context.selectedCredential(c, {})?.id, 'a')
  assert.equal(context.selectedCredential(c, { connector: 'b' }), undefined)
})
test('callable catalog connectors stay off unless a default or draft choice enables them', () => {
  for (const mode of ['none', 'centralized', 'independent']) {
    const catalog = fixture()
    const connector = catalog.server.connectors[0]
    Object.assign(connector, { authorization_mode: mode, authorization_status: mode === 'none' ? 'not_required' : 'authorized', mcp_gateway: connector.credentials[0].mcp_gateway, credentials: connector.credentials.slice(0, 1) })
    const key = 'mcp/server/connector'
    assert.equal(draftPreferences(catalog, []).enabled[key], false, `${mode}: available authorization is not an enable choice`)
    for (const enabled of [true, false]) {
      catalog.resourcePreferences.enabled[key] = enabled
      assert.equal(draftPreferences(catalog, []).enabled[key], enabled, `${mode}: preserve explicit defaults`)
      assert.equal(draftPreferences(catalog, [{ kind: 'resource', id: key, enabled: !enabled }]).enabled[key], !enabled, `${mode}: a draft can override its own choice`)
      assert.equal(catalog.resourcePreferences.enabled[key], enabled, 'draft changes leave global defaults intact')
    }
  }
})
test('a remembered credential resolves the tool catalog without enabling the draft', () => {
  const catalog = fixture()
  catalog.resourcePreferences.connector_bindings = { connector: 'b' }
  const prefs = draftPreferences(catalog, [])
  assert.equal(prefs.enabled['mcp/server/connector'], false)
  const row = toolChoices(catalog, prefs).connections[0]
  assert.equal(row.credential.selectedId, 'b'); assert.equal(row.issue, undefined)
  assert.deepEqual(row.tools.map((t: any) => t.name), ['b_read'])
  catalog.resourcePreferences.connector_bindings = { connector: 'gone' }
  const stale = draftPreferences(catalog, [])
  assert.equal(stale.enabled['mcp/server/connector'], false, 'a stale remembered credential neither enables nor falls back')
  assert.equal(toolChoices(catalog, stale).connections[0].issue, 'credentialRequired')
})

test('capability discovery and loading never appear as user-controlled builtin tools', () => {
  const catalog = fixture()
  const names = ['Read', 'Write', 'CapabilitySearch', 'ToolSearch', 'ToolLoad', 'SkillSearch', 'SkillLoad', 'Skill', 'Workflow', 'StructuredOutput']
  const snapshot = { items: names.map(name => ({ id: 'builtin-tool/' + name, kind: 'tool', name, enabled: true, available: true, status: 'ready' })) }
  assert.deepEqual(toolChoices(catalog, catalog.resourcePreferences, { snapshot }).builtin.map((item: any) => item.name), ['Read', 'Write'])
})
test('changing a draft credential enables the connection and clears the preceding tool choices', () => {
  const catalog = fixture()
  const prefs = draftPreferences(catalog, [
    { kind: 'connector_credential', connectorId: 'connector', credentialId: 'a' },
    { kind: 'mcp_tool', server: 'server/connector', name: 'a_read', enabled: false },
    { kind: 'connector_credential', connectorId: 'connector', credentialId: 'b' },
  ])
  // 偏好按连接器 ID 记；runtimeName 只是引擎里的服务名
  assert.equal(prefs.enabled['mcp/server/connector'], true)
  assert.equal(prefs.enabled['mcp/workspace'], undefined)
  assert.equal(prefs.connector_bindings.connector, 'b')
  assert.equal(prefs.tool_states['server/connector'], undefined)
  assert.deepEqual(toolChoices(catalog, prefs).connections[0].tools.map((t: any) => t.name), ['b_read'])
  const changes = replaceDraftChange([{ kind: 'connector_credential', connectorId: 'connector', credentialId: 'a' }], { kind: 'connector_credential', connectorId: 'connector', credentialId: 'b' })
  assert.equal(changes.length, 1)
})
test('remembering a new default before projecting the draft cannot retain old tool choices', () => {
  const catalog = fixture()
  catalog.resourcePreferences.connector_bindings = { connector: 'b' }
  const changes = replaceDraftChange([
    { kind: 'connector_credential', connectorId: 'connector', credentialId: 'a' },
    { kind: 'mcp_tool', server: 'server/connector', name: 'a_read', enabled: false },
    { kind: 'mcp_tool', server: 'server/other', name: 'read', enabled: false },
  ], { kind: 'connector_credential', connectorId: 'connector', credentialId: 'b' })
  const prefs = draftPreferences(catalog, changes)
  assert.equal(prefs.connector_bindings.connector, 'b')
  assert.equal(prefs.tool_states['server/connector'], undefined)
  assert.deepEqual(prefs.tool_states['server/other'], { read: false })
})
test('stale credential inventories cannot cross selections, and revoked bindings stay visible as unresolved', () => {
  const catalog = fixture(), prefs = draftPreferences(catalog, [{ kind: 'connector_credential', connectorId: 'connector', credentialId: 'b' }])
  const stale = { connectors: [{ id: 'connector', credential_id: 'a', tools: [{ name: 'old_account_tool' }] }], snapshot: { items: [{ id: 'mcp-tool/workspace/old_account_tool', kind: 'tool', parent_id: 'mcp-server/workspace', name: 'old_account_tool' }] } }
  assert.deepEqual(toolChoices(catalog, prefs, stale).connections[0].tools.map((t: any) => t.name), ['b_read'])
  catalog.server.connectors[0].credentials = catalog.server.connectors[0].credentials.slice(0, 1)
  const row = toolChoices(catalog, prefs, stale).connections[0]
  assert.equal(row.credential.selectedId, 'b'); assert.equal(row.credential.name, undefined)
  assert.equal(row.issue, 'credentialRequired'); assert.deepEqual(row.tools, [])
})
test('an active expert shows resolved tool scope and keeps required connections enabled', () => {
  const catalog = fixture(), expert = { connectors: [{ connector_id: 'connector', required: true }] }
  catalog.resourcePreferences.enabled['mcp/server/connector'] = false
  const prefs = draftPreferences(catalog, [], expert)
  prefs.connector_bindings.connector = 'a'
  const snapshot = { items: [{ id: 'mcp-tool/workspace/old_read', kind: 'tool', name: 'old_read', parent_id: 'mcp-server/workspace', enabled: true }] }
  const row = toolChoices(catalog, prefs, { expert, connectors: [{ id: 'connector', credential_id: 'a', tools: [] }], snapshot }).connections[0]
  assert.equal(row.selected, true); assert.equal(row.locked, true); assert.deepEqual(row.tools, [])
  assert.equal(row.lookup, undefined)
})

test('live catalog projection applies the expert allowlist, denylist and saved tool switches', () => {
  const config = fixture(), connector = config.server.connectors[0]
  connector.credentials[0].tools = []
  const expert = { connectors: [{ connector_id: connector.id, tool_allowlist: ['read', 'write', 'disabled'], tool_denylist: ['write'] }] }
  const prefs = { ...config.resourcePreferences, connector_bindings: { connector: 'a' }, tool_states: { 'server/connector': { read: false } } }
  const row = toolChoices(config, prefs, undefined, expert).connections[0]
  assert.equal(row.lookup.credentialId, 'a')
  const tools = row.lookup.project([{ name: 'other' }, { name: 'write' }, { name: 'disabled', enabled: false }, { name: 'read', description: 'Read documents' }])
  assert.deepEqual(tools.map(({ name, description, selected }: any) => [name, description, selected]), [['read', 'Read documents', false]])
  assert.deepEqual(tools[0].change, { kind: 'mcp_tool', name: 'read', server: 'server/connector', enabled: true })
})

test('composer choices preserve the same ownership and local origins as settings', () => {
  const catalog = fixture()
  const owners = [
    { scope: 'team', origin: 'server', ownership_type: 'system', user: { id: 'admin', name: 'Team' } },
    { scope: 'mine', origin: 'server', ownership_type: 'user', user: { id: 'me', name: 'Me' } },
    { scope: 'shared', origin: 'server', ownership_type: 'user', user: { id: 'other', name: 'Colleague' } },
    { scope: 'mine', origin: 'local' },
  ]
  catalog.resourceSkills = owners.map((owner, id) => ({ ...owner, id: 'skill/' + id, name: 'Skill ' + id, description: '' }))
  catalog.resourceRules = owners.slice(0, 2).map((owner, id) => ({ ...owner, id: 'rule/' + id, referenceId: String(id), name: 'Rule ' + id, content: '', source: id ? 'personal' : 'team', required: !id }))
  catalog.server.connectors = owners.slice(0, 3).map((owner, id) => ({ ...catalog.server.connectors[0], ...owner, id: 'connector/' + id, runtimeName: 'connection-' + id }))
  catalog.mcp = [{ ...owners[3], name: 'local', transport: 'stdio', command: 'fixture' }]
  const prefs = draftPreferences(catalog, [])
  for (const choices of [module.exports.skillChoices(catalog, prefs), toolChoices(catalog, prefs).connections]) {
    const normalized = (items: any[]) => items.map(({ scope, origin, user, ownership_type }) => JSON.stringify({ scope, origin, user, ownership_type })).sort()
    assert.deepEqual(normalized(choices), normalized(owners))
    const groups = groupResources(choices, 'me')
    assert.deepEqual([groups.team.length, groups.mine.length, groups.shared.length], [1, 2, 1])
    assert.equal(groups.shared[0].user?.name, 'Colleague')
  }
  assert.deepEqual(module.exports.ruleChoices(catalog, prefs).map((rule: any) => [rule.scope, rule.locked]), [['team', true], ['mine', false]])
})

test('rules show native load failures while required policy and optional choices stay distinct', () => {
  const catalog = fixture()
  catalog.resourceRules = [
    { id: 'rule/team', name: 'Team rule', referenceId: 'team', content: 'Team instructions', source: 'team', required: true },
    { id: 'rule/optional', name: 'Optional rule', referenceId: 'optional', content: 'Optional instructions', source: 'team' },
    { id: 'rule/personal', name: 'My rule', referenceId: 'personal', content: 'Personal instructions', source: 'personal' },
  ]
  const state = { snapshot: { revision: 1, state_version: 1, items: [
    { id: 'rule/team', kind: 'rule', enabled: true, available: false, status: 'failed', reason: 'resource_unavailable' },
    { id: 'rule/personal', kind: 'rule', enabled: false, available: false, status: 'disabled' },
  ] } }
  const prefs = draftPreferences(catalog, [])
  assert.equal(prefs.enabled['rule/team'], undefined, 'a required rule needs no stored choice')
  assert.equal(prefs.enabled['rule/optional'], false, 'an optional team rule starts off')
  const [team, optional, personal] = module.exports.ruleChoices(catalog, prefs, undefined, state)
  assert.equal(team.locked, true); assert.equal(team.selected, true); assert.equal(team.issue, 'unavailable')
  assert.equal(optional.locked, false); assert.equal(optional.selected, false); assert.equal(optional.group, 'team')
  assert.equal(personal.locked, false); assert.equal(personal.selected, false); assert.equal(personal.issue, undefined)
  const on = draftPreferences(catalog, [{ kind: 'resource', id: 'rule/optional', enabled: true }, { kind: 'resource', id: 'rule/team', enabled: false }])
  assert.equal(module.exports.ruleChoices(catalog, on)[1].selected, true, 'the optional team rule can be turned on')
  assert.equal(module.exports.ruleChoices(catalog, on)[0].selected, true, 'the required rule cannot be turned off')
})

test('connections are keyed by connector ID while the snapshot uses derived engine server names', () => {
  const catalog = fixture()
  const connector = catalog.server.connectors[0]
  connector.authorization_mode = 'none'
  connector.authorization_status = 'not_required'
  connector.runtimeName = 'coqwcog'
  connector.tools = [{ name: 'search' }, { name: 'admin.tools.list' }]
  catalog.mcp = [{ name: '飞书', runtimeName: 'l1a2b3c', transport: 'stdio', command: 'fixture' }]
  const prefs = { ...catalog.resourcePreferences, enabled: { 'mcp/server/connector': true, 'mcp/飞书': true }, tool_states: { 'server/connector': { search: false } } }
  const snapshot = { items: [
    { id: 'mcp-server/coqwcog', kind: 'mcp_server', name: 'coqwcog', enabled: true, available: true, status: 'ready' },
    { id: 'mcp-tool/coqwcog/search', kind: 'tool', parent_id: 'mcp-server/coqwcog', name: 'search', enabled: false, available: false, status: 'disabled', reason: 'tool_disabled' },
    { id: 'mcp-server/l1a2b3c', kind: 'mcp_server', name: 'l1a2b3c', enabled: true, available: true, status: 'ready' },
  ] }
  const connectorIssues = [{ code: 'tool_name_unsupported', blocking: false, connector_id: 'connector', tools: ['admin.tools.list'] }]
  const { connections } = toolChoices(catalog, prefs, { snapshot, connectorIssues })
  assert.deepEqual(connections.map((c: any) => c.id).sort(), ['server/connector', '飞书'], 'engine names never become separate connections')
  const documents = connections.find((c: any) => c.id === 'server/connector')
  assert.equal(documents.name, 'Documents')
  assert.equal(documents.selected, true)
  assert.deepEqual(documents.change, { kind: 'resource', id: 'mcp/server/connector', enabled: true })
  const search = documents.tools.find((tool: any) => tool.name === 'search')
  assert.equal(search.selected, false, 'tool switches are read by server key')
  assert.deepEqual(search.change, { kind: 'mcp_tool', server: 'server/connector', name: 'search', enabled: true })
  assert.equal(documents.tools.find((tool: any) => tool.name === 'admin.tools.list').issue, 'toolNameUnsupported')
  const local = connections.find((c: any) => c.id === '飞书')
  assert.equal(local.selected, true)
  assert.equal(local.description, 'localConnection')
})

test('长名称工具在没有名称问题时保持可选', () => {
  const catalog = fixture()
  const connector = catalog.server.connectors[0]
  const name = 'lookup_' + 'x'.repeat(4096)
  connector.authorization_mode = 'none'
  connector.authorization_status = 'not_required'
  connector.tools = [{ name }]
  const prefs = { ...catalog.resourcePreferences, enabled: { 'mcp/server/connector': true } }
  const documents = toolChoices(catalog, prefs).connections[0]
  assert.equal(documents.tools[0].name, name)
  assert.equal(documents.tools[0].issue, undefined)
  assert.equal(documents.tools[0].selected, true)
  assert.deepEqual(documents.tools[0].change, { kind: 'mcp_tool', server: 'server/connector', name, enabled: true })
})

test('a resolved connector missing from the catalog still writes its switches under the connector ID', () => {
  const catalog = fixture()
  // 连接器目录还没同步下来：只有会话解析结果知道这个连接器和它在引擎里的名字
  catalog.server.connectors = []
  const prefs = { ...catalog.resourcePreferences, enabled: { 'mcp/server/connector': true } }
  const snapshot = { items: [
    { id: 'mcp-server/coqwcog', kind: 'mcp_server', name: 'coqwcog', enabled: true, available: true, status: 'ready' },
    { id: 'mcp-tool/coqwcog/search', kind: 'tool', parent_id: 'mcp-server/coqwcog', name: 'search', enabled: true, available: true, status: 'ready' },
  ] }
  const connectors = [{ id: 'connector', name: 'Documents', runtimeName: 'coqwcog', tools: [{ name: 'search' }] }]
  const { connections } = toolChoices(catalog, prefs, { snapshot, connectors })
  assert.deepEqual(connections.map((c: any) => c.id), ['server/connector'])
  assert.equal(connections[0].name, 'Documents')
  assert.equal(connections[0].selected, true)
  assert.deepEqual(connections[0].change, { kind: 'resource', id: 'mcp/server/connector', enabled: true })
  assert.deepEqual(connections[0].tools.map((tool: any) => tool.change.server), ['server/connector'])
})

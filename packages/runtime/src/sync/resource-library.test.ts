import { installSkill } from '../test-helpers/skills.ts'
import { resourceFolder, resourceRoot } from '../store/resource-paths.ts'
import { localRulesFile } from '../store/resource-paths.ts'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { legacyPackageVersions, packageVersion } from '../store/resource-package.ts'
import { readSkillEntries } from '../store/skill-package.ts'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ResourceLibrary } from './resource-library.ts'
import { ResourceSync } from './resources.ts'
import { AgentApi } from '../server/api.ts'
import { changeResourcePreferences, LocalConfig } from '../store/local-config.ts'
import { setExperts } from '../engines/ohmyagent/config.ts'

test('experts brought by a capability are validated, published, and disappear with the capability', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-capability-expert-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bundle = join(root, 'bundle')
  const write = (path: string, text: string) => { mkdirSync(join(bundle, path, '..'), { recursive: true }); writeFileSync(join(bundle, path), text) }
  write('bundle.json', JSON.stringify({ schema_version: 1, kind: 'expert', id: 'drawing', version: '1.0.0', entry: 'expert.json', requires: { host_tools: ['draw'], agent_mcp_servers: ['pencil'] } }))
  write('package.json', JSON.stringify({ name: 'drawing-expert', version: '1.0.0' }))
  write('expert.json', JSON.stringify({ schema_version: 1, id: 'drawing', name: 'Drawing', prompt_file: 'prompt.md', skills: [{ path: 'skills/sketch' }] }))
  write('prompt.md', 'DRAWING_PROMPT')
  write('skills/sketch/SKILL.md', '---\nname: sketch\ndescription: Sketch things\n---\nSketch.')
  let experts = [{ id: 'drawing', dir: bundle, capability: 'drawing', tools: ['draw'], servers: ['pencil'] }]
  const resources = new ResourceLibrary(root, new LocalConfig(root, Buffer.alloc(32)), null, () => experts)
  resources.refresh()
  const expert = resources.expert('drawing')!
  assert.equal(expert.enabled, true)
  assert.equal(expert.capability, 'drawing')
  assert.equal(resources.isCapabilityExpert('drawing'), true)
  assert.deepEqual(expert.skills.map(skill => skill.name), ['sketch'])
  assert.match(readFileSync(join(expert.path, 'prompt.md'), 'utf8'), /DRAWING_PROMPT/)
  // 能力没提供包里要的工具：专家不可用，原因写清楚
  experts = [{ ...experts[0], tools: ['erase'] }]
  resources.refresh()
  assert.equal(resources.experts.find(item => item.id === 'drawing')?.enabled, false)
  assert.equal(resources.experts.find(item => item.id === 'drawing')?.error, 'capability_expert_requirements')
  assert.throws(() => resources.expert('drawing'), /expert_unavailable/)
  // 能力下线：专家随之消失
  experts = []
  resources.refresh()
  assert.equal(resources.experts.some(item => item.id === 'drawing'), false)
  assert.equal(resources.isCapabilityExpert('drawing'), false)
})

test('published packages stay immutable and preparation leases prevent premature collection', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-resource-lifetime-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const publish = (version: string) => installSkill(root, '---\nname: review\ndescription: Review ' + version + '\n---\n' + version)
  const installed = publish('version-one')
  const resources = new ResourceLibrary(root, new LocalConfig(root, Buffer.alloc(32)), null)
  resources.refresh()
  const first = resources.skills[0]
  assert.equal(first.path, installed.path, 'the imported resource package is used directly')
  assert.equal(existsSync(join(root, 'packages')), false)
  assert.equal(existsSync(join(resourceRoot(root), 'execution')), false)
  resources.retain('session', resources.configuration(1, undefined, undefined, { ...resources.capturePreferences(), enabled: { 'skill/local/review': true } }))
  publish('version-two')
  resources.refresh()
  const second = resources.skills[0]
  assert.notEqual(first.path, second.path)
  assert.match(readFileSync(join(first.path, 'SKILL.md'), 'utf8'), /version-one/)
  resources.retain('session', resources.configuration(2, undefined, undefined, { ...resources.capturePreferences(), enabled: { 'skill/local/review': true } }))
  resources.settled('session', { revision: 2, state_version: 2, items: [{ id: second.id, kind: 'skill', name: 'review', enabled: true, available: false, status: 'preparing' }] })
  assert.equal(existsSync(first.path), true)
  resources.settled('session', { revision: 2, state_version: 3, items: [{ id: second.id, kind: 'skill', name: 'review', enabled: true, available: true, status: 'ready' }] })
  assert.equal(existsSync(first.path), true, 'ready does not release engine-pinned source versions')
  resources.forgetSession('session')
  assert.equal(existsSync(first.path), false)
  assert.equal(existsSync(second.path), true)
  resources.refresh()
  assert.equal(resources.skills[0].version, second.version, 'an unchanged package keeps its version')
})

test('active expert packages survive candidate changes and malformed optional skills do not block other resources', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-expert-lifetime-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const broken = installSkill(root, '---\nname: broken\ndescription: Broken\n---\nValid before tampering.').path
  writeFileSync(join(broken, 'SKILL.md'), 'not a skill')
  const definition = { id: 'reviewer', name: 'Reviewer', description: '', category: 'engineering', prompt: 'Version one', default_model: '', builtin_tools: {}, skill_ids: [], rule_ids: [], connectors: [] }
  setExperts(root, [definition])
  const resources = new ResourceLibrary(root, new LocalConfig(root, Buffer.alloc(32)), null)
  resources.refresh()
  assert.equal(resources.skills[0].error, 'skill_package_unavailable')
  assert.equal(resources.configuration(1, undefined).skills.length, 0, 'failed and unselected packages never reach the engine')
  const expert = resources.expert('reviewer')!
  assert.equal(expert.path, join(resourceFolder(root, 'experts', 'mine', 'reviewer', 'local'), expert.version))
  assert.equal(expert.scope, 'mine')
  assert.equal(JSON.parse(readFileSync(join(expert.path, 'expert.json'), 'utf8')).category, 'engineering', 'ownership does not overwrite the expert specialization')
  resources.retain('active', resources.configuration(1, undefined, expert), expert)
  resources.settled('active', { revision: 1, state_version: 1, items: [] })
  setExperts(root, [{ ...definition, prompt: 'Version two' }])
  resources.refresh()
  assert.notEqual(resources.expert('reviewer')!.path, expert.path)
  assert.equal(resources.configuration(2, undefined, expert).experts.find(e => e.id === expert.id)?.path, expert.path, 'a prepared or active role keeps its selected package while the catalog changes')
  assert.match(readFileSync(join(expert.path, 'agents', 'expert.md'), 'utf8'), /Version one/)
  resources.release('active')
  assert.equal(existsSync(expert.path), true, 'persisted session references survive engine shutdown')
  resources.forgetSession('active')
  assert.equal(existsSync(expert.path), false)
  assert.equal(existsSync(broken), true, 'invalid resource files are not deleted silently')
})

test('session choices isolate skills, builtin tools and MCP tools from each other and from defaults', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-session-resources-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  installSkill(root, '---\nname: review\ndescription: Review\n---\nReview code.')
  const local = new LocalConfig(root, Buffer.alloc(32))
  local.setMcp([{ name: 'workspace', transport: 'streamable-http', url: 'https://mcp.invalid', enabled: true, tool_states: { write: false } }])
  local.setResourcePreferences({ connector_bindings: {}, enabled: { 'skill/local/review': true }, tool_states: { workspace: { echo: false } }, builtin_tools: { blacklist: ['Write'] } })
  const resources = new ResourceLibrary(root, local, null)
  resources.refresh()
  let first = resources.capturePreferences()
  const second = resources.capturePreferences()
  setExperts(root, [{ id: 'reviewer', name: 'Reviewer', description: '', prompt: 'Review code.', default_model: '', builtin_tools: {}, skill_ids: ['skill/local/review'], rule_ids: [], connectors: [] }])
  resources.refresh()
  const expert = resources.expert('reviewer')!
  assert.deepEqual(expert.skills, [{ id: 'skill/local/review', name: 'review', description: 'Review', invokable: true }])
  assert.equal(resources.capturePreferences().enabled['expert/reviewer'], undefined, 'experts are roles, not independently enabled skills')
  assert.equal(resources.configuration(1, undefined, expert, second).experts[0].enabled, true, 'selecting a role is independent of a saved skill/tool selection')
  first = changeResourcePreferences(first, { kind: 'resource', id: 'skill/local/review', enabled: false })
  first = changeResourcePreferences(first, { kind: 'mcp_tool', server: 'workspace', name: 'read', enabled: false })
  first = changeResourcePreferences(first, { kind: 'builtin_tool', name: 'Read', enabled: false })
  local.setResourcePreferences({ connector_bindings: {}, enabled: { 'skill/local/review': false }, tool_states: { workspace: { echo: true } }, builtin_tools: { blacklist: ['Bash'] } })
  resources.refresh()
  const a = resources.configuration(2, undefined, undefined, first)
  const b = resources.configuration(2, undefined, undefined, second)
  assert.equal(a.skills.length, 0)
  assert.equal(b.skills[0].enabled, true)
  assert.deepEqual(a.builtin_tools.blacklist, ['Read', 'Write'])
  assert.deepEqual(b.builtin_tools.blacklist, ['Write'])
  assert.equal(a.mcp_config.servers[0].tool_states?.read, false)
  assert.equal(b.mcp_config.servers[0].tool_states?.read, undefined)
  assert.equal(b.mcp_config.servers[0].tool_states?.echo, false)
  const newDefaults = resources.capturePreferences()
  assert.equal(newDefaults.enabled['skill/local/review'], false)
  assert.equal(newDefaults.tool_states.workspace.echo, true)
  local.setMcp([{ name: 'workspace', transport: 'streamable-http', url: 'https://mcp.invalid/new', headers: { Authorization: 'new-key' }, enabled: false, tool_states: { write: true } }])
  const refreshed = resources.configuration(3, undefined, undefined, second)
  assert.equal(refreshed.mcp_config.servers[0].enabled, true)
  assert.equal(refreshed.mcp_config.servers[0].tool_states?.write, false)
  assert.equal(refreshed.mcp_config.servers[0].headers?.Authorization, 'new-key', 'connection definitions and credentials stay live')
  installSkill(root, '---\nname: new-skill\ndescription: New\n---\nNew instructions.')
  resources.refresh()
  assert.equal(resources.configuration(4, undefined, undefined, second).skills.find(s => s.id === 'skill/local/new-skill')?.enabled ?? false, false)
})

test('native rule versions track the original Markdown and stale or mismatched snapshots cannot be treated as active', t => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-native-rule-ref-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const local = new LocalConfig(profile, Buffer.alloc(32))
  local.setMyRules('FIRST_RULE_BODY')
  const library = new ResourceLibrary(profile, local, null)
  library.refresh()
  const defaults = library.capturePreferences()
  const off = library.configuration(1, undefined, undefined, defaults).rules[0]
  assert.equal(off.enabled, false, 'personal rules remain optional')
  const enabled = changeResourcePreferences(defaults, { kind: 'resource', id: off.id, enabled: true })
  const rule = library.configuration(2, undefined, undefined, enabled).rules[0]
  assert.equal(rule.path, localRulesFile(profile), 'the original shared Markdown is passed directly to the engine')
  assert.equal(rule.version, createHash('sha256').update(readFileSync(rule.path)).digest('hex'))
  assert.equal(rule.enabled, true)
  const ready = { revision: 2, state_version: 1, items: [{ ...rule, kind: 'rule' as const, name: rule.id, digest: rule.version, available: true, status: 'ready' }] }
  assert.deepEqual(library.unavailableRules(ready, enabled), [])
  assert.equal(library.unavailableRules({ ...ready, items: [] }, enabled)[0].id, rule.id)
  assert.equal(library.unavailableRules({ ...ready, items: [{ ...ready.items[0], digest: 'different-content' }] }, enabled)[0].id, rule.id)
  assert.deepEqual(library.unavailableRules({ ...ready, items: [] }, defaults), [], 'unselected rules never block a request')
  local.setMyRules('SECOND_RULE_BODY')
  library.refresh()
  const replacement = library.configuration(3, undefined, undefined, enabled).rules[0]
  assert.equal(replacement.path, rule.path)
  assert.notEqual(replacement.version, rule.version)
  assert.equal(library.unavailableRules(ready, enabled)[0].id, rule.id)
  library.refresh()
  assert.equal(library.configuration(4, undefined, undefined, enabled).rules[0].version, replacement.version)
  assert.equal(existsSync(join(resourceRoot(profile), 'cache', 'rule-contexts')), false)
})

test('only rules the server marks required are forced; the rest follow the default switch and per-conversation choices', async t => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-rule-requirement-'))
  const rules = [
    { id: 'mandatory', name: 'Mandatory', content: 'MANDATORY', sha256: 'a', ownership_type: 'system', required: true },
    { id: 'optional', name: 'Optional', content: 'OPTIONAL', sha256: 'b', ownership_type: 'system', required: false },
    { id: 'personal', name: 'Personal', content: 'PERSONAL', sha256: 'c', ownership_type: 'user', user: { id: 'self', name: 'Me' }, required: false },
  ]
  t.mock.method(globalThis, 'fetch', async (value: string) => {
    const kind = new URL(value).pathname.split('/').at(-1)!
    return Response.json({ version: 'v1', [kind]: kind === 'rules' ? rules : [] })
  })
  const source = new ResourceSync({ userId: 'self', profileDir: profile, api: new AgentApi('https://server.invalid', async () => 'token') })
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  await source.refresh()
  const local = new LocalConfig(profile, Buffer.alloc(32))
  setExperts(profile, [{ id: 'reviewer', name: 'Reviewer', description: '', prompt: 'Review', default_model: '', builtin_tools: {}, skill_ids: [], rule_ids: ['personal'], connectors: [] }])
  const library = new ResourceLibrary(profile, local, source)
  library.refresh()
  const selected = (preferences: ReturnType<typeof library.capturePreferences>, expert?: ReturnType<typeof library.expert>) =>
    library.selectedRules(preferences, expert).map(rule => rule.referenceId)

  const defaults = library.capturePreferences()
  assert.deepEqual(selected(defaults), ['mandatory', 'optional'], 'team rules are on by default whether or not they are required')
  assert.equal(defaults.enabled['rule/server/mandatory'], undefined, 'a required rule needs no stored choice')
  assert.deepEqual(selected(library.capturePreferences(library.expert('reviewer'))), ['mandatory', 'optional', 'personal'], 'the expert still preselects the personal rules it references')

  const off = changeResourcePreferences(defaults, { kind: 'resource', id: 'rule/server/optional', enabled: false })
  assert.deepEqual(selected(off), ['mandatory'], 'an optional team rule can be turned off for one conversation')
  assert.deepEqual(library.configuration(1, undefined, undefined, off).rules.map(rule => [rule.id, rule.enabled]),
    [['rule/server/mandatory', true], ['rule/server/optional', false], ['rule/server/personal', false]])
  library.validateRuleChange({ kind: 'resource', id: 'rule/server/optional', enabled: false })
  assert.throws(() => library.validateRuleChange({ kind: 'resource', id: 'rule/server/mandatory', enabled: false }), /必选规则/)
  assert.deepEqual(selected(changeResourcePreferences(defaults, { kind: 'resource', id: 'rule/server/mandatory', enabled: false })),
    ['mandatory', 'optional'], 'a stale stored choice cannot disable a required rule either')

  const setDefault = (id: string, enabled: boolean) =>
    local.setResourcePreferences({ ...local.resourcePreferences(), enabled: { ...local.resourcePreferences().enabled, [id]: enabled } })
  setDefault('rule/server/optional', false)
  assert.deepEqual(selected(library.capturePreferences()), ['mandatory'], 'the settings switch decides what new conversations start with')
  assert.deepEqual(selected(defaults), ['mandatory', 'optional'], 'conversations keep the selection they captured')
  setDefault('rule/server/personal', true)
  assert.deepEqual(selected(library.capturePreferences()), ['mandatory', 'personal'], 'a personal rule can be switched on for every new conversation')
  setDefault('rule/server/personal', false)
  assert.deepEqual(selected(library.capturePreferences(library.expert('reviewer'))), ['mandatory'], 'an explicit default outranks the expert that references the rule')
})

test('unchanged skill packages are not re-read or re-hashed on refresh; edits invalidate the cache', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-package-cache-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const installed = installSkill(root, '---\nname: cached\ndescription: Cached\n---\nBody', { 'notes/a.txt': 'a' })
  const resources = new ResourceLibrary(root, new LocalConfig(root, Buffer.alloc(32)), null)
  resources.refresh()
  assert.equal(resources.stats.packageReads, 1)
  assert.equal(resources.stats.packageHits, 0)
  assert.equal(resources.skills[0].version, installed.version)
  // 第二次刷新：指纹一致，不重读
  resources.refresh()
  assert.equal(resources.stats.packageReads, 1)
  assert.equal(resources.stats.packageHits, 1)
  // 专家嵌入同一个技能包也走缓存
  setExperts(root, [{ id: 'writer', name: 'Writer', description: '', category: 'general', prompt: 'Write', default_model: '', builtin_tools: {}, skill_ids: [installed.id], rule_ids: [], connectors: [] }])
  resources.refresh()
  assert.equal(resources.stats.packageReads, 1)
  assert.equal(resources.expert('writer')!.skills[0].name, 'cached')
  // 包内文件改动（大小或修改时间变化）后重新读取，版本不再匹配登记值
  const notes = join(installed.path, 'notes', 'a.txt')
  writeFileSync(notes, 'tampered contents')
  resources.refresh()
  assert.equal(resources.stats.packageReads, 2)
  assert.equal(resources.skills[0].error, 'skill_package_unavailable', 'a modified package is rejected, not silently accepted from cache')
})

test('an expert package is only repacked when its own inputs change', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-expert-pack-cache-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const skill = installSkill(root, '---\nname: review\ndescription: Review\n---\nBody')
  const definition = { id: 'reviewer', name: 'Reviewer', description: '', prompt: 'Review code.', default_model: '', builtin_tools: {}, skill_ids: [skill.id], rule_ids: [], connectors: [] }
  setExperts(root, [definition])
  const resources = new ResourceLibrary(root, new LocalConfig(root, Buffer.alloc(32)), null)
  resources.refresh()
  const first = resources.expert('reviewer')!.version
  const packed = resources.stats.expertPacks
  // 刷新目录很频繁（每次设置写入、每次新建会话都会走到），不能每次都重算整包字节
  resources.refresh()
  assert.equal(resources.stats.expertPacks, packed, 'unchanged inputs must not rehash the package contents')
  assert.equal(resources.expert('reviewer')!.version, first)
  // 版本目录被回收过也要能按同一个版本原样重建
  rmSync(resources.expert('reviewer')!.path, { recursive: true, force: true })
  resources.refresh()
  assert.equal(resources.stats.expertPacks, packed)
  assert.equal(resources.expert('reviewer')!.version, first)
  assert.equal(existsSync(join(resources.expert('reviewer')!.path, 'expert.json')), true)
  // 自带技能的正文变了，版本必须跟着变
  installSkill(root, '---\nname: review\ndescription: Review\n---\nBody changed')
  resources.refresh()
  const second = resources.expert('reviewer')!.version
  assert.equal(resources.stats.expertPacks, packed + 1)
  assert.notEqual(second, first)
  setExperts(root, [{ ...definition, prompt: 'Review carefully.' }])
  resources.refresh()
  assert.equal(resources.stats.expertPacks, packed + 2)
  assert.notEqual(resources.expert('reviewer')!.version, second)
})

test('the version ledger is only rewritten when its content changes', async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-resource-ledger-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  installSkill(root, '---\nname: review\ndescription: Review\n---\nbody')
  const resources = new ResourceLibrary(root, new LocalConfig(root, Buffer.alloc(32)), null)
  resources.refresh()
  const ledger = join(resourceRoot(root), '.resource-versions.json')
  const before = statSync(ledger).mtimeMs
  await new Promise(resolve => setTimeout(resolve, 20))
  // settled / release 每次都会走到账本写入；内容没变就不能碰文件
  resources.release('nobody')
  resources.settled('nobody', { revision: 1, state_version: 1, items: [] })
  resources.discard('nobody', 1)
  assert.equal(statSync(ledger).mtimeMs, before)
})

test('local skills published under the old localeCompare digest move to the code-point digest; edited ones stay unavailable', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-skill-digest-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  // 'Z.md' 与 'a.md'：localeCompare 把 a 排前，码点序把 Z 排前，两种算法得出不同版本号
  const skill = installSkill(root, '---\nname: digest\ndescription: Digest order\n---\nbody', { 'Z.md': 'upper', 'a.md': 'lower' })
  const entries = readSkillEntries(skill.path)
  assert.equal(skill.version, packageVersion(entries))
  // 导入时的系统语言未必是现在的：用另一种排序规则（丹麦语把 aa 排在 z 后面）算出的旧版本号也要认
  const legacy = createHash('sha256')
  for (const file of [...entries].sort((a, b) => new Intl.Collator('da').compare(a.name, b.name))) legacy.update(JSON.stringify([file.name, file.data.length])).update(file.data)
  const legacyVersion = legacy.digest('hex')
  assert.ok(legacyPackageVersions(entries).includes(legacyVersion))
  assert.notEqual(legacyVersion, skill.version)
  const folder = join(skill.path, '..')
  const legacyPath = join(folder, legacyVersion)
  renameSync(skill.path, legacyPath)
  writeFileSync(join(folder, 'resource.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(folder, 'resource.json'), 'utf8')), version: legacyVersion }))

  const resources = new ResourceLibrary(root, new LocalConfig(root, Buffer.alloc(32)), null)
  resources.refresh()
  const migrated = resources.skills.find(item => item.name === 'digest')!
  assert.equal(migrated.error, undefined)
  assert.equal(migrated.version, skill.version)
  assert.equal(migrated.path, skill.path)
  assert.equal(JSON.parse(readFileSync(join(folder, 'resource.json'), 'utf8')).version, skill.version)
  assert.equal(readFileSync(join(skill.path, 'Z.md'), 'utf8'), 'upper')
  assert.equal(existsSync(legacyPath), false)

  // 内容被改过的旧技能既不匹配新版本号也不匹配旧版本号：仍然不可用
  writeFileSync(join(skill.path, 'a.md'), 'edited')
  resources.refresh()
  assert.equal(resources.skills.find(item => item.name === 'digest')?.error, 'skill_package_unavailable')
})

import { installSkill } from '../test-helpers/skills.ts'
import { resourceFolder, resourceRoot } from '../store/resource-paths.ts'
import { localRulesFile } from '../store/resource-paths.ts'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DESIGN_CANVAS_TOOLS } from '@monkeyai/protocol'
import { ResourceLibrary } from './resource-library.ts'
import { ResourceSync } from './resources.ts'
import { AgentApi } from '../server/api.ts'
import { BUILTIN_DESIGN_EXPERT_ID, builtinDesignExpert } from '../builtin/design-expert-resource.ts'
import { changeResourcePreferences, LocalConfig } from '../store/local-config.ts'
import { setExperts } from '../engines/ohmyagent/config.ts'

test('bundled design expert compiles with reference, logo, poster, and greeting-card workflows and Craft skills', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-builtin-design-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const resources = new ResourceLibrary(root, new LocalConfig(root, Buffer.alloc(32)), null)
  resources.refresh()
  const expert = resources.expert(BUILTIN_DESIGN_EXPERT_ID)!
  assert.equal(expert.enabled, true)
  assert.ok(expert.skills.some(skill => skill.name === 'canvas-workflow'))
  assert.ok(expert.skills.some(skill => skill.name === 'reference-image-style' && !skill.invokable))
  assert.ok(expert.skills.some(skill => skill.name === 'poster-design'))
  assert.ok(expert.skills.some(skill => skill.name === 'logo-design'))
  const sourceExpert = builtinDesignExpert(fileURLToPath(new URL('../../../design-expert/', import.meta.url)))
  assert.ok(sourceExpert.skills.some(skill => skill.name === 'image-generation' && skill.invokable))
  assert.ok(sourceExpert.skills.some(skill => skill.name === 'ppt-designer' && skill.invokable))
  assert.ok(expert.skills.some(skill => skill.name === 'greeting-card-design'))
  assert.ok(expert.skills.some(skill => skill.name === 'craft-typography' && !skill.invokable))
  const manifest = JSON.parse(readFileSync(join(expert.path, 'expert.json'), 'utf8')) as { id: string; skills: Array<{ path: string }> }
  assert.equal(manifest.id, BUILTIN_DESIGN_EXPERT_ID)
  assert.ok(manifest.skills.some(skill => skill.path === 'skills/canvas-workflow'))
  assert.ok(manifest.skills.some(skill => skill.path === 'skills/logo-design'))
  const workflowPath = join(expert.path, 'skills', 'canvas-workflow', 'workflow.json')
  assert.equal(existsSync(workflowPath), true)
  const workflow = JSON.parse(readFileSync(workflowPath, 'utf8')) as {
    routes: Array<{ id: string; steps: Array<{ id: string; skills?: string[]; instructions: string; transitions: { manual?: Record<string, string> } }> }>
  }
  assert.ok(workflow.routes.some(route => route.id === 'poster'))
  const logo = workflow.routes.find(route => route.id === 'logo')
  assert.ok(logo)
  assert.deepEqual(logo.steps.slice(0, 6).map(step => step.id), ['brand-brief', 'analyze-logo-reference', 'inspect-canvas', 'plan-user-direction', 'search-logo-templates', 'plan-directions'])
  assert.ok(logo.steps[1]?.skills?.includes('reference-image-style'))
  assert.match(logo.steps[1]?.instructions ?? '', /有用户提供的 Logo 参考图时.*实际读取图片.*没有参考图时.*直接推进.*保持 logo route/)
  assert.match(logo.steps.find(step => step.id === 'search-logo-templates')?.instructions ?? '', /仅在用户未指定.*design_catalog_logo_batch.*category=logo.*随机.*四个.*未用过.*不走 q=logo.*exclude_ids.*previewSourcePath.*Read.*fallback.*六方向/)
  assert.equal(logo.steps.find(step => step.id === 'search-logo-templates')?.transitions.manual?.fallback, 'plan-fallback-directions')
  assert.match(logo.steps.find(step => step.id === 'plan-fallback-directions')?.instructions ?? '', /仅当.*报错.*剩余不足四个.*六个造型原理.*六条完整品牌化位图提示词.*不.*虚构模版/)
  assert.equal(logo.steps.find(step => step.id === 'plan-fallback-directions')?.transitions.manual?.ready, 'create-concept-artifact')
  assert.deepEqual(logo.steps.find(step => step.id === 'inspect-canvas')?.transitions.manual, { user_direction: 'plan-user-direction', explore: 'search-logo-templates', cancelled: 'cancelled' })
  assert.match(logo.steps.find(step => step.id === 'plan-user-direction')?.instructions ?? '', /用户明确指定 Logo 风格.*样例图.*不搜索 OhMyInspire.*不强制四方向.*默认 1:1.*用户另指定比例除外/)
  assert.equal(logo.steps.find(step => step.id === 'plan-user-direction')?.transitions.manual?.ready, 'create-final-artifact')
  assert.match(logo.steps.find(step => step.id === 'plan-user-direction')?.instructions ?? '', /先在 canvas-workflow 选定 logo route.*目标 Logo.*调用 media_generate_user_prompt.*原消息逐字送入模型.*不能重写.*原文.*不能把原品牌副标题.*新副标题/)
  assert.match(logo.steps.find(step => step.id === 'build-final-variants')?.instructions ?? '', /当前用户消息本身就是完整目标提示词时调用 media_generate_user_prompt.*不传 prompt.*旧品牌风格参考.*media_generate_image/)
  assert.match(logo.steps.find(step => step.id === 'plan-directions')?.instructions ?? '', /A 图样.*B 字标.*C 图文融合.*动物.*先问用户.*纯字标.*参考结构对照.*实际读到的图.*黑底亮色.*examplePrompt.*逐字不改.*默认 1:1.*针对性禁用项/)
  assert.match(logo.steps.find(step => step.id === 'plan-directions')?.instructions ?? '', /examplePrompt.*目标品牌事实.*附加目标指令/)
  assert.match(logo.steps.find(step => step.id === 'build-concepts')?.instructions ?? '', /四个不同模版.*examplePrompt.*逐字.*独立目标区.*media_generate_image.*parameters.ratio='1:1'.*fallback 路径.*六个.*默认传 1:1.*最多两次 media_generate_image.*模版 ID.*source_path.*模版原文保持不变.*canvas_add_artifact_asset.*2 列×2 行.*3 列×2 行.*不调用 media_vectorize_image/)
  assert.match(logo.steps.find(step => step.id === 'create-concept-artifact')?.instructions ?? '', /2×2.*fallback.*3×2/)
  assert.match(logo.steps.find(step => step.id === 'commit-concepts')?.instructions ?? '', /canvas_capture_preview.*四份模版.*fallback.*六份.*参考色彩分工.*32px.*随机抽样/)
  assert.match(logo.steps.find(step => step.id === 'select-direction')?.instructions ?? '', /模版路径四案.*fallback 路径六案.*reroll_templates.*reroll_fallback.*保留旧批次/)
  assert.deepEqual(logo.steps.find(step => step.id === 'select-direction')?.transitions.manual, { selected: 'create-final-artifact', reroll_templates: 'search-logo-templates', reroll_fallback: 'plan-fallback-directions', user_direction: 'plan-user-direction', cancelled: 'cancelled' })
  assert.match(logo.steps.find(step => step.id === 'build-final-variants')?.instructions ?? '', /用户指定风格或样例图.*media_generate_image.*默认传 1:1.*不搜索模版.*不等待选案.*media_vectorize_image.*不强制最终 SVG.*logo-primary\.svg.*logo-monochrome\.svg.*logo-reversed\.svg.*logo-mark\.svg/)
  assert.match(logo.steps.find(step => step.id === 'review-round-1')?.instructions ?? '', /同一提交版本只截一次.*invalid_html_preview.*先诊断.*不能伪称已通过 Jury.*32px.*单色与反白.*SVG/)
  assert.match(logo.steps.find(step => step.id === 'commit-final')?.instructions ?? '', /集中调用一次 canvas_commit_html.*不对相同文件反复 commit/)
  assert.match(logo.steps.find(step => step.id === 'review-round-1')?.instructions ?? '', /比例与视觉焦点.*色彩依据.*跨尺寸识别.*真实预览评审/)
  const logoSkill = readFileSync(join(expert.path, 'skills', 'logo-design', 'SKILL.md'), 'utf8')
  assert.match(logoSkill, /字形与视觉方向.*实际字形结构.*单色.*favicon/s)
  assert.match(logoSkill, /生图阶段默认请求.*1:1.*用户明确要求其他比例.*最终 SVG 变体按实际展示/s)
  assert.match(logoSkill, /不改写模版 `examplePrompt` 的任何文字.*参考提示词原文（逐字保留）.*目标品牌.*仅需替换的内容.*输出/s)
  assert.match(logoSkill, /修改\*\*目标指令\*\*重生，参考原文始终不动/)
  assert.match(logoSkill, /图形＋字标组合.*肉眼可见.*改造前.*改造后.*logo-primary\.svg.*logo-wordmark\.svg.*普通字描摹成路径不算字形设计/s)
  assert.match(logoSkill, /对照中性排字与最终 SVG.*must-fix/)
  assert.match(logo.steps.find(step => step.id === 'build-final-variants')?.instructions ?? '', /对照中性排字与最终字标.*主标和纯字标 SVG.*不得进入交付/)
  assert.match(logo.steps.find(step => step.id === 'review-round-1')?.instructions ?? '', /对照中性排字.*缺失时列为 must-fix/)
  assert.match(logo.steps.find(step => step.id === 'publish-primary')?.instructions ?? '', /canvas_create_image/)
  const create = workflow.routes.find(route => route.id === 'create')
  assert.ok(create?.steps.some(step => step.skills?.includes('greeting-card-design')))
  const reference = workflow.routes.find(route => route.id === 'reference')
  assert.deepEqual(reference?.steps.slice(0, 2).map(step => step.id), ['analyze-reference', 'match-type-workflow'])
  assert.ok(reference?.steps[0].skills?.includes('reference-image-style'))
  assert.deepEqual(reference?.steps[1].transitions.manual, { poster: 'plan-poster', fallback: 'plan-fallback', cancelled: 'cancelled' })
  assert.match(reference?.steps.find(step => step.id === 'create-artifact')?.instructions ?? '', /canvas_create_image.*pass_through=true/)
  assert.match(reference?.steps.find(step => step.id === 'build-layers')?.instructions ?? '', /不得引用底图.*复制底图/)
  const workflowText = readFileSync(workflowPath, 'utf8')
  assert.doesNotMatch(workflowText, /\bnodeId\b/, 'workflow must use the actual node.id result path')
  const reviewSkill = readFileSync(join(expert.path, 'skills', 'design-review', 'SKILL.md'), 'utf8')
  assert.match(reviewSkill, /`designer`、`critic`、`brand`、`accessibility`、`copy`/)
  assert.match(reviewSkill, /不得添加其他字段/)
  assert.match(reviewSkill, /失败不代表该轮已提交，也不消耗轮次/)
  assert.match(reviewSkill, /新的创建或精修任务都以 `round=1` 开启新的评审周期/)
  assert.match(reviewSkill, /不要添加独立的 `must_fix` 字段/)
  const artifactContract = readFileSync(join(expert.path, 'rules', 'artifact-contract.md'), 'utf8')
  assert.match(artifactContract, /返回的 `node\.id`/)
  const source = builtinDesignExpert()
  assert.equal(source.bundle.version, '1.6.0')
  assert.deepEqual(source.bundle.requires.host_tools, [...DESIGN_CANVAS_TOOLS])
  assert.match(source.digest, /^[a-f0-9]{64}$/)
  const publishedBundle = JSON.parse(readFileSync(join(expert.path, 'bundle.json'), 'utf8')) as { version: string }
  assert.equal(publishedBundle.version, source.bundle.version)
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

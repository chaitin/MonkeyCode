/**
 * [INPUT]: 依赖真实的多语言挑选规则与设置配置的展示投影。
 * [OUTPUT]: 验证多语言回退、内置设计专家的双语展示与搜索、配置投影不改原文且容忍缺失列表。
 * [POS]: 服务端资源多语言的单元回归；界面展示由 settings-editors.test.ts 覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { ExpertSummary } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

const loader = createSourceLoader({})
const { pickLocalized } = loader.load(loader.source('shared/i18n/localized.ts')) as typeof import('../src/shared/i18n/localized.ts')
const { localizeConfig, localizeExpert, localizeExpertDetails, resourceNameVariants, resourceSearchText } = loader.load(loader.source('features/settings/localized.ts')) as typeof import('../src/features/settings/localized.ts')
// 同一个加载器：投影记下的原文（WeakMap）要和派生逻辑共用一份模块实例
const choices = loader.load(loader.source('widgets/capabilities/capability-choices.ts')) as typeof import('../src/widgets/capabilities/capability-choices.ts')
const library = loader.load(loader.source('features/settings/skill-library.ts')) as typeof import('../src/features/settings/skill-library.ts')

test('the UI language picks an exact tag, then the same language family, then the base text', () => {
  const names = { 'zh-CN': '审查专家', 'en-US': 'Review expert' }
  assert.equal(pickLocalized(names, 'zh-CN', 'Reviewer'), '审查专家')
  assert.equal(pickLocalized(names, 'en-us', 'Reviewer'), 'Review expert', 'tags compare without case')
  assert.equal(pickLocalized({ en: 'Review expert' }, 'en-US', 'Reviewer'), 'Review expert', 'a plain language tag serves its regional UI')
  assert.equal(pickLocalized({ 'zh-TW': '審查專家' }, 'zh-CN', 'Reviewer'), '審查專家', 'another region of the same language beats the base text')
  assert.equal(pickLocalized({ 'zh-CN': '审查专家' }, 'en-US', 'Reviewer'), 'Reviewer', 'never falls back across languages')
  assert.equal(pickLocalized({ 'en-US': '  ' }, 'en-US', 'Reviewer'), 'Reviewer', 'blank translations are ignored')
  assert.equal(pickLocalized(undefined, 'zh-CN', 'Reviewer'), 'Reviewer')
})

test('the config projection localizes display text, keeps the source config untouched and tolerates missing lists', () => {
  const rule = { id: 'r1', name: 'Security', content: 'Do not leak', name_i18n: { 'zh-CN': '安全' }, description_i18n: { 'zh-CN': '防止泄露' } }
  const skill = { id: 's1', resourceId: 'skill/server/s1', name: 'Notes', description: 'Take notes', name_i18n: { en: 'Notes', 'zh-CN': '笔记' }, tags: [] }
  const plain = { id: 'c1', name: 'Docs', description: 'Documents', runtimeName: 'docs' }
  const expert = { id: 'e1', name: 'Reviewer', description: 'Reviews code', name_i18n: { 'zh-CN': '审查专家' }, skills: [{ id: 'k', name: 'review', description: 'Checklist', description_i18n: { 'zh-CN': '检查清单' } }] }
  const config = { resourceSkills: [], resourceRules: [rule], expertSummaries: [expert], experts: [], server: { rules: [rule], skills: [skill], experts: [], connectors: [plain] } } as any
  const zh = localizeConfig(config, 'zh-CN')
  assert.equal(zh.server.rules[0].name, '安全')
  assert.equal((zh.server.rules[0] as any).description, '防止泄露', 'rules have no base description; a translation fills it in')
  assert.equal(zh.server.skills[0].name, '笔记')
  assert.equal(zh.expertSummaries[0].name, '审查专家')
  assert.equal(zh.expertSummaries[0].skills[0].name, 'review', 'skill command names are never translated')
  assert.equal(zh.expertSummaries[0].skills[0].description, '检查清单')
  assert.equal(zh.server.connectors[0], plain, 'resources without translations stay the same object')
  assert.equal(config.server.rules[0].name, 'Security', 'the source config keeps the base text for saving')
  assert.equal(localizeConfig(config, 'zh-CN'), zh, 'cached per config and language')
  assert.equal(localizeConfig(config, 'en-US').server.skills[0].name, 'Notes')
  assert.doesNotThrow(() => localizeConfig({ server: { rules: [], skills: [], experts: [], connectors: [] } } as any, 'zh-CN'))
  assert.equal(localizeExpert(expert as any, 'en-US').skills[0].description, 'Checklist')
  const details = localizeExpertDetails({ expert_id: 'e1', name: 'Reviewer', name_i18n: { 'zh-CN': '审查专家' }, prompt: '', version: '1', available: true, issues: [],
    rules: [{ ...rule, required: false }], skills: [], connectors: [{ id: 'c', name: 'Docs', name_i18n: { 'zh-CN': '文档' }, required: true, tool_allowlist: [], tool_denylist: [] }] }, 'zh-CN')
  assert.deepEqual([details.name, details.rules[0].name, details.connectors[0].name], ['审查专家', '安全', '文档'])
})

test('the bundled design expert follows the UI language without changing its identity or source text', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../../packages/design-expert/expert.json', import.meta.url), 'utf8'))
  const expert: ExpertSummary = { ...manifest, skills: [] }
  const source = JSON.stringify(expert)
  const zh = localizeExpert(expert, 'zh-CN')
  const en = localizeExpert(expert, 'en-US')
  assert.equal(zh.name, '设计专家')
  assert.equal(en.name, 'Design Expert')
  assert.equal(zh.description, manifest.description)
  assert.equal(en.description, 'A digital product design expert for the local infinite canvas, creating and refining HTML, images, and layered poster designs.')
  assert.equal(zh.id, 'monkeyai-design')
  assert.equal(en.id, zh.id)
  assert.equal(localizeExpert(zh, 'en-US').name, en.name, 'switching languages updates an already localized expert')
  assert.equal(localizeExpert(en, 'zh-CN').description, zh.description)
  for (const localized of [zh, en]) {
    for (const name of ['设计专家', 'Design Expert', manifest.name]) assert.ok(resourceNameVariants(localized).includes(name), name)
  }
  assert.equal(JSON.stringify(expert), source, 'display localization leaves the bundled metadata untouched')
})

test('search covers every language of a localized resource', () => {
  const skill = { id: 's1', name: 'Notes', description: 'Take notes', name_i18n: { 'zh-CN': '笔记' }, description_i18n: { 'zh-CN': '记录要点' } }
  const zh = localizeConfig({ resourceSkills: [skill], resourceRules: [], expertSummaries: [], experts: [], server: { rules: [], skills: [], experts: [], connectors: [] } } as any, 'zh-CN').resourceSkills[0]
  assert.equal(zh.name, '笔记')
  assert.match(resourceNameVariants(zh), /Notes/)
  assert.match(resourceNameVariants(zh), /笔记/)
  assert.doesNotMatch(resourceNameVariants(zh), /记录要点/, 'name variants leave descriptions out so name matches rank first')
  for (const text of ['Notes', '笔记', 'Take notes', '记录要点']) assert.ok(resourceSearchText(zh).includes(text), text)
  assert.equal(resourceSearchText({ name: 'Local', description: 'Mine' }), 'Local Mine', 'other objects search by their own name and description')
})

test('derived skill entries keep the original name: undownloaded commands are not translated and pickers search the base name', () => {
  const server = { id: 's1', resourceId: 'skill/server/s1', name: 'code-review', description: 'Review changes', name_i18n: { 'zh-CN': '代码审查' }, description_i18n: { 'zh-CN': '审查改动' },
    required: false, version: '1', updated_at: '', ready: false, tags: [] }
  const config = localizeConfig({ resourcePreferences: { enabled: {}, tool_states: {}, builtin_tools: {}, connector_bindings: {} }, resourceSkills: [], resourceRules: [], expertSummaries: [], experts: [],
    mcp: [], server: { rules: [], skills: [server], experts: [], connectors: [] } } as any, 'zh-CN')
  const [command] = choices.draftSkillCommands(config, '', [])
  assert.deepEqual(command, { name: 'code-review', description: '审查改动', title: '代码审查', resolveId: 'skill/server/s1', enableId: 'skill/server/s1' },
    'the command keeps the SKILL.md name; the translated name rides along as the title shown after it')
  const [choice] = choices.skillChoices(config, config.resourcePreferences)
  assert.equal(choice.name, '代码审查')
  assert.match(choice.search!, /code-review/, 'the picker still finds it by the original name')
})

test('skill library ranks exact matches on the displayed name first and still matches other languages', () => {
  const skill = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, resourceId: 'skill/server/' + id, name, description: '', required: false, version: '1', updated_at: '', ready: true, tags: [], ownership_type: 'system', ...extra })
  const config = localizeConfig({ resourceSkills: [{ id: 'skill/server/b', name: 'review', description: '', version: '1', enabled: false, commandName: 'review', name_i18n: { 'zh-CN': '审查' } }],
    resourceRules: [], expertSummaries: [], experts: [], skills: [],
    server: { rules: [], skills: [skill('a', '审查报告'), skill('b', 'review', { name_i18n: { 'zh-CN': '审查' } })], experts: [], connectors: [] } } as any, 'zh-CN')
  const entries = library.indexSkills(config)
  assert.deepEqual(entries.map(entry => [entry.name, entry.command]), [['审查', 'review'], ['审查报告', '审查报告']], 'the command is the untranslated server name')
  const names = (text: string) => library.querySkills(entries, { ...library.emptySkillQuery('team'), text }).entries.map(entry => entry.name)
  assert.deepEqual(names('审查'), ['审查', '审查报告'], 'an exact hit on the displayed name beats an untranslated name that only starts with the query')
  assert.deepEqual(names('review'), ['审查'], 'base names still match after localizing')
})

test('expert skills keep their command names and show a localized title; the slash menu searches titles too', () => {
  const expert = { id: 'e', name: 'Reviewer', description: '', skills: [
    { id: 'a', name: 'review', description: 'Checklist', title: 'Code review', name_i18n: { 'zh-CN': '代码审查' } },
    { id: 'b', name: 'notes', description: 'Notes', name_i18n: { 'zh-CN': '笔记' } },
    { id: 'c', name: 'plain', description: '' },
  ] }
  const zh = localizeExpert(expert as ExpertSummary, 'zh-CN')
  assert.deepEqual(zh.skills.map(skill => [skill.name, skill.title]), [['review', '代码审查'], ['notes', '笔记'], ['plain', undefined]])
  assert.deepEqual(localizeExpert(expert as ExpertSummary, 'en-US').skills.map(skill => skill.title), ['Code review', undefined, undefined], 'without a translation the server title stays; a name equal to its command has no title')
  const commands = choices.skillCommands(zh, {}, [])
  assert.deepEqual(commands.map(command => [command.name, command.title]), [['review', '代码审查'], ['notes', '笔记'], ['plain', undefined]])
  const slash = loader.load(loader.source('features/sessions/skill-commands.ts')) as typeof import('../src/features/sessions/skill-commands.ts')
  assert.deepEqual(slash.matchSkillCommands(commands, '审查').map(command => command.name), ['review'], 'typing the translated name finds the command')
})

test('skill names put the command first when typing and the display name first when browsing', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { createElement } = await import('react')
  const { SkillName, skillLabel } = loader.load(loader.source('shared/ui/SkillName.tsx')) as typeof import('../src/shared/ui/SkillName.tsx')
  const text = (props: { command?: string; name: string; primary?: 'command' | 'name' }) => renderToStaticMarkup(createElement(SkillName, props)).replace(/<[^>]+>/g, '')
  assert.equal(text({ command: 'test', name: '测试skill中文' }), '/test 测试skill中文', 'the slash menu matches on the command, so it leads')
  assert.equal(text({ command: 'test', name: '测试skill中文', primary: 'name' }), '测试skill中文 /test', 'lists lead with the name and tag the command after it')
  assert.equal(text({ command: 'test', name: 'test' }), '/test', 'a name equal to the command is not repeated')
  assert.equal(text({ command: 'test', name: 'test', primary: 'name' }), '/test', 'the same holds when the name leads')
  assert.equal(text({ name: 'Undownloaded skill' }), 'Undownloaded skill', 'without a known command only the name is shown')
  assert.equal(text({ name: 'Undownloaded skill', primary: 'name' }), 'Undownloaded skill')
  assert.equal(skillLabel('test', '测试skill中文'), '测试skill中文 (/test)', 'tooltips spell out both')
  assert.equal(skillLabel('test', 'test'), '/test')
  assert.equal(skillLabel(undefined, 'Undownloaded skill'), 'Undownloaded skill')
})

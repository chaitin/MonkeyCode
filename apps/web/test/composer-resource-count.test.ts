/**
 * [INPUT]: 依赖真实选择投影、加号菜单、React DOM 与隔离的 Zustand 资源仓库。
 * [OUTPUT]: 验证四类资源汇总、菜单选择回显、关闭后更新、零项隐藏与专家版本切换。
 * [POS]: composer 资源计数的集成回归；连接器工具与专家自带技能不重复计数，不连接真实执行端。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { act, createElement, useState } from 'react'
import { create } from 'zustand'
import type { ResourcePreferenceChange } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const preferences = () => ({
  enabled: { 'rule/optional': true, 'skill/fixed': true, 'skill/one': true, 'skill/two': true, 'skill/three': true, 'mcp/documents': true },
  connector_bindings: {}, tool_states: {}, builtin_tools: {}, knowledge_base_ids: ['handbook', 'product'],
})
const catalog = () => ({
  resourcePreferences: preferences(), rulesReady: true, expertIssues: {},
  expertSummaries: [
    { id: 'reviewer', name: 'Reviewer', description: '', skills: [{ id: 'skill/fixed', name: 'fixed', description: '' }] },
    { id: 'writer', name: 'Writer', description: '', skills: [] },
  ],
  resourceSkills: ['fixed', 'one', 'two', 'three'].map(id => ({ id: 'skill/' + id, name: id, description: '', version: '1', enabled: true })),
  resourceRules: [
    { id: 'rule/required', referenceId: 'required', name: 'Required rule', content: '', source: 'team', required: true },
    { id: 'rule/optional', referenceId: 'optional', name: 'Optional rule', content: '', source: 'personal', required: false },
  ],
  experts: [], skills: [], mcp: [{ name: 'documents', enabled: true }],
  server: { experts: [], skills: [], rules: [], connectors: [] },
})

async function fixture(t: TestContext, session = false) {
  const dom = createMarkdownDom()
  const config = catalog()
  // 夹具覆盖目录和推送中的多种资源形状，断言针对真实投影与菜单。
  const settings = create<Record<string, any>>(() => ({
    config, sessionResources: {}, loadResources: async () => {},
  }))
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/features/settings/store': { useSettings: settings },
    '@/shared/prefs/store': { usePrefs: (select: any) => select({ renderUserMarkdown: true, update() {} }) },
    '@/entities/account/store': { useAuth: (select: any) => select({ account: { id: 'account' } }) },
    '@/features/sessions/store': { useSessions: (select: any) => select({ ready: true }) },
    '@/services/host': { host: {} },
    '@/services/acp': { connect: async () => { throw new Error('Count must not fetch resources') } },
  })
  const { ComposerMenu } = loader.load(loader.source('features/sessions/ComposerMenu.tsx'))
  const { ConversationCapabilities } = loader.load(loader.source('widgets/capabilities/ConversationCapabilities.tsx'))
  const { useCapabilitySelection } = loader.load(loader.source('widgets/capabilities/useCapabilitySelection.ts'))
  const { replaceDraftChange } = loader.load(loader.source('widgets/capabilities/capability-choices.ts'))
  let setChanges!: (changes: ResourcePreferenceChange[]) => void
  function Screen({ expertId = 'reviewer', configurationRevision = 1 }) {
    const [changes, update] = useState<ResourcePreferenceChange[]>([])
    setChanges = update
    const { total } = useCapabilitySelection({ expertId, configurationRevision, ...(session ? { sessionId: 'session' } : { changes }) })
    return createElement(ComposerMenu, {
      resourceCount: total,
      children: (close: () => void) => createElement(ConversationCapabilities, {
        expertId, configurationRevision, onCloseMenu: close, onManage() {},
        ...(session ? { sessionId: 'session' } : { draft: { changes, onChange: (change: ResourcePreferenceChange) => update(previous => replaceDraftChange(previous, change)) } }),
      }),
    })
  }
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const render = async (expertId = 'reviewer', configurationRevision = 1) => {
    await act(async () => root.render(createElement(Screen, { expertId, configurationRevision })))
    await dom.settle()
  }
  await render()
  const click = async (element: Element) => {
    await act(async () => { (element as HTMLElement).click() })
    await dom.settle()
  }
  const trigger = () => document.querySelector<HTMLButtonElement>('.composer-options')!
  const count = (expected: number) => {
    assert.equal(trigger().querySelector('.composer-options-count')?.textContent ?? '', expected ? String(expected) : '')
    assert.equal(trigger().getAttribute('aria-label'), expected ? `composer.actions · composer.configuredResources count=${expected}` : 'composer.actions')
  }
  return { settings, config, render, click, trigger, count,
    changeDraft: async (changes: ResourcePreferenceChange[]) => { await act(async () => setChanges(changes)) },
    publish: async (state: any) => { await act(async () => settings.setState({ sessionResources: { session: state } })) },
  }
}

test('draft total persists after choosing in the existing menu, updates while closed, and hides at zero', async t => {
  const f = await fixture(t)
  f.count(8) // 两条规则、三个额外技能、两个知识库、一个连接器。
  await f.click(f.trigger())
  assert.equal(document.querySelector('.composer-options-menu')?.getAttribute('aria-label'), 'composer.actions')
  const rules = document.querySelector('[aria-label="capabilities.rules.label · 2"]')!
  assert.ok(rules)
  assert.ok(document.querySelector('[aria-label="capabilities.skills.label · 3"]'))
  assert.ok(document.querySelector('[aria-label="settings.sections.knowledgeBases · 2"]'))
  assert.ok(document.querySelector('[aria-label="capabilities.tools.label · 1"]'))
  await f.click(rules)
  const optional = [...document.querySelectorAll('[role="menuitemcheckbox"]')].find(node => node.textContent?.includes('Optional rule'))!
  assert.ok(optional)
  await f.click(optional)
  f.count(7)
  await f.click(f.trigger())
  assert.equal(document.querySelector('.composer-options-menu'), null)
  f.count(7)
  await f.changeDraft([
    { kind: 'resource', id: 'rule/optional', enabled: false },
    { kind: 'skill_selection', ids: [] },
    { kind: 'knowledge_selection', ids: [] },
    { kind: 'resource', id: 'mcp/documents', enabled: false },
  ])
  f.count(1) // 必选规则仍计入。
  await act(async () => f.settings.setState({ config: { ...f.config, resourceRules: [] } }))
  f.count(0)
  assert.equal(document.querySelector('.composer-options-menu'), null)
  await f.changeDraft([{ kind: 'knowledge_selection', ids: ['one'] }])
  f.count(5)
})

test('session count follows pushed preferences and expert revisions without opening or fetching the menu', async t => {
  const f = await fixture(t, true)
  f.count(0)
  const state = {
    sessionId: 'session', expert: f.config.expertSummaries[0], configurationRevision: 1, preferences: preferences(),
    snapshot: { items: [
      { kind: 'mcp_server', id: 'mcp-server/documents', name: 'documents', enabled: true },
      ...['read', 'write', 'search'].map(name => ({ kind: 'tool', id: 'mcp-tool/documents/' + name, parent_id: 'mcp-server/documents', name, enabled: true })),
      { kind: 'tool', id: 'builtin-tool/Read', name: 'Read', enabled: true },
      { kind: 'skill', id: 'skill/native', name: 'Native', source: 'active_expert', enabled: true },
      { kind: 'skill', id: 'skill/internal', name: 'Internal', reason: 'workflow_internal', enabled: true },
    ] },
  }
  await f.publish(state)
  f.count(8)
  await f.render('writer', 2)
  f.count(9) // 旧资源快照里的专家不能覆盖页面已确认的新专家。
  await f.publish({ ...state, configurationRevision: 2, expert: f.config.expertSummaries[1], preferences: { ...preferences(), knowledge_base_ids: [] } })
  f.count(7)
  await f.publish({ ...state, configurationRevision: 3, expert: f.config.expertSummaries[0] })
  f.count(8) // 新快照的专家优先于页面旧身份。
  assert.equal(document.querySelector('.composer-options-menu'), null)
})

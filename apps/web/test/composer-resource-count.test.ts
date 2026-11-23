/**
 * [INPUT]: 依赖真实选择投影、加号菜单、React DOM 与隔离的 Zustand 资源仓库。
 * [OUTPUT]: 验证四类资源汇总、菜单选择回显、关闭后更新、零项隐藏与专家版本切换。五类只读菜单可展开，零勾选时仍显示可选项和解锁提示，支持键盘浏览。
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

const runningHint = 'capabilities.replyInProgress'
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
  window.PointerEvent ??= window.MouseEvent as typeof PointerEvent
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
    '@/entities/account/store': { useAuth: create(() => ({ account: { id: 'account', user: { id: 'me' }, server: { url: 'https://example.test' } } })) },
    '@/services/knowledge-bases': { knowledgeClient: () => ({ list: async () => ({
      knowledge_bases: [{ id: 'guide', name: 'Guide', enabled: true, learned_count: 1, document_count: 1 }], total_count: 1,
    }) }) },
    '@/features/sessions/store': { useSessions: (select: any) => select({ ready: true }) },
    '@/services/host': { host: {}, windowTarget: () => null },
    '@/services/acp': { connect: async () => { throw new Error('Count must not fetch resources') } },
  })
  const { ComposerMenu } = loader.load(loader.source('features/sessions/ComposerMenu.tsx'))
  const { ConversationCapabilities } = loader.load(loader.source('widgets/capabilities/ConversationCapabilities.tsx'))
  const { useCapabilitySelection } = loader.load(loader.source('widgets/capabilities/useCapabilitySelection.ts'))
  const { replaceDraftChange } = loader.load(loader.source('widgets/capabilities/capability-choices.ts'))
  let setChanges!: (changes: ResourcePreferenceChange[]) => void
  function Screen({ expertId = 'reviewer', configurationRevision = 1, readOnlyReason = '' }) {
    const [changes, update] = useState<ResourcePreferenceChange[]>([])
    setChanges = update
    const { total } = useCapabilitySelection({ expertId, configurationRevision, ...(session ? { sessionId: 'session' } : { changes }) })
    return createElement(ComposerMenu, {
      resourceCount: total,
      children: (close: () => void) => createElement(ConversationCapabilities, {
        expertId, configurationRevision, readOnlyReason, onCloseMenu: close, onManage() {},
        onExpertChange() {}, onUseSkill() {},
        ...(session ? { sessionId: 'session' } : { draft: { changes, onChange: (change: ResourcePreferenceChange) => update(previous => replaceDraftChange(previous, change)) } }),
      }),
    })
  }
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const render = async (expertId = 'reviewer', configurationRevision = 1, readOnlyReason = '') => {
    await act(async () => root.render(createElement(Screen, { expertId, configurationRevision, readOnlyReason })))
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

test('locked session menus keep the original rule choices and connection switches visible and read-only', async t => {
  const f = await fixture(t, true)
  const writes: unknown[][] = []
  await act(async () => f.settings.setState({ config: {
    ...f.config, capabilities: { browser: { auto: true, servers: ['web-tools'] } },
    mcp: [...f.config.mcp, { name: 'archive' }],
  }, setSessionResourceEnabled: async (...args: unknown[]) => { writes.push(args) } }))
  await f.render('reviewer', 1, 'replyInProgress')
  await f.click(f.trigger())
  const submenu = () => document.querySelector('.capability-submenu')!
  const rulesEntry = document.querySelector('[aria-label="capabilities.rules.label"]')!
  assert.ok(rulesEntry.classList.contains('opacity-40'))
  await f.click(rulesEntry)
  assert.ok(submenu().querySelector('[role="status"]'))

  const prefs = preferences()
  const state = { sessionId: 'session', preferences: prefs, snapshot: { items: [
    { kind: 'mcp_server', name: 'web-tools', enabled: true, available: true },
  ] } }
  await f.publish(state)
  assert.match(submenu().querySelector('.capability-included')!.textContent!, /Required rule.*capabilities.rules.required/)
  const optional = submenu().querySelector('[role="menuitemcheckbox"]')!
  assert.match(optional.textContent!, /Optional rule/)
  assert.equal(optional.getAttribute('aria-checked'), 'true')
  assert.equal(optional.getAttribute('aria-disabled'), 'true')
  await f.click(optional)
  assert.deepEqual(writes, [])
  await f.publish({ ...state, preferences: { ...prefs, enabled: { ...prefs.enabled, 'rule/optional': false } } })
  assert.equal(optional.getAttribute('aria-checked'), 'false')
  assert.ok(document.querySelector('[aria-label="capabilities.rules.label · 1"]'))

  await f.click(f.trigger())
  await f.click(f.trigger())
  const toolsEntry = document.querySelector('[aria-label="capabilities.tools.label · 2"]')!
  assert.ok(toolsEntry.classList.contains('opacity-40'))
  await f.click(toolsEntry)
  const switches = () => [...submenu().querySelectorAll('[role="switch"]')]
  const connectionSwitch = (name: string) => submenu().querySelector(`[data-connector-id="${name}"]`)!.parentElement!.querySelector('[role="switch"]')!
  assert.equal(switches().length, 3)
  assert.equal(connectionSwitch('documents').getAttribute('aria-checked'), 'true')
  assert.equal(connectionSwitch('web-tools').getAttribute('aria-checked'), 'true')
  assert.equal(connectionSwitch('archive').getAttribute('aria-checked'), 'false')
  assert.ok(switches().every(node => node.matches(':disabled, [aria-disabled="true"]')))
  await f.click(connectionSwitch('documents'))
  assert.deepEqual(writes, [])
  await f.publish({ ...state, preferences: { ...prefs, enabled: { ...prefs.enabled, 'mcp/documents': false, 'mcp/web-tools': false } } })
  assert.equal(switches().length, 3)
  assert.ok(switches().every(node => node.getAttribute('aria-checked') === 'false'))
  await f.render()
  assert.equal(toolsEntry.classList.contains('opacity-40'), false)
  await f.click(connectionSwitch('documents'))
  assert.deepEqual(writes, [['session', 'mcp/documents', true]])
})

test('the inspected expert follows the newest confirmed identity even when resource details are missing', async t => {
  const f = await fixture(t, true)
  await f.render('reviewer', 2, 'replyInProgress')
  const state = { sessionId: 'session', preferences: preferences(), expert: f.config.expertSummaries[1] }
  await f.publish({ ...state, configurationRevision: 1 })
  await f.click(f.trigger())
  await f.click(document.querySelector('[aria-label="capabilities.experts.label"]')!)
  const selected = () => document.querySelector('[role="menuitemradio"][aria-checked="true"] .capability-name')?.textContent
  assert.equal(selected(), 'Reviewer')
  await f.publish({ ...state, configurationRevision: 3 })
  assert.equal(selected(), 'Writer')
  f.count(9)
  await f.publish({ ...state, configurationRevision: 4, expert: undefined })
  assert.equal(selected(), 'Reviewer')
  f.count(8)
})

test('empty selections can be inspected in all three catalogs while a reply is running', async t => {
  const f = await fixture(t, true)
  await f.publish({ sessionId: 'session', preferences: { ...preferences(), enabled: {}, knowledge_base_ids: [] } })
  await f.render('', 1, 'replyInProgress')
  for (const [label, role, option] of [
    ['capabilities.experts.label', 'menuitemradio', 'Writer'],
    ['capabilities.skills.label', 'menuitemcheckbox', 'three'],
    ['settings.sections.knowledgeBases', 'menuitemcheckbox', 'Guide'],
  ]) {
    await f.click(f.trigger())
    const entry = document.querySelector(`[aria-label="${label}"]`)!
    assert.equal(entry.getAttribute('aria-description'), runningHint)
    await f.click(entry)
    const panel = document.querySelector('.capability-submenu')!
    assert.equal(panel.querySelector('[role="note"]')?.textContent, runningHint)
    const search = panel.querySelector<HTMLInputElement>('input:not(:disabled)')!
    await act(async () => {
      search.focus()
      search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    assert.equal(document.activeElement?.getAttribute('role'), role, label)
    const row = [...panel.querySelectorAll(`[role="${role}"]`)].find(item => item.textContent?.includes(option))!
    assert.equal(row.getAttribute('aria-checked'), 'false')
    assert.equal(row.getAttribute('aria-disabled'), 'true')
    await f.click(row)
    assert.equal(row.getAttribute('aria-checked'), 'false')
    assert.ok([...panel.querySelectorAll('.capability-panel-footer [role="menuitem"]')].every(item => item.getAttribute('aria-disabled') === 'true'))
    await f.click(f.trigger())
  }
  await f.render()
  await f.click(f.trigger())
  await f.click(document.querySelector('[aria-label="capabilities.skills.label"]')!)
  const panel = document.querySelector('.capability-submenu')!
  assert.equal(panel.querySelector('[role="note"]'), null)
  assert.ok(panel.querySelector('[role="menuitemcheckbox"]:not([aria-disabled="true"])'))
  await f.render('', 1, 'applyingSettings')
  assert.equal(panel.querySelector('[role="note"]')?.textContent, 'capabilities.applyingSettings')
  assert.equal(panel.querySelector('[role="menuitemcheckbox"]:not([aria-disabled="true"])'), null)
})

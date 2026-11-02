/**
 * [INPUT]: 依赖真实能力面板、级联菜单、React DOM 与隔离 DOM，替换图标、翻译和偏好存储。
 * [OUTPUT]: 验证远程设计专家可见但禁用且不影响普通专家，验证通用助理和设计专家固定在列表上方；验证本次打开固定排序、实时开关、搜索、技能分组、详情往返及重开重排。
 * [POS]: 输入框能力菜单的排序交互回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement, Fragment } from 'react'
import type { ExpertSummary, ResourcePreferenceChange } from '@monkeyai/protocol'
import type { CapabilityChoice, ToolConnection } from '../src/widgets/capabilities/capability-choices.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const choice = (id: string, name: string, selected = false): CapabilityChoice => ({
  id, name, description: '', selected, change: { kind: 'resource', id, enabled: selected },
})
const pair = (prefix: string) => [choice(prefix + 'a', 'Alpha'), choice(prefix + 'b', 'Beta', true)]

async function fixture(t: TestContext, empty = false, remote = false) {
  const dom = createMarkdownDom()
  const window = document.defaultView! as Window & typeof globalThis
  window.PointerEvent ??= window.MouseEvent as typeof PointerEvent
  const previousPointer = Object.getOwnPropertyDescriptor(globalThis, 'PointerEvent')
  Object.defineProperty(globalThis, 'PointerEvent', { configurable: true, value: window.PointerEvent })
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@/services/host': { windowTarget: () => remote ? { transport: 'relay' } : null },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/features/settings/store': { useSettings: () => undefined },
    '@/features/settings/ResourceAvatar': { ResourceAvatar: () => null },
    '@/entities/tool-call/presentation': { describeTool: () => ({ action: 'other' }) },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    '@/shared/prefs/store': { usePrefs: (select: (value: unknown) => unknown) => select({ renderUserMarkdown: true, update() {} }) },
  })
  const panels = loader.load(loader.source('widgets/capabilities/CapabilityPickers.tsx')) as typeof import('../src/widgets/capabilities/CapabilityPickers.tsx')
  const { ComposerMenu, ComposerSubmenu } = loader.load(loader.source('features/sessions/ComposerMenu.tsx')) as typeof import('../src/features/sessions/ComposerMenu.tsx')
  const { createRoot } = await import('react-dom/client')
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  let rules = empty ? [] : [...pair('rule/'), { ...choice('required', 'Required', true), locked: true }]
  let skills = empty ? [] : pair('skill/')
  let builtin = pair('builtin/')
  let connections: ToolConnection[] = [
    { ...choice('connection/a', 'Alpha'), tools: pair('connection/a/') },
    { ...choice('connection/b', 'Beta', true), tools: pair('connection/b/') },
  ]
  const experts: ExpertSummary[] = [
    { id: 'a', name: 'Alpha', description: '', skills: [] },
    { id: 'b', name: 'Beta', description: '', skills: [] },
  ]
  if (remote) experts.push({ id: 'monkeyai-design', name: 'Design', description: '', skills: [] })
  let expert = 'b'
  const onManage = () => {}
  const onChange = async (change: ResourcePreferenceChange) => {
    assert.equal(change.kind, 'resource')
    if (change.kind !== 'resource') return
    const update = (items: CapabilityChoice[]) => items.map(item => item.id === change.id ? { ...item, selected: change.enabled } : item)
    rules = update(rules)
    skills = update(skills)
    builtin = update(builtin)
    connections = connections.map(item => ({ ...item, selected: item.id === change.id ? change.enabled : item.selected, tools: update(item.tools) }))
    render()
  }
  function Screen() {
    return createElement(ComposerMenu, { children: () => createElement(Fragment, null,
      createElement(ComposerSubmenu, { label: 'Rules', icon: [] as any, children: createElement(panels.RulesPanel, { items: rules, onManage, onChange }) }),
      createElement(ComposerSubmenu, { label: 'Skills', icon: [] as any, children: createElement(panels.SkillsPanel, { items: skills, onManage, onChange }) }),
      createElement(ComposerSubmenu, { label: 'Tools', icon: [] as any, children: createElement(panels.ToolsPanel, { builtin, connections, onManage, onChange, onConfigureConnection: async () => {} }) }),
      createElement(ComposerSubmenu, { label: 'Experts', icon: [] as any, children: createElement(panels.ExpertPanel, { experts, value: expert, onManage, onSelect: id => { expert = id; render() } }) }),
    ) })
  }
  function render() { root.render(createElement(Screen)) }
  t.after(async () => {
    await act(async () => root.unmount())
    if (previousPointer) Object.defineProperty(globalThis, 'PointerEvent', previousPointer)
    else Reflect.deleteProperty(globalThis, 'PointerEvent')
    dom.close()
  })
  await act(async () => render())
  const click = async (element: HTMLElement) => {
    assert.ok(element)
    await act(async () => { element.click(); await new Promise<void>(resolve => setImmediate(resolve)) })
    await dom.settle()
  }
  const find = (selector: string, label: string) => {
    const element = [...document.querySelectorAll<HTMLElement>(selector)].find(node => node.textContent === label || node.getAttribute('aria-label') === label || node.querySelector('.capability-name')?.textContent === label)
    assert.ok(element, 'Missing ' + label)
    return element
  }
  const open = async (section: string) => {
    await click(document.querySelector<HTMLElement>('[aria-label="composer.actions"]')!)
    await click(find('[role="menuitem"]', section))
  }
  const close = async () => {
    const input = document.querySelector<HTMLElement>('.capability-search input')!
    await act(async () => input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await dom.settle()
    const trigger = document.querySelector<HTMLElement>('[aria-label="composer.actions"]')!
    if (trigger.getAttribute('aria-expanded') === 'true') await click(trigger)
  }
  const rows = () => [...document.querySelectorAll<HTMLElement>('.capability-list .capability-choice')].map(node => node.getAttribute('data-label') ?? node.querySelector('.capability-name')?.textContent)
  const check = (name: string) => find('[role="menuitemcheckbox"]', name)
  const connectionNames = () => [...document.querySelectorAll('.capability-connection .capability-name')].map(node => node.textContent)
  const search = async (value: string) => {
    const input = document.querySelector<HTMLInputElement>('.capability-search input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
  }
  return { open, close, click, find, rows, check, connectionNames, search, expert: () => expert,
    load: async () => { rules = pair('rule/'); skills = pair('skill/'); await act(async () => render()) },
    updateSkills: async (items: CapabilityChoice[]) => { skills = items; await act(async () => render()) },
  }
}

test('remote expert choices keep design visible but disabled while other experts remain usable', async t => {
  const f = await fixture(t, false, true)
  await f.open('Experts')
  assert.deepEqual(f.rows().slice(0, 2), ['home.generalExpert', 'Design'], 'built-in experts stay above the selected expert')
  assert.equal(document.querySelector('.capability-section-label')?.textContent, 'capabilities.experts.pinned')
  const design = f.find('[role="menuitemradio"]', 'Design')
  assert.equal(design.getAttribute('aria-disabled'), 'true')
  assert.equal(design.getAttribute('title'), 'design.remoteUnavailable')
  assert.match(design.textContent!, /design.remoteUnavailable/, '禁用原因直接可见，不依赖禁用元素的悬停提示')
  await f.click(design)
  assert.equal(f.expert(), 'b')
  await f.click(f.find('[role="menuitemradio"]', 'Alpha'))
  assert.equal(f.expert(), 'a')
})

test('rules keep their positions and required-first order until the menu reopens', async t => {
  const f = await fixture(t)
  await f.open('Rules')
  assert.equal(document.querySelector('.capability-list')!.firstElementChild!.querySelector('.capability-name')!.textContent, 'Required')
  assert.deepEqual(f.rows(), ['Beta', 'Alpha'])
  const alpha = f.check('Alpha')
  await f.click(alpha)
  assert.equal(alpha.getAttribute('aria-checked'), 'true')
  assert.deepEqual(f.rows(), ['Beta', 'Alpha'])
  await f.click(f.check('Beta'))
  assert.equal(f.check('Beta').getAttribute('aria-checked'), 'false')
  assert.deepEqual(f.rows(), ['Beta', 'Alpha'])
  await f.close()
  await f.open('Rules')
  assert.deepEqual(f.rows(), ['Alpha', 'Beta'])
})

test('skills keep grouping, search order and live checkmarks until reopening', async t => {
  const f = await fixture(t)
  await f.open('Skills')
  const labels = () => [...document.querySelectorAll('.capability-section-label')].map(node => node.textContent)
  assert.deepEqual(f.rows(), ['Beta', 'Alpha'])
  const initialLabels = labels()
  await f.click(f.check('Alpha'))
  await f.click(f.check('Beta'))
  assert.deepEqual(f.rows(), ['Beta', 'Alpha'])
  assert.deepEqual(labels(), initialLabels)
  await f.search('Alpha')
  assert.deepEqual(f.rows(), ['Alpha'])
  await f.search('')
  assert.deepEqual(f.rows(), ['Beta', 'Alpha'])
  await f.close()
  await f.open('Skills')
  assert.deepEqual(f.rows(), ['Alpha', 'Beta'])
})

test('connection switches and detail round trips keep the original list order', async t => {
  const f = await fixture(t)
  await f.open('Tools')
  assert.deepEqual(f.connectionNames(), ['Beta', 'Alpha'])
  await f.click(f.find('[role="switch"]', 'settings.liveResources.toggle name=Alpha'))
  assert.deepEqual(f.connectionNames(), ['Beta', 'Alpha'])
  await f.click(f.find('.capability-connection [role="menuitem"]', 'Alpha'))
  await f.click(f.check('Alpha'))
  assert.deepEqual(f.rows(), ['Beta', 'Alpha'])
  await f.click(f.find('[role="menuitem"]', 'capabilities.tools.back'))
  assert.deepEqual(f.connectionNames(), ['Beta', 'Alpha'])
  await f.click(f.find('.capability-connection [role="menuitem"]', 'Alpha'))
  assert.deepEqual(f.rows(), ['Beta', 'Alpha'])
  await f.close()
  await f.open('Tools')
  assert.deepEqual(f.connectionNames(), ['Alpha', 'Beta'])
  await f.click(f.find('.capability-connection [role="menuitem"]', 'Alpha'))
  assert.deepEqual(f.rows(), ['Alpha', 'Beta'])
})

test('builtin tool toggles keep their positions through detail navigation', async t => {
  const f = await fixture(t)
  await f.open('Tools')
  await f.click(document.querySelector<HTMLElement>('[data-connector-builtin]')!)
  assert.deepEqual(f.rows(), ['Beta', 'Alpha'])
  await f.click(f.check('Alpha'))
  assert.deepEqual(f.rows(), ['Beta', 'Alpha'])
  await f.click(f.find('[role="menuitem"]', 'capabilities.tools.back'))
  await f.click(document.querySelector<HTMLElement>('[data-connector-builtin]')!)
  assert.deepEqual(f.rows(), ['Beta', 'Alpha'])
  await f.close()
  await f.open('Tools')
  await f.click(document.querySelector<HTMLElement>('[data-connector-builtin]')!)
  assert.deepEqual(f.rows(), ['Alpha', 'Beta'])
})

test('expert selection updates without moving the newly selected row', async t => {
  const f = await fixture(t)
  await f.open('Experts')
  const before = f.rows()
  assert.deepEqual(before, ['home.generalExpert', 'Beta', 'Alpha'])
  assert.equal(document.querySelector('.capability-section-label')?.textContent, 'capabilities.experts.pinned')
  await f.click(f.find('[role="menuitemradio"]', 'Alpha'))
  assert.equal(f.find('[role="menuitemradio"]', 'Alpha').getAttribute('aria-checked'), 'true')
  assert.deepEqual(f.rows(), before)
  await f.search('Alpha')
  assert.deepEqual(f.rows(), ['Alpha'], 'a search that misses the pinned experts does not keep an empty pinned heading')
  assert.equal(document.querySelector('.capability-section-label'), null)
  await f.search('')
  assert.deepEqual(f.rows(), before)
  await f.close()
  await f.open('Experts')
  assert.deepEqual(f.rows(), ['home.generalExpert', 'Alpha', 'Beta'], 'reopening moves only the non-pinned experts')
})

test('late-loaded catalogs are sorted and new or removed items retain live data', async t => {
  const f = await fixture(t, true)
  await f.open('Skills')
  await f.load()
  assert.deepEqual(f.rows(), ['Beta', 'Alpha'])
  await f.click(f.check('Alpha'))
  await f.updateSkills([
    { ...choice('skill/a', 'Alpha', true), description: 'Updated', locked: true },
    choice('skill/c', 'Gamma'),
  ])
  assert.deepEqual(f.rows(), ['Alpha', 'Gamma'])
  assert.equal(f.check('Alpha').getAttribute('aria-disabled'), 'true')
  assert.match(f.check('Alpha').textContent!, /Updated/)
})

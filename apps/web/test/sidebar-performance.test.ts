/**
 * [INPUT]: 真实侧栏、分组投影、项目状态与可控滚动几何。
 * [OUTPUT]: 验证五千条历史有界挂载、首尾滚动、跨屏多选、归档不追滚、收起释放、焦点保留与开合不重排。
 * [POS]: 侧栏长列表性能和行为回归，不连接真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

const require = createRequire(import.meta.url)
const session = (index: number, extra: object = {}) => ({
  id: 'task-' + String(index).padStart(5, '0'), title: '任务 ' + index, cwd: '/p',
  projectId: 'p', status: 'idle', updatedAt: new Date(Date.UTC(2026, 10, 16) - index * 1000).toISOString(), ...extra,
})
const project = { id: 'p', name: '项目', cwd: '/p', createdAt: '', expanded: true }

async function sidebar(t: any, count: number, initial = '/', extra: object = {}) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const { create } = require('zustand')
  const router = require('react-router')
  const noop = async () => {}
  const useSessions = create(() => ({
    sessions: Array.from({ length: count }, (_, index) => session(index, index === 3 ? { status: 'running' } : {})),
    views: {}, attention: {}, ready: true, rename: noop, remove: noop, removeMany: noop,
    setPinned: noop, setArchived: noop, ...extra,
  }))
  const useProjects = create((set: any) => ({
    projects: [project], loaded: true, error: null, load: noop,
    setExpanded: async (id: string, expanded: boolean) => set((state: any) => ({
      projects: state.projects.map((item: any) => item.id === id ? { ...item, expanded } : item),
    })),
  }))
  const Pass = ({ children }: any) => React.createElement('div', null, children)
  const Button = ({ children, render, isActive, showOnHover, variant, size, closeOnClick, ...props }: any) => React.isValidElement(render)
    ? React.cloneElement(render as React.ReactElement<any>, { ...props, children })
    : React.createElement('button', props, children)
  const Container = ({ children, ...props }: any) => React.createElement('div', props, children)
  const List = ({ children, ...props }: any) => React.createElement('ul', props, children)
  const Item = ({ children, ...props }: any) => React.createElement('li', props, children)
  const dependencies: Record<string, any> = {
    'react-i18next': fakeTranslation(),
    '@/features/sessions/store': { useSessions },
    '@/features/projects/store': { useProjects },
    '@/services/host': { host: {}, windowTarget: () => null },
    '@/features/settings/store': { useSettings: (select: any) => select({ config: null, sessionResources: {} }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
    '@/entities/account/store': { useAuth: (select: any) => select({ account: null }) },
    '@/shared/hotkeys/useHotkey': { isMac: false, shortcutKeys: () => [], useHotkeyBinding: () => null },
    '@/shared/prefs/store': { SIDEBAR_WIDTH_MIN: 200, SIDEBAR_WIDTH_MAX: 400 },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    './SidebarBrand': { SidebarBrand: Pass },
    './SidebarUserMenu': { SidebarUserMenu: () => null },
    './NameDialog': { NameDialog: () => null },
    './DeviceSwitcher': { DeviceSwitcher: () => null },
    '@/features/projects/ProjectSortMenu': { ProjectSortMenu: () => null },
    '@/features/projects/CreateProjectDialog': { CreateProjectDialog: () => null },
    '@/features/projects/RelocateProjectDialog': { RelocateProjectDialog: () => null },
    '@/features/sessions/SessionStatus': { SessionStatusBadge: () => null },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
  }
  for (const name of ['button', 'input', 'checkbox']) dependencies['@monkeyai/ui/components/' + name] = new Proxy({}, { get: () => Button })
  for (const name of ['dialog', 'alert-dialog']) dependencies['@monkeyai/ui/components/' + name] = new Proxy({}, { get: () => () => null })
  dependencies['@monkeyai/ui/components/dropdown-menu'] = new Proxy({}, { get: (_, name) => name === 'DropdownMenuContent' ? () => null : name === 'DropdownMenuItem' || name === 'DropdownMenuTrigger' ? Button : Pass })
  dependencies['@monkeyai/ui/components/sidebar'] = new Proxy({}, { get: (_, name) =>
    name === 'useSidebar' ? () => ({ open: true, isMobile: false }) :
    name === 'SidebarMenuButton' || name === 'SidebarMenuAction' ? Button :
    name === 'SidebarMenu' ? List : name === 'SidebarMenuItem' ? Item :
    name === 'SidebarContent' ? Container : name === 'SidebarGroupLabel' ? (props: any) => props.render ? Button(props) : Pass(props) : Pass,
  })
  const originalRect = window.HTMLElement.prototype.getBoundingClientRect
  const heightOf = (node: HTMLElement) => {
    const children = [...node.children] as HTMLElement[]
    return children.reduce((height, child) => height + (child.classList.contains('sidebar-session-spacer') ? parseFloat(child.style.height) : 32), 0) +
      Math.max(0, children.length - 1) * 2 + (node.classList.contains('sidebar-project-tasks') ? 6 : 0)
  }
  Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return this.classList.contains('sidebar-content') ? 340 : 0 } })
  Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return this.classList.contains('sidebar-session-list') ? heightOf(this) : 32 } })
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList.contains('sidebar-content')) return { top: 100, bottom: 440, height: 340, width: 280, left: 0, right: 280, x: 0, y: 100, toJSON() {} } as DOMRect
    if (this.classList.contains('sidebar-session-list')) {
      const viewport = this.closest<HTMLElement>('.sidebar-content')!
      const lists = [...viewport.querySelectorAll<HTMLElement>('.sidebar-session-list')]
      const preceding = lists.slice(0, lists.indexOf(this)).reduce((height, list) => height + heightOf(list), 0)
      const top = 100 + preceding - viewport.scrollTop
      return { top, bottom: top + heightOf(this), height: heightOf(this), width: 280, left: 0, right: 280, x: 0, y: top, toJSON() {} } as DOMRect
    }
    return originalRect.call(this)
  }
  const loader = createSourceLoader(dependencies)
  const { AppSidebar } = loader.load(loader.source('app/shell/AppSidebar.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(router.MemoryRouter, { initialEntries: [initial] }, React.createElement(AppSidebar))))
  await dom.settle()
  const viewport = container.querySelector<HTMLElement>('.sidebar-content')!
  const link = (index: number) => container.querySelector<HTMLAnchorElement>('a[href="/sessions/' + session(index).id + '"]')
  const rows = () => [...container.querySelectorAll('[data-context-session]')]
  const click = async (node: Element, init: MouseEventInit = {}) => React.act(async () => {
    node.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }))
  })
  const scroll = async (index: number) => {
    await React.act(async () => { viewport.scrollTop = index * 34; viewport.dispatchEvent(new window.Event('scroll')) })
    await dom.settle()
  }
  return { dom, loader, container, viewport, useSessions, useProjects, rows, link, click, scroll }
}

test('100, 1000 and 5000 historical tasks mount only a viewport and scrolling reaches both ends', { timeout: UI_TEST_TIMEOUT }, async t => {
  const f = await sidebar(t, 100)
  for (const count of [100, 1000, 5000]) {
    await React.act(async () => { f.viewport.scrollTop = 0; f.useSessions.setState({ sessions: Array.from({ length: count }, (_, index) => session(index)) }) })
    await f.dom.settle()
    assert.ok(f.rows().length <= 24, count + ' 条历史的挂载数量有界')
    assert.ok(f.link(0))
    assert.equal(f.link(0)!.parentElement!.getAttribute('aria-posinset'), '1')
    assert.equal(f.link(0)!.parentElement!.getAttribute('aria-setsize'), String(count), '读屏保留完整任务数量')
    assert.equal(f.link(count - 1), null)
    await f.scroll(count - 10)
    assert.ok(f.link(count - 1), '滚动到底可以访问最后一条')
    assert.equal(f.link(0), null, '首屏行离屏后释放')
    assert.ok(f.rows().length <= 24)
    const list = f.container.querySelector<HTMLElement>('.sidebar-session-list')!
    assert.equal(list.offsetHeight, count * 34 - 2 + 6, '占位保留完整滚动高度')
    await f.scroll(0)
    assert.ok(f.link(0), '滚回顶部重新挂载首条')
  }
  await f.click(f.container.querySelector('.sidebar-project-toggle')!)
  assert.equal(f.rows().length, 0, '长列表收起立即释放所有任务行')
  assert.equal(f.container.querySelector('.sidebar-project-toggle')!.getAttribute('aria-expanded'), 'false')
})

test('range selection and select-all include unmounted tasks while skipping running tasks', { timeout: UI_TEST_TIMEOUT }, async t => {
  const f = await sidebar(t, 1000)
  await f.click(f.link(0)!, { ctrlKey: true })
  await f.scroll(200)
  assert.equal(f.link(0), null)
  await f.click(f.link(205)!, { shiftKey: true })
  assert.match(f.container.querySelector('.sidebar-selection-count')!.textContent!, /count=205/, '包含屏外 0 到 205，跳过执行中的第 3 条')
  const all = f.container.querySelector('[aria-label="nav.selectAll"]')!
  await f.click(all)
  assert.match(f.container.querySelector('.sidebar-selection-count')!.textContent!, /count=999/, '全选不是只选屏内')
  await f.click(f.container.querySelector('.sidebar-project-toggle')!)
  assert.equal(f.container.querySelector('[role="toolbar"]'), null, '收起后清理不可见分组中的选择')
})

test('opening a deep active task reveals it and scrolling preserves focused rows without retaining the intervening history', { timeout: UI_TEST_TIMEOUT }, async t => {
  const f = await sidebar(t, 5000, '/sessions/' + session(4000).id)
  assert.ok(f.link(4000), '当前任务在初次打开时进入可见窗口')
  assert.ok(f.viewport.scrollTop > 100000)
  await React.act(async () => f.link(4000)!.focus())
  await f.scroll(0)
  assert.ok(f.link(4000), '离屏焦点行不被卸载')
  assert.equal(document.activeElement, f.link(4000))
  assert.ok(f.rows().length <= 25, '不挂载焦点与视口之间的四千条历史')
  const action = f.link(4000)!.parentElement!.querySelector<HTMLButtonElement>('button')!
  await React.act(async () => action.focus())
  const event = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
  await React.act(async () => action.dispatchEvent(event))
  assert.equal(event.defaultPrevented, true)
  assert.equal(document.activeElement, f.link(4001), 'Tab 进入紧邻任务而不是跳过未挂载行')
  assert.ok(f.rows().length <= 25)
})

test('当前会话归档或撤销归档不改变侧栏滚动位置', { timeout: UI_TEST_TIMEOUT }, async t => {
  const active = session(25, { projectId: undefined })
  const archive = Array.from({ length: 41 }, (_, index) => session(index + 50, { projectId: undefined, archivedAt: '2026-11-16' }))
  const history = Array.from({ length: 41 }, (_, index) => session(index, { projectId: undefined }))
  const f = await sidebar(t, 0, '/sessions/' + active.id, { sessions: [...history, ...archive] })
  await f.click(f.container.querySelector('.sidebar-archived-toggle')!)
  await f.scroll(20)
  const before = f.viewport.scrollTop
  await React.act(async () => f.useSessions.setState({ sessions: [...history.filter(s => s.id !== active.id), { ...active, archivedAt: '2026-11-17' }, ...archive] }))
  await f.dom.settle()
  assert.equal(f.viewport.scrollTop, before, '不追到已展开的归档列表')
  await f.scroll(45)
  const archivedPosition = f.viewport.scrollTop
  await React.act(async () => f.useSessions.setState({ sessions: [...history, ...archive] }))
  await f.dom.settle()
  assert.equal(f.viewport.scrollTop, archivedPosition, '撤销归档不跳回原分组')
})

test('short lists retain closing content only until the transition ends and initially collapsed lists mount no task rows', { timeout: UI_TEST_TIMEOUT }, async t => {
  const f = await sidebar(t, 2)
  const toggle = f.container.querySelector('.sidebar-project-toggle')!
  await f.click(toggle)
  assert.equal(f.rows().length, 2, '短列表保留离场动画')
  const clip = f.container.querySelector('.sidebar-list-clip')!
  await React.act(async () => clip.dispatchEvent(Object.assign(new window.Event('transitionend', { bubbles: true }), { propertyName: 'grid-template-rows' })))
  assert.equal(f.rows().length, 0, '动画结束后卸载，不再持续订阅')
  await f.click(toggle)
  assert.equal(f.rows().length, 2, '再次展开恢复完整短列表')
  await React.act(async () => f.useSessions.setState({ sessions: [session(0, { archivedAt: '2026-11-16T00:00:00Z' })] }))
  assert.equal(f.rows().length, 0, '收起的归档组不提前挂载历史')
})

test('project expansion and equivalent save results reuse grouped tasks; changing sort still changes their order', { timeout: UI_TEST_TIMEOUT }, async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({})
  const { useSidebarSessionGroups } = loader.load(loader.source('app/shell/useSidebarSessionGroups.ts'))
  const sessions = Array.from({ length: 1000 }, (_, index) => session(index))
  const container = document.createElement('div')
  const root = createRoot(container)
  let result: any
  function Probe({ projects }: any) { result = useSidebarSessionGroups(sessions, projects); return null }
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(Probe, { projects: [project] })))
  const original = result
  await React.act(async () => root.render(React.createElement(Probe, { projects: [{ ...project, expanded: false }] })))
  assert.equal(result, original, '开合不重新分组、排序或扫描归档')
  await React.act(async () => root.render(React.createElement(Probe, { projects: [{ ...project, expanded: false }] })))
  assert.equal(result, original, '等值项目回执不重算')
  await React.act(async () => root.render(React.createElement(Probe, { projects: [{ ...project, sort: 'updated-asc' }] })))
  assert.notEqual(result, original)
  assert.equal(result.tasks.get('p')[0].id, session(999).id, '显式改排序仍然生效')
})

test('equivalent expansion saves notify once and out-of-order replies cannot undo the latest expansion', async () => {
  const { create } = require('zustand')
  const pending: ((project: unknown) => void)[] = []
  const loader = createSourceLoader({
    zustand: { create },
    '@/services/acp': { connect: async () => ({ request: async () => new Promise(resolve => pending.push(resolve)) }) },
  })
  const { useProjects } = loader.load(loader.source('features/projects/store.ts'))
  useProjects.setState({ projects: [project] })
  let notifications = 0
  const unsubscribe = useProjects.subscribe(() => notifications++)
  const closing = useProjects.getState().setExpanded('p', false)
  await new Promise(resolve => setImmediate(resolve))
  pending.shift()!({ ...project, expanded: false })
  await closing
  assert.equal(notifications, 1, '保存等值回执不重复刷新侧栏')
  const opening = useProjects.getState().setExpanded('p', true)
  const reclosing = useProjects.getState().setExpanded('p', false)
  await new Promise(resolve => setImmediate(resolve))
  pending[1]({ ...project, expanded: false })
  await reclosing
  pending[0]({ ...project, expanded: true })
  await opening
  assert.equal(useProjects.getState().projects[0].expanded, false, '较早的展开回执不能覆盖最后一次收起')
  unsubscribe()
})

/**
 * [INPUT]: 依赖侧栏源码、React 路由和本机窗口宿主替身。
 * [OUTPUT]: 验证项目任务排序与选择持久化。
 * [POS]: 本机侧栏行为回归，宿主替身明确声明窗口目标。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import * as errors from '../src/shared/errors.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

// 项目名右边的排序入口：换一种排法，任务顺序立刻变，选择也写回本机。
test('a project sorts its own tasks by created or updated time in either direction, and remembers the choice', { timeout: UI_TEST_TIMEOUT }, async t => {
  const dom = createMarkdownDom()
  const require = createRequire(import.meta.url)
  const { createRoot } = await import('react-dom/client')
  const { create } = require('zustand')
  const { methods } = require('@agentclientprotocol/sdk')
  const { createMemoryRouter, RouterProvider } = require('react-router')
  const saved: [string, string][] = []
  const project = { id: 'p', name: 'Project', cwd: '/p', createdAt: '', expanded: true, sort: undefined as string | undefined }
  let rerender!: () => void
  const projects = {
    projects: [project],
    loaded: true,
    error: null,
    load() {},
    setExpanded: async () => {},
    move: async () => {},
    setSort: async (id: string, sort: string) => {
      saved.push([id, sort])
      project.sort = sort
      rerender()
    },
  }
  const Pass = ({ children }: any) => React.createElement('div', null, children)
  const Button = ({ children, render, isActive, showOnHover, variant, size, ...props }: any) => React.isValidElement(render)
    ? React.cloneElement(render as React.ReactElement<any>, { children, ...props })
    : React.createElement('button', props, children)
  const dependencies: Record<string, any> = {
    'react-i18next': fakeTranslation(),
    zustand: { create },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }), disconnect() {}, methods, setHandlers() {}, supportsSchedules: () => false },
    '@/services/host': { host: { getAppInfo: async () => ({ version: 'test' }) }, windowTarget: () => null },
    '@/shared/errors': errors,
    '@/shared/hotkeys/Shortcut': { Shortcut: () => null, HotkeyHint: () => null },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    '@/features/projects/store': { useProjects: (select: any) => select(projects) },
    '@/features/projects/CreateProjectDialog': { CreateProjectDialog: () => null },
    '@/features/sessions/SessionStatus': { SessionStatusBadge: () => null },
    '@/features/updates/UpdateAction': { UpdateAction: () => null },
  }
  for (const name of ['button', 'dialog', 'alert-dialog', 'input']) dependencies['@monkeyai/ui/components/' + name] = new Proxy({}, { get: (_, key) => key === 'Button' ? Button : Pass })
  const List = ({ children, ...props }: any) => React.createElement('ul', props, children)
  const Item = ({ children, ...props }: any) => React.createElement('li', props, children)
  dependencies['@monkeyai/ui/components/sidebar'] = new Proxy({}, { get: (_, key) => key === 'useSidebar' ? () => ({ open: true, isMobile: false }) : key === 'SidebarMenuButton' || key === 'SidebarMenuAction' ? Button : key === 'SidebarMenu' ? List : key === 'SidebarMenuItem' ? Item : Pass })
  dependencies['@monkeyai/ui/components/dropdown-menu'] = new Proxy({}, { get: (_, key) => key === 'DropdownMenuItem' || key === 'DropdownMenuTrigger' ? Button : Pass })
  const loader = createSourceLoader(dependencies)
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts'))
  const { AppSidebar } = loader.load(loader.source('app/shell/AppSidebar.tsx'))
  const at = (hours: number) => new Date(Date.UTC(2026, 8, 20, hours)).toISOString()
  // 建立顺序（early → late）和活动顺序（late → early）相反，两种时间排出的结果才分得开
  useSessions.setState({
    ready: true,
    views: {},
    sessions: [
      { id: 'early', cwd: '/p', projectId: 'p', title: 'early', status: 'idle', createdAt: at(1), updatedAt: at(9) },
      { id: 'late', cwd: '/p', projectId: 'p', title: 'late', status: 'idle', createdAt: at(5), updatedAt: at(2) },
    ],
  })
  const router = createMemoryRouter([{ path: '/', element: React.createElement(AppSidebar) }], { initialEntries: ['/'] })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  rerender = () => { useSessions.setState((state: any) => ({ sessions: [...state.sessions] })) }
  t.after(async () => {
    await React.act(async () => { useSessions.getState().reset(); root.unmount() })
    router.dispose()
    dom.close()
  })
  await React.act(async () => { root.render(React.createElement(RouterProvider, { router })); await new Promise(resolve => setImmediate(resolve)) })

  const order = () => [...container.querySelectorAll('.sidebar-project-tasks a')].map(node => node.getAttribute('href'))
  const option = (field: string) => container.querySelector<HTMLButtonElement>(`[data-sort-field="${field}"]`)!
  const pick = async (field: string) => {
    await React.act(async () => option(field).dispatchEvent(new (document.defaultView as any).MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })))
    await new Promise(resolve => setImmediate(resolve))
  }

  assert.deepEqual(order(), ['/sessions/early', '/sessions/late'], '默认按最近活动排')
  assert.ok(container.querySelector('.sidebar-project-sort'), '排序入口就在项目名那一行')
  assert.equal(option('updated').getAttribute('data-current'), 'desc', '当前那条带着方向')
  assert.equal(option('created').getAttribute('data-current'), null)

  // 换一个时间：从最新在前开始，不继承上一个方向
  await pick('created')
  assert.deepEqual(saved, [['p', 'created-desc']], '选择写回本机，按项目记')
  assert.deepEqual(order(), ['/sessions/late', '/sessions/early'], '最新建的在前')
  // 已经选中的再点一次就是翻方向
  await pick('created')
  assert.deepEqual(order(), ['/sessions/early', '/sessions/late'], '最早建的在前')
  assert.equal(option('created').getAttribute('data-current'), 'asc')
  await pick('created')
  assert.deepEqual(order(), ['/sessions/late', '/sessions/early'], '再点回去')
  await pick('updated')
  assert.deepEqual(order(), ['/sessions/early', '/sessions/late'], '最近更新的在前')
  assert.deepEqual(saved.map(([, sort]) => sort), ['created-desc', 'created-asc', 'created-desc', 'updated-desc'])
})

// 上面那条用的是菜单替身，装配错误（比如组标签放在 RadioGroup 外面）它看不见，所以这里开一次真的菜单。
test('the real menu opens with both groups and reports the combination that was picked', { timeout: UI_TEST_TIMEOUT }, async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const window = document.defaultView as any
  const globals: [string, unknown][] = [
    ['PointerEvent', window.MouseEvent],
    ['ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }],
  ]
  const previous = globals.map(([name]) => Object.getOwnPropertyDescriptor(globalThis, name))
  for (const [name, value] of globals) {
    window[name] ??= value
    Object.defineProperty(globalThis, name, { configurable: true, value: window[name] ?? value })
  }
  const picked: string[] = []
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
  })
  const { ProjectSortMenu } = loader.load(loader.source('features/projects/ProjectSortMenu.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    globals.forEach(([name], index) => { if (previous[index]) Object.defineProperty(globalThis, name, previous[index]!); else Reflect.deleteProperty(globalThis, name) })
    dom.close()
  })
  const project = { id: 'p', name: 'Project', cwd: '/p', createdAt: '', sort: 'created-asc' as const }
  await React.act(async () => {
    root.render(React.createElement(ProjectSortMenu, { project, onChange: (sort: string) => picked.push(sort) }))
    await new Promise(resolve => setImmediate(resolve))
  })
  const trigger = container.querySelector('button')!
  await React.act(async () => trigger.click())
  await dom.settle()

  const items = [...document.querySelectorAll('[data-sort-field]')] as HTMLElement[]
  assert.deepEqual(items.map(item => item.textContent), ['projects.sort.updated', 'projects.sort.created'], '只有两条：按哪个时间排')
  assert.deepEqual(items.map(item => item.getAttribute('data-current')), [null, 'asc'], '方向记在当前那条上')

  // 选完菜单就收起来，不用再点一次空白
  await React.act(async () => items[0].click())
  await dom.settle()
  assert.deepEqual(picked, ['updated-desc'])
  assert.equal(document.querySelector('[data-sort-field]'), null, '选完菜单自己关掉')
})

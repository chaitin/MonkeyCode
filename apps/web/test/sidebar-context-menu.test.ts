/**
 * [INPUT]: 依赖侧栏组件、会话 store 、本机窗口目标与 DOM 替身。
 * [OUTPUT]: 验证会话与项目菜单互斥、长按及鼠标目标稳定、长标题行内滚动，以及本机菜单按对话定位请求日志。
 * [POS]: 宿主与界面边界的行为回归；依赖由测试替身注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import * as errors from '../src/shared/errors.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

test('sidebar titles restore inline scrolling without mounting hover cards', () => {
  const sidebar = readFileSync(new URL('../src/app/shell/AppSidebar.tsx', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../src/app/shell/sidebar.css', import.meta.url), 'utf8')
  assert.doesNotMatch(sidebar, /SessionHoverCard|useSessionHoverCard|aria-describedby/)
  assert.match(css, /container-type: inline-size/)
  assert.match(sidebar, /<SidebarTitle[ >]/)
  assert.doesNotMatch(css, /transition: transform 1\.6s linear 320ms/)
})

// 侧栏右键：会话行和项目标题弹整栏共用的那份菜单，条目和 ⋯ 一样；别处放行给全局编辑菜单；触屏长按后松手的那次点击不算数。
test('session and project menus keep their target, switch exclusively, pass through other spots, and isolate long-press clicks', { timeout: UI_TEST_TIMEOUT }, async t => {
  const dom = createMarkdownDom()
  const require = createRequire(import.meta.url)
  const { createRoot } = await import('react-dom/client')
  const { create } = require('zustand')
  const { methods } = require('@agentclientprotocol/sdk')
  const { createMemoryRouter, Outlet, useParams } = require('react-router')
  let router: any
  const roots: ReturnType<typeof createRoot>[] = []
  const requests: { method: string; params: any }[] = []
  const logQueries: { sessionId?: string }[] = []
  const revealed: string[] = []
  const notices: string[] = []
  let loggingEnabled = false
  let target: { transport: string; name: string } | null = null
  const Pass = ({ children }: any) => React.createElement('div', null, children)
  // 透传属性的替身：右键处理挂在内容区上，行上的 data-context-* 也要落到 DOM
  const Div = ({ children, ...props }: any) => React.createElement('div', props, children)
  const Button = ({ children, render, isActive, showOnHover, variant, size, closeOnClick, ...props }: any) => React.isValidElement(render)
    ? React.cloneElement(render as React.ReactElement<any>, { children, ...props })
    : React.createElement('button', props, children)
  const List = ({ children, ...props }: any) => React.createElement('ul', props, children)
  const Item = ({ children, ...props }: any) => React.createElement('li', props, children)
  // 行上的 ⋯ 和右键菜单都受控。关掉时仍留一个开关，测试才能把 ⋯ 打开；打开后才渲染 role=menu。
  const Menu = ({ children, open, onOpenChange }: any) => open === undefined
    ? Pass({ children })
    : React.createElement(React.Fragment, null,
      React.createElement('button', { type: 'button', 'data-floating-toggle': '', onClick: () => onOpenChange?.(!open) }),
      open ? React.createElement('div', { role: 'menu' }, children) : null,
    )
  const project = { id: 'p', name: 'p', cwd: '/p', createdAt: '', expanded: true }
  const projects = { projects: [project], loaded: true, error: null, load() {}, setExpanded: async () => {}, move: async () => {} }
  const dependencies: Record<string, any> = {
    'react-dom/client': { createRoot: (...args: Parameters<typeof createRoot>) => { const root = createRoot(...args); roots.push(root); return root } },
    'react-i18next': fakeTranslation(),
    zustand: { create },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    sonner: { toast: { info: (message: string) => notices.push(message) } },
    '@/services/acp': {
      connect: async () => ({ request: async (method: string, params: any) => {
        if (method === '_monkeyai/runtime/request-logging/get') {
          logQueries.push(params)
          return { enabled: loggingEnabled, path: loggingEnabled && params.sessionId === 'a' ? '/logs/requests/session-a.log' : undefined }
        }
        requests.push({ method, params })
        return method === '_monkeyai/session/flags' ? { pinned: params.pinned ?? false, archivedAt: null } : {}
      } }),
      disconnect() {}, methods, setHandlers() {},
      supportsSchedules: () => false,
    },
    '@/services/host': { host: { kind: 'electron', getAppInfo: async () => ({ version: 'test' }), revealInFolder: async (path: string) => revealed.push(path) }, windowTarget: () => target, initializeWindowTarget: async () => {} },
    './DeviceSwitcher': { DeviceSwitcher: () => null },
    '@/shared/errors': errors,
    '@/shared/hotkeys/Shortcut': { Shortcut: () => null, HotkeyHint: () => null },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    '@/features/projects/store': { useProjects: (select: any) => select(projects) },
    '@/features/projects/CreateProjectDialog': { CreateProjectDialog: () => null },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ isOpen: false, show() {} }) },
    '@/features/sessions/SessionStatus': { SessionStatusBadge: () => null },
    '@/entities/account/store': { useAuth: Object.assign((select: (state: unknown) => unknown) => select({ account: null, accounts: [] }), { getState: () => ({ hydrate: async () => {} }) }) },
    '@/shared/prefs/store': { usePrefs: Object.assign((select: any) => select({ hideIdentity: false, update() {} }), { getState: () => ({ hydrate: async () => {}, locale: 'en-US' }), subscribe: () => () => {} }) },
    '@/shared/i18n': { initI18n: async (locale: string) => locale },
    './compose': { composeStores() {} },
    './providers': { Providers: Pass },
    './router': { get router() { return router } },
  }
  for (const name of ['button', 'dialog', 'alert-dialog', 'input']) dependencies['@monkeyai/ui/components/' + name] = new Proxy({}, { get: (_, key) => key === 'Button' ? Button : Pass })
  dependencies['@monkeyai/ui/components/sidebar'] = new Proxy({}, { get: (_, key) => key === 'useSidebar' ? () => ({ open: true, isMobile: false }) : key === 'SidebarMenuButton' ? Button : key === 'SidebarContent' ? Div : key === 'SidebarMenu' ? List : key === 'SidebarMenuItem' ? Item : Pass })
  dependencies['@monkeyai/ui/components/dropdown-menu'] = new Proxy({}, { get: (_, key) => key === 'DropdownMenuItem' ? Button : key === 'DropdownMenu' ? Menu : Pass })
  const loader = createSourceLoader(dependencies)
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts'))
  const { AppSidebar } = loader.load(loader.source('app/shell/AppSidebar.tsx'))
  const base = Date.now()
  const session = (id: string, extra: Record<string, unknown> = {}) => ({ id, cwd: '/w', title: id, status: 'idle', updatedAt: new Date(base).toISOString(), ...extra })
  useSessions.setState({ ready: true, sessions: [session('a'), session('b', { projectId: 'p' })], views: {} })
  function Page() {
    const { id, projectId } = useParams()
    return React.createElement('main', { 'data-page': id ?? (projectId ? 'project:' + projectId : 'home') })
  }
  router = createMemoryRouter([{ element: React.createElement(React.Fragment, null, React.createElement(AppSidebar), React.createElement(Outlet)), children: [
    { path: '/sessions/:id', element: React.createElement(Page) },
    { path: '/projects/:projectId', element: React.createElement(Page) },
    { path: '/', element: React.createElement(Page) },
  ] }], { initialEntries: ['/'] })
  const container = document.createElement('div')
  container.id = 'root'
  document.body.append(container)
  t.after(async () => {
    await React.act(async () => { useSessions.getState().reset(); roots.forEach(root => root.unmount()) })
    router.dispose()
    dom.close()
  })
  await React.act(async () => { loader.load(loader.source('app/main.tsx')); await new Promise(resolve => setImmediate(resolve)) })
  const page = () => container.querySelector('main')?.getAttribute('data-page')
  const link = (id: string) => container.querySelector<HTMLAnchorElement>(`a[href="/sessions/${id}"]`)!
  assert.equal(link('a').querySelector('.sidebar-title > span')?.textContent, 'a')
  assert.equal(link('a').hasAttribute('aria-describedby'), false)
  const projectButton = () => container.querySelector<HTMLButtonElement>('button[title="/p"]')!
  const menu = () => container.querySelector<HTMLElement>('[role="menu"]')
  const menuItem = (text: string) => [...menu()!.querySelectorAll('button')].find(node => node.textContent === text)!
  const click = async (node: Element) => React.act(async () => { node.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) })
  /** 返回事件有没有被页面接管（defaultPrevented），全局编辑菜单就是看这个决定让不让 */
  const rightClick = async (node: Element, pointerType = 'mouse') => {
    const event = new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 12, clientY: 34 })
    Object.defineProperty(event, 'pointerType', { value: pointerType })
    await React.act(async () => { node.dispatchEvent(event) })
    return event.defaultPrevented
  }
  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 5000
    while (!check() && Date.now() < deadline) await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  }

  // 会话行：接管右键，弹会话菜单，这一行标记为菜单打开中；条目直接作用于这条会话
  assert.equal(menu(), null)
  const revealLabel = 'settings.diagnostics.revealRequestLog'
  assert.equal(logQueries.length, 0)
  assert.equal(await rightClick(link('a').querySelector('span')!), true, 'the row handles the right click, so the edit menu stays out')
  assert.ok(logQueries.length > 0)
  assert.ok(logQueries.every(query => query.sessionId === undefined))
  assert.equal(menuItem(revealLabel), undefined)
  assert.ok(menuItem('nav.rename') && menuItem('nav.pin'), 'the session menu carries the same items as ⋯')
  assert.equal(link('a').parentElement!.getAttribute('data-menu-open'), 'true')
  assert.equal(link('b').parentElement!.getAttribute('data-menu-open'), null)
  await click(menuItem('nav.pin'))
  await until(() => requests.length === 1)
  assert.deepEqual(requests[0], { method: '_monkeyai/session/flags', params: { sessionId: 'a', pinned: true } })

  // 项目标题：弹项目菜单；项目里的会话照样是会话菜单
  assert.equal(await rightClick(projectButton()), true)
  assert.ok(menuItem('projects.newTask') && menuItem('projects.relocate'), 'the project menu carries the same items as its ⋯')
  assert.equal(projectButton().getAttribute('data-menu-open'), 'true')
  assert.equal(link('a').parentElement!.getAttribute('data-menu-open'), null, 'only the row under the menu is marked')
  await click(menuItem('projects.newTask'))
  assert.equal(page(), 'project:p')
  await rightClick(link('b'))
  assert.ok(menuItem('nav.rename'))
  assert.equal(menu()!.querySelector('button')!.textContent, 'nav.rename', 'a session inside a project gets the session menu')

  // 右键的那条会话被删掉了：菜单跟着消失
  await React.act(async () => useSessions.setState({ sessions: useSessions.getState().sessions.filter((s: any) => s.id !== 'b') }))
  assert.equal(menu(), null)

  // 行以外的地方不接管，交给全局编辑菜单：列表里的分组标题，以及列表上方固定的新建按钮
  const groupLabel = [...container.querySelectorAll('div')].find(node => node.textContent === 'nav.pinned')!
  assert.equal(await rightClick(groupLabel), false, 'other spots in the list fall through to the edit menu')
  const compose = [...container.querySelectorAll('button')].find(node => node.textContent === 'nav.newSession')!
  assert.equal(await rightClick(compose), false, 'the pinned compose button falls through to the edit menu')

  // 触屏长按：菜单弹出后松手补的那次点击被吞掉；下一次按下是新手势，点击照常打开
  await React.act(async () => useSessions.setState({ sessions: [...useSessions.getState().sessions, session('c')] }))
  await React.act(async () => { link('c').dispatchEvent(new window.Event('pointerdown', { bubbles: true })) })
  assert.equal(await rightClick(link('c'), 'touch'), true)
  await click(link('c'))
  assert.equal(page(), 'project:p', 'the click that ends a long press does not open the session')
  await React.act(async () => { link('c').dispatchEvent(new window.Event('pointerdown', { bubbles: true })) })
  await click(link('c'))
  assert.equal(page(), 'c')
  // 鼠标右键不吞后面的点击
  assert.equal(await rightClick(link('a')), true)
  await click(link('a'))
  assert.equal(page(), 'a')
  // 长按后在列表以外按下（顶部的新建按钮、侧栏外），或者直接用键盘回车打开会话：都是新手势，点击照常打开
  assert.equal(await rightClick(link('c'), 'touch'), true)
  await React.act(async () => { compose.dispatchEvent(new window.Event('pointerdown', { bubbles: true })) })
  await click(link('c'))
  assert.equal(page(), 'c', 'a press on the pinned compose button starts a new gesture')
  assert.equal(await rightClick(link('a'), 'touch'), true)
  await React.act(async () => { document.body.dispatchEvent(new window.Event('pointerdown', { bubbles: true })) })
  await click(link('a'))
  assert.equal(page(), 'a', 'a press outside the sidebar starts a new gesture')
  assert.equal(await rightClick(link('c'), 'touch'), true)
  await React.act(async () => { link('c').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  await click(link('c'))
  assert.equal(page(), 'c', 'a keyboard activation is never taken for the long-press release')

  // 右键或点击打开的菜单保持原目标；经过其他会话、项目或移出侧栏都不代表取消操作。
  const row = (id: string) => link(id).closest('[data-context-session]')!
  let hovered: Element = row('c')
  const hover = async (node: Element) => React.act(async () => {
    hovered.dispatchEvent(new window.MouseEvent('mouseout', { bubbles: true, relatedTarget: node }))
    node.dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true, relatedTarget: hovered }))
    hovered = node
  })
  const assertHoverKeepsMenu = async (id: string) => {
    assert.equal(container.querySelectorAll('[role="menu"]').length, 1, 'only one row menu can be open')
    const openedMenu = menu()
    assert.ok(openedMenu)
    for (const target of [row(id), row(id === 'a' ? 'c' : 'a'), projectButton(), document.body]) {
      await hover(target)
      assert.equal(menu(), openedMenu, 'pointer movement keeps the existing menu mounted')
      assert.equal(row(id).getAttribute('data-menu-open'), 'true', 'the menu stays attached to the original session')
      assert.equal(row(id === 'a' ? 'c' : 'a').getAttribute('data-menu-open'), null)
    }
  }
  await assertHoverKeepsMenu('c')
  loggingEnabled = true
  // 直接切换入口，父侧栏必须保持互斥，不能依赖悬停或外部点击先关掉旧菜单。
  await React.act(async () => { row('a').querySelector<HTMLButtonElement>('[data-floating-toggle]')!.click() })
  assert.ok(menuItem('nav.rename'), 'the session ⋯ menu opens')
  await assertHoverKeepsMenu('a')
  await click(menuItem(revealLabel))
  assert.deepEqual(logQueries.at(-1), { sessionId: 'a' })
  assert.deepEqual(revealed, ['/logs/requests/session-a.log'])
  await click(menuItem('nav.unpin'))
  await until(() => requests.length === 2)
  assert.deepEqual(requests[1], { method: '_monkeyai/session/flags', params: { sessionId: 'a', pinned: false } }, 'hovering another session never retargets a menu action')
  assert.equal(await rightClick(row('a').querySelector('[data-floating-toggle]')!), true)
  await assertHoverKeepsMenu('a')
  await rightClick(link('c'))
  await assertHoverKeepsMenu('c')
  await click(menuItem(revealLabel))
  assert.deepEqual(logQueries.at(-1), { sessionId: 'c' })
  assert.equal(notices.at(-1), 'settings.diagnostics.noRequestLog')
  loggingEnabled = false
  await click(menuItem(revealLabel))
  assert.equal(notices.at(-1), 'settings.diagnostics.requestLoggingOff')
  assert.equal(revealed.length, 1)
  await rightClick(projectButton())
  const openedProjectMenu = menu()
  await hover(row('c'))
  assert.equal(menu(), openedProjectMenu, 'hovering a session also preserves a project menu')
  assert.ok(menuItem('projects.newTask'))
  target = { transport: 'relay', name: 'remote' }
  loggingEnabled = true
  const queryCount = logQueries.length
  await rightClick(link('a'))
  assert.equal(menuItem(revealLabel), undefined)
  assert.equal(logQueries.length, queryCount)
})

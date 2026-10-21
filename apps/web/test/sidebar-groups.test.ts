/**
 * [INPUT]: 依赖侧栏组件、项目投影与 DOM 替身。
 * [OUTPUT]: 验证置顶、归档、折叠项目的状态圆点合成、项目键盘排序，以及放大镜与 ⌘K 打开搜索框、收起时的焦点归还和显隐。
 * [POS]: 宿主与界面边界的行为回归；依赖由测试替身注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import * as errors from '../src/shared/errors.ts'

// 侧栏的置顶组、折叠的归档组、行菜单里的置顶/归档，项目的键盘与菜单排序，以及没有会话时的搜索。
test('pinned sessions lead, archived ones collapse at the bottom, and projects reorder from the keyboard', { timeout: 15000 }, async t => {
  const dom = createMarkdownDom()
  const require = createRequire(import.meta.url)
  const { createRoot } = await import('react-dom/client')
  const { create } = require('zustand')
  const { methods } = require('@agentclientprotocol/sdk')
  const { createMemoryRouter, Outlet, useParams } = require('react-router')
  let router: any
  const roots: ReturnType<typeof createRoot>[] = []
  const requests: { method: string; params: any }[] = []
  const moves: [string, string | null][] = []
  const Pass = ({ children }: any) => React.createElement('div', null, children)
  const Button = ({ children, render, isActive, showOnHover, variant, size, closeOnClick, ...props }: any) => React.isValidElement(render)
    ? React.cloneElement(render as React.ReactElement<any>, { children, ...props })
    : React.createElement('button', props, children)
  const project = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: id, cwd: '/' + id, createdAt: '', expanded: true, ...extra })
  const projects = { projects: [project('p'), project('q', { expanded: false })], loaded: true, error: null, load() {}, setExpanded: async () => {}, move: async (id: string, beforeId: string | null) => { moves.push([id, beforeId]) } }
  const dependencies: Record<string, any> = {
    'react-dom/client': { createRoot: (...args: Parameters<typeof createRoot>) => { const root = createRoot(...args); roots.push(root); return root } },
    'react-i18next': fakeTranslation(),
    zustand: { create },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/services/acp': {
      connect: async () => ({ request: async (method: string, params: any) => { requests.push({ method, params }); return method === '_monkeyai/session/flags' ? { pinned: params.pinned ?? false, archivedAt: params.archived ? '2026-09-16T00:00:00.000Z' : null } : {} } }),
      disconnect() {}, methods, setHandlers() {},
    },
    '@/services/host': { host: {}, initializeWindowTarget: async () => {} },
    '@/shared/errors': errors,
    '@/shared/hotkeys/Shortcut': { Shortcut: () => null, HotkeyHint: () => null },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    '@/features/projects/store': { useProjects: (select: any) => select(projects) },
    '@/features/projects/CreateProjectDialog': { CreateProjectDialog: () => null },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ isOpen: false, show() {} }) },
    '@/features/sessions/SessionStatus': { SessionStatusBadge: () => null },
    '@/entities/account/store': { useAuth: Object.assign((select: (state: unknown) => unknown) => select({ account: null, accounts: [] }), { getState: () => ({ hydrate: async () => {} }) }) },
    '@/shared/prefs/store': { usePrefs: Object.assign((select: any) => select({ hideIdentity: false, update() {} }), { getState: () => ({ hydrate: async () => {}, locale: 'en' }) }) },
    '@/shared/i18n': { initI18n: async () => {} },
    './compose': { composeStores() {} },
    './providers': { Providers: Pass },
    './router': { get router() { return router } },
  }
  for (const name of ['button', 'dialog', 'alert-dialog', 'input']) dependencies['@monkeyai/ui/components/' + name] = new Proxy({}, { get: (_, key) => key === 'Button' ? Button : Pass })
  // 归档组的折叠开关（带 render 的分组标题）和菜单项渲染成真实按钮才能点；普通标题保持 div，避免按钮嵌套
  const GroupLabel = (props: any) => (props.render ? Button(props) : Pass(props))
  const List = ({ children, ...props }: any) => React.createElement('ul', props, children)
  const Item = ({ children, ...props }: any) => React.createElement('li', props, children)
  const SearchInput = (props: any) => React.createElement('input', props)
  dependencies['@monkeyai/ui/components/sidebar'] = new Proxy({}, { get: (_, key) => key === 'SidebarMenuButton' ? Button : key === 'SidebarGroupLabel' ? GroupLabel : key === 'SidebarMenu' ? List : key === 'SidebarMenuItem' ? Item : key === 'SidebarInput' ? SearchInput : Pass })
  dependencies['@monkeyai/ui/components/dropdown-menu'] = new Proxy({}, { get: (_, key) => key === 'DropdownMenuItem' ? Button : Pass })
  const loader = createSourceLoader(dependencies)
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts'))
  const { AppSidebar } = loader.load(loader.source('app/shell/AppSidebar.tsx'))
  // 组内按最近活动排序：时间戳按创建顺序递减，DOM 顺序才和这里的顺序一致
  const base = Date.now()
  let order = 0
  const session = (id: string, extra: Record<string, unknown> = {}) => ({ id, cwd: '/w', title: id, status: 'idle', updatedAt: new Date(base - order++ * 60_000).toISOString(), ...extra })
  useSessions.setState({ ready: true, sessions: [session('a', { pinned: true }), session('b', { projectId: 'p' }), session('c'), session('d', { archivedAt: '2026-09-15T00:00:00.000Z' }), session('e', { projectId: 'q' })], views: {} })
  function Session() {
    const { id } = useParams()
    return React.createElement('main', { 'data-session': id })
  }
  router = createMemoryRouter([{ element: React.createElement(React.Fragment, null, React.createElement(AppSidebar), React.createElement(Outlet)), children: [{ path: '/sessions/:id', element: React.createElement(Session) }, { path: '/', element: React.createElement('main', { 'data-session': 'home' }) }] }], { initialEntries: ['/'] })
  const container = document.createElement('div')
  container.id = 'root'
  document.body.append(container)
  t.after(async () => {
    await React.act(async () => { useSessions.getState().reset(); roots.forEach(root => root.unmount()) })
    router.dispose()
    dom.close()
  })
  await React.act(async () => { loader.load(loader.source('app/main.tsx')); await new Promise(resolve => setImmediate(resolve)) })
  const link = (id: string) => container.querySelector<HTMLAnchorElement>(`a[href="/sessions/${id}"]`)
  // 普通分组标题是只含一个文本节点的 div；归档组的标题是带 class 的开关按钮
  const label = (text: string) => [...container.querySelectorAll<HTMLElement>('div, button')].find(node => node.firstChild?.nodeType === 3 && node.firstChild.textContent === text)
  const archivedToggle = () => container.querySelector<HTMLButtonElement>('button.sidebar-archived-toggle')!
  const menuItem = (id: string, text: string) => [...link(id)!.parentElement!.querySelectorAll('button')].find(node => node.textContent === text)!
  const click = async (node: Element) => React.act(async () => { node.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) })
  // 异步动作（请求、store 更新）在并发跑测试时可能超过一个 tick，按条件轮询等待
  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 5000
    while (!check() && Date.now() < deadline) await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  }

  // 置顶组在最前，归档组折叠且只显示数量
  const pinnedLabel = label('nav.pinned')!
  assert.ok(pinnedLabel)
  assert.ok(pinnedLabel.parentElement!.contains(link('a')), 'the pinned session sits in the pinned group')
  assert.ok(!pinnedLabel.parentElement!.contains(link('c')))
  assert.ok(link('b'), 'project tasks stay under their project')
  const archivedLabel = archivedToggle()
  assert.equal(archivedLabel.getAttribute('aria-expanded'), 'false')
  assert.equal(archivedLabel.textContent, 'nav.archived', 'the header carries no count')
  assert.equal(link('d'), null, 'archived sessions are hidden until the group is expanded')
  await click(archivedLabel)
  assert.equal(archivedLabel.getAttribute('aria-expanded'), 'true')
  assert.equal(link('d')!.getAttribute('data-archived'), 'true')
  assert.equal(menuItem('d', 'nav.unarchive').disabled, false)
  assert.equal([...link('d')!.parentElement!.querySelectorAll('button')].some(node => node.textContent === 'nav.pin'), false, 'archived rows offer no pin')

  // 行菜单：归档会负责停止运行中的会话，所以执行中也允许点击；归档后它进入归档组
  await React.act(async () => useSessions.setState({ sessions: useSessions.getState().sessions.map((item: any) => item.id === 'c' ? { ...item, status: 'running' } : item) }))
  assert.equal(menuItem('c', 'nav.archive').disabled, false)
  await click(menuItem('c', 'nav.archive'))
  await until(() => requests.at(-1)?.params?.sessionId === 'c' && link('c')?.getAttribute('data-archived') === 'true')
  await React.act(async () => useSessions.setState({ sessions: useSessions.getState().sessions.map((item: any) => item.id === 'c' ? { ...item, status: 'idle' } : item) }))
  assert.deepEqual(requests.at(-1), { method: '_monkeyai/session/flags', params: { sessionId: 'c', archived: true } })
  assert.equal(link('c')!.getAttribute('data-archived'), 'true')
  assert.ok(archivedToggle().parentElement!.contains(link('c')))
  await click(menuItem('a', 'nav.unpin'))
  await until(() => requests.at(-1)?.params?.pinned === false && label('nav.pinned') === undefined)
  assert.deepEqual(requests.at(-1), { method: '_monkeyai/session/flags', params: { sessionId: 'a', pinned: false } })
  assert.equal(label('nav.pinned'), undefined, 'the pinned group disappears when empty')
  assert.ok(link('a'))
  await click(menuItem('a', 'nav.pin'))
  await until(() => label('nav.pinned') !== undefined)
  assert.ok(label('nav.pinned')!.parentElement!.contains(link('a')))

  // 折叠的项目把其下任务的圆点合成到自己行尾，悬停说明列出每种各有几个；展开的项目不重复显示，交给会话行
  const projectButton = (id: string) => container.querySelector<HTMLButtonElement>(`button[title="/${id}"]`)!
  const projectRow = (id: string) => container.querySelector<HTMLElement>(`[data-reorder-item="${id}"]`)!
  assert.equal(link('e'), null, 'tasks of a collapsed project are hidden')
  assert.equal(projectRow('q').querySelector(':scope > .sidebar-status'), null, 'a collapsed project without dots stays clean')
  await React.act(async () => useSessions.setState({ sessions: useSessions.getState().sessions.map((item: any) => item.id === 'e' ? { ...item, status: 'running' } : item) }))
  assert.ok(projectRow('q').querySelector(':scope > .sidebar-status'), 'a collapsed project rolls up its running task')
  assert.equal(projectRow('q').querySelector('button')!.title, '/q\nprojects.statusCount count=1 label=status.running')
  await React.act(async () => useSessions.setState({ sessions: useSessions.getState().sessions.map((item: any) => item.id === 'b' ? { ...item, status: 'running' } : item) }))
  assert.equal(projectRow('p').querySelector(':scope > .sidebar-status'), null, 'an expanded project leaves the dot to its task row')
  await React.act(async () => useSessions.setState({ sessions: useSessions.getState().sessions.map((item: any) => ['b', 'e'].includes(item.id) ? { ...item, status: 'idle' } : item) }))
  assert.equal(projectRow('q').querySelector(':scope > .sidebar-status'), null, 'the dot leaves with the task state')

  // 项目排序：Alt + 方向键发 move，末尾用 null
  await React.act(async () => { projectButton('p').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true })) })
  assert.deepEqual(moves, [['p', null]])
  await React.act(async () => { projectButton('p').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true })) })
  assert.deepEqual(moves, [['p', null]], 'the first project cannot move up')
  await React.act(async () => { projectButton('q').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true })) })
  assert.deepEqual(moves, [['p', null], ['q', 'p']])

  // 展开内容不能拉高标题行的落点中线；下半行和整个子会话区域都插到项目之后。
  projects.projects = [...projects.projects, project('r')]
  await React.act(async () => useSessions.setState({ sessions: [...useSessions.getState().sessions] }))
  const projectItem = (id: string) => container.querySelector<HTMLElement>(`[data-reorder-item="${id}"]`)!
  for (const [index, id] of ['p', 'q', 'r'].entries()) {
    projectButton(id).getBoundingClientRect = () => ({ top: index * 200, height: 28 }) as DOMRect
    projectItem(id).getBoundingClientRect = () => ({ top: index * 200, height: 200 }) as DOMRect
  }
  const transfer = { setData() {}, effectAllowed: '', dropEffect: '' }
  const drag = async (node: Element, type: string, clientY: number) => React.act(async () => {
    node.dispatchEvent(Object.assign(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientY }), { dataTransfer: transfer }))
  })
  const indicator = () => container.querySelector('.list-drop-indicator')
  await drag(projectButton('r'), 'dragstart', 410)
  await drag(projectButton('p'), 'dragover', 20)
  assert.equal(indicator()?.parentElement, projectItem('q'), 'the lower half of the project title inserts after its entire expanded group')
  await drag(link('b')!, 'dragover', 140)
  assert.equal(indicator()?.parentElement, projectItem('q'), 'hovering a child session keeps the project as the reorder unit')
  await drag(link('b')!, 'drop', 140)
  assert.deepEqual(moves.at(-1), ['r', 'q'])
  assert.equal(indicator(), null)
  await drag(projectButton('r'), 'dragstart', 410)
  await drag(projectButton('p'), 'dragover', 4)
  assert.equal(indicator()?.parentElement, projectItem('p'))
  await drag(projectButton('p'), 'drop', 4)
  assert.deepEqual(moves.at(-1), ['r', 'p'])
  await drag(projectButton('p'), 'dragstart', 10)
  await drag(projectButton('r'), 'dragover', 420)
  assert.equal(indicator()?.getAttribute('data-placement'), 'after')
  assert.equal(indicator()?.parentElement, projectItem('r'))
  await drag(projectButton('r'), 'drop', 420)
  assert.deepEqual(moves.at(-1), ['p', null])

  // 操作条对选中的会话批量置顶/归档：方向按“是否全部已如此”决定，完成后清空选择
  const modifierClick = async (node: Element) => React.act(async () => { node.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true })) })
  const toolbarButton = (text: string) => [...container.querySelector('[role="toolbar"]')!.querySelectorAll('button')].find(node => node.getAttribute('aria-label') === text)!
  await modifierClick(link('b')!)
  await modifierClick(link('c')!)
  assert.ok(toolbarButton('nav.archive'), 'a mixed selection offers archiving')
  requests.length = 0
  await click(toolbarButton('nav.pin'))
  await until(() => requests.length === 2 && container.querySelector('[role="toolbar"]') === null)
  assert.deepEqual(requests.map(r => r.params).sort((x, y) => x.sessionId.localeCompare(y.sessionId)), [{ sessionId: 'b', pinned: true }, { sessionId: 'c', pinned: true }])
  // 置顶组平铺：项目里的会话和不属于项目的一样直接列出，没有项目文件夹
  const pinnedGroup = label('nav.pinned')!.parentElement!
  assert.equal(pinnedGroup.querySelector('button[title="/p"]'), null, 'the pinned group has no project folder')
  assert.ok(pinnedGroup.contains(link('b')) && pinnedGroup.contains(link('c')), 'both pinned sessions list directly under the pinned label')
  assert.equal(link('b')!.textContent, 'b', 'pinned rows stay single-line')
  const folderIn = (group: HTMLElement) => group.querySelector<HTMLButtonElement>('button[title="/p"]')!
  await modifierClick(link('a')!)
  await modifierClick(link('b')!)
  assert.ok(toolbarButton('nav.unpin'), 'an all-pinned selection offers unpinning')
  requests.length = 0
  await click(toolbarButton('nav.archive'))
  await until(() => requests.length === 2 && container.querySelector('[role="toolbar"]') === null)
  assert.deepEqual(requests.map(r => r.params).sort((x, y) => x.sessionId.localeCompare(y.sessionId)), [{ sessionId: 'a', archived: true }, { sessionId: 'b', archived: true }])
  assert.equal(link('a')!.getAttribute('data-archived'), 'true')
  assert.equal(label('nav.pinned')?.parentElement?.contains(link('b')) ?? false, false, 'archiving drops the pin')
  const archivedFolder = archivedToggle().parentElement!.querySelector<HTMLButtonElement>('button[title="/p"]')!
  assert.equal(archivedFolder.getAttribute('aria-expanded'), 'false', 'the archived folder starts collapsed too')
  assert.equal(link('b'), null)
  await click(archivedFolder)
  assert.ok(archivedFolder.parentElement!.contains(link('b')), 'the archived project task sits in its project folder')
  assert.ok(!archivedFolder.parentElement!.contains(link('a')))

  // 搜索：平时只是品牌行的放大镜，点它或 ⌘K 才出现搜索框；Esc 和 ✕ 收起，焦点还在搜索框里才还回打开前的位置。
  // 焦点离开时空着就收起（Tab 到 ✕ 不算离开），有搜索词就留着。会话删光了但还有项目，放大镜留着，项目照样能搜；
  // 会话和项目都没了才收起，搜索词一并清掉
  const { useSidebarSearch } = loader.load(loader.source('app/shell/sidebar-search.ts'))
  const toggle = () => container.querySelector<HTMLButtonElement>('button.sidebar-search-toggle')
  const search = () => container.querySelector<HTMLInputElement>('input[placeholder="nav.search"]')
  const closeButton = () => container.querySelector<HTMLButtonElement>('button.sidebar-search-close')!
  const type = async (value: string) => React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(search()!, value)
    search()!.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const press = async (key: string) => React.act(async () => { search()!.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
  const shows = (text: string) => [...container.querySelectorAll('p')].some(node => node.textContent === text)
  const compose = () => [...container.querySelectorAll('button')].find(node => node.textContent === 'nav.newSession')!
  const focus = async (node: HTMLElement) => React.act(async () => node.focus())
  const requestSearch = async () => React.act(async () => useSidebarSearch.getState().request())
  // Chromium 里点按钮会把焦点给它，jsdom 派发的 click 不会，先手动聚焦
  const openFromMagnifier = async () => { await focus(toggle()!); await click(toggle()!) }
  assert.ok(!search(), 'the box stays folded into the magnifier until asked for')
  await openFromMagnifier()
  assert.ok(document.activeElement === search(), 'the magnifier opens the box focused')
  await type('zzz')
  assert.equal(projectButton('p'), null)
  await focus(compose())
  assert.ok(search(), 'a query keeps the box open after focus leaves, so the filter stays visible and clearable')
  await click(closeButton())
  assert.ok(!search() && projectButton('p'), 'the close button clears the filter and folds the box')
  assert.ok(document.activeElement === compose(), 'and leaves focus where the user went instead of pulling it back')

  await openFromMagnifier()
  await type('zzz')
  await focus(compose())
  await requestSearch()
  assert.ok(document.activeElement === search(), '⌘K on an open box focuses it again')
  let escapes = 0
  const countEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') escapes++ }
  document.addEventListener('keydown', countEscape)
  await press('Escape')
  document.removeEventListener('keydown', countEscape)
  assert.ok(!search(), 'Escape closes the box')
  assert.ok(projectButton('p'), 'and clears the filter')
  assert.equal(escapes, 0, 'without passing Escape on, so the narrow-window drawer around the sidebar stays open')
  assert.ok(document.activeElement === toggle(), 'a box opened from the magnifier hands focus back to it')
  await focus(compose())
  await requestSearch()
  assert.ok(document.activeElement === search(), '⌘K opens the box from anywhere')
  await press('Escape')
  assert.ok(document.activeElement === compose(), 'and Escape returns focus to where ⌘K was pressed')

  // 窄窗口里侧栏是抽屉（role=dialog），打开前的焦点在抽屉外面：还过去就落到遮罩底下了，改落在放大镜上
  const page = container.querySelector<HTMLElement>('main')!
  let sidebarRoot: HTMLElement = toggle()!
  while (!sidebarRoot.parentElement!.contains(page)) sidebarRoot = sidebarRoot.parentElement!
  page.tabIndex = -1
  sidebarRoot.setAttribute('role', 'dialog')
  await focus(page)
  await requestSearch()
  await press('Escape')
  assert.ok(document.activeElement === toggle(), 'focus is only handed back inside the drawer')
  sidebarRoot.removeAttribute('role')

  await requestSearch()
  await focus(closeButton())
  assert.ok(search(), 'tabbing from the input to its close button stays inside the box')
  await focus(compose())
  assert.ok(!search(), 'an empty box folds away once focus leaves it')
  await requestSearch()
  await React.act(async () => search()!.blur())
  assert.ok(!search(), 'including focus leaving for an embedded page or another window')
  await React.act(async () => useSessions.setState({ sessions: [] }))
  assert.ok(toggle(), 'projects alone are still searchable')
  await click(toggle()!)
  await type('zzz')
  assert.ok(shows('nav.noMatch') && !shows('nav.noSessions'), 'a search over projects says no match, not no sessions')
  await type('q')
  assert.ok(projectButton('q') && !projectButton('p'), 'projects filter by name without any session')
  projects.projects = []
  await React.act(async () => useSessions.setState({ sessions: [] }))
  assert.ok(!toggle(), 'nothing left to search hides the magnifier')
  assert.ok(!search(), 'and closes the box')
  assert.ok(shows('nav.noSessions') && !shows('nav.noMatch'), 'the leftover query is cleared, so only the empty state shows')
  await requestSearch()
  assert.ok(!search(), '⌘K has nothing to open when nothing is searchable')
  projects.projects = [project('p')]
  await React.act(async () => useSessions.setState({ sessions: [] }))
  assert.ok(!search(), 'the box does not reopen by itself')
  await click(toggle()!)
  assert.equal(search()!.value, '', 'the box comes back empty')
  assert.ok(projectButton('p'))
})

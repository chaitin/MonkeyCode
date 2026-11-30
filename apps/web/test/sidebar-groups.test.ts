/**
 * [INPUT]: 依赖侧栏组件、项目投影、本机窗口目标与 DOM 替身。
 * [OUTPUT]: 验证已确认的通用与设计专家保留各自内置头像、置顶、归档、主轮次及后台命令、任务与混合运行状态，中断不显示提醒、未读完成到后台命令的已读切换、折叠项目的文字提醒优先级与数量、项目键盘排序，以及放大镜打开搜索弹窗和它的显隐。保留画布不单独换成设计头像；收起动画保留子项 DOM 时按展开状态判断可见会话，归档时间在行内按内容占位。
 * [POS]: 宿主与界面边界的行为回归；依赖由测试替身注入。
 * 完成与后台命令并存时同时核对悬停和读屏说明；开启定时任务入口时仍显示定时会话。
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

// 侧栏的置顶组、折叠的归档组、行菜单里的置顶/归档，项目的键盘与菜单排序，以及搜索入口的显隐。
test('pinned sessions lead, archived ones collapse at the bottom, and projects reorder from the keyboard', { timeout: UI_TEST_TIMEOUT }, async t => {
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
    '@hugeicons/react': { HugeiconsIcon: ({ icon }: any) => React.createElement('span', { 'data-icon': icon }) },
    '@hugeicons/core-free-icons': { NoteEditIcon: 'task', AiBeautifyIcon: 'design', BubbleChatIcon: 'chat' },
    '@/services/acp': {
      connect: async () => ({ request: async (method: string, params: any) => { requests.push({ method, params }); return method === '_monkeyai/session/flags' ? { pinned: params.pinned ?? false, archivedAt: params.archived ? '2026-09-16T00:00:00.000Z' : null } : {} } }),
      disconnect() {}, methods, setHandlers() {},
      supportsSchedules: () => true,
    },
    '@/services/host': { host: { getAppInfo: async () => ({ version: 'test' }) }, windowTarget: () => null, initializeWindowTarget: async () => {} },
    '@/features/settings/store': { useSettings: (select: any) => select({ config: null, sessionResources: {} }) },
    '@/shared/errors': errors,
    '@/shared/hotkeys/Shortcut': { Shortcut: () => null, HotkeyHint: () => null },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    '@/features/projects/store': { useProjects: (select: any) => select(projects) },
    '@/features/projects/CreateProjectDialog': { CreateProjectDialog: () => null },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ isOpen: false, show() {} }) },
    '@/features/sessions/SessionStatus': { SessionStatusBadge: ({ status }: any) => status ? React.createElement('span', { 'data-session-status': status }) : null },
    '@/entities/account/store': { useAuth: Object.assign((select: (state: unknown) => unknown) => select({ account: null, accounts: [] }), { getState: () => ({ hydrate: async () => {} }) }) },
    '@/shared/prefs/store': { usePrefs: Object.assign((select: any) => select({ hideIdentity: false, update() {} }), { getState: () => ({ hydrate: async () => {}, locale: 'en-US' }), subscribe: () => () => {} }) },
    '@/shared/i18n': { initI18n: async (locale: string) => locale },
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
  dependencies['@monkeyai/ui/components/sidebar'] = new Proxy({}, { get: (_, key) => key === 'useSidebar' ? () => ({ open: true, isMobile: false }) : key === 'SidebarMenuButton' ? Button : key === 'SidebarGroupLabel' ? GroupLabel : key === 'SidebarMenu' ? List : key === 'SidebarMenuItem' ? Item : key === 'SidebarInput' ? SearchInput : Pass })
  dependencies['@monkeyai/ui/components/dropdown-menu'] = new Proxy({}, { get: (_, key) => key === 'DropdownMenuItem' ? Button : Pass })
  const loader = createSourceLoader(dependencies)
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts'))
  const { AppSidebar } = loader.load(loader.source('app/shell/AppSidebar.tsx'))
  // 组内按最近活动排序：时间戳按创建顺序递减，DOM 顺序才和这里的顺序一致
  const base = Date.now()
  let order = 0
  const session = (id: string, extra: Record<string, unknown> = {}) => ({ id, cwd: '/w', title: id, status: 'idle', updatedAt: new Date(base - order++ * 60_000).toISOString(), ...extra })
  useSessions.setState({ ready: true, sessions: [session('a', { pinned: true }), session('b', { projectId: 'p', expertId: 'monkeyai-design', design: { kind: 'poster' } }), session('c', { scheduledSession: true }), session('d', { archivedAt: '2026-09-15T00:00:00.000Z' }), session('e', { projectId: 'q' })], views: {} })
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
  // 收起动画会保留子项 DOM，只把展开区域中的链接视为可见会话。
  const link = (id: string) => [...container.querySelectorAll<HTMLAnchorElement>(`a[href="/sessions/${id}"]`)].find(node => !node.closest('.sidebar-list-clip:not([data-expanded])')) ?? null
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

  assert.equal(link('a')!.querySelector('img')?.getAttribute('src'), '/general-assistant.png')
  assert.equal(link('b')!.querySelector('img')?.getAttribute('src'), '/monkeyai-design-small.png')
  assert.equal(link('c')!.querySelector('img')?.getAttribute('src'), '/general-assistant.png')
  for (const id of ['a', 'b', 'c']) {
    assert.ok(link(id)!.querySelector('img')!.parentElement!.parentElement!.classList.contains('size-5'), '会话行的头像槽位与专家标识同为 20px，标题与新建会话的文字对齐')
  }

  // 置顶组在最前，归档组折叠且只显示数量
  const pinnedLabel = label('nav.pinned')!
  assert.ok(pinnedLabel)
  assert.ok(pinnedLabel.parentElement!.contains(link('a')), 'the pinned session sits in the pinned group')
  assert.ok(!pinnedLabel.parentElement!.contains(link('c')))
  const scheduledSection = label('schedule.title')!.parentElement!
  const projectSection = label('projects.title')!.parentElement!
  assert.ok(scheduledSection.contains(link('c')))
  assert.equal(scheduledSection.nextElementSibling, projectSection)
  assert.ok(link('b'), 'project tasks stay under their project')
  const archivedLabel = archivedToggle()
  assert.equal(archivedLabel.getAttribute('aria-expanded'), 'false')
  assert.equal(archivedLabel.textContent, 'nav.archived', 'the header carries no count')
  assert.equal(link('d'), null, 'archived sessions are hidden until the group is expanded')
  await click(archivedLabel)
  assert.equal(archivedLabel.getAttribute('aria-expanded'), 'true')
  assert.equal(link('d')!.getAttribute('data-archived'), 'true')
  assert.ok(link('d')!.querySelector('.sidebar-archived-time'), 'archived time is inside the row link so its actual width reserves space')
  assert.equal(link('a')!.parentElement!.querySelector('.sidebar-archived-time'), null, 'unarchived rows do not show the archive time')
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

  // 折叠项目汇总执行状态、请求和未读结果；展开后只在会话行显示。
  const projectButton = (id: string) => container.querySelector<HTMLButtonElement>(`button[title="/${id}"]`)!
  const projectRow = (id: string) => container.querySelector<HTMLElement>(`[data-reorder-item="${id}"]`)!
  const projectBadge = (id: string) => projectRow(id).querySelector(':scope > button > .sidebar-status')
  assert.equal(link('e'), null, 'tasks of a collapsed project are hidden')
  assert.equal(projectBadge('q'), null)
  await React.act(async () => useSessions.setState({ sessions: useSessions.getState().sessions.map((item: any) => ['b', 'e'].includes(item.id) ? { ...item, status: 'running', agentsRunning: true } : item) }))
  assert.equal(projectBadge('q')?.getAttribute('data-status'), 'running', 'collapsed projects show ongoing work')
  assert.equal(link('b')!.querySelector('.sidebar-status')?.getAttribute('data-status'), 'running')
  await React.act(async () => useSessions.setState({ sessions: useSessions.getState().sessions.map((item: any) => ({ ...item, status: 'idle' })) }))
  assert.equal(projectBadge('q')?.getAttribute('data-status'), 'running', '未打开会话也按摘要展示运行圆点')
  assert.ok(link('b')!.querySelector('.sidebar-status .running-node'))
  assert.equal(link('b')!.title, 'status.backgroundAgents')
  await React.act(async () => useSessions.setState({ sessions: useSessions.getState().sessions.map((item: any) => ({ ...item, processesRunning: true, agentsRunning: item.id === 'b' })) }))
  assert.equal(link('b')!.querySelectorAll('.sidebar-status .running-node').length, 1)
  assert.equal(link('b')!.title, 'status.backgroundMixed')
  assert.match(link('a')!.getAttribute('aria-label')!, /status.backgroundCommands/)
  assert.ok(projectBadge('q')?.querySelector('.running-node'))
  assert.equal(projectBadge('q')?.textContent, '')
  // 主轮次完成后命令仍在运行。已读只清除完成提醒，会话行和折叠项目随即恢复运行圆点。
  await React.act(async () => useSessions.setState({ attention: { a: { kind: 'success' }, e: { kind: 'success' } } }))
  assert.equal(link('a')!.querySelector('.sidebar-status')?.textContent, 'status.success')
  assert.equal(link('a')!.title, 'status.completedWithCommands')
  assert.match(link('a')!.getAttribute('aria-label')!, /status.completedWithCommands/)
  assert.equal(projectBadge('q')?.textContent, 'status.success')
  await React.act(async () => { useSessions.getState().acknowledge('a'); useSessions.getState().acknowledge('e') })
  assert.ok(link('a')!.querySelector('.sidebar-status .running-node'))
  assert.equal(link('a')!.title, 'status.backgroundCommands')
  assert.ok(projectBadge('q')?.querySelector('.running-node'))
  await React.act(async () => useSessions.setState({
    sessions: [...useSessions.getState().sessions.map((item: any) => ({ ...item, status: 'idle', agentsRunning: false, processesRunning: false })),
      { id: 'f', title: 'f', projectId: 'q', cwd: '/q', updatedAt: '', status: 'idle' }],
    attention: { b: { kind: 'success' }, e: { kind: 'error' }, f: { kind: 'success' } },
  }))
  assert.equal(projectBadge('q')?.getAttribute('data-status'), 'error')
  assert.match(projectRow('q').querySelector('button')!.title, /status.error.*status.success/)
  assert.equal(projectBadge('p'), null, 'expanded project leaves reminders to its rows')
  assert.equal(link('b')!.querySelector('.sidebar-status')?.getAttribute('data-status'), 'success')
  assert.match(link('b')!.getAttribute('aria-label')!, /status.success/, 'hidden visual badge retains its accessible name')
  await React.act(async () => useSessions.setState({ views: {
    e: { ask: { id: 'approval' }, question: { requestId: 'question' } },
    f: { ask: { id: 'second-approval' } },
  } }))
  assert.equal(projectBadge('q')?.getAttribute('data-status'), 'awaitingApproval')
  assert.equal(projectBadge('q')?.querySelector('.sidebar-status-count')?.textContent, '2')
  await React.act(async () => useSessions.setState({ views: { e: { question: { requestId: 'question' } } } }))
  assert.equal(projectBadge('q')?.getAttribute('data-status'), 'awaitingInput', 'pending reply outranks unread failure')
  await React.act(async () => useSessions.setState({ views: {}, attention: {} }))
  assert.equal(projectBadge('q'), null, 'read results clear the group reminder')
  assert.equal(link('b')!.querySelector('.sidebar-status'), null)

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

  // 品牌行的放大镜打开搜索弹窗；没有会话和项目时也保留入口。
  const { useSearchDialog } = loader.load(loader.source('app/shell/search-dialog.ts'))
  const toggle = () => container.querySelector<HTMLButtonElement>('button.sidebar-search-toggle')
  const shows = (text: string) => [...container.querySelectorAll('p')].some(node => node.textContent === text)
  assert.equal(toggle()!.getAttribute('aria-haspopup'), 'dialog')
  await click(toggle()!)
  assert.equal(useSearchDialog.getState().open, true, 'the magnifier opens the search dialog')
  await React.act(async () => useSearchDialog.getState().setOpen(false))
  await React.act(async () => useSessions.setState({ sessions: [] }))
  assert.ok(toggle(), 'projects alone are still searchable')
  assert.ok(projectButton('p') && projectButton('q'), 'the sidebar itself lists everything, unfiltered')
  projects.projects = []
  await React.act(async () => useSessions.setState({ sessions: [] }))
  assert.ok(toggle(), 'the global search remains available with an empty workspace')
  assert.ok(shows('nav.noSessions action=nav.newSession'))
  projects.projects = [project('p')]
  await React.act(async () => useSessions.setState({ sessions: [] }))
  assert.ok(toggle(), 'the magnifier comes back with something to search')
  assert.ok(projectButton('p'))
})

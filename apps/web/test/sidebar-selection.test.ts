/**
 * [INPUT]: 依赖侧栏组件、会话 store、真实设计能力协商、完整设备目标、十语词表与 DOM 替身。
 * [OUTPUT]: 验证组合键选择、范围选择及十语删除确认中的执行设备、文件范围与提交次数；远程只读标记随设计协商更新，断线保留布局，保留画布的普通任务不置灰。
 * [POS]: 宿主与界面边界的行为回归；依赖由测试替身注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { CAPABILITY_INVOKE_METHOD, CAPABILITY_WRITE_MAX_BYTES, type DeviceTarget } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { DESKTOP_LOCALES } from '../../../packages/protocol/src/desktop-locale.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import * as errors from '../src/shared/errors.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

// 侧栏多选沿用文件管理器手势：⌘/Ctrl 点击切换、Shift 选段、普通点击照常打开并清空；执行中的不能选；确认后一次批量请求并先离开当前会话。
test('modifier clicks select sessions without navigating, Shift selects a range, plain clicks open and clear, and deletion is one request', { timeout: UI_TEST_TIMEOUT }, async t => {
  const dom = createMarkdownDom()
  const require = createRequire(import.meta.url)
  const { createRoot } = await import('react-dom/client')
  const { create } = require('zustand')
  const { methods } = require('@agentclientprotocol/sdk')
  const language = await initTestI18n(...DESKTOP_LOCALES.map(item => item.value))
  const label = language.t.bind(language)
  const { createMemoryRouter, Outlet, useParams } = require('react-router')
  let router: any
  let remote = false
  const remoteTarget: DeviceTarget = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', transport: 'relay', name: 'Studio — القاهرة' }
  const roots: ReturnType<typeof createRoot>[] = []
  const requests: { method: string; params: any }[] = []
  const Pass = ({ children }: any) => React.createElement('div', null, children)
  // 按钮替身把 DOM 属性透传给渲染元素，选中标记 data-selected 才能落到链接上
  const Button = ({ children, render, isActive, showOnHover, variant, size, ...props }: any) => React.isValidElement(render)
    ? React.cloneElement(render as React.ReactElement<any>, { children, ...props })
    : React.createElement('button', props, children)
  const AlertDialog = ({ open, children }: any) => (open ? React.createElement('div', { role: 'alertdialog' }, children) : null)
  const projects = { projects: [], loaded: true, error: null, load() {}, setExpanded: async () => {} }
  const dependencies: Record<string, any> = {
    'react-dom/client': { createRoot: (...args: Parameters<typeof createRoot>) => { const root = createRoot(...args); roots.push(root); return root } },
    zustand: { create },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/services/acp': {
      connect: async () => ({ request: async (method: string, params: any) => { requests.push({ method, params }); return method === '_monkeyai/sessions/delete' ? { deleted: params.sessionIds, failed: [] } : {} } }),
      disconnect() {}, methods, setHandlers() {},
      supportsSchedules: () => false,
    },
    '@/services/host': { windowTarget: () => remote ? remoteTarget : null, host: {}, initializeWindowTarget: async () => {} },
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
  for (const name of ['button', 'sidebar', 'dialog', 'input']) dependencies['@monkeyai/ui/components/' + name] = new Proxy({}, { get: (_, key) => key === 'useSidebar' ? () => ({ open: true, isMobile: false }) : key === 'Button' || key === 'SidebarMenuButton' ? Button : Pass })
  // 菜单项始终渲染成可点的按钮，行菜单里的“选择多个…”才能被触发
  dependencies['@monkeyai/ui/components/dropdown-menu'] = new Proxy({}, { get: (_, key) => key === 'DropdownMenuItem' ? Button : Pass })
  dependencies['@monkeyai/ui/components/alert-dialog'] = new Proxy({}, { get: (_, key) => key === 'AlertDialog' ? AlertDialog : key === 'AlertDialogAction' || key === 'AlertDialogCancel' ? Button : Pass })
  // 勾选框替身：点一下翻转，aria-checked 反映当前值
  dependencies['@monkeyai/ui/components/checkbox'] = { Checkbox: ({ checked, onCheckedChange }: any) => React.createElement('button', { role: 'checkbox', 'aria-checked': String(checked), onClick: () => onCheckedChange?.(!checked) }) }
  const loader = createSourceLoader(dependencies)
  const { clientCapabilityWrites } = loader.load(loader.source('services/acp/capability-writes.ts')) as typeof import('../src/services/acp/capability-writes.ts')
  t.after(() => clientCapabilityWrites.detach())
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts'))
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  const { AppSidebar } = loader.load(loader.source('app/shell/AppSidebar.tsx'))
  // 组内按最近活动排序：时间戳按创建顺序递减，DOM 顺序才和这里的顺序一致
  const base = Date.now()
  let order = 0
  const session = (id: string, status = 'idle') => ({ id, cwd: '/w', title: id, status, updatedAt: new Date(base - order++ * 60_000).toISOString() })
  // 普通对话：工作区是 runtime 专为它建的，删除时才有“同时删除工作区”的勾选
  const plain = (id: string) => ({ ...session(id), cwd: '/profile/workspaces/chat-' + id, isDefaultWorkspace: true })
  useSessions.setState({ ready: true, sessions: [session('a'), session('b', 'running'), session('c'), session('d')], views: { a: emptyView('a', '/w') } })
  function Session() {
    const { id } = useParams()
    return React.createElement('main', { 'data-session': id })
  }
  router = createMemoryRouter([{ element: React.createElement(React.Fragment, null, React.createElement(AppSidebar), React.createElement(Outlet)), children: [{ path: '/sessions/:id', element: React.createElement(Session) }, { path: '/', element: React.createElement('main', { 'data-session': 'home' }) }] }], { initialEntries: ['/sessions/a'] })
  const container = document.createElement('div')
  container.id = 'root'
  document.body.append(container)
  t.after(async () => {
    await React.act(async () => { useSessions.getState().reset(); roots.forEach(root => root.unmount()) })
    router.dispose()
    dom.close()
  })
  await React.act(async () => { loader.load(loader.source('app/main.tsx')); await new Promise(resolve => setImmediate(resolve)) })
  const active = () => container.querySelector('main')?.getAttribute('data-session')
  const link = (id: string) => container.querySelector<HTMLAnchorElement>(`a[href="/sessions/${id}"]`)!
  const selected = () => [...container.querySelectorAll<HTMLAnchorElement>('a[data-selected="true"]')].map(node => node.getAttribute('href')!.slice('/sessions/'.length))
  const toolbar = () => container.querySelector<HTMLElement>('[role="toolbar"]')
  const toolbarButton = (label: string) => [...toolbar()!.querySelectorAll('button')].find(node => node.getAttribute('aria-label') === language.t(label))!
  const menuItem = (id: string, label: string) => [...link(id).parentElement!.querySelectorAll('button')].find(node => node.textContent === language.t(label))!
  const click = async (node: Element, init: MouseEventInit = {}) => React.act(async () => { node.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init })) })
  // 异步动作（请求、store 更新）在并发跑测试时可能超过一个 tick，按条件轮询等待
  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 5000
    while (!check() && Date.now() < deadline) await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  }

  assert.equal(toolbar(), null)
  await click(link('a'), { ctrlKey: true })
  assert.deepEqual(selected(), ['a'])
  assert.equal(active(), 'a', 'a modifier click selects without opening')
  assert.ok(toolbar()!.textContent!.includes(label('nav.selectedCount', { count: 1 })))
  await React.act(async () => { window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  assert.deepEqual(selected(), [])
  assert.equal(toolbar(), null, 'Escape clears the selection')

  await click(link('a'), { metaKey: true })
  await click(link('d'), { shiftKey: true })
  assert.deepEqual(selected(), ['a', 'c', 'd'], 'Shift selects the visible range and skips the running session')
  assert.ok(toolbar()!.textContent!.includes(label('nav.selectedCount', { count: 3 })))
  await click(link('c'), { ctrlKey: true })
  assert.deepEqual(selected(), ['a', 'd'])
  await click(link('c'), { shiftKey: true })
  assert.deepEqual(selected(), ['a', 'c', 'd'], 'Shift from the last pick re-selects the range')
  await click(link('b'), { ctrlKey: true })
  assert.deepEqual(selected(), ['a', 'c', 'd'], 'running sessions ignore the selection gesture')
  assert.equal(active(), 'a')
  assert.equal(menuItem('b', 'nav.selectMore').disabled, true)

  await click(link('c'))
  assert.deepEqual(selected(), ['a', 'd'], 'once a selection exists, plain clicks toggle too')
  assert.equal(active(), 'a')
  await click(link('b'))
  assert.equal(active(), 'b', 'running sessions cannot be selected, so they still open')
  assert.deepEqual(selected(), ['a', 'd'], 'and the selection survives the navigation')
  await click(toolbarButton('common.cancel'))
  assert.deepEqual(selected(), [])
  assert.equal(toolbar(), null)
  await click(link('c'))
  assert.equal(active(), 'c', 'without a selection a plain click opens the session')

  await click(menuItem('a', 'nav.selectMore'))
  assert.deepEqual(selected(), ['a'], 'the row menu is the discoverable entry')
  assert.equal(menuItem('a', 'nav.deselect').disabled, false)
  await click(toolbarButton('nav.selectAll'))
  assert.deepEqual(selected(), ['a', 'c', 'd'])
  assert.equal(container.querySelector('[role="alertdialog"]'), null)
  await click(toolbarButton('nav.delete'))
  const dialog = container.querySelector('[role="alertdialog"]')!
  assert.ok(dialog.textContent!.includes(label('nav.deleteManyTitle', { count: 3 })))
  assert.equal(dialog.querySelector('bdi')?.textContent, label('nav.thisMachine'))
  assert.ok(dialog.textContent!.includes(label('nav.deleteManyDesc')))
  assert.equal(dialog.querySelector('[role="checkbox"]'), null, 'project and folder sessions have no workspace to offer for deletion')
  await click([...dialog.querySelectorAll('button')].find(node => node.textContent === label('nav.delete'))!)
  assert.equal(active(), 'home', 'the open session was among the deleted ones, so the page left first')
  await until(() => useSessions.getState().sessions.length === 1 && toolbar() === null)
  assert.deepEqual(requests.filter(r => r.method === '_monkeyai/sessions/delete').map(r => r.params), [{ sessionIds: ['a', 'c', 'd'] }], 'one request carries every selected id')
  assert.deepEqual(useSessions.getState().sessions.map((s: any) => s.id), ['b'])
  assert.equal(toolbar(), null, 'the selection is gone after a full success')
  assert.ok(link('b'))

  // 普通对话的工作区默认保留：勾选框默认不勾，勾上才带 deleteWorkspace；单删走 session/delete 的 _meta
  remote = true
  await React.act(async () => { useSessions.setState({ sessions: [...useSessions.getState().sessions, session('e'), plain('f'), plain('g')] }) })
  await click(menuItem('f', 'nav.delete'))
  const single = container.querySelector('[role="alertdialog"]')!
  assert.ok(single.textContent!.includes(label('nav.deleteWorkspaceDesc')))
  const option = single.querySelector<HTMLButtonElement>('[role="checkbox"]')!
  assert.equal(option.getAttribute('aria-checked'), 'false', 'keeping the workspace is the default')
  assert.ok(single.textContent!.includes(label('nav.deleteWorkspaceOption')))
  await click(option)
  const writesBeforeSwitch = requests.length
  for (const { value } of DESKTOP_LOCALES) {
    await React.act(async () => { await language.changeLanguage(value) })
    assert.equal(single.querySelector('bdi')?.textContent, remoteTarget.name)
    assert.ok(single.textContent!.includes(label('nav.deleteWorkspaceDesc')))
    assert.ok(single.textContent!.includes(label('nav.deleteWorkspaceOption')))
    assert.equal(option.getAttribute('aria-checked'), 'true')
  }
  assert.equal(requests.length, writesBeforeSwitch)
  await click([...single.querySelectorAll('button')].find(node => node.textContent === label('nav.delete'))!)
  await until(() => useSessions.getState().sessions.every((s: any) => s.id !== 'f'))
  assert.deepEqual(requests.filter(r => r.params?.sessionId === 'f').map(r => r.params), [{ sessionId: 'f', _meta: { deleteWorkspace: true } }], 'the single deletion carries the switch in _meta')

  // 下一次删除重新从不勾开始；混选里有普通对话时同样出现勾选，不勾就不带参数
  await click(link('e'), { ctrlKey: true })
  await click(link('g'), { ctrlKey: true })
  await click(toolbarButton('nav.delete'))
  const mixed = container.querySelector('[role="alertdialog"]')!
  await React.act(async () => { await language.changeLanguage('de-DE') })
  assert.ok(mixed.textContent!.includes('Projektordner und selbst gewählte Ordner bleiben erhalten.'))
  assert.ok(mixed.textContent!.includes(label('nav.deleteManyWorkspaceOption')))
  assert.equal(mixed.querySelector('[role="checkbox"]')!.getAttribute('aria-checked'), 'false', 'the previous choice does not leak into the next dialog')
  await click([...mixed.querySelectorAll('button')].find(node => node.textContent === label('nav.delete'))!)
  await until(() => useSessions.getState().sessions.length === 1)
  assert.deepEqual(requests.filter(r => r.method === '_monkeyai/sessions/delete').map(r => r.params).at(-1), { sessionIds: ['e', 'g'] }, 'unchecked means the request carries no workspace switch at all')
  const design = { canvasId: 'canvas', localDesignPath: '.monkeyai/design/canvas', templateRef: null }
  await React.act(async () => useSessions.setState({ sessions: [
    { ...session('design'), expertId: 'monkeyai-design', configurationRevision: 1, design },
    { ...session('coding'), expertId: '', configurationRevision: 2, design },
  ], views: {} }))
  assert.equal(link('design').getAttribute('data-remote-readonly'), 'true')
  assert.equal(link('coding').hasAttribute('data-remote-readonly'), false)
  assert.ok(link('design').textContent!.includes(label('design.remoteReadOnly')))
  await click(link('design'))
  assert.equal(active(), 'design', '置灰设计任务仍能打开历史')
  const agent = await dependencies['@/services/acp'].connect()
  const endpoint = { target: remoteTarget, httpBase: 'https://relay.test/proxy/', token: 'ticket', scopes: ['session:read', 'session:control', 'files:read', 'files:write'] }
  const support = { version: 2, maxBytes: CAPABILITY_WRITE_MAX_BYTES }
  const operations = { version: 1, methods: [CAPABILITY_INVOKE_METHOD] }
  await React.act(async () => clientCapabilityWrites.attach(agent, endpoint, support, operations, { servers: ['monkeyai-design','monkeyai-design-write'] }))
  assert.equal(link('design').hasAttribute('data-remote-readonly'), false, '能力协商通过后，现有会话行立即移除只读标记')
  assert.ok(!link('design').textContent!.includes(label('design.remoteReadOnly')))
  assert.ok(!link('design').getAttribute('aria-label')!.includes(label('design.remoteReadOnly')))
  assert.equal(link('design').classList.contains('opacity-50'), false)
  await React.act(async () => clientCapabilityWrites.detach())
  assert.equal(link('design').hasAttribute('data-remote-readonly'), false, '短暂断线保留已协商布局，与设计页面一致')
  await React.act(async () => clientCapabilityWrites.attach(agent, { ...endpoint, scopes: endpoint.scopes.filter(scope => scope !== 'files:write') }, support, operations, { servers: ['monkeyai-design','monkeyai-design-write'] }))
  assert.equal(link('design').getAttribute('data-remote-readonly'), 'true', '重连后权限不完整，恢复只读提示')
  await React.act(async () => clientCapabilityWrites.attach(agent, endpoint, undefined, operations, { servers: ['monkeyai-design','monkeyai-design-write'] }))
  assert.equal(link('design').getAttribute('data-remote-readonly'), 'true', '重连旧运行时仍只读')
  await React.act(async () => useSessions.setState({ views: { design: { ...emptyView('design', '/w'), expertId: '', configurationRevision: 3, design } } }))
  assert.equal(link('design').hasAttribute('data-remote-readonly'), false, '已确认切回通用后不被旧摘要误置灰')
  remote = false
  await React.act(async () => useSessions.setState({ views: {}, sessions: [...useSessions.getState().sessions] }))
  assert.equal(link('design').hasAttribute('data-remote-readonly'), false, '本机设计任务不置灰')
})

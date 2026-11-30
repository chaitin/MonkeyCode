/**
 * [INPUT]: 依赖侧栏、路由、本机窗口目标和流式会话替身。
 * [OUTPUT]: 验证持续流式更新时导航能同步提交。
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
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

// 使用实际启动入口、侧栏链接与 sessions store；只替换宿主、外观组件和页面正文。
// 断言在 click 返回前已经切页，不依赖机器速度或“等流结束”的墙钟阈值。
test('sidebar navigation commits before the click returns while another session keeps streaming', { timeout: UI_TEST_TIMEOUT }, async t => {
  const dom = createMarkdownDom()
  const require = createRequire(import.meta.url)
  const { createRoot } = await import('react-dom/client')
  const { create } = require('zustand')
  const { methods } = require('@agentclientprotocol/sdk')
  const { createMemoryRouter, Outlet, useParams } = require('react-router')
  let handlers: any
  let router: any
  const roots: ReturnType<typeof createRoot>[] = []
  const Pass = ({ children }: any) => React.createElement('div', null, children)
  const Button = ({ children, render, onClick, disabled }: any) => React.isValidElement(render)
    ? React.cloneElement(render as React.ReactElement<any>, { children, ...(onClick ? { onClick } : {}) })
    : React.createElement('button', { onClick, disabled }, children)
  const projects = { projects: [], loaded: true, error: null, load() {}, setExpanded: async () => {} }
  const dependencies: Record<string, any> = {
    'react-dom/client': { createRoot: (...args: Parameters<typeof createRoot>) => { const root = createRoot(...args); roots.push(root); return root } },
    'react-i18next': fakeTranslation(),
    zustand: { create },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }), disconnect() {}, methods, setHandlers(value: any) { handlers = value }, supportsSchedules: () => false },
    '@/services/host': { host: {}, windowTarget: () => null, initializeWindowTarget: async () => {} },
    '@/shared/errors': errors,
    '@/shared/hotkeys/Shortcut': { Shortcut: () => null, HotkeyHint: () => null },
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
  for (const name of ['button', 'sidebar', 'dialog', 'alert-dialog', 'dropdown-menu', 'input']) dependencies['@monkeyai/ui/components/' + name] = new Proxy({}, { get: (_, key) => key === 'useSidebar' ? () => ({ open: true, isMobile: false }) : key === 'Button' || key === 'SidebarMenuButton' ? Button : Pass })
  const loader = createSourceLoader(dependencies)
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts'))
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  const { AppSidebar } = loader.load(loader.source('app/shell/AppSidebar.tsx'))
  const session = (id: string) => ({ id, cwd: '/w', title: id, status: 'running', updatedAt: new Date().toISOString() })
  useSessions.setState({ ready: true, sessions: [session('a'), session('b')], views: { a: emptyView('a', '/w'), b: emptyView('b', '/w') } })
  function Session() {
    const { id } = useParams()
    const view = useSessions((state: any) => state.views[id])
    return React.createElement('main', { 'data-session': id }, React.createElement('h1', null, id),
      id === 'b' ? Array.from({ length: 1200 }, (_, i) => React.createElement('p', { key: i }, 'Cached history ', i)) : React.createElement('p', null, view.messages.length ? 'Thinking…' : 'Waiting'))
  }
  router = createMemoryRouter([{ element: React.createElement(React.Fragment, null, React.createElement(AppSidebar), React.createElement(Outlet)), children: [{ path: '/sessions/:id', element: React.createElement(Session) }, { path: '/', element: React.createElement('main', { 'data-session': 'home' }) }] }], { initialEntries: ['/sessions/a'] })
  const container = document.createElement('div')
  container.id = 'root'
  document.body.append(container)
  let timer: ReturnType<typeof setInterval> | undefined
  t.after(async () => {
    clearInterval(timer)
    await React.act(async () => { useSessions.getState().reset(); roots.forEach(root => root.unmount()) })
    router.dispose()
    dom.close()
  })
  await React.act(async () => { loader.load(loader.source('app/main.tsx')); await new Promise(resolve => setImmediate(resolve)) })
  const active = () => container.querySelector('main')?.getAttribute('data-session')
  assert.equal(active(), 'a')
  const link = container.querySelector<HTMLAnchorElement>('a[href="/sessions/b"]')!
  // 修饰键点击是多选手势：不导航，也不交给浏览器；这里两条会话都在运行中，所以选不上，只验证不切页
  const modified = new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true })
  let intercepted = false
  const preventNativeNavigation = (event: Event) => { intercepted = event.defaultPrevented; event.preventDefault() }
  container.addEventListener('click', preventNativeNavigation)
  link.dispatchEvent(modified)
  container.removeEventListener('click', preventNativeNavigation)
  assert.equal(intercepted, true)
  assert.equal(active(), 'a')
  let chunks = 0
  await React.act(async () => {
    timer = setInterval(() => {
      chunks++
      handlers.onUpdate({ sessionId: 'a', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'x' } }, _meta: { messageId: 'live-a' } })
    }, 2)
    await new Promise(resolve => setTimeout(resolve, 65))
    const before = chunks
    link.click()
    assert.equal(active(), 'b', 'navigation must commit synchronously, even with queued stream updates')
    await new Promise(resolve => setTimeout(resolve, 65))
    assert.ok(chunks > before, 'the source session must still be streaming after navigation')
    assert.equal(active(), 'b')
    clearInterval(timer)
    await new Promise(resolve => setTimeout(resolve, 40))
  })
  assert.equal(useSessions.getState().views.a.messages.at(-1).parts[0].text, 'x'.repeat(chunks))
})

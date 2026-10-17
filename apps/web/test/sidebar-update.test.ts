/**
 * [INPUT]: 依赖侧栏源码、React 路由和本机窗口宿主替身。
 * [OUTPUT]: 验证侧栏更新入口与独立更新弹窗。
 * [POS]: 本机侧栏行为回归，宿主替身明确声明窗口目标。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { updateIndicator } from '../src/features/updates/indicator.ts'
import * as errors from '../src/shared/errors.ts'

const version = '26.922.1'
const available = { state: 'available', version, canDownload: true } as any

test('the sidebar entry follows what the user already decided about this version', () => {
  const now = Date.now()
  assert.equal(updateIndicator({ state: 'idle' } as any, now), null)
  assert.equal(updateIndicator({ state: 'none', version } as any, now), null, 'the version alone is not an update')
  assert.equal(updateIndicator({ state: 'checking' } as any, now), null)
  // 下载已经开始或出错时 available 还留在状态里，canDownload 才是“现在能下”的那一位
  assert.equal(updateIndicator({ ...available, canDownload: false }, now), null)
  assert.deepEqual(updateIndicator(available, now), { state: 'available', version, postponed: false })
  assert.deepEqual(updateIndicator({ state: 'downloading', version, progress: { percent: 42 } } as any, now), { state: 'downloading', version, postponed: false })
  assert.deepEqual(updateIndicator({ state: 'downloaded', version } as any, now), { state: 'downloaded', version, postponed: false })
  // 下载中断后那一版仍然等着装，入口要留着；检查本身失败、连版本都不知道时没什么可指向的
  assert.deepEqual(updateIndicator({ ...available, state: 'error', message: 'network down' }, now), { state: 'error', version, postponed: false })
  assert.equal(updateIndicator({ state: 'error', version, message: 'network down' } as any, now), null)
  // 跳过是“别再提这一版”，入口消失；稍后提醒只是这次别打扰，入口留着但退一档
  assert.equal(updateIndicator({ ...available, skipped: true }, now), null)
  assert.equal(updateIndicator({ state: 'downloaded', version, skipped: true } as any, now), null)
  assert.equal(updateIndicator({ ...available, remindAt: now + 86400000 }, now)?.postponed, true)
  assert.equal(updateIndicator({ ...available, remindAt: now - 1 }, now)?.postponed, false, 'an expired reminder is back to normal')
})

test('the settings row grows an update entry that opens only the update dialog', { timeout: 15000 }, async t => {
  const dom = createMarkdownDom()
  const require = createRequire(import.meta.url)
  const { createRoot } = await import('react-dom/client')
  const { create } = require('zustand')
  const { methods } = require('@agentclientprotocol/sdk')
  const { createMemoryRouter, RouterProvider } = require('react-router')
  const subscribers = new Set<(status: any) => void>()
  let status: any = { state: 'idle', revision: 0 }
  const publish = async (next: any) => {
    status = { ...next, revision: status.revision + 1 }
    await React.act(async () => subscribers.forEach(listener => listener(status)))
  }
  const host = {
    getUpdateStatus: async () => status,
    checkForUpdates: async () => status,
    onUpdateStatus: (listener: (status: any) => void) => { subscribers.add(listener); return () => subscribers.delete(listener) },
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
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }), disconnect() {}, methods, setHandlers() {} },
    '@/services/host': { host, windowTarget: () => null },
    '@/shared/errors': errors,
    '@/shared/hotkeys/Shortcut': { Shortcut: () => null, HotkeyHint: () => null },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    '@/features/projects/store': { useProjects: (select: any) => select({ projects: [], loaded: true, error: null, load() {}, setExpanded: async () => {}, move: async () => {} }) },
    '@/features/projects/CreateProjectDialog': { CreateProjectDialog: () => null },
    '@/features/sessions/SessionStatus': { SessionStatusBadge: () => null },
  }
  for (const name of ['button', 'dialog', 'alert-dialog', 'input']) dependencies['@monkeyai/ui/components/' + name] = new Proxy({}, { get: (_, key) => key === 'Button' ? Button : Pass })
  const List = ({ children, ...props }: any) => React.createElement('ul', props, children)
  const Item = ({ children, ...props }: any) => React.createElement('li', props, children)
  dependencies['@monkeyai/ui/components/sidebar'] = new Proxy({}, { get: (_, key) => key === 'SidebarMenuButton' ? Button : key === 'SidebarMenu' ? List : key === 'SidebarMenuItem' ? Item : Pass })
  dependencies['@monkeyai/ui/components/dropdown-menu'] = new Proxy({}, { get: (_, key) => key === 'DropdownMenuItem' ? Button : Pass })
  const loader = createSourceLoader(dependencies)
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts'))
  const { useUpdateDialog } = loader.load(loader.source('features/updates/dialog-store.ts'))
  const { AppSidebar } = loader.load(loader.source('app/shell/AppSidebar.tsx'))
  useSessions.setState({ ready: true, sessions: [], views: {} })
  const router = createMemoryRouter([{ path: '/', element: React.createElement(AppSidebar) }], { initialEntries: ['/'] })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => { useSessions.getState().reset(); root.unmount() })
    assert.equal(subscribers.size, 0, 'the sidebar stops listening for update status when it goes away')
    router.dispose()
    dom.close()
  })
  await React.act(async () => { root.render(React.createElement(RouterProvider, { router })); await new Promise(resolve => setImmediate(resolve)) })

  const entry = () => container.querySelector<HTMLButtonElement>('.sidebar-settings .sidebar-settings-tail .sidebar-update')
  assert.equal(entry(), null, 'nothing to install, nothing in the row')

  await publish(available)
  assert.ok(entry(), 'an installable version shows up next to the shortcut hint')
  assert.match(entry()!.getAttribute('aria-label')!, /^settings\.updates\.available .*26\.922\.1/)
  assert.equal(entry()!.className.includes('is-postponed'), false)

  await React.act(async () => entry()!.dispatchEvent(new (document.defaultView as any).MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })))
  assert.equal(useUpdateDialog.getState().open, true, 'the click opens the release dialog')
  assert.equal(useUpdateDialog.getState().mode, 'update', 'in update mode, not with the click event as the mode')
  // 设置弹窗走路由、晚一拍挂载，一起开会盖住更新弹窗；所以这里只开一个窗口，不碰路由
  assert.equal(router.state.location.search, '', 'and does not drag the settings dialog open underneath it')
  await React.act(async () => useUpdateDialog.getState().close())

  // 下载中和下好待装都还是同一个入口，只是说法不同
  await publish({ ...available, canDownload: false, state: 'downloading', progress: { percent: 42 } })
  assert.match(entry()!.getAttribute('title')!, /^settings\.updates\.downloading .*percent=42/)
  await publish({ ...available, canDownload: false, state: 'downloaded' })
  assert.match(entry()!.getAttribute('title')!, /^settings\.updates\.downloaded/)

  // 下载断了：弹窗关掉之后，这个入口就是回去重试的路，不能跟着消失
  await publish({ ...available, state: 'error', message: 'network down' })
  assert.match(entry()!.getAttribute('title')!, /^settings\.updates\.error .*message=network down/)

  await publish({ ...available, remindAt: Date.now() + 86400000 })
  assert.ok(entry()!.className.includes('is-postponed'), 'postponing keeps the entry, quieter')
  await publish({ ...available, skipped: true })
  assert.equal(entry(), null, 'skipping this version takes the entry away entirely')
})

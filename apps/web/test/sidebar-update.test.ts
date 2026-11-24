/**
 * [INPUT]: 依赖侧栏源码、React 路由和本机窗口宿主替身。
 * [OUTPUT]: 验证账号菜单与设置共用更新动作，状态文案、红点和手动检查一致，账号行尾只保留设置；未配置更新时隐藏入口，不将联系二维码按钮误认成更新操作。
 * [POS]: 本机侧栏行为回归，覆盖安装复检期间的入口禁用；宿主替身明确声明窗口目标。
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
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

const version = '26.922.1'
const available = { state: 'available', version, canDownload: true } as any

test('update badges respect skipped versions and postponed reminders', () => {
  const now = Date.now()
  assert.equal(updateIndicator({ state: 'idle' } as any), null)
  assert.equal(updateIndicator({ state: 'none', version } as any), null, 'the version alone is not an update')
  assert.equal(updateIndicator({ state: 'checking' } as any), null)
  // 下载已经开始或出错时 available 还留在状态里，canDownload 才是“现在能下”的那一位
  assert.equal(updateIndicator({ ...available, canDownload: false }), null)
  assert.deepEqual(updateIndicator(available), { state: 'available', version })
  assert.deepEqual(updateIndicator({ state: 'downloading', version, progress: { percent: 42 } } as any), { state: 'downloading', version })
  assert.deepEqual(updateIndicator({ state: 'downloaded', version } as any), { state: 'downloaded', version })
  // 下载中断后那一版仍然等着装，入口要留着；检查本身失败、连版本都不知道时没什么可指向的
  assert.deepEqual(updateIndicator({ ...available, state: 'error', message: 'network down' }), { state: 'error', version })
  assert.equal(updateIndicator({ state: 'error', version, message: 'network down' } as any), null)
  // 跳过是“别再提这一版”，红点消失；稍后提醒只延后弹窗，仍然提示可手动查看
  assert.equal(updateIndicator({ ...available, skipped: true }), null)
  assert.equal(updateIndicator({ state: 'downloaded', version, skipped: true } as any), null)
  assert.deepEqual(updateIndicator({ ...available, remindAt: now + 86400000 }), { state: 'available', version })
  assert.deepEqual(updateIndicator({ ...available, remindAt: now - 1 }), { state: 'available', version }, 'reminder timing never hides a manually viewable update')
})

test('account menu and Settings share update actions and badges without a duplicate row shortcut', { timeout: UI_TEST_TIMEOUT }, async t => {
  const dom = createMarkdownDom()
  const require = createRequire(import.meta.url)
  const { createRoot } = await import('react-dom/client')
  const { create } = require('zustand')
  const { methods } = require('@agentclientprotocol/sdk')
  const { createMemoryRouter, RouterProvider } = require('react-router')
  const subscribers = new Set<(status: any) => void>()
  let status: any = { state: 'idle', revision: 0 }
  let checks = 0
  const publish = async (next: any) => {
    status = { ...next, revision: status.revision + 1 }
    await React.act(async () => subscribers.forEach(listener => listener(status)))
  }
  const host = {
    platform: 'linux',
    getAppInfo: async () => ({ version: '26.922.0', packaged: true }),
    getUpdateStatus: async () => status,
    checkForUpdates: async () => { checks++; return status },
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
    '../shared': { SectionHint: Pass },
  }
  for (const name of ['button', 'dialog', 'alert-dialog', 'input']) dependencies['@monkeyai/ui/components/' + name] = new Proxy({}, { get: (_, key) => key === 'Button' ? Button : Pass })
  const List = ({ children, ...props }: any) => React.createElement('ul', props, children)
  const Item = ({ children, ...props }: any) => React.createElement('li', props, children)
  dependencies['@monkeyai/ui/components/sidebar'] = new Proxy({}, { get: (_, key) => key === 'SidebarMenuButton' ? Button : key === 'SidebarMenu' ? List : key === 'SidebarMenuItem' ? Item : Pass })
  dependencies['@monkeyai/ui/components/dropdown-menu'] = new Proxy({}, { get: (_, key) => key === 'DropdownMenuItem' || key === 'DropdownMenuTrigger' ? Button : Pass })
  const loader = createSourceLoader(dependencies)
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts'))
  const { useUpdateDialog } = loader.load(loader.source('features/updates/dialog-store.ts'))
  const { SidebarUserMenu } = loader.load(loader.source('app/shell/SidebarUserMenu.tsx'))
  const { UpdatesSection } = loader.load(loader.source('pages/settings/sections/UpdatesSection.tsx'))
  useSessions.setState({ ready: true, sessions: [], views: {} })
  const router = createMemoryRouter([{ path: '/', element: React.createElement(React.Fragment, null,
    React.createElement('section', { 'data-footer-account': true }, React.createElement(SidebarUserMenu)),
    React.createElement('section', { 'data-updates-settings': true }, React.createElement(UpdatesSection)),
  ) }], { initialEntries: ['/'] })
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

  const updateEntry = (scope: string) => [...container.querySelectorAll<HTMLButtonElement>(`${scope} button[aria-haspopup="dialog"]`)].find(button => button.textContent?.startsWith('settings.updates.'))
  const menuEntry = () => updateEntry('[data-footer-account]')
  const settingsEntry = () => updateEntry('[data-updates-settings]')
  const avatar = () => container.querySelector('.sidebar-user-button')!
  const expectActions = (key: string, hasUpdate: boolean, disabled = false) => {
    for (const button of [menuEntry(), settingsEntry()]) {
      assert.ok(button, `both entries are present when the update service is configured`)
      assert.ok(button.textContent?.startsWith(`settings.updates.${key}`), `both entries use ${key}`)
      assert.equal(button.getAttribute('aria-haspopup'), 'dialog')
      assert.equal(button.disabled, disabled)
      assert.equal(Boolean(button.querySelector('.bg-destructive')), hasUpdate)
      if (hasUpdate) assert.match(button.textContent!, /settings\.updates\.available .*26\.922\.1/, 'the badge has an accessible version label')
    }
    assert.equal(Boolean(avatar().querySelector('.bg-destructive')), hasUpdate, 'updates remain visible with the account menu closed')
    assert.equal(avatar().getAttribute('aria-label')!.includes(version), hasUpdate)
    assert.equal(container.querySelectorAll('.sidebar-user-tail button').length, 1, '无手机配对能力时，账户行右端仅保留设置')
  }
  const openBoth = async () => {
    for (const entry of [menuEntry, settingsEntry]) {
      await React.act(async () => entry()!.click())
      assert.equal(useUpdateDialog.getState().open, true)
      assert.equal(useUpdateDialog.getState().mode, 'update')
      assert.equal(router.state.location.search, '', 'opening updates never navigates to Settings')
      await React.act(async () => useUpdateDialog.getState().close())
    }
  }

  expectActions('check', false)
  await openBoth()
  assert.equal(checks, 2, 'each idle entry performs one manual check')

  for (const next of [
    available,
    { ...available, canDownload: false, state: 'downloading', progress: { percent: 42 } },
    { ...available, canDownload: false, state: 'downloaded' },
    { ...available, state: 'error', message: 'network down' },
    { ...available, remindAt: Date.now() + 86400000 },
  ]) {
    await publish(next)
    expectActions('view', true)
    await openBoth()
    assert.equal(checks, 2, `${next.state} opens the existing update without checking again`)
  }

  await publish({ state: 'checking' })
  expectActions('checking', false)
  await openBoth()
  assert.equal(checks, 2, 'a running check can be reopened without starting another one')
  assert.equal(menuEntry()!.getAttribute('aria-busy'), 'true')

  for (const next of [{ state: 'checking', installPending: true }, { ...available, state: 'installing' }]) {
    await publish(next)
    expectActions('installing', false, true)
    await React.act(async () => { menuEntry()!.click(); settingsEntry()!.click() })
    assert.equal(useUpdateDialog.getState().open, false)
    assert.equal(checks, 2, 'installation and its preflight disable both entries')
  }

  await publish({ ...available, skipped: true })
  expectActions('check', false)
  await openBoth()
  assert.equal(checks, 4, 'both entries still allow manual checks after skipping a version')

  for (const state of ['none', 'error', 'unsupported']) {
    await publish({ state })
    expectActions('check', false)
  }

  // 安装包没有配置更新服务：宿主只能回一句「尚未配置」，菜单和设置页都不留没有结果的入口
  await publish({ state: 'unconfigured' })
  assert.equal(Boolean(menuEntry()), false, 'the account menu hides the update entry without an update service')
  assert.equal(Boolean(settingsEntry()), false, 'Settings hides the update entry without an update service')
  assert.equal(Boolean(avatar().querySelector('.bg-destructive')), false, 'no badge points at an update entry that is not there')
  assert.equal(checks, 4, 'no hidden entry can start a check')
})

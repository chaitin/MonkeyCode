/**
 * [INPUT]: 依赖侧栏账号行源码、React DOM 与账号、登录流程、宿主替身。
 * [OUTPUT]: 验证账号菜单里的退出登录先弹确认，取消不退出，确认后退出并回到登录页。
 * [POS]: 侧栏账号菜单退出流程的回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

test('signing out from the account menu asks first, and only the confirmation signs out', { timeout: UI_TEST_TIMEOUT }, async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const calls: string[] = []
  const navigations: unknown[] = []
  const me = { id: 'u1', user: { id: 'u1', name: '李亚伟', email: 'yawei.li@chaitin.com' }, server: { kind: 'private', url: 'https://work.chaitin.net' }, lastUsedAt: '', loggedIn: true }
  const Pass = ({ children }: any) => React.createElement('div', null, children)
  let closeDialog = () => {}
  const Button = ({ children, render, isActive, showOnHover, variant, size, ...props }: any) => React.isValidElement(render)
    ? React.cloneElement(render as React.ReactElement<any>, { children, ...props })
    : React.createElement('button', props, children)
  const List = ({ children, ...props }: any) => React.createElement('ul', props, children)
  const Item = ({ children, ...props }: any) => React.createElement('li', props, children)
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    'react-router': { useNavigate: () => (to: unknown, options: { replace?: boolean } = {}) => { navigations.push({ to, replace: options.replace }) } },
    sonner: { toast: { error() {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/lib/utils': { cn: (...parts: unknown[]) => parts.filter(Boolean).join(' ') },
    // 确认框只在打开时渲染；取消和确认按钮像真组件一样顺手关掉确认框，并带上标记便于查找
    '@monkeyai/ui/components/alert-dialog': {
      AlertDialog: ({ open, onOpenChange, children }: any) => { closeDialog = () => onOpenChange?.(false); return open ? React.createElement('div', { 'data-alert': 'open' }, children) : null },
      AlertDialogContent: Pass, AlertDialogHeader: Pass, AlertDialogFooter: Pass,
      AlertDialogTitle: ({ children }: any) => React.createElement('h2', null, children),
      AlertDialogDescription: ({ children }: any) => React.createElement('p', null, children),
      AlertDialogCancel: ({ children, onClick, ...props }: any) => React.createElement('button', { ...props, 'data-role': 'cancel', onClick: (event: unknown) => { onClick?.(event); closeDialog() } }, children),
      AlertDialogAction: ({ children, variant, onClick, ...props }: any) => React.createElement('button', { ...props, 'data-role': 'confirm', onClick: (event: unknown) => { onClick?.(event); closeDialog() } }, children),
    },
    '@monkeyai/ui/components/sidebar': new Proxy({}, { get: (_, key) => key === 'SidebarMenuButton' ? Button : key === 'SidebarMenu' ? List : key === 'SidebarMenuItem' ? Item : Pass }),
    '@monkeyai/ui/components/dropdown-menu': new Proxy({}, { get: (_, key) => key === 'DropdownMenuItem' || key === 'DropdownMenuTrigger' ? Button : Pass }),
    '@/entities/account/store': {
      useAuth: (select: (state: unknown) => unknown) => select({ account: me, accounts: [me], logout: async () => { calls.push('logout') } }),
      accountLabel: (a: any) => ({ name: a.user.name, host: new URL(a.server.url).host }),
    },
    '@/features/auth/useSignIn': { useSignIn: () => ({ busy: false, error: null, switchTo: async () => 'switched', cancel() {} }) },
    '@/features/feedback/dialog-store': { useFeedbackDialog: (select: (state: unknown) => unknown) => select({ show() {} }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ isOpen: false, show() {} }) },
    '@/features/updates/UpdateAction': { UpdateAction: () => null },
    '@/features/updates/dialog-store': { useUpdateDialog: (select: (state: unknown) => unknown) => select({ show() {} }) },
    '@/services/host': { host: { openExternal: async () => {}, getPrefs: async () => ({}), setPrefs: async () => {}, fetchRemoteImage: async () => ({ kind: 'unavailable', reason: 'unsupported' }) }, windowTarget: () => null },
    '@/shared/hotkeys/Shortcut': { Shortcut: () => null, HotkeyHint: () => null },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
  })
  const { SidebarUserMenu } = loader.load(loader.source('app/shell/SidebarUserMenu.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    dom.close()
  })
  await React.act(async () => root.render(React.createElement(SidebarUserMenu)))
  const buttons = () => [...container.querySelectorAll('button')]
  const logoutItem = () => buttons().find(button => !button.closest('[data-alert]') && button.textContent === 'nav.logout')!
  const dialog = () => container.querySelector('[data-alert]')
  const click = (button: Element) => React.act(async () => (button as HTMLButtonElement).click())

  assert.equal(dialog() === null, true)
  await click(logoutItem())
  assert.equal(dialog() !== null, true, 'the menu item opens a confirmation instead of signing out')
  assert.match(dialog()!.textContent ?? '', /settings\.account\.logoutTitle.*settings\.account\.logoutDesc/)
  assert.deepEqual(calls, [])

  await click(dialog()!.querySelector('[data-role="cancel"]')!)
  assert.equal(dialog() === null, true, 'cancel closes the confirmation')
  assert.deepEqual(calls, [], 'and nothing is signed out')

  await click(logoutItem())
  await click(dialog()!.querySelector('[data-role="confirm"]')!)
  await React.act(async () => { await new Promise(resolve => setImmediate(resolve)) })
  assert.equal(dialog() === null, true)
  assert.deepEqual(calls, ['logout'])
  assert.deepEqual(navigations, [{ to: '/login', replace: true }], 'after signing out the app goes back to the login page')
})

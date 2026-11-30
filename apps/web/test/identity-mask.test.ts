/**
 * [INPUT]: 依赖账号身份打码模块与侧栏账号行源码、React DOM 与宿主、账号、登录流程替身。
 * [OUTPUT]: 验证账号打码、头像品牌回退、同名账号的服务器辨认和切换确认中的邮箱遮蔽。
 * [POS]: 身份信息遮蔽的回归；不碰真实网络与宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

const BRAND_A = 'data:image/png;base64,brandA'
const BRAND_B = 'data:image/png;base64,brandB'
const PICTURE = 'data:image/png;base64,QUJD'
const account = (id: string, name: string, email: string, url: string) => ({ id, user: { id, name, email }, server: { kind: 'private', url }, lastUsedAt: '', loggedIn: true })

test('names keep their first character and emails keep their domain', { timeout: UI_TEST_TIMEOUT }, async () => {
  const loader = createSourceLoader({ '@/services/host': { host: {} } })
  const { maskName, maskEmail } = loader.load(loader.source('entities/account/identity.ts'))
  assert.equal(maskName('李亚伟'), '李***')
  assert.equal(maskName('yawei.li'), 'y***')
  assert.equal(maskName('😀 Li'), '😀***', 'the first character is a whole code point, not half a surrogate pair')
  assert.equal(maskName('  '), '***')
  assert.equal(maskEmail('yawei.li@chaitin.com'), 'y***@chaitin.com')
  assert.equal(maskEmail('not-an-email'), 'n***')
})

test('the sidebar row masks on the preference or while a capture holds it, and the menu toggle writes the preference', { timeout: UI_TEST_TIMEOUT }, async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const patches: unknown[] = []
  const base = account('u1', '李亚伟', 'yawei.li@chaitin.com', 'https://work.chaitin.net')
  const me = { ...base, user: { ...base.user, avatarUrl: 'https://sso.example/avatar/me' } }
  const other = account('u2', 'yawei.li', 'yawei.li@demo.com', 'https://demo.example.com')
  const expired = [8443, 9443].map(port => ({ ...account(`admin-${port}`, 'admin', '', `https://work.example.com:${port}`), loggedIn: false }))
  const host = { openExternal: async () => {}, getPrefs: async () => ({}), setPrefs: async (patch: unknown) => { patches.push(patch) }, fetchRemoteImage: async () => ({ kind: 'image', dataUrl: PICTURE }) }
  const Pass = ({ children, className }: any) => React.createElement('div', { className }, children)
  const Button = ({ children, render, isActive, showOnHover, variant, size, closeOnClick, ...props }: any) => React.isValidElement(render)
    ? React.cloneElement(render as React.ReactElement<any>, { children, ...props })
    : React.createElement('button', props, children)
  const CheckboxItem = ({ children, checked, onCheckedChange, ...props }: any) => React.createElement('button', { ...props, 'data-checked': String(checked), onClick: () => onCheckedChange(!checked) }, children)
  const List = ({ children, ...props }: any) => React.createElement('ul', props, children)
  const Item = ({ children, ...props }: any) => React.createElement('li', props, children)
  const dependencies: Record<string, any> = {
    'react-i18next': fakeTranslation(),
    'react-router': { useNavigate: () => () => {} },
    sonner: { toast: { error() {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/lib/utils': { cn: (...parts: unknown[]) => parts.filter(Boolean).join(' ') },
    '@monkeyai/ui/components/alert-dialog': new Proxy({}, { get: () => Pass }),
    '@monkeyai/ui/components/button': { Button },
    '@monkeyai/ui/components/checkbox': { Checkbox: CheckboxItem },
    '@monkeyai/ui/components/sidebar': new Proxy({}, { get: (_, key) => key === 'SidebarMenuButton' ? Button : key === 'SidebarMenu' ? List : key === 'SidebarMenuItem' ? Item : Pass }),
    '@monkeyai/ui/components/dropdown-menu': new Proxy({}, { get: (_, key) => key === 'DropdownMenuItem' || key === 'DropdownMenuTrigger' ? Button : key === 'DropdownMenuCheckboxItem' ? CheckboxItem : Pass }),
    '@/entities/account/store': {
      useAuth: (select: (state: unknown) => unknown) => select({ account: me, accounts: [me, other, ...expired], logout: async () => {}, removeAccount: async () => {} }),
      accountLabel: (a: any) => ({ name: a.user.name, host: new URL(a.server.url).host }),
    },
    '@/entities/branding/useBranding': { useBranding: (server?: { url: string } | null) => ({ productName: '产品', workspaceName: '', logoDataUrl: server === null ? undefined : server?.url === other.server.url ? BRAND_B : BRAND_A }) },
    '@/features/auth/logout-dialog': { useLogoutDialog: (select: (state: unknown) => unknown) => select({ setOpen() {} }) },
    '@/features/auth/useSignIn': { useSignIn: () => ({ busy: false, error: null, switchTo: async () => 'switched', cancel() {} }) },
    '@/features/feedback/dialog-store': { useFeedbackDialog: (select: (state: unknown) => unknown) => select({ show() {} }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ isOpen: false, show() {} }) },
    '@/features/updates/UpdateAction': { UpdateAction: () => null },
    '@/features/updates/dialog-store': { useUpdateDialog: (select: (state: unknown) => unknown) => select({ show() {} }) },
    '@/services/host': { host, windowTarget: () => null },
    '@/shared/hotkeys/Shortcut': { Shortcut: () => null, HotkeyHint: () => null },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
  }
  const loader = createSourceLoader(dependencies)
  const { usePrefs } = loader.load(loader.source('shared/prefs/store.ts'))
  const { holdIdentityMask, useIdentityMask } = loader.load(loader.source('entities/account/identity.ts'))
  const { SidebarUserMenu } = loader.load(loader.source('app/shell/SidebarUserMenu.tsx'))
  const { AccountSection } = loader.load(loader.source('pages/settings/sections/AccountSection.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    dom.close()
  })
  await React.act(async () => root.render(React.createElement(React.Fragment, null, React.createElement(SidebarUserMenu), React.createElement(AccountSection))))
  // 头像经宿主抓回来是异步的，等它挂上
  await React.act(async () => { await new Promise(resolve => setImmediate(resolve)) })
  const text = (selector: string) => container.querySelector(selector)?.textContent
  const row = () => [text('.sidebar-user-name'), text('.sidebar-user-sub')]
  const avatar = () => container.querySelector('img.sidebar-user-avatar:not(.sidebar-user-avatar-sm)')?.getAttribute('src')
  // 切换账号子菜单里另一个账号的名字
  const otherMenuRow = () => container.querySelectorAll('img.sidebar-user-avatar-sm')[1]!.closest('button')!
  const otherName = () => otherMenuRow().querySelector('bdi')?.textContent

  assert.deepEqual(row(), ['李亚伟', 'yawei.li@chaitin.com'])
  assert.equal(container.querySelectorAll('[aria-current="true"]').length, 1)
  assert.match(text('[aria-current="true"]') ?? '', /李亚伟settings\.account\.current/)
  assert.equal(otherName(), 'yawei.li')
  assert.equal(avatar(), PICTURE)
  assert.equal(container.querySelector('.sidebar-user-button')?.getAttribute('title'), 'yawei.li@chaitin.com')
  const expiredRows = [...container.querySelectorAll('img.sidebar-user-avatar-sm')].slice(2).map(img => img.closest('button')!)
  assert.equal(expiredRows.length, 2)
  expiredRows.forEach((row, index) => {
    assert.ok(row.textContent?.includes('admin'))
    assert.ok(row.textContent?.includes(new URL(expired[index]!.server.url).host), '同名账号都需要重新登录时，仍须保留各自服务器和端口')
    assert.ok(row.textContent?.includes('settings.account.signedOut'), '保留重新登录状态')
  })

  // 偏好勾上：名字留首字，邮箱留首字和域名，列表里的其他账号一样
  await React.act(async () => usePrefs.setState({ hideIdentity: true }))
  assert.deepEqual(row(), ['李***', 'y***@chaitin.com'])
  assert.match(text('[aria-current="true"]') ?? '', /李\*\*\*settings\.account\.current/)
  assert.equal(avatar(), BRAND_A, '个人照片隐藏后使用该账号服务器的品牌')
  assert.deepEqual([...container.querySelectorAll('img.sidebar-user-avatar-sm')].map(img => img.getAttribute('src')), [BRAND_A, BRAND_B, BRAND_A, BRAND_A], '切换列表逐行使用所属服务器，不能全部沿用当前服务器')
  assert.equal(otherName(), 'y***')
  await React.act(async () => otherMenuRow().click())
  const confirmationIdentity = () => [...container.querySelectorAll('.sidebar-user p bdi')].map(el => el.textContent)
  assert.deepEqual(confirmationIdentity(), ['y***@demo.com', 'https://demo.example.com'])
  assert.equal(container.querySelector('.sidebar-user-button')?.getAttribute('title'), 'y***@chaitin.com')
  await React.act(async () => usePrefs.setState({ hideIdentity: false }))
  assert.deepEqual(confirmationIdentity(), ['yawei.li@demo.com', 'https://demo.example.com'])
  assert.deepEqual(row(), ['李亚伟', 'yawei.li@chaitin.com'])
  assert.equal(avatar(), PICTURE, 'and comes straight back from the cache')

  // 截图前的临时持有：不看偏好，放开就复原；重复放开只算一次
  let release: () => void = () => {}
  await React.act(async () => { release = holdIdentityMask() })
  assert.deepEqual(row(), ['李***', 'y***@chaitin.com'])
  await React.act(async () => { release(); release() })
  assert.equal(useIdentityMask.getState().holds, 0)
  assert.deepEqual(row(), ['李亚伟', 'yawei.li@chaitin.com'])

  // 账号页里的开关写进偏好，宿主收到补丁；菜单不再把这个开关和退出登录放在一起
  assert.equal([...container.querySelectorAll('.sidebar-account-card button')].some(button => button.textContent === 'nav.hideIdentity'), false)
  const toggle = [...container.querySelectorAll('label')].find(label => label.textContent?.includes('nav.hideIdentity'))?.querySelector('button')!
  assert.equal(toggle.getAttribute('data-checked'), 'false')
  await React.act(async () => toggle.click())
  assert.equal(usePrefs.getState().hideIdentity, true)
  assert.deepEqual(patches, [{ hideIdentity: true }])
  assert.deepEqual(row(), ['李***', 'y***@chaitin.com'])
  assert.equal(toggle.getAttribute('data-checked'), 'true')
})

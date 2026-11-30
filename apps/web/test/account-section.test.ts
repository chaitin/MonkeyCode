/**
 * [INPUT]: 依赖真实账号设置、退出弹窗、十语离线词表和 React DOM；宿主登录与退出可控。
 * [OUTPUT]: 验证移除同名账号时的数据范围、浏览器授权结果、退出等待与失败后切换语言。
 * [POS]: 账号设置交互回归；共享确认框使用真实组件，不调用真实账号服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { Account, AuthStatus, LoginRequest, ServerConfig, ServerKind } from '@monkeyai/host-bridge'
import * as protocol from '@monkeyai/protocol'
import { DESKTOP_LOCALES } from '../../../packages/protocol/src/desktop-locale.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'

// 设置里的账号页复用真实账号投影；宿主替身决定异步操作何时完成。
const account = (id: string, name: string, kind: ServerKind, url: string): Account =>
  ({ id, server: { kind, url }, user: { id, name }, lastUsedAt: '2026-01-01T00:00:00.000Z' })

async function fixture(t: any, options: { logout?: () => Promise<void>; realLanguage?: boolean; sameName?: boolean; currentId?: string } = {}) {
  const dom = createMarkdownDom()
  const window = document.defaultView!
  const globals = ['HTMLInputElement', 'HTMLButtonElement', 'HTMLDivElement', 'HTMLAnchorElement', 'SVGElement', 'Document', 'ShadowRoot']
  const previous = globals.map(name => Object.getOwnPropertyDescriptor(globalThis, name))
  globals.forEach(name => Object.defineProperty(globalThis, name, { configurable: true, value: (window as any)[name] }))

  const accounts: Account[] = [
    account('zhang', '张三', 'official', 'https://monkeyai.chaitin.cn'),
    account('li', '李四', 'private', 'https://ai.acme.com'),
    account('wang', '王五', 'private', 'https://ai.acme.com'),
  ]
  if (options.sameName) accounts[1]!.user.name = accounts[0]!.user.name
  accounts[1]!.user.email = 'li@example.test'
  // 王五退出过登录：profile 还在，凭证没了，切回去要重新走浏览器
  const signedOut = new Set(['wang'])
  let currentId: string | null = options.currentId ?? 'zhang'
  let lastServer: ServerConfig | null = accounts[0]!.server
  let pending: { resolve: (account: Account) => void; reject: (error: unknown) => void } | null = null
  const calls: string[] = []
  const copiedLinks: string[] = []
  const notices: string[] = []
  const errorTitles: string[] = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (url: string) => { copiedLinks.push(url) } } })
  const status = (): AuthStatus => {
    const current = accounts.find(a => a.id === currentId) ?? null
    return { loggedIn: current !== null, account: current, lastServer: current?.server ?? lastServer }
  }
  const host = {
    kind: 'electron',
    getAuthStatus: async () => status(),
    listAccounts: async () => ({ accounts: accounts.map(a => ({ ...a, loggedIn: !signedOut.has(a.id) })), currentId }),
    // 宿主开系统浏览器后一直等，测试里由 finish / cancelLogin 决定结局
    login: (server: ServerConfig, request?: LoginRequest) => new Promise<AuthStatus>((resolve, reject) => {
      calls.push(`login ${server.url}`)
      lastServer = server
      request?.onAuthorize(server.url + '/oauth/authorize?state=relogin')
      pending = {
        resolve: next => {
          pending = null
          const index = accounts.findIndex(a => a.id === next.id)
          if (index < 0) accounts.unshift(next)
          else accounts[index] = next
          signedOut.delete(next.id)
          currentId = next.id
          resolve(status())
        },
        reject: error => { pending = null; reject(error) },
      }
    }),
    cancelLogin: async () => {
      calls.push('cancelLogin')
      pending?.reject(new protocol.CodedError(protocol.ErrorCode.loginCancelled))
    },
    switchAccount: (id: string, request?: LoginRequest) => {
      calls.push(`switch ${id}`)
      // 宿主行为：退出登录过的账号没有凭证，切回去要重新走一遍浏览器登录
      if (signedOut.has(id)) return host.login(accounts.find(a => a.id === id)!.server, request)
      currentId = id
      return Promise.resolve(status())
    },
    removeAccount: async (id: string, options?: { deleteData?: boolean }) => {
      calls.push(`remove ${id}${options?.deleteData ? ' +data' : ''}`)
      accounts.splice(accounts.findIndex(a => a.id === id), 1)
      if (currentId === id) currentId = null
      return { accounts: accounts.map(a => ({ ...a, loggedIn: !signedOut.has(a.id) })), currentId }
    },
    logout: async () => { calls.push('logout'); await options.logout?.(); currentId = null; return status() },
    openExternal: async () => {},
  }
  const navigations: { to: unknown; replace: unknown }[] = []
  const loader = createSourceLoader({
    'react-i18next': options.realLanguage ? createRequire(import.meta.url)('react-i18next') : fakeTranslation(),
    sonner: { toast: { info: (message: string) => notices.push(message) } },
    'react-router': { useNavigate: () => (to: unknown, options: { replace?: boolean } = {}) => { navigations.push({ to, replace: options.replace }) } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/protocol': protocol,
    '@/services/host': { host },
    '@/shared/notify-error': { notifyError: (error: unknown, title: string) => { calls.push(`notify ${String(error)}`); errorTitles.push(title) } },
  })
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  // 这个分区是就地渲染的（不像弹窗会 portal 到 body），容器要挂进文档才查得到
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const { useAuth } = loader.load(loader.source('entities/account/store.ts'))
  const { AccountSection } = loader.load(loader.source('pages/settings/sections/AccountSection.tsx'))
  const { LogoutDialog } = loader.load(loader.source('features/auth/LogoutDialog.tsx'))
  t.after(async () => {
    await React.act(async () => root.unmount())
    globals.forEach((name, index) => previous[index] ? Object.defineProperty(globalThis, name, previous[index]!) : Reflect.deleteProperty(globalThis, name))
    dom.close()
  })
  await React.act(async () => { await useAuth.getState().hydrate() })
  await React.act(async () => root.render(React.createElement(React.Fragment, null,
    React.createElement(AccountSection),
    React.createElement(LogoutDialog),
  )))

  const buttons = () => [...document.querySelectorAll('button')]
  const button = (label: string) => buttons().find(b => b.textContent?.trim() === label)
  const row = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  const click = async (element: Element | null | undefined) => {
    assert.ok(element, 'button missing')
    await React.act(async () => { element!.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
  }
  return {
    calls, navigations, click, button, row, buttons, copiedLinks, notices, errorTitles,
    finishAs: (authenticated: Account) => React.act(async () => { assert.ok(pending); pending.resolve(authenticated) }),
    rows: () => [...document.querySelectorAll('li')].map(li => li.querySelector('button')!),
    text: () => document.body.textContent ?? '',
    confirm: () => document.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-action"]'),
    dismiss: () => document.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-cancel"]'),
    confirmText: () => document.querySelector('[data-slot="alert-dialog-content"]')?.textContent ?? '',
    // 移除确认框里的“同时删除本机数据”勾选：base-ui 的 Checkbox 是一个 role=checkbox 的按钮加一个隐藏的 input，
    // 状态读按钮的 aria-checked，切换要点那个 input（按钮的 click 只是把事件转给 input，这个 DOM 替身里不会再触发 change）
    dataOption: () => document.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-content"] [role="checkbox"]'),
    toggleDataOption: () => click(document.querySelector('[data-slot="alert-dialog-content"] input[type="checkbox"]')),
    waiting: () => pending !== null,
  }
}

test('账号设置的重新登录可复制链接，取消后不再显示', async t => {
  const f = await fixture(t)
  await f.click(f.row('settings.account.reLoginAs name=王五'))
  await f.click(f.confirm())
  await f.click(f.button('login.copyLink'))
  assert.deepEqual(f.copiedLinks, ['https://ai.acme.com/oauth/authorize?state=relogin'])
  assert.ok(f.button('login.linkCopied'))
  assert.equal(f.waiting(), true, '复制链接不结束登录等待')
  await f.click(f.button('login.cancel'))
  assert.equal(f.waiting(), false)
  assert.equal(f.button('login.linkCopied'), undefined)
})

test('退出登录过的账号当场标出来，点它走的是重新登录', async t => {
  const f = await fixture(t)
  assert.ok(f.text().includes('settings.account.signedOut'))
  const current = f.rows()[0]!
  assert.equal(current.disabled, true, '当前账号不可点')
  assert.ok(current.textContent?.includes('settings.account.current'))
  assert.equal(current.getAttribute('aria-label'), null, '不可点的行不该叫"切换到…"')
  assert.ok(f.row('settings.account.switchTo name=李四'))
  assert.ok(f.row('settings.account.reLoginAs name=王五'), '没有凭证的账号提前说明要重新登录')
})

test('切换要先确认，说清楚当前账号会被打断；确认后回到带设置的工作台', async t => {
  const f = await fixture(t)
  await f.click(f.row('settings.account.switchTo name=李四')!)
  assert.deepEqual(f.calls, [], '点一下还不切')
  assert.ok(f.confirmText().includes('settings.account.switchTitle name=李四'))
  assert.ok(f.confirmText().includes('settings.account.switchDesc'))
  assert.equal(f.dataOption(), null, '切换不删数据，没有那个勾选')
  await f.click(f.dismiss())
  assert.deepEqual(f.calls, [])
  await f.click(f.row('settings.account.switchTo name=李四')!)
  await f.click(f.confirm())
  assert.deepEqual(f.calls, ['switch li'])
  assert.deepEqual(f.navigations, [{ to: { pathname: '/', search: '?settings=account' }, replace: true }])
})

test('切到退出登录过的账号会重新开浏览器，等待期间看得见也取消得掉', async t => {
  const f = await fixture(t)
  await f.click(f.row('settings.account.reLoginAs name=王五')!)
  assert.ok(f.confirmText().includes('settings.account.reLoginTitle name=王五'))
  assert.ok(f.confirmText().includes('settings.account.reLoginDesc'), '要说明这次会开浏览器')
  await f.click(f.confirm())
  assert.deepEqual(f.calls, ['switch wang', 'login https://ai.acme.com'])
  assert.ok(f.text().includes('login.busy'))
  assert.equal(f.row('settings.account.switchTo name=李四')!.disabled, true, '等待期间不能顺手切别的账号')
  assert.ok(f.buttons().filter(b => b.textContent?.trim() === 'settings.account.remove').every(b => b.disabled))
  await f.click(f.button('login.cancel'))
  assert.equal(f.waiting(), false)
  assert.deepEqual(f.navigations, [])
  assert.ok(f.button('nav.addAccount'), '取消后回到平常的样子')
})

test('移除要先确认，取消就什么都不做；本机数据默认保留', async t => {
  const f = await fixture(t)
  await f.click(f.buttons().filter(b => b.textContent?.trim() === 'settings.account.remove')[1]!)
  assert.ok(f.confirmText().includes('settings.account.removeTitle name=李四'))
  assert.ok(f.confirmText().includes('settings.account.removeDesc'))
  assert.ok(f.confirmText().includes('settings.account.removeDataOption'), '有“同时删除本机数据”的勾选')
  assert.equal(f.dataOption()!.getAttribute('aria-checked'), 'false', '默认不勾')
  await f.click(f.dismiss())
  assert.deepEqual(f.calls, [])
  await f.click(f.buttons().filter(b => b.textContent?.trim() === 'settings.account.remove')[1]!)
  await f.click(f.confirm())
  assert.deepEqual(f.calls, ['remove li'], '不勾就只移除账号，数据留着')
  assert.deepEqual(f.navigations, [], '删的不是当前账号，不用动路由')
})

test('勾上“同时删除本机数据”才连数据一起删，关掉弹窗后勾选复位', async t => {
  const f = await fixture(t)
  const removeLi = () => f.click(f.buttons().filter(b => b.textContent?.trim() === 'settings.account.remove')[1]!)
  await removeLi()
  await f.toggleDataOption()
  assert.equal(f.dataOption()!.getAttribute('aria-checked'), 'true')
  await f.click(f.dismiss())
  await removeLi()
  assert.equal(f.dataOption()!.getAttribute('aria-checked'), 'false', '取消过的勾选不带到下一次')
  await f.toggleDataOption()
  await f.click(f.confirm())
  assert.deepEqual(f.calls, ['remove li +data'])
})

test('移除当前账号时说明会回到登录页，确认后真的回去', async t => {
  const f = await fixture(t)
  await f.click(f.buttons().find(b => b.textContent?.trim() === 'settings.account.remove')!)
  assert.ok(f.confirmText().includes('settings.account.removeCurrentDesc'))
  await f.toggleDataOption()
  await f.click(f.confirm())
  assert.deepEqual(f.calls, ['remove zhang +data'])
  assert.deepEqual(f.navigations, [{ to: '/login', replace: true }])
})

test('十语移除确认保留同名账号的目标、勾选与实际删除范围', async t => {
  const i18n = await initTestI18n(...DESKTOP_LOCALES.map(l => l.value))
  const f = await fixture(t, { realLanguage: true, sameName: true })
  const removeOther = () => f.click(document.querySelectorAll('li')[1]?.querySelector('button:last-child'))
  await removeOther()
  for (const { value } of DESKTOP_LOCALES) {
    await React.act(async () => { await i18n.changeLanguage(value) })
    const dialog = document.querySelector('[data-slot="alert-dialog-content"]')!
    assert.deepEqual([...dialog.querySelectorAll('bdi[dir="ltr"]')].map(el => el.textContent), ['li@example.test', 'https://ai.acme.com'])
    assert.ok(f.confirmText().includes(i18n.t('settings.account.removeDesc')), value)
    assert.equal(f.dataOption()?.getAttribute('aria-checked'), 'false')
    assert.equal(dialog.querySelector('[aria-live]')?.textContent, i18n.t('settings.account.removeDataKept'))
    await f.toggleDataOption()
    assert.equal(dialog.querySelector('[aria-live]')?.textContent, i18n.t('settings.account.removeDataDeleted'))
    assert.equal(f.confirm()?.textContent, i18n.t('settings.account.removeWithData'))
    await f.toggleDataOption()
  }
  await f.toggleDataOption()
  await React.act(async () => { await i18n.changeLanguage('en-US') })
  assert.equal(f.confirm()?.textContent, 'Remove and delete local data')
  await f.click(f.dismiss())
  await removeOther()
  assert.equal(f.confirm()?.textContent, 'Remove')
  assert.equal(f.dataOption()?.getAttribute('aria-checked'), 'false')
  assert.deepEqual(f.calls, [])
  await f.click(f.confirm())
  assert.deepEqual(f.calls, ['remove li'])
  assert.deepEqual(f.navigations, [])
})

test('浏览器授权回原账号时按回执时的语言提示，保持当前工作台', async t => {
  const i18n = await initTestI18n('de-DE', 'ar')
  const f = await fixture(t, { realLanguage: true, currentId: 'li' })
  await f.click(f.rows()[2])
  await f.click(f.confirm())
  await React.act(async () => { await i18n.changeLanguage('ar') })
  await f.finishAs(account('li', '李四', 'private', 'https://ai.acme.com'))
  assert.deepEqual(f.notices, [i18n.t('settings.account.sameAfterLogin')])
  assert.match(f.notices[0]!, /المتصفح/)
  assert.deepEqual(f.navigations, [])
  assert.deepEqual(f.calls, ['switch wang', 'login https://ai.acme.com'])
})

test('浏览器返回同 ID、不同服务器时进入新工作台', async t => {
  const f = await fixture(t)
  await f.click(f.rows()[2])
  await f.click(f.confirm())
  await f.finishAs(account('zhang', '张三', 'private', 'https://ai.acme.com'))
  assert.deepEqual(f.notices, [])
  assert.deepEqual(f.navigations, [{ to: { pathname: '/', search: '?settings=account' }, replace: true }])
  assert.ok(f.text().includes('https://ai.acme.com'))
})

test('等待退出时切换语言，稍后到达的失败标题也用当前语言', async t => {
  const i18n = await initTestI18n('fr-FR', 'de-DE')
  let fail!: (reason: Error) => void
  const pending = new Promise<void>((_, reject) => { fail = reject })
  const f = await fixture(t, { realLanguage: true, logout: () => pending })
  await f.click(f.button(i18n.t('nav.logout')))
  await f.click(f.confirm())
  await React.act(async () => { await i18n.changeLanguage('de-DE') })
  assert.ok(f.confirmText().includes(i18n.t('settings.account.logoutPending')))
  assert.equal(f.confirm()?.disabled, true)
  await React.act(async () => { fail(new Error('offline')) })
  assert.deepEqual(f.errorTitles, ['Die Aktion für dieses Konto ist fehlgeschlagen.'])
  assert.equal(f.confirm()?.disabled, false)
  assert.deepEqual(f.navigations, [])
})

test('添加账号直接去登录页，不在设置里展开表单', async t => {
  const f = await fixture(t)
  await f.click(f.button('nav.addAccount'))
  assert.deepEqual(f.navigations, [{ to: '/login?add=1', replace: undefined }])
  assert.deepEqual(f.calls, [], '设置这边不发起登录')
})

test('退出登录要先确认，取消就留在原地；确认后凭证作废并回到登录页', async t => {
  const f = await fixture(t)
  await f.click(f.button('nav.logout'))
  assert.deepEqual(f.calls, [], '点一下还不退')
  assert.ok(f.confirmText().includes('settings.account.logoutTitle'))
  assert.ok(f.confirmText().includes('settings.account.logoutDesc'))
  assert.equal(f.dataOption(), null, '退出不删数据，没有那个勾选')
  await f.click(f.dismiss())
  assert.deepEqual(f.calls, [])
  assert.deepEqual(f.navigations, [])
  await f.click(f.button('nav.logout'))
  await f.click(f.confirm())
  assert.deepEqual(f.calls, ['logout'])
  assert.deepEqual(f.navigations, [{ to: '/login', replace: true }], '退出后回到登录页')
})

test('退出等待期间保留弹窗与加载状态，重复点击和 Escape 不会打断退出', async t => {
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  const f = await fixture(t, { logout: () => pending })
  await f.click(f.button('nav.logout'))
  await React.act(async () => { f.confirm()?.focus() })
  await f.click(f.confirm())
  assert.match(f.confirmText(), /settings\.account\.loggingOut/)
  assert.match(f.confirmText(), /settings\.account\.logoutPending/)
  assert.ok(f.confirm()?.querySelector('[data-slot="spinner"]'))
  assert.equal(f.confirm()?.getAttribute('aria-busy'), 'true')
  assert.equal(f.confirm()?.disabled, true)
  assert.equal(f.dismiss()?.disabled, true)
  assert.equal(document.activeElement, document.querySelector('[data-slot="alert-dialog-content"]'), '按钮禁用前把焦点移到弹窗，键盘用户仍停留在等待提示上')
  await f.click(f.confirm())
  await f.click(f.dismiss())
  await React.act(async () => { document.dispatchEvent(new document.defaultView!.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  assert.ok(f.confirm(), '等待期间仍然显示退出进度')
  assert.deepEqual(f.calls, ['logout'])
  assert.deepEqual(f.navigations, [], '宿主完成前不离开当前页面')
  await React.act(async () => { finish() })
  assert.deepEqual(f.navigations, [{ to: '/login', replace: true }])
  assert.equal(f.confirm(), null)
})

test('退出失败保留确认框并恢复操作，显示错误后可以重试', async t => {
  let attempts = 0, fail!: (error: Error) => void
  const pending = new Promise<void>((_, reject) => { fail = reject })
  const f = await fixture(t, { logout: () => ++attempts === 1 ? pending : Promise.resolve() })
  await f.click(f.button('nav.logout'))
  await f.click(f.confirm())
  await React.act(async () => { fail(new Error('offline')) })
  assert.ok(f.confirm())
  assert.equal(f.confirm()?.disabled, false)
  assert.equal(f.dismiss()?.disabled, false)
  assert.equal(f.confirm()?.querySelector('[data-slot="spinner"]'), null)
  assert.deepEqual(f.calls, ['logout', 'notify Error: offline'])
  assert.deepEqual(f.navigations, [])
  await f.click(f.confirm())
  assert.deepEqual(f.calls, ['logout', 'notify Error: offline', 'logout'])
  assert.deepEqual(f.navigations, [{ to: '/login', replace: true }])
})

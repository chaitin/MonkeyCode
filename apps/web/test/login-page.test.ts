/**
 * [INPUT]: 依赖登录页面、真实账号 store 与可控宿主替身。
 * [OUTPUT]: 验证登录、品牌、添加账号返回，以及证书错误提示与失败账号的地址回填。
 * [POS]: 登录入口的交互回归；不打开系统浏览器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { Account, AuthStatus, ServerConfig, ServerKind } from '@monkeyai/host-bridge'
import * as protocol from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

// 退出登录只删凭证、账号条目还在，登录页把它们列出来：不用重填私有化地址就能回去。
const account = (id: string, name: string, kind: ServerKind, url: string): Account =>
  ({ id, server: { kind, url }, user: { id, name }, lastUsedAt: '2026-01-01T00:00:00.000Z' })

async function fixture(t: any, options: { signedIn?: string; pendingSwitch?: boolean; hostKind?: string; brandingFailure?: Error; loginFailure?: Error; switchFailure?: Error } = {}) {
  const dom = createMarkdownDom()
  const window = document.defaultView!
  const globals = ['HTMLInputElement', 'HTMLButtonElement', 'HTMLDivElement', 'HTMLAnchorElement', 'SVGElement', 'Document', 'ShadowRoot']
  const previous = globals.map(name => Object.getOwnPropertyDescriptor(globalThis, name))
  globals.forEach(name => Object.defineProperty(globalThis, name, { configurable: true, value: (window as any)[name] }))

  const accounts: Account[] = [
    account('li', '李四', 'private', 'https://ai.acme.com'),
    account('wang', '王五', 'private', options.pendingSwitch ? 'https://other.acme.com' : 'https://ai.acme.com'),
  ]
  const signedOut = new Set(['wang'])
  // signedIn：从设置里点"添加账号"过来的情况，身上还有一个当前账号
  let currentId: string | null = options.signedIn ?? null
  const calls: string[] = []
  const loginServers: ServerConfig[] = []
  let cancelSwitch: ((error: Error) => void) | undefined
  const status = (): AuthStatus => {
    const current = accounts.find(a => a.id === currentId) ?? null
    return { loggedIn: current !== null, account: current, lastServer: current?.server ?? accounts[0]!.server }
  }
  const host = {
    kind: options.hostKind ?? 'electron',
    getAuthStatus: async () => status(),
    getBranding: async (server: ServerConfig) => {
      if (options.brandingFailure) throw options.brandingFailure
      return server.url === 'https://other.acme.com'
        ? { productName: '另一产品', workspaceName: '另一团队' }
        : server.kind === 'private' ? { productName: '百智办公', workspaceName: '长亭科技' } : null
    },
    listAccounts: async () => ({ accounts: accounts.map(a => ({ ...a, loggedIn: !signedOut.has(a.id) })), currentId }),
    login: async (server: ServerConfig) => { loginServers.push(server); calls.push(`login ${server.url}`); if (options.loginFailure) throw options.loginFailure; currentId = 'li'; return status() },
    switchAccount: async (id: string) => {
      calls.push(`switch ${id}`)
      if (options.switchFailure) throw options.switchFailure
      if (options.pendingSwitch) return new Promise<AuthStatus>((_resolve, reject) => { cancelSwitch = reject })
      currentId = id
      return status()
    },
    cancelLogin: async () => { calls.push('cancelLogin'); cancelSwitch?.(new protocol.CodedError(protocol.ErrorCode.loginCancelled)) },
    openExternal: async () => {},
  }
  const navigations: { to: unknown; replace: unknown }[] = []
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    'react-router': { useNavigate: () => (to: unknown, options: { replace?: boolean } = {}) => { navigations.push({ to, replace: options.replace }) } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/protocol': protocol,
    '@/services/host': { host },
    '@/shared/i18n/LanguageSwitch': { LanguageSwitch: () => null },
  })
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const { useAuth } = loader.load(loader.source('entities/account/store.ts'))
  const { LoginPage } = loader.load(loader.source('pages/LoginPage.tsx'))
  t.after(async () => {
    await React.act(async () => root.unmount())
    globals.forEach((name, index) => previous[index] ? Object.defineProperty(globalThis, name, previous[index]!) : Reflect.deleteProperty(globalThis, name))
    dom.close()
  })
  await React.act(async () => { await useAuth.getState().hydrate() })
  await React.act(async () => root.render(React.createElement(LoginPage)))

  return {
    calls, navigations, loginServers,
    trust: () => document.querySelector<HTMLButtonElement>('[role="checkbox"]'),
    refreshBranding: async () => { await React.act(async () => { window.dispatchEvent(new window.Event('focus')) }) },
    text: () => document.body.textContent ?? '',
    button: (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === label),
    rows: () => [...document.querySelectorAll('li')].map(li => li.querySelector('button')!),
    row: (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`),
    submit: () => document.querySelector<HTMLButtonElement>('button[type="submit"]')!,
    setServerUrl: async (value: string) => {
      const input = document.querySelector<HTMLInputElement>('input[inputmode="url"]')!
      await React.act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
        input.dispatchEvent(new window.Event('input', { bubbles: true }))
      })
    },
    click: async (element: Element | null | undefined) => {
      assert.ok(element, 'element missing')
      await React.act(async () => { element!.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    },
  }
}

test('正常证书不显示例外入口，品牌随地址变化', async t => {
  const f = await fixture(t)
  assert.equal(f.button('login.official'), undefined)
  assert.equal(f.button('login.private'), undefined)
  assert.equal(f.trust(), null)
  assert.equal(f.button('login.terms'), undefined)
  assert.equal(f.button('login.privacy'), undefined)
  await f.refreshBranding()
  assert.equal(f.trust(), null, '成功连接不能显示跳过验证入口')
  assert.ok(f.text().includes('branding.signIn productName=百智办公'))
  assert.ok(f.text().includes('长亭科技'))
  assert.ok(document.querySelector('img[alt="百智办公"]'))
  assert.equal(document.title, '百智办公 · 长亭科技')
  assert.equal(f.submit().disabled, false)
  await f.setServerUrl('')
  assert.equal(document.title, '百智办公', '清空地址后按界面语言兜底，不沿用历史账号的品牌')
  assert.equal(f.submit().disabled, true)
  assert.ok(!f.text().includes('长亭科技'))
  await f.refreshBranding()
  assert.equal(document.title, '百智办公')
  await f.setServerUrl('https://other.acme.com')
  await f.refreshBranding()
  assert.equal(document.title, '另一产品 · 另一团队')
})

test('等待历史账号重新登录时品牌跟随该账号，取消后回到输入草稿', async t => {
  const f = await fixture(t, { pendingSwitch: true })
  await f.refreshBranding()
  assert.equal(document.title, '百智办公 · 长亭科技')
  await f.click(f.row('settings.account.reLoginAs name=王五'))
  await f.refreshBranding()
  assert.equal(document.title, '另一产品 · 另一团队')
  assert.ok(!f.text().includes('长亭科技'))
  await f.click(f.button('login.cancel'))
  assert.equal(document.title, '百智办公 · 长亭科技')
})

test('本机账号列在登录页上，没有凭证的那个说明要重新登录', async t => {
  const f = await fixture(t)
  assert.ok(f.text().includes('login.localAccounts'))
  assert.ok(f.row('login.continueAs name=李四'))
  assert.ok(f.row('settings.account.reLoginAs name=王五'))
})

test('地址留空时仍可直接选择本机已有账号继续', async t => {
  const f = await fixture(t)
  await f.setServerUrl('')
  assert.equal(f.submit().disabled, true, '空地址不能发起新登录')
  await f.click(f.row('login.continueAs name=李四'))
  assert.deepEqual(f.calls, ['switch li'], '本机账号复用已保存的服务器地址')
  assert.deepEqual(f.navigations, [{ to: '/', replace: true }])
})

test('合法服务器地址可直接发起登录', async t => {
  const f = await fixture(t)
  assert.equal(f.submit().disabled, false)
  await f.click(f.submit())
  assert.deepEqual(f.calls, ['login https://ai.acme.com'], '回填上次用过的私有化地址')
  assert.deepEqual(f.navigations, [{ to: '/', replace: true }])
})

test('证书错误有明确提示，登录页不提供关闭验证的入口', async t => {
  const f = await fixture(t, { loginFailure: new protocol.CodedError(protocol.ErrorCode.certificateUntrusted) })
  await f.click(f.submit())
  assert.equal(f.trust(), null)
  assert.ok(f.text().includes('login.certificateUntrusted'))
  assert.deepEqual(f.navigations, [])
})

test('历史账号登录失败后回填该账号的服务器，可直接重试', async t => {
  const f = await fixture(t, { pendingSwitch: true, switchFailure: new protocol.CodedError(protocol.ErrorCode.certificateUntrusted) })
  await f.click(f.row('settings.account.reLoginAs name=王五'))
  assert.equal(document.querySelector<HTMLInputElement>('input[inputmode="url"]')?.value, 'https://other.acme.com')
  assert.equal(f.trust(), null)
  await f.click(f.submit())
  assert.deepEqual(f.loginServers, [{ kind: 'private', url: 'https://other.acme.com' }])
})

// 从设置点"添加账号"进来：身上还带着一个账号
test('添加账号进来能原路返回设置，当前账号在列表里标出来', async t => {
  const f = await fixture(t, { signedIn: 'li' })
  assert.ok(f.text().includes('nav.addAccount'), '标题说清楚这次是来加账号的')
  const current = f.rows()[0]!
  assert.equal(current.disabled, true, '当前账号不用再点一次')
  assert.ok(current.textContent?.includes('settings.account.current'))
  await f.click(f.button('login.backToApp'))
  assert.deepEqual(f.navigations, [{ to: { pathname: '/', search: '?settings=account' }, replace: true }])
  assert.deepEqual(f.calls, [])
})

test('添加账号时提示这个服务器已经有账号，登录同一个人也不会卡在登录页', async t => {
  const f = await fixture(t, { signedIn: 'li' })
  assert.ok(f.text().includes('settings.account.serverTakenMany count=2'))
  await f.click(f.submit())
  assert.deepEqual(f.calls, ['login https://ai.acme.com'])
  assert.deepEqual(f.navigations, [{ to: '/', replace: true }], '登的还是当前账号也要回工作台')
})

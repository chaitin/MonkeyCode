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

async function fixture(t: any, options: { signedIn?: string } = {}) {
  const dom = createMarkdownDom()
  const window = document.defaultView!
  const globals = ['HTMLInputElement', 'HTMLButtonElement', 'HTMLDivElement', 'HTMLAnchorElement', 'SVGElement', 'Document', 'ShadowRoot']
  const previous = globals.map(name => Object.getOwnPropertyDescriptor(globalThis, name))
  globals.forEach(name => Object.defineProperty(globalThis, name, { configurable: true, value: (window as any)[name] }))

  const accounts: Account[] = [
    account('li', '李四', 'private', 'https://ai.acme.com'),
    account('wang', '王五', 'private', 'https://ai.acme.com'),
  ]
  const signedOut = new Set(['wang'])
  // signedIn：从设置里点"添加账号"过来的情况，身上还有一个当前账号
  let currentId: string | null = options.signedIn ?? null
  const calls: string[] = []
  const status = (): AuthStatus => {
    const current = accounts.find(a => a.id === currentId) ?? null
    return { loggedIn: current !== null, account: current, lastServer: current?.server ?? accounts[0]!.server }
  }
  const host = {
    kind: 'electron',
    getAuthStatus: async () => status(),
    listAccounts: async () => ({ accounts: accounts.map(a => ({ ...a, loggedIn: !signedOut.has(a.id) })), currentId }),
    login: async (server: ServerConfig) => { calls.push(`login ${server.url}`); currentId = 'li'; return status() },
    switchAccount: async (id: string) => { calls.push(`switch ${id}`); currentId = id; return status() },
    cancelLogin: async () => { calls.push('cancelLogin') },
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
    calls, navigations,
    text: () => document.body.textContent ?? '',
    button: (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === label),
    rows: () => [...document.querySelectorAll('li')].map(li => li.querySelector('button')!),
    row: (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`),
    submit: () => document.querySelector<HTMLButtonElement>('button[type="submit"]')!,
    agree: () => document.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? document.querySelector<HTMLButtonElement>('button[role="checkbox"]'),
    click: async (element: Element | null | undefined) => {
      assert.ok(element, 'element missing')
      await React.act(async () => { element!.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    },
  }
}

test('本机账号列在登录页上，没有凭证的那个说明要重新登录', async t => {
  const f = await fixture(t)
  assert.ok(f.text().includes('login.localAccounts'))
  assert.ok(f.row('login.continueAs name=李四'))
  assert.ok(f.row('settings.account.reLoginAs name=王五'))
})

test('点已有账号直接继续；新服务器仍然要先同意协议', async t => {
  const f = await fixture(t)
  assert.equal(f.submit().disabled, true, '没勾选协议不能用新服务器登录')
  await f.click(f.row('login.continueAs name=李四'))
  assert.deepEqual(f.calls, ['switch li'], '本机已有账号在这台机器上同意过，不再重复勾选')
  assert.deepEqual(f.navigations, [{ to: '/', replace: true }])
})

test('勾选协议后可以登录到别的服务器', async t => {
  const f = await fixture(t)
  await f.click(f.agree())
  assert.equal(f.submit().disabled, false)
  await f.click(f.submit())
  assert.deepEqual(f.calls, ['login https://ai.acme.com'], '回填上次用过的私有化地址')
  assert.deepEqual(f.navigations, [{ to: '/', replace: true }])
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
  await f.click(f.agree())
  await f.click(f.submit())
  assert.deepEqual(f.calls, ['login https://ai.acme.com'])
  assert.deepEqual(f.navigations, [{ to: '/', replace: true }], '登的还是当前账号也要回工作台')
})

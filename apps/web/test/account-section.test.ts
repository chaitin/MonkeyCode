import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { Account, AuthStatus, ServerConfig, ServerKind } from '@monkeyai/host-bridge'
import * as protocol from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

// 设置里的账号页：添加账号就地展开，不再跳到登录页。账号真的换了才把路由带回工作台。
const account = (id: string, name: string, kind: ServerKind, url: string): Account =>
  ({ id, server: { kind, url }, user: { id, name }, lastUsedAt: '2026-01-01T00:00:00.000Z' })

async function fixture(t: any) {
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
  // 王五退出过登录：profile 还在，凭证没了，切回去要重新走浏览器
  const signedOut = new Set(['wang'])
  let currentId: string | null = 'zhang'
  let lastServer: ServerConfig | null = accounts[0]!.server
  let pending: { resolve: (account: Account) => void; reject: (error: unknown) => void } | null = null
  const calls: string[] = []
  const status = (): AuthStatus => {
    const current = accounts.find(a => a.id === currentId) ?? null
    return { loggedIn: current !== null, account: current, lastServer: current?.server ?? lastServer }
  }
  const host = {
    kind: 'electron',
    getAuthStatus: async () => status(),
    listAccounts: async () => ({ accounts: accounts.map(a => ({ ...a, loggedIn: !signedOut.has(a.id) })), currentId }),
    // 宿主开系统浏览器后一直等，测试里由 finish / cancelLogin 决定结局
    login: (server: ServerConfig) => new Promise<AuthStatus>((resolve, reject) => {
      calls.push(`login ${server.url}`)
      lastServer = server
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
    switchAccount: (id: string) => {
      calls.push(`switch ${id}`)
      // 宿主行为：退出登录过的账号没有凭证，切回去要重新走一遍浏览器登录
      if (signedOut.has(id)) return host.login(accounts.find(a => a.id === id)!.server)
      currentId = id
      return Promise.resolve(status())
    },
    removeAccount: async (id: string, options?: { deleteData?: boolean }) => {
      calls.push(`remove ${id}${options?.deleteData ? ' +data' : ''}`)
      accounts.splice(accounts.findIndex(a => a.id === id), 1)
      if (currentId === id) currentId = null
      return { accounts: accounts.map(a => ({ ...a, loggedIn: !signedOut.has(a.id) })), currentId }
    },
    logout: async () => { calls.push('logout'); currentId = null; return status() },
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
    '@/shared/notify-error': { notifyError: (error: unknown) => calls.push(`notify ${String(error)}`) },
  })
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  // 这个分区是就地渲染的（不像弹窗会 portal 到 body），容器要挂进文档才查得到
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const { useAuth } = loader.load(loader.source('entities/account/store.ts'))
  const { AccountSection } = loader.load(loader.source('pages/settings/sections/AccountSection.tsx'))
  t.after(async () => {
    await React.act(async () => root.unmount())
    globals.forEach((name, index) => previous[index] ? Object.defineProperty(globalThis, name, previous[index]!) : Reflect.deleteProperty(globalThis, name))
    dom.close()
  })
  await React.act(async () => { await useAuth.getState().hydrate() })
  await React.act(async () => root.render(React.createElement(AccountSection)))

  const buttons = () => [...document.querySelectorAll('button')]
  const button = (label: string) => buttons().find(b => b.textContent?.trim() === label)
  const row = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  const click = async (element: Element | null | undefined) => {
    assert.ok(element, 'button missing')
    await React.act(async () => { element!.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
  }
  return {
    calls, navigations, click, button, row, buttons,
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

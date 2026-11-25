/**
 * [INPUT]: 依赖登录页面、真实账号 store 与可控宿主替身。
 * [OUTPUT]: 验证登录与取消、授权链接隔离、选择浏览器与复制回退、按服务器统计本机账号和安全存储错误的十语恢复提示。
 * [POS]: 登录入口的交互回归；不打开系统浏览器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { Account, AuthStatus, HostApi, LoginRequest, ServerConfig, ServerKind } from '@monkeyai/host-bridge'
import * as protocol from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'

// 退出登录只删凭证、账号条目还在，登录页把它们列出来：不用重填私有化地址就能回去。
const account = (id: string, name: string, kind: ServerKind, url: string): Account =>
  ({ id, server: { kind, url }, user: { id, name }, lastUsedAt: '2026-01-01T00:00:00.000Z' })

async function fixture(t: any, options: { locked?: boolean; realLanguage?: boolean; signedIn?: string; otherAccounts?: Account[]; pendingSwitch?: boolean; pendingLogin?: boolean; beforeCancel?: () => Promise<void>; listLoginBrowsers?: HostApi['listLoginBrowsers']; chooseLoginBrowser?: HostApi['chooseLoginBrowser']; clipboardFailure?: boolean; writeClipboard?: (url: string) => Promise<void>; hostKind?: string; brandingFailure?: Error; loginFailure?: Error; switchFailure?: Error } = {}) {
  const dom = createMarkdownDom()
  const window = document.defaultView!
  const globals = ['HTMLInputElement', 'HTMLButtonElement', 'HTMLDivElement', 'HTMLAnchorElement', 'SVGElement', 'Document', 'ShadowRoot']
  const previous = globals.map(name => Object.getOwnPropertyDescriptor(globalThis, name))
  globals.forEach(name => Object.defineProperty(globalThis, name, { configurable: true, value: (window as any)[name] }))

  const accounts: Account[] = [
    account('li', '李四', 'private', 'https://ai.acme.com'),
    account('wang', '王五', 'private', options.pendingSwitch ? 'https://other.acme.com' : 'https://ai.acme.com'),
    ...options.otherAccounts ?? [],
  ]
  const signedOut = new Set(['wang'])
  // signedIn：从设置里点"添加账号"过来的情况，身上还有一个当前账号
  let currentId: string | null = options.signedIn ?? null
  const calls: string[] = []
  const loginServers: ServerConfig[] = []
  const authorizationCallbacks: Array<(url: string) => void> = []
  const loginRequestIds: string[] = []
  const cancelledRequestIds: Array<string | undefined> = []
  const notices: string[] = []
  const copiedLinks: string[] = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (url: string) => {
    if (options.clipboardFailure) throw new Error('clipboard unavailable')
    await options.writeClipboard?.(url)
    copiedLinks.push(url)
  } } })
  let cancelSwitch: ((error: Error) => void) | undefined
  let finishLogin: (() => void) | undefined
  const status = (): AuthStatus => {
    const current = accounts.find(a => a.id === currentId) ?? null
    return { loggedIn: current !== null, account: current, lastServer: current?.server ?? accounts[0]!.server }
  }
  const waitForAuthorization = (request?: LoginRequest) => new Promise<AuthStatus>((resolve, reject) => {
    if (request) { authorizationCallbacks.push(request.onAuthorize); loginRequestIds.push(request.requestId) }
    cancelSwitch = reject
    finishLogin = () => { currentId = 'li'; resolve(status()) }
  })
  const host = {
    kind: options.hostKind ?? 'electron',
    getAuthStatus: async () => status(),
    getBranding: async (server: ServerConfig) => {
      if (options.brandingFailure) throw options.brandingFailure
      return server.url === 'https://other.acme.com'
        ? { productName: '另一产品', workspaceName: '另一团队', logoDataUrl: 'data:image/png;base64,other' }
        : server.kind === 'private' ? { productName: '百智办公', workspaceName: '长亭科技', logoDataUrl: 'data:image/png;base64,acme' } : null
    },
    listAccounts: async () => ({ accounts: accounts.map(a => ({ ...a, loggedIn: !signedOut.has(a.id) })), currentId }),
    login: async (server: ServerConfig, request?: LoginRequest) => { loginServers.push(server); calls.push(`login ${server.url}`); if (options.loginFailure) throw options.loginFailure; if (options.pendingLogin) return waitForAuthorization(request); currentId = 'li'; return status() },
    switchAccount: async (id: string, request?: LoginRequest) => {
      calls.push(`switch ${id}`)
      if (options.switchFailure) throw options.switchFailure
      if (options.pendingSwitch) return waitForAuthorization(request)
      currentId = id
      return status()
    },
    cancelLogin: async (requestId?: string) => { calls.push('cancelLogin'); cancelledRequestIds.push(requestId); await options.beforeCancel?.(); cancelSwitch?.(new protocol.CodedError(protocol.ErrorCode.loginCancelled)) },
    listLoginBrowsers: options.listLoginBrowsers,
    chooseLoginBrowser: options.chooseLoginBrowser,
    openExternal: async () => {},
  }
  const navigations: { to: unknown; replace: unknown }[] = []
  const loader = createSourceLoader({
    'react-i18next': options.realLanguage ? createRequire(import.meta.url)('react-i18next') : fakeTranslation(),
    sonner: { toast: { error: (message: string) => notices.push(message) } },
    '@/entities/branding/oem': { oemBrand: () => ({ acceptBrandOverride: true, allowCustomUrl: options.locked, serverUrl: 'https://fixed.acme.com' }), oemText: () => ({ name: '长亭酒肆' }) },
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
  const unmount = async () => { await React.act(async () => root.unmount()) }
  t.after(async () => {
    await unmount()
    globals.forEach((name, index) => previous[index] ? Object.defineProperty(globalThis, name, previous[index]!) : Reflect.deleteProperty(globalThis, name))
    dom.close()
  })
  await React.act(async () => { await useAuth.getState().hydrate() })
  await React.act(async () => root.render(React.createElement(LoginPage)))

  return {
    calls, notices, navigations, loginServers, loginRequestIds, cancelledRequestIds, copiedLinks, unmount,
    authorize: async (url: string, index = authorizationCallbacks.length - 1) => { await React.act(async () => { authorizationCallbacks[index]?.(url) }) },
    finish: async (error?: Error) => { await React.act(async () => { if (error) cancelSwitch?.(error); else finishLogin?.() }) },
    trust: () => document.querySelector<HTMLButtonElement>('[role="checkbox"]'),
    refreshBranding: async () => { await React.act(async () => { window.dispatchEvent(new window.Event('focus')) }) },
    text: () => document.body.textContent ?? '',
    logo: () => container.querySelector('form img')!.getAttribute('src'),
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

test('取消登录等待宿主回执，切换语言保留状态，迟到链接不能重新显示', async t => {
  const i18n = await initTestI18n('de-DE', 'ar')
  let acknowledge!: () => void
  const pending = new Promise<void>(resolve => { acknowledge = resolve })
  const f = await fixture(t, { realLanguage: true, pendingLogin: true, beforeCancel: () => pending })
  await f.click(f.submit())
  await f.authorize('https://ai.acme.com/oauth/first')
  await f.click(f.button(i18n.t('login.cancel')))
  assert.ok(f.submit().disabled)
  assert.equal(f.submit().textContent, 'Anmeldung wird abgebrochen…')
  await React.act(async () => { await i18n.changeLanguage('ar') })
  await f.authorize('https://ai.acme.com/oauth/late')
  assert.equal(f.submit().textContent, 'جارٍ إلغاء تسجيل الدخول…')
  assert.equal(f.button(i18n.t('login.copyLink')), undefined)
  assert.equal(f.button(i18n.t('login.cancel')), undefined)
  await React.act(async () => acknowledge())
  assert.equal(f.submit().disabled, false)
  assert.deepEqual(f.cancelledRequestIds, f.loginRequestIds)
})

test('取消请求发送失败后仍可复制原链接并重试取消', async t => {
  let fail = true
  const f = await fixture(t, { pendingLogin: true, beforeCancel: async () => { if (fail) throw Error('disconnected') } })
  await f.click(f.submit())
  const url = 'https://ai.acme.com/oauth/first'
  await f.authorize(url)
  await f.click(f.button('login.cancel'))
  assert.deepEqual(f.notices, ['login.cancelFailed'])
  assert.equal(f.submit().textContent, 'login.busy')
  await f.click(f.button('login.copyLink'))
  assert.deepEqual(f.copiedLinks, [url])
  fail = false
  await f.click(f.button('login.cancel'))
  assert.equal(f.submit().disabled, false)
})

test('固定服务器时隐藏地址与其他服务器的历史账号，按客户名提交到配置地址', async t => {
  const f = await fixture(t, { locked: true })
  assert.equal(document.querySelector('input[inputmode="url"]'), null)
  assert.equal(f.rows().length, 0)
  assert.equal(f.submit().textContent, 'login.fixedServerButton name=长亭酒肆')
  await f.click(f.submit())
  assert.deepEqual(f.loginServers.map(s => s.url), ['https://fixed.acme.com'])
})

test('授权链接就绪后可复制，取消与新登录隔离旧回调和复制反馈', async t => {
  const f = await fixture(t, { pendingLogin: true })
  await f.click(f.submit())
  assert.equal(f.button('login.copyLink'), undefined, '发现期间没有可复制的链接')
  assert.ok(f.text().includes('login.preparing'))
  const first = 'https://ai.acme.com/oauth/authorize?state=first&code_challenge=pkce'
  await f.authorize(first)
  await f.click(f.button('login.copyLink'))
  assert.deepEqual(f.copiedLinks, [first])
  assert.ok(f.button('login.linkCopied'))
  await f.click(f.button('login.cancel'))
  assert.deepEqual(f.cancelledRequestIds, [f.loginRequestIds[0]], '显式取消绑定原登录')
  await f.authorize(first)
  assert.equal(f.button('login.linkCopied'), undefined)
  assert.equal(f.button('login.copyLink'), undefined)
  await f.click(f.submit())
  assert.notEqual(f.loginRequestIds[0], f.loginRequestIds[1])
  await f.authorize(first, 0)
  assert.equal(f.button('login.copyLink'), undefined, '旧登录不能向新等待状态写入链接')
  const second = 'https://ai.acme.com/oauth/authorize?state=second&code_challenge=pkce'
  await f.authorize(second)
  await f.click(f.button('login.copyLink'))
  assert.deepEqual(f.copiedLinks, [first, second])
  await f.finish()
  await f.authorize(second)
  assert.equal(f.button('login.linkCopied'), undefined)
  assert.equal(f.submit().disabled, false)
  assert.deepEqual(f.navigations, [{ to: '/', replace: true }])
})

test('选择浏览器打开同一授权链接，关闭或失败后仍可复制和继续登录', async t => {
  const requests: Array<{ url: string; resolve: () => void; reject: () => void }> = []
  const f = await fixture(t, {
    pendingLogin: true,
    chooseLoginBrowser: url => new Promise<void>((resolve, reject) => requests.push({ url, resolve, reject })),
  })
  await f.click(f.submit())
  assert.equal(f.button('login.chooseBrowser'), undefined)
  const url = 'https://ai.acme.com/oauth/authorize?state=current&redirect_uri=http%3A%2F%2F127.0.0.1%3A4321%2Fcallback'
  await f.authorize(url)
  const picker = f.button('login.chooseBrowser')!
  await f.click(picker)
  assert.ok(picker.disabled)
  await f.click(picker)
  assert.equal(requests.length, 1)
  await React.act(async () => requests[0]!.reject())
  assert.equal(picker.disabled, false)
  assert.ok(f.text().includes('login.chooseBrowserFailed'))
  await f.click(f.button('login.copyLink'))
  assert.deepEqual(f.copiedLinks, [url])
  await f.click(picker)
  await React.act(async () => requests[1]!.resolve())
  assert.deepEqual(requests.map(r => r.url), [url, url])
  assert.equal(f.text().includes('login.chooseBrowserFailed'), false)
  assert.equal(f.submit().textContent, 'login.busy')
  assert.equal(f.loginServers.length, 1)
  await f.finish()
  assert.equal(f.button('login.chooseBrowser'), undefined)
})

test('Mac 下拉菜单复用本次链接，只在选中应用后打开，关闭后忽略迟到列表', async t => {
  const url = 'https://ai.acme.com/oauth/authorize?state=menu&redirect_uri=http%3A%2F%2F127.0.0.1'
  const opened: unknown[][] = []
  const requests: string[] = []
  const candidates = [{ id: 'chrome', name: 'Chrome', isDefault: true }, { id: 'safari', name: 'Safari', isDefault: false }]
  let resolveFirst!: (items: typeof candidates) => void
  const first = new Promise<typeof candidates>(resolve => { resolveFirst = resolve })
  const f = await fixture(t, { pendingLogin: true,
    listLoginBrowsers: async address => { requests.push(address); return requests.length === 1 ? first : candidates },
    chooseLoginBrowser: async (...args) => { opened.push(args) },
  })
  await f.click(f.submit())
  await f.authorize(url)
  assert.deepEqual(requests, [])
  const trigger = f.button('login.chooseBrowser')!
  await f.click(trigger)
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')
  assert.ok(f.text().includes('settings.common.loading'))
  const menu = document.querySelector('[role="menu"]')!
  await React.act(async () => menu.dispatchEvent(new document.defaultView!.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  await f.click(trigger)
  await React.act(async () => { resolveFirst([]) })
  const items = [...document.querySelectorAll('[role="menuitem"]')]
  assert.ok(items.find(item => item.textContent?.includes('Chrome'))?.textContent?.includes('settings.common.default'))
  assert.deepEqual(opened, [])
  await f.click(items.find(item => item.textContent === 'Safari'))
  assert.deepEqual(opened, [[url, 'safari']])
  assert.deepEqual(requests, [url, url])
  assert.equal(f.loginServers.length, 1)
  await f.finish()
  assert.equal(f.button('login.chooseBrowser'), undefined)
})

test('剪贴板失败提供可选中的完整链接，超时后清除复制入口', async t => {
  const f = await fixture(t, { pendingLogin: true, clipboardFailure: true })
  await f.click(f.submit())
  const link = 'https://ai.acme.com/oauth/authorize?state=manual&code_challenge=pkce'
  await f.authorize(link)
  await f.click(f.button('login.copyLink'))
  assert.equal(f.button('login.chooseBrowser'), undefined)
  assert.ok(f.text().includes('login.copyFailed'))
  assert.equal(f.button('login.linkCopied'), undefined)
  const input = document.querySelector<HTMLInputElement>('input[aria-label="login.link"]')!
  assert.equal(input.readOnly, true)
  assert.equal(input.value, link)
  await React.act(async () => input.focus())
  assert.equal(input.selectionStart, 0)
  assert.equal(input.selectionEnd, link.length)
  await f.finish(new protocol.CodedError(protocol.ErrorCode.loginTimeout))
  await f.authorize(link)
  assert.equal(document.querySelector('input[aria-label="login.link"]'), null)
  assert.equal(f.button('login.copyLink'), undefined)
  assert.ok(f.text().includes('errors.codes.login_timeout'))
})

test('连续复制时旧失败不能覆盖最近一次复制成功的反馈', async t => {
  const writes: Array<{ resolve: () => void; reject: (error: Error) => void }> = []
  const f = await fixture(t, { pendingLogin: true, writeClipboard: () => new Promise<void>((resolve, reject) => { writes.push({ resolve, reject }) }) })
  await f.click(f.submit())
  await f.authorize('https://ai.acme.com/oauth/authorize?state=copy-race')
  await f.click(f.button('login.copyLink'))
  await f.click(f.button('login.copyLink'))
  await React.act(async () => { writes[1]!.resolve() })
  assert.ok(f.button('login.linkCopied'))
  await React.act(async () => { writes[0]!.reject(new Error('earlier copy failed')) })
  assert.ok(f.button('login.linkCopied'), '最近一次成功不能被早先失败改写')
  assert.equal(f.text().includes('login.copyFailed'), false)
})

test('离开登录页中止等待，迟到链接不再更新界面', async t => {
  const f = await fixture(t, { pendingLogin: true })
  await f.click(f.submit())
  await f.authorize('https://ai.acme.com/oauth/authorize?state=unmount')
  await f.unmount()
  await f.authorize('https://ai.acme.com/oauth/authorize?state=late')
  assert.deepEqual(f.calls, ['login https://ai.acme.com', 'cancelLogin'])
  assert.deepEqual(f.cancelledRequestIds, f.loginRequestIds, '页面卸载只取消自己的请求')
  assert.equal(f.text(), '')
})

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
  assert.equal(f.logo(), 'data:image/png;base64,acme')
  assert.equal(document.title, '百智办公 · 长亭科技')
  assert.equal(f.submit().disabled, false)
  await f.setServerUrl('')
  assert.equal(document.title, '百智办公', '清空地址后按界面语言兜底，不沿用历史账号的品牌')
  assert.equal(f.logo(), '/logo.png')
  assert.equal(f.submit().disabled, true)
  assert.ok(!f.text().includes('长亭科技'))
  await f.refreshBranding()
  assert.equal(document.title, '百智办公')
  await f.setServerUrl('https://other.acme.com')
  await f.refreshBranding()
  assert.equal(document.title, '另一产品 · 另一团队')
  assert.equal(f.logo(), 'data:image/png;base64,other')
})

test('等待历史账号重新登录时品牌跟随该账号，取消后回到输入草稿', async t => {
  const f = await fixture(t, { pendingSwitch: true })
  await f.refreshBranding()
  assert.equal(document.title, '百智办公 · 长亭科技')
  await f.click(f.row('settings.account.reLoginAs name=王五'))
  await f.refreshBranding()
  assert.equal(document.title, '另一产品 · 另一团队')
  assert.equal(f.logo(), 'data:image/png;base64,other')
  assert.ok(!f.text().includes('长亭科技'))
  await f.click(f.button('login.cancel'))
  assert.equal(document.title, '百智办公 · 长亭科技')
  assert.equal(f.logo(), 'data:image/png;base64,acme')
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

test('OAuth 发现失败后切换十语仍解释同一次失败，未知服务端原因按原文展示', async t => {
  const languages = ['en-US','ja-JP','zh-TW','ko-KR','es-419','fr-FR','de-DE','ru-RU','ar','zh-CN']
  const i18n = await initTestI18n(...languages)
  const f = await fixture(t, {realLanguage:true, pendingLogin:true})
  const failure = (reason:string) => new Error("Error invoking remote method 'auth:login': Error: " + protocol.LOGIN_FAILURE_PREFIX + reason)
  await f.click(f.submit())
  await f.finish(failure('oauth_discovery_failed'))
  for (const language of languages) {
    await React.act(async () => { await i18n.changeLanguage(language) })
    assert.ok(f.text().includes(i18n.t('login.failures.oauth_discovery_failed')),language)
    assert.equal(f.loginServers.length,1)
  }
  await f.click(f.submit())
  const reason = 'me_500 · $& · {{reason}}'
  await f.finish(failure(reason))
  for (const language of ['ar','ja-JP']) {
    await React.act(async () => { await i18n.changeLanguage(language) })
    assert.ok(f.text().includes(i18n.t('login.failures.unknown',{reason})),language)
    assert.ok(f.text().includes(reason))
    assert.equal(f.loginServers.length,2)
  }
})

test('证书错误有明确提示，登录页不提供关闭验证的入口', async t => {
  const f = await fixture(t, { loginFailure: new protocol.CodedError(protocol.ErrorCode.certificateUntrusted) })
  await f.click(f.submit())
  assert.equal(f.trust(), null)
  assert.ok(f.text().includes('login.certificateUntrusted'))
  assert.deepEqual(f.navigations, [])
})

test('登录失败后切换十语，密钥环恢复提示保留原环境且不再次提交授权', async t => {
  const languages = ['en-US','zh-CN','zh-TW','ja-JP','ko-KR','es-419','fr-FR','de-DE','ru-RU','ar']
  const i18n = await initTestI18n(...languages)
  const reason = protocol.ErrorCode.wslSecureStorageUnavailable
  const f = await fixture(t, { realLanguage:true, loginFailure:new Error("Error invoking remote method 'auth:login': CodedError: " + reason) })
  await f.click(f.submit())
  for (const language of languages) {
    await React.act(async () => { await i18n.changeLanguage(language) })
    const expected = i18n.t('errors.codes.' + reason)
    assert.ok(expected.includes('WSL') && expected.includes('D-Bus'), language)
    assert.ok(f.text().includes(expected), language)
    assert.equal(f.loginServers.length, 1)
    assert.deepEqual(f.navigations, [])
  }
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

test('添加账号只统计所填服务器在本机保存的账号，俄语变格和阿语双数随数量更新', async t => {
  const i18n = await initTestI18n('ar', 'ru-RU')
  const otherAccounts = [21, 22].flatMap(n => Array.from({ length: n }, (_, i) =>
    account(`user-${n}-${i}`, `User ${i}`, 'private', `https://team-${n}.example`)))
  const f = await fixture(t, { signedIn: 'li', realLanguage: true, otherAccounts })
  assert.ok(f.text().includes('حسابان محفوظان'))
  await React.act(async () => { await i18n.changeLanguage('ru-RU') })
  for (const [n, words] of [[21, '21 учётная запись'], [22, '22 учётные записи']] as const) {
    await f.setServerUrl(`https://team-${n}.example`)
    assert.ok(f.text().includes(words), words)
  }
  await f.setServerUrl('https://unused.example')
  assert.ok(!f.text().includes(i18n.t('settings.account.serverTakenMany', { count: 0 })))
  assert.deepEqual(f.calls, [])
})

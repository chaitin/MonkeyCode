/**
 * [INPUT]: 依赖浏览器界面、React DOM、宿主与会话能力替身。
 * [OUTPUT]: 验证连接步骤、页面操作反馈和当前账号网站权限重置。
 * [POS]: 浏览器用户控制入口的组件回归；不调用实际浏览器或账号服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'
import { createRequire } from 'node:module'
import { act, createElement } from 'react'
import { BROWSER_BUILTIN_CONNECTION_ID, type BrowserHostStatus, type BrowserSessionState, type BrowserTab } from '@monkeyai/protocol/browser'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'

const connection = { id: 'chrome', installationId: 'test', browser: 'Chrome', version: '1', connectedAt: 0, protocol: 3, tools: [] }
const page: BrowserTab = { id: 'page', connectionId: 'chrome', title: 'Example', url: 'https://example.com', documentVersion: '1', state: 'ready', revision: 2, expiresAt: 0, tools: ['browser_upload'] }

async function fixture(t: TestContext, options: { settings?: boolean; realTranslations?: boolean; platform?: 'darwin' | 'ohos'; resetResponse?: Promise<void>; registered?: boolean; connected?: boolean; builtinAvailable?: boolean; tabs?: BrowserTab[] } = {}) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const status: BrowserHostStatus = { available: true, builtinAvailable: options.builtinAvailable ?? false, instance: 'test', stateVersion: 1, registered: options.registered ?? true, extensionId: 'test', extensionPath: '/test/extension', connections: options.connected === false ? [] : [connection] }
  const state: BrowserSessionState = { available: true, instance: 'test', sessionId: 'session', stateVersion: 1, enabled: true, mode: 'auto', tabs: options.tabs ?? [] }
  const calls: unknown[][] = []
  const notices: { kind: string; message: string; description?: string }[] = []
  const failures = new Map<string, Error>()
  const hostListeners = new Set<(next: BrowserHostStatus) => void>()
  const sessionListeners = new Set<(next: BrowserSessionState) => void>()
  const publish = () => {
    status.stateVersion++; state.stateVersion++
    hostListeners.forEach(listener => listener(structuredClone(status)))
    sessionListeners.forEach(listener => listener(structuredClone(state)))
  }
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { calls.push(['copy', text]) } } })
  const control = (action: string, nextState?: BrowserTab['state']) => async (...args: unknown[]) => {
    calls.push([action, ...args])
    if (action === 'reset-site-permissions') await options.resetResponse
    if (failures.has(action)) throw failures.get(action)
    if (nextState) state.tabs[0].state = nextState
    publish()
  }
  const browserState = async () => { calls.push(['session-state']); if (failures.has('refresh')) throw failures.get('refresh'); return structuredClone(state) }
  const loader = createSourceLoader({
    'react-i18next': options.realTranslations ? createRequire(import.meta.url)('react-i18next') : fakeTranslation(),
    sonner: { toast: {
      success: (message: string) => notices.push({ kind: 'success', message }),
      error: (message: string, options?: { description?: string }) => notices.push({ kind: 'error', message, description: options?.description }),
    } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@/entities/account/store': { useAuth: (select: (state: { account: { id: string } }) => unknown) => select({ account: { id: 'account' } }) },
    '@/services/host': { host: { kind: 'electron', platform: options.platform ?? 'darwin', browserControl: {
      status: async () => { calls.push(['host-status']); return structuredClone(status) },
      onState: (listener: (next: BrowserHostStatus) => void) => { hostListeners.add(listener); return () => hostListeners.delete(listener) },
      registerNativeHost: async () => { calls.push(['register']); status.registered = true; publish(); return structuredClone(status) },
      copyExtensionPath: async () => { calls.push(['copy-path']); return status.extensionPath },
      exportExtension: async () => { calls.push(['export-extension']); return { path: status.extensionPath ?? '', remembered: Boolean(status.extensionPath) } },
      resetSitePermissions: control('reset-site-permissions'),
      focus: control('focus'), pause: control('pause', 'paused'), resume: control('resume', 'ready'), revoke: control('revoke', 'revoked'),
      chooseUploadFiles: control('upload'), resolveUnknown: control('resolve', 'ready'),
    } } },
    '@/services/browser': {
      browserState,
      // 与真实实现一样：先读一次，之后随变化推送
      watchBrowserState: (_id: string, listener: (next: BrowserSessionState) => void) => { sessionListeners.add(listener); void browserState().then(listener).catch(() => {}); return () => sessionListeners.delete(listener) },
      enableBrowser: async (id: string, enabled: boolean) => { calls.push(['enable', id, enabled]); state.enabled = enabled; publish() },
    },
  })
  const { BrowserControlPanel, BrowserConnectionSettings } = loader.load(loader.source('features/browser-control/BrowserControl.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  await act(async () => root.render(options.settings ? createElement(BrowserConnectionSettings) : createElement(BrowserControlPanel, { scope: { accountId: 'account', sessionId: 'session' }, active: true })))
  const buttons = (label: string) => [...container.querySelectorAll('button')].filter(button => button.textContent === 'browserControl.' + label)
  const click = async (label: string) => {
    const matches = buttons(label).filter(button => !button.closest('details:not([open])'))
    assert.equal(matches.length, 1, `One visible button for ${label}`)
    assert.equal(matches[0].disabled, false)
    await act(async () => matches[0].click())
  }
  return { container, status, state, calls, notices, failures, buttons, click, publish: () => act(async () => publish()) }
}

test('connecting opens installation, and checking queries the host without claiming an unconnected browser is ready', async t => {
  const f = await fixture(t, { registered: false, connected: false })
  assert.equal(f.container.querySelector('.browser-install-guide'), null)
  assert.equal(f.container.querySelector('.browser-shared-pages'), null)
  await f.click('register')
  assert.equal(f.calls.filter(call => call[0] === 'register').length, 1)
  assert.ok(f.container.querySelector('.browser-install-guide'), 'the guide stays open when registration changes')
  const edge = f.container.querySelector<HTMLInputElement>('input[value="edge"]')!
  await act(async () => edge.click())
  await f.click('install.copyAddress')
  assert.ok(f.calls.some(call => call[0] === 'copy' && call[1] === 'edge://extensions'))
  await f.click('copyPath')
  assert.ok(f.calls.some(call => call[0] === 'copy-path'))
  await f.click('refresh')
  assert.ok(f.container.textContent?.includes('browserControl.troubleshoot.notConnected'))
  assert.equal(f.container.querySelector('.browser-connected'), null)
  // No event is sent: the explicit check must read the host, not just the chat.
  f.status.connections = [connection]
  const reads = f.calls.filter(call => call[0] === 'host-status').length
  await f.click('refresh')
  assert.equal(f.calls.filter(call => call[0] === 'host-status').length, reads + 1)
  assert.ok(f.container.querySelector('.browser-connected'))
  assert.equal(f.container.querySelector('.browser-install-guide'), null)
})

test('a browser that could not be registered shows a warning without blocking the others', async t => {
  const f = await fixture(t, { settings: true, connected: false })
  f.status.warnings = [{ code: 'native_host_registration_failed', browser: 'Microsoft Edge' }]
  await f.publish()
  assert.ok(f.container.querySelector('.browser-setup'), 'the other browser stays registered, so setup continues')
  assert.ok(f.container.textContent?.includes('browserControl.warnings.native_host_registration_failed browser=Microsoft Edge'))
  await f.click('install.start')
  assert.ok(f.container.querySelector('.browser-install-guide'), 'the installation steps still open')
})

test('page controls focus, pause, resume and release the right page with success feedback', async t => {
  const f = await fixture(t, { tabs: [structuredClone(page)] })
  assert.equal(f.buttons('takeOver').length, 0)
  assert.equal(f.buttons('approveEach').length, 0)
  assert.equal(f.buttons('chooseFiles').length, 0)
  assert.equal(f.container.querySelector('.browser-page-options'), null)
  await f.click('focus')
  assert.deepEqual(f.calls.find(call => call[0] === 'focus'), ['focus', { accountId: 'account', sessionId: 'session' }, 'page'])
  await f.click('pause')
  assert.equal(f.container.querySelector('.browser-page-card')?.getAttribute('data-state'), 'paused')
  assert.equal(f.buttons('pause').length, 0)
  assert.ok(f.container.textContent?.includes('browserControl.stateHint.paused'))
  await f.click('resume')
  assert.equal(f.state.tabs[0].state, 'ready')
  await f.click('revoke')
  assert.equal(f.state.tabs[0].state, 'revoked')
  assert.equal(f.buttons('focus').length, 0)
  assert.equal(f.buttons('resume').length, 0)
  assert.deepEqual(f.notices, ['focus', 'pause', 'resume', 'revoke'].map(command => ({ kind: 'success', message: `browserControl.feedback.${command}.success` })))
  await f.click('disable')
  assert.deepEqual(f.calls.at(-2), ['enable', 'session', false])
  await f.click('enable')
  assert.equal(f.state.enabled, true)
  assert.equal(f.state.mode, 'auto', 'browser controls never change the conversation permission mode')
})

test('failed page actions show an error toast, while a failed refresh cannot turn a successful action into a failure', async t => {
  const f = await fixture(t, { tabs: [structuredClone(page)] })
  f.failures.set('pause', new Error('browser_disconnected'))
  await f.click('pause')
  assert.equal(f.state.tabs[0].state, 'ready')
  assert.deepEqual(f.notices, [{ kind: 'error', message: 'browserControl.feedback.pause.failure', description: 'browserControl.errors.browser_disconnected' }])
  assert.equal(f.container.querySelector('.browser-control-error'), null, 'do not repeat the toast as an inline error')
  f.failures.delete('pause')
  f.failures.set('refresh', new Error('refresh failed'))
  await f.click('pause')
  assert.equal(f.state.tabs[0].state, 'paused')
  assert.deepEqual(f.notices.at(-1), { kind: 'success', message: 'browserControl.feedback.pause.success' })
  assert.equal(f.notices.length, 2)
})

test('built-in pages pause and resume without native-host registration or an extension', async t => {
  const f = await fixture(t, { registered: false, connected: false, builtinAvailable: true, tabs: [{ ...page, connectionId: BROWSER_BUILTIN_CONNECTION_ID }] })
  assert.equal(f.container.querySelector('.browser-setup'), null)
  assert.equal(f.buttons('focus').length, 0, 'built-in pages never advertise an unsupported focus action')
  await f.click('pause')
  await f.click('resume')
  assert.equal(f.state.tabs[0].state, 'ready')
  await f.click('disable')
  await f.click('enable')
  assert.equal(f.state.enabled, true)
  assert.equal(f.calls.some(call => call[0] === 'register'), false)
})

test('built-in unknown results can be confirmed without an extension, but disconnected extension pages remain blocked', async t => {
  const f = await fixture(t, { registered: false, connected: false, builtinAvailable: true, tabs: [
    { ...page, connectionId: BROWSER_BUILTIN_CONNECTION_ID, state: 'outcome_unknown', unknownOperationId: 'builtin-operation' },
    { ...page, id: 'extension-page', state: 'outcome_unknown', unknownOperationId: 'extension-operation' },
  ] })
  const verify = f.buttons('verify')
  assert.equal(verify.length, 2)
  assert.equal(verify[0].disabled, false)
  assert.equal(verify[1].disabled, true)
  await act(async () => verify[0].click())
  assert.deepEqual(f.calls.find(call => call[0] === 'resolve'), ['resolve', { accountId: 'account', sessionId: 'session' }, 'page', 'builtin-operation', 2])
  f.status.builtinAvailable = false
  f.state.tabs[0].state = 'paused'
  await f.publish()
  assert.equal(f.buttons('resume')[0].disabled, true, 'a stopped desktop runtime must still block built-in recovery')
})

test('an uncertain action requires checking its specific result and cannot be resumed while disconnected', async t => {
  const f = await fixture(t, { tabs: [{ ...page, state: 'outcome_unknown', unknownOperationId: 'operation' }] })
  assert.equal(f.buttons('resume').length, 0)
  assert.equal(f.buttons('pause').length, 0)
  f.status.connections = []
  await f.publish()
  assert.equal(f.buttons('verify')[0].disabled, true)
  f.status.connections = [connection]
  await f.publish()
  await f.click('verify')
  assert.deepEqual(f.calls.find(call => call[0] === 'resolve'), ['resolve', { accountId: 'account', sessionId: 'session' }, 'page', 'operation', 2])
  assert.equal(f.state.tabs[0].state, 'ready')
})

test('网站权限重置无需扩展连接，携带当前账号并等待宿主结果', async t => {
  const f = await fixture(t, { settings: true, registered: false, connected: false })
  f.failures.set('reset-site-permissions', new Error('invalid_browser_scope'))
  await f.click('resetSitePermissions')
  assert.equal(f.notices.at(-1)?.kind, 'error')
  assert.equal(f.notices.at(-1)?.message, 'browserControl.sitePermissionsResetFailed')
  f.failures.clear()
  await f.click('resetSitePermissions')
  assert.deepEqual(f.calls.filter(call => call[0] === 'reset-site-permissions'), [['reset-site-permissions', 'account'], ['reset-site-permissions', 'account']])
  assert.equal(f.notices.at(-1)?.message, 'browserControl.sitePermissionsReset')
})

test('网站权限重置等待期间切换语言，回执采用完成时的语言', async t => {
  const translations = await initTestI18n('fr-FR', 'ar')
  let finish!: () => void
  const resetResponse = new Promise<void>(resolve => { finish = resolve })
  const f = await fixture(t, { settings: true, realTranslations: true, resetResponse })
  const reset = [...f.container.querySelectorAll('button')].find(el => el.textContent === translations.t('browserControl.resetSitePermissions'))!
  await act(async () => reset.click())
  assert.equal(reset.disabled, true)
  await act(async () => { await translations.changeLanguage('ar') })
  assert.equal(reset.textContent, translations.t('browserControl.resetSitePermissions'))
  await act(async () => finish())
  assert.equal(f.notices.at(-1)?.message, translations.t('browserControl.sitePermissionsReset'))
  assert.deepEqual(f.calls.filter(call => call[0] === 'reset-site-permissions'), [['reset-site-permissions', 'account']])
})

test('标准与鸿蒙桌面排查说明引用扩展显示名和同一窗口的两个实际按钮', async t => {
  for (const platform of ['darwin', 'ohos'] as const) {
    await t.test(platform, async t => {
      const languages = DESKTOP_LOCALES.map(entry => entry.value)
      const translations = await initTestI18n(...languages)
      const f = await fixture(t, { settings: true, registered: true, connected: false, realTranslations: true, platform })
      const help = f.container.querySelector('.browser-setup details')!
      for (const locale of languages) {
        await act(async () => { await translations.changeLanguage(locale) })
        const directory = ['zh-CN','zh-TW','es-419'].includes(locale) ? locale.replace('-', '_') : locale.split('-')[0]
        const pack = new URL('../../browser-extension/_locales/' + directory + '/messages.json', import.meta.url)
        const extension = JSON.parse(readFileSync(pack, 'utf8')).extensionName.message
        const hint = help.querySelector('p')!.textContent!
        assert.ok(hint.includes(extension), locale + ' ' + hint)
        const buttons = [...help.querySelectorAll('button')]
        assert.equal(buttons.length, 2)
        for (const button of buttons) assert.ok(hint.includes(button.textContent!), locale + ' ' + hint)
        assert.match(hint, platform === 'ohos' ? /海泰|Haitai/ : /Chrome/)
      }
    })
  }
})

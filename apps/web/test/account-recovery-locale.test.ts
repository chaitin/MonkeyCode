/**
 * [INPUT]: 使用工作台的账号恢复通知、全局通知容器、十语离线词表和可控制的宿主回执。
 * [OUTPUT]: 验证切换语言时通知原位更新，连接重试、浏览器授权与成功回调各只执行一次。
 * [POS]: 桌面账号恢复的交互回归。真实 Sonner 渲染动作、关闭按钮与方向，账号和执行设备使用隔离数据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { after, test, type TestContext } from 'node:test'
import * as React from 'react'
import { create } from 'zustand'
import type { LoginRequest } from '@monkeyai/host-bridge'
import { DESKTOP_LOCALES, desktopLanguageDirection } from '../../../packages/protocol/src/desktop-locale.ts'
import { LOGIN_FAILURE_PREFIX } from '../../../packages/protocol/src/errors.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
const require = createRequire(import.meta.url)
const { I18nextProvider } = require('react-i18next') as typeof import('react-i18next')
const { toast } = require('sonner') as typeof import('sonner')
after(() => dom.close())

function pending() {
  let resolve!: () => void, reject!: (error: Error) => void
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

async function until(check: () => boolean, expected: string) {
  for (let i = 0; i < 60; i++) {
    await dom.settle()
    if (check()) return
    await React.act(async () => { await delay(10) })
  }
  assert.fail(expected + ' — ' + document.body.textContent)
}

async function fixture(t: TestContext, deviceName?: string) {
  const i18n = await initTestI18n(...DESKTOP_LOCALES.map(item => item.value))
  const owner = deviceName ? 'remote' : 'local'
  const server = { kind: 'private', url: 'https://studio.invalid' }
  const requests: LoginRequest[] = [], syncs: ReturnType<typeof pending>[] = []
  const login = pending()
  const auth = create(() => ({
    account: { id: owner, server },
    login: async (_server: unknown, request: LoginRequest) => { requests.push(request); await login.promise },
    cancelLogin: async () => { login.reject(new Error('login_cancelled')) },
  }))
  const config = (action: '' | 'sign_in' | 'retry') => ({ accountRecovery: action, models: { status: null } })
  const settings = create(() => ({
    config: config(''),
    syncNow: async () => { const result = pending(); syncs.push(result); await result.promise },
  }))
  const navigate = () => { throw new Error('同账号恢复不应跳转') }
  const loader = createSourceLoader({
    'react-router': { useNavigate: () => navigate },
    '@/entities/account/store': { useAuth: auth },
    '@/services/host': { host: { kind: 'electron' }, windowTarget: () => deviceName ? { name: deviceName, transport: 'relay' } : null },
    '@/shared/theme/ThemeProvider': { ThemeProvider: React.Fragment, useIsDark: () => false },
    '@/features/settings/ServerLabelsProvider': { ServerLabelsProvider: React.Fragment },
    '@/shared/edit-menu/EditContextMenu': { EditContextMenu: () => null },
    '@/features/updates/UpdateDialog': { UpdateDialog: () => null },
    '@/features/feedback/FeedbackDialog': { FeedbackDialog: () => null },
    '@hugeicons/core-free-icons': {},
    '@hugeicons/react': { HugeiconsIcon: () => null },
  })
  const { openReauthentication } = loader.load(loader.source('features/auth/account-recovery.ts')) as typeof import('../src/features/auth/account-recovery')
  const { reportAccountError, notifyError } = loader.load(loader.source('shared/notify-error.ts')) as typeof import('../src/shared/notify-error')
  const { Providers } = loader.load(loader.source('app/providers.tsx'))
  const { AccountRecovery } = loader.load(loader.source('features/auth/AccountRecovery.tsx'))
  const node = document.createElement('div')
  document.body.append(node)
  const root = createRoot(node)
  await React.act(async () => root.render(React.createElement(I18nextProvider, { i18n },
    React.createElement(Providers, null, React.createElement(AccountRecovery, { settings })))))
  t.after(async () => {
    await React.act(async () => { toast.dismiss() })
    await until(() => !node.querySelector('[data-sonner-toast]'), '通知退出动画结束')
    await React.act(async () => root.unmount())
    await dom.settle()
    node.remove()
  })
  const notice = () => node.querySelector<HTMLElement>('[data-sonner-toast]:not([data-removed="true"])')
  const title = () => notice()?.querySelector('[data-title]')?.textContent
  const action = () => notice()?.querySelector<HTMLButtonElement>('[data-action]')
  return { i18n, owner, settings, config, syncs, requests, login, notice, title, action, openReauthentication, reportAccountError, notifyError }
}

test('十语切换时保留前台故障、进行中的重试、浏览器授权链接及同账号恢复回调', async t => {
  const f = await fixture(t)
  await React.act(async () => { assert.ok(f.reportAccountError(new Error('需要重新登录'), f.owner)) })
  await until(() => f.title() === f.i18n.t('settings.recovery.expired'), '前台授权过期')
  const original = f.notice()
  await React.act(async () => { await f.i18n.changeLanguage('zh-TW') })
  await until(() => f.title() === f.i18n.t('settings.recovery.expired'), '前台故障在换语言后仍可操作')
  assert.equal(f.notice(), original)

  await React.act(async () => f.settings.setState({ config: f.config('retry') }))
  await until(() => f.action()?.textContent === f.i18n.t('settings.recovery.retry'), '连接重试按钮')
  await React.act(async () => { f.action()!.click() })
  for (const { value } of DESKTOP_LOCALES) {
    await React.act(async () => { await f.i18n.changeLanguage(value) })
    await until(() => f.title() === f.i18n.t('settings.recovery.retrying'), '保留重试中的通知')
    assert.equal(f.action(), null)
  }
  assert.equal(f.syncs.length, 1)
  await React.act(async () => { f.syncs[0]!.reject(new Error('暂时无法刷新登录状态，请检查网络或稍后重试')) })
  await until(() => f.notice()?.querySelector('[data-description]')?.textContent === f.i18n.t('settings.recovery.stillUnavailable'), '重试回执')
  await React.act(async () => { await f.i18n.changeLanguage('ja-JP') })
  assert.equal(f.notice()?.querySelector('[data-description]')?.textContent, f.i18n.t('settings.recovery.stillUnavailable'))

  let recovered = 0
  await React.act(async () => { f.openReauthentication(f.owner, () => { recovered++ }) })
  await until(() => f.title() === f.i18n.t('login.preparing'), '准备浏览器授权')
  const url = 'https://studio.invalid/authorize?state=fixture'
  await React.act(async () => { f.requests[0]!.onAuthorize?.(url) })
  await until(() => f.title() === f.i18n.t('login.busy'), '浏览器授权链接已就绪')
  const copy = [...f.notice()!.querySelectorAll('button')].find(button => button.textContent === f.i18n.t('login.copyLink'))!
  await React.act(async () => { copy.click() })
  const link = f.notice()!.querySelector('input')!
  assert.equal(link.value, url, '剪贴板不可用时原链接可手动选取')
  await React.act(async () => { link.focus(); link.select() })
  for (const { value } of DESKTOP_LOCALES) {
    await React.act(async () => { await f.i18n.changeLanguage(value) })
    await until(() => f.title() === f.i18n.t('login.busy'), '同一授权仍在等待')
    assert.ok(f.notice()?.textContent?.includes(f.i18n.t('login.copyLink')))
    assert.equal(document.activeElement, link)
    assert.equal(link.dir, 'ltr')
    assert.equal(link.selectionEnd, url.length)
    assert.equal(f.notice()?.closest('[data-sonner-toaster]')?.getAttribute('dir'), desktopLanguageDirection(value))
    assert.ok(f.notice()?.closest('section')?.getAttribute('aria-label')?.includes(f.i18n.t('notifications.title')))
  }
  await React.act(async () => { f.login.resolve() })
  await until(() => f.syncs.length === 2, '授权成功后重新读取目录')
  assert.equal(f.requests.length, 1)
  assert.equal(recovered, 1)
  await React.act(async () => { f.settings.setState({ config: f.config('') }); f.syncs[1]!.resolve() })
  await until(() => !f.notice(), '成功后关闭原通知')
})

test('远程工作台用十语指明需要登录的设备，当前窗口只重试连接', async t => {
  const device = 'Studio 7 · القاهرة'
  const f = await fixture(t, device)
  await React.act(async () => f.settings.setState({ config: f.config('sign_in') }))
  for (const { value } of DESKTOP_LOCALES) {
    await React.act(async () => { await f.i18n.changeLanguage(value) })
    await until(() => Boolean(f.title()?.includes(device)), '显示执行设备原名')
    assert.equal(f.title(), f.i18n.t('settings.recovery.deviceExpiredNamed', { deviceName: '\u2068' + device + '\u2069' }))
    assert.equal(f.action()?.textContent, f.i18n.t('settings.recovery.retry'))
    assert.equal(f.notice()?.querySelector('[data-close-button]')?.getAttribute('aria-label'), f.i18n.t('common.close'))
  }
  await React.act(async () => { f.action()!.click() })
  assert.equal(f.syncs.length, 1)
  assert.equal(f.requests.length, 0)
  await React.act(async () => { f.settings.setState({ config: f.config('') }); f.syncs[0]!.resolve() })
  await until(() => !f.notice(), '已在执行设备完成授权')
})

test('授权被拒后按当前语言解释原因，关闭后切换语言不会重发授权', async t => {
  const f = await fixture(t)
  await React.act(async () => { f.openReauthentication(f.owner) })
  await until(() => f.title() === f.i18n.t('login.preparing'), '准备授权')
  await React.act(async () => {
    await f.i18n.changeLanguage('ar')
    f.login.reject(new Error(LOGIN_FAILURE_PREFIX + 'access_denied'))
  })
  await until(() => f.title() === 'رُفض التفويض، فلم يكتمل تسجيل الدخول.', '阿语解释授权被拒')
  await React.act(async () => { await f.i18n.changeLanguage('zh-TW') })
  assert.equal(f.title(), f.i18n.t('login.failures.access_denied'))
  assert.equal(f.action()?.textContent, f.i18n.t('settings.account.reLogin'))
  await React.act(async () => { f.notice()!.querySelector<HTMLButtonElement>('[data-close-button]')!.click() })
  await until(() => !f.notice(), '关闭授权失败提示')
  await React.act(async () => { await f.i18n.changeLanguage('ja-JP') })
  assert.equal(f.notice(), null)
  assert.equal(f.requests.length, 1)
  assert.equal(f.syncs.length, 0)
})

test('授权等待时换语言再取消，原登录提示恢复并保留账号', async t => {
  const f = await fixture(t)
  await React.act(async () => f.settings.setState({ config: f.config('sign_in') }))
  await until(() => Boolean(f.action()), '可重新登录')
  await React.act(async () => { f.action()!.click() })
  await until(() => f.title() === f.i18n.t('login.preparing'), '等待授权')
  await React.act(async () => { await f.i18n.changeLanguage('de-DE') })
  const cancel = [...f.notice()!.querySelectorAll('button')].find(button => button.textContent === 'Anmeldung abbrechen')
  assert.ok(cancel)
  await React.act(async () => { cancel.click() })
  await until(() => f.title() === f.i18n.t('settings.recovery.expired'), '取消后保留恢复入口')
  assert.equal(f.action()?.textContent, 'Erneut anmelden')
  await React.act(async () => { f.requests[0]!.onAuthorize?.('https://studio.invalid/late') })
  assert.ok(!f.notice()?.textContent?.includes(f.i18n.t('login.copyLink')))
  assert.equal(f.requests.length, 1)
  assert.equal(f.syncs.length, 0)
})

test('仅前台报错时保留重连诊断原文，切换语言只更新说明', async t => {
  const f = await fixture(t)
  await React.act(async () => {
    assert.ok(f.reportAccountError(new Error('暂时无法刷新登录状态，请检查网络或稍后重试'), f.owner))
  })
  await until(() => Boolean(f.action()), '可手动重试')
  await React.act(async () => { f.action()!.click() })
  const diagnostic = 'HTTP 503 · Studio 7 / القاهرة'
  await React.act(async () => { f.syncs[0]!.reject(new Error(diagnostic)) })
  await until(() => f.title() === f.i18n.t('settings.recovery.retryFailed'), '重连失败')
  for (const value of ['fr-FR', 'ar']) {
    await React.act(async () => { await f.i18n.changeLanguage(value) })
    assert.equal(f.title(), f.i18n.t('settings.recovery.retryFailed'))
    assert.equal(f.notice()?.querySelector('[data-description] bdi')?.textContent, diagnostic)
    assert.ok(f.notice()?.querySelector('[data-close-button]'))
  }
  assert.equal(f.syncs.length, 1)
})

test('远端配置能力错误随十语原位更新，阿语提示在执行设备上更新软件', async t => {
  const f = await fixture(t, 'Studio 7')
  await React.act(async () => { f.notifyError(new Error('config_reads_unavailable')) })
  await until(() => f.title() === f.i18n.t('errors.codes.config_reads_unavailable'), '显示数据通道能力不足')
  const original = f.notice()
  for (const { value } of DESKTOP_LOCALES) {
    await React.act(async () => { await f.i18n.changeLanguage(value) })
    assert.equal(f.notice(), original)
    assert.equal(f.title(), f.i18n.t('errors.codes.config_reads_unavailable'))
  }
  assert.ok(f.title()?.includes('حدّث تطبيق سطح المكتب أو بيئة التشغيل المستقلة على ذلك الجهاز'))
  assert.equal(f.action(), null)
  assert.equal(f.requests.length + f.syncs.length, 0)
})

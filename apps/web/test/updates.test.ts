/**
 * [INPUT]: 依赖真实源码与隔离测试替身。
 * [OUTPUT]: 验证品牌切换、十语下载进度、失败恢复与安装策略；安装复检与调度等待禁止关闭。
 * [POS]: 客户端行为回归边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { watchUpdateStatus } from '../src/features/updates/status.ts'
import { createRequire } from 'node:module'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, resolve, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { initTestI18n } from './helpers/load-source.ts'
import { DESKTOP_LOCALES } from '@monkeyai/host-bridge'
import * as React from 'react'

const tick = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => { let resolve!: (value: any) => void; const promise = new Promise<any>(done => { resolve = done }); return { promise, resolve } }

test('live download events win over stale status and check replies', async t => {
  const initial = deferred(), check = deferred()
  const states: any[] = []
  let push!: (state: any) => void
  let unsubscribed = false
  const watcher = watchUpdateStatus({ getUpdateStatus: () => initial.promise, checkForUpdates: () => check.promise, onUpdateStatus: listener => { push = listener; return () => { unsubscribed = true } } }, state => states.push(state))
  t.after(() => watcher.dispose())
  push({ state: 'downloading', revision: 4, progress: { percent: 50 } })
  initial.resolve({ state: 'checking', revision: 2 })
  await tick()
  assert.equal(states.at(-1).state, 'downloading')
  const refreshing = watcher.refresh()
  push({ state: 'downloaded', revision: 6, version: '26.909.1' })
  check.resolve({ state: 'available', revision: 3 })
  await refreshing
  assert.equal(states.at(-1).state, 'downloaded')
  watcher.dispose()
  push({ state: 'error', revision: 7 })
  assert.equal(states.at(-1).state, 'downloaded')
  assert.equal(unsubscribed, true)
})

test('legacy snapshots cannot replace a later push and rejected IPC queries are shown as errors', async t => {
  const initial = deferred()
  const states: any[] = []
  let push!: (state: any) => void
  const watcher = watchUpdateStatus({ getUpdateStatus: () => initial.promise, checkForUpdates: async () => { throw new Error('IPC offline') }, onUpdateStatus: listener => { push = listener; return () => {} } }, state => states.push(state))
  t.after(() => watcher.dispose())
  push({ state: 'downloaded' })
  initial.resolve({ state: 'available' })
  await tick()
  assert.equal(states.at(-1).state, 'downloaded')
  await watcher.refresh()
  assert.equal(states.at(-1).message, 'IPC offline')
})

test('real update dialogs handle download, background progress, skip, reminders, and cancelled checks above Settings', async t => {
  const dom = createMarkdownDom()
  const require = createRequire(import.meta.url)
  const { createRoot } = require('react-dom/client')
  const { create } = require('zustand')
  const ts = require('typescript')
  const window = document.defaultView!
  // JSDOM 26 尚未实现 PointerEvent；Base UI 用它转发复选框点击。
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: window.MouseEvent })
  const globals = ['HTMLInputElement', 'HTMLButtonElement', 'HTMLDivElement', 'HTMLAnchorElement', 'SVGElement', 'Document', 'ShadowRoot']
  const previous = globals.map(name => Object.getOwnPropertyDescriptor(globalThis, name))
  globals.forEach(name => Object.defineProperty(globalThis, name, { configurable: true, value: (window as any)[name] }))
  const subscribers = new Set<(status: any) => void>()
  let status: any = { state: 'idle', revision: 0 }
  let promptId = 0
  const publish = (next: any) => { status = { ...next, revision: status.revision + 1 }; subscribers.forEach(callback => callback(status)); return status }
  const release = { version: '26.909.1', releaseNotes: 'Improved terminal\nFixed update prompts', canDownload: true, state: 'available' }
  const calls: any[] = []
  let checkReply: ReturnType<typeof deferred> | undefined
  let skipError = ''
  let installError = ''
  const brandA = { productName: 'Acme Desk', workspaceName: 'Acme', logoDataUrl: 'data:image/png;base64,acme' }
  const brandB = { productName: 'Other Desk', workspaceName: 'Other', logoDataUrl: 'data:image/png;base64,other' }
  const accountA = { id: 'a', server: { kind: 'private', url: 'https://a.invalid' } }
  const accountB = { id: 'b', server: { kind: 'private', url: 'https://b.invalid' } }
  const useAuth = create(() => ({ account: accountA }))
  const brandingRequests: string[] = []
  const host = {
    platform: 'win32',
    getBranding: async (server: { url: string }) => { brandingRequests.push(server.url); return server.url === accountA.server.url ? brandA : brandB },
    getAppInfo: async () => ({ version: '26.904.2', packaged: true }),
    getUpdateStatus: async () => status,
    getReleaseHistory: async () => [{ version: '26.904.2', note: 'Current version notes' }, { version: '26.901.1', note: 'Older history notes' }],
    onUpdateStatus: (listener: (status: any) => void) => { subscribers.add(listener); return () => subscribers.delete(listener) },
    checkForUpdates: async () => { publish({ state: 'checking' }); return checkReply ? checkReply.promise : publish(release) },
    downloadUpdate: async (version: string) => { calls.push(['download', version]); return publish({ ...release, canDownload: false, state: 'downloading', progress: { percent: 42, total: 1000, transferred: 420 } }) },
    skipUpdate: async (version: string) => { calls.push(['skip', version]); if (skipError) throw new Error(skipError); return publish({ ...release, skipped: true, prompt: false }) },
    remindUpdateLater: async (version: string) => { calls.push(['remind', version]); return publish({ ...status, prompt: false, remindAt: Date.now() + 86400000 }) },
    setUpdateAutoDownload: async (enabled: boolean) => { calls.push(['auto', enabled]); return publish({ ...status, autoDownload: enabled }) },
    installUpdate: async () => {
      calls.push(['install'])
      if (installError) throw new Error(installError)
      publish({ ...status, state: 'checking', installPending: true })
    },
  }
  const i18n = await initTestI18n(...DESKTOP_LOCALES.map(locale => locale.value))
  const switchLanguage = (locale: string) => React.act(async () => { await i18n.changeLanguage(locale) })
  await switchLanguage('en-US')
  let profileId = 'default'
  const dependencies: Record<string, any> = {
    '@/entities/branding/oem': { oemBrand: () => ({ id: profileId, acceptBrandOverride: true }) },
    '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
    'react-i18next': require('react-i18next'),
    '@/services/host': { host },
    '@/entities/account/store': { useAuth, hostErrorMessage: (error: Error) => error.message },
    '@/shared/markdown/Markdown': { Markdown: ({ text, className }: any) => React.createElement('article', { className }, text) },
  }
  const cache = new Map<string, any>()
  function load(file: string): any {
    if (cache.has(file)) return cache.get(file)
    const module = { exports: {} }
    cache.set(file, module.exports)
    const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
    new Function('require', 'exports', 'module', code)((name: string) => {
      if (name in dependencies) return dependencies[name]
      if (name.endsWith('.css')) return {}
      if (name.endsWith('.png')) return '/logo.png'
      if (name === '../shared') return { SectionHint: ({ children }: any) => React.createElement('p', null, children) }
      let target = name.startsWith('@/') ? resolve(import.meta.dirname, '../src', name.slice(2))
        : name.startsWith('@monkeyai/ui/components/') ? resolve(import.meta.dirname, '../../../packages/ui/src/components', name.split('/').at(-1)!)
        : name.startsWith('.') ? resolve(dirname(file), name) : undefined
      if (target) {
        if (!extname(target)) target += existsSync(target + '.tsx') ? '.tsx' : '.ts'
        return load(target)
      }
      return createRequire(file)(name)
    }, module.exports, module)
    cache.set(file, module.exports)
    return module.exports
  }
  const feature = (name: string) => fileURLToPath(new URL('../src/features/updates/' + name, import.meta.url))
  const { UpdateDialog } = load(feature('UpdateDialog.tsx'))
  const { useUpdateDialog } = load(feature('dialog-store.ts'))
  const { UpdatesSection } = load(fileURLToPath(new URL('../src/pages/settings/sections/UpdatesSection.tsx', import.meta.url)))
  const { Dialog, DialogContent, DialogTitle, DialogDescription } = load(fileURLToPath(new URL('../../../packages/ui/src/components/dialog.tsx', import.meta.url)))
  let settingsClosed = false
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    assert.equal(subscribers.size, 0)
    dom.close()
    globals.forEach((name, index) => { if (previous[index]) Object.defineProperty(globalThis, name, previous[index]!); else Reflect.deleteProperty(globalThis, name) })
  })
  const renderSettings = () => React.act(async () => root.render(React.createElement(React.Fragment, null,
    React.createElement(Dialog, { open: true, onOpenChange: (open: boolean) => { settingsClosed = !open } },
      React.createElement(DialogContent, { 'data-updates-settings': true }, React.createElement(DialogTitle, null, 'Settings'), React.createElement(DialogDescription, null, 'App settings'), React.createElement(UpdatesSection))),
    React.createElement(UpdateDialog))))
  await renderSettings()
  await dom.settle()
  const popup = () => document.querySelector('.update-dialog')
  const settings = () => document.querySelector('[data-updates-settings]')!
  assert.ok(settings().textContent!.includes(i18n.t('settings.about.contact')))
  profileId = 'chaitin-tavern'
  await renderSettings()
  assert.ok(!settings().textContent!.includes(i18n.t('settings.about.contact')))
  assert.ok(!settings().textContent!.includes(i18n.t('settings.about.website')))
  assert.equal(settings().querySelector('img')!.getAttribute('src'), '/logo.png')
  profileId = 'default'
  await renderSettings()
  const expectBranding = (productName: string, logo = '/logo.png') => {
    assert.ok(settings().textContent!.includes(productName), '版本卡片使用当前品牌名称')
    assert.equal(settings().querySelector('img')!.getAttribute('src'), logo)
    if (popup()) {
      assert.equal(popup()!.querySelector('img')!.getAttribute('src'), logo)
      assert.ok(popup()!.textContent!.includes(productName), '更新文案使用当前品牌名称')
    }
  }
  const click = async (label: string, scope: ParentNode = document) => {
    const button = [...scope.querySelectorAll('button')].find(element => element.textContent?.trim() === label)
    assert.ok(button, 'Missing button: ' + label)
    await React.act(async () => button.click())
    await dom.settle()
  }
  assert.equal(popup(), null)
  expectBranding(brandA.productName, brandA.logoDataUrl)
  assert.deepEqual(brandingRequests, [accountA.server.url], '更新页面、文字和 Logo 合并一次品牌查询')
  await click('Check for updates')
  expectBranding(brandA.productName, brandA.logoDataUrl)
  await React.act(async () => useAuth.setState({ account: accountB }))
  expectBranding(brandB.productName, brandB.logoDataUrl)
  await React.act(async () => useAuth.setState({ account: null }))
  expectBranding('MonkeyAI')
  await React.act(async () => useAuth.setState({ account: accountA }))
  expectBranding(brandA.productName, brandA.logoDataUrl)
  assert.deepEqual(brandingRequests, [accountA.server.url, accountB.server.url])
  assert.match(popup()!.textContent!, /Improved terminal/)
  assert.equal(document.activeElement?.textContent, 'Download update', 'safe primary action receives focus')
  const checkbox = popup()!.querySelector('[role="checkbox"]') as HTMLElement
  await React.act(async () => checkbox.click())
  assert.deepEqual(calls.at(-1), ['auto', true])
  await click('Download update', popup()!)
  assert.deepEqual(calls.at(-1), ['download', release.version])
  assert.equal(popup()!.querySelector('progress')!.value, 42)
  const beforeSwitch = calls.length
  for (const { value: locale } of DESKTOP_LOCALES) {
    await switchLanguage(locale)
    const progress = popup()!.querySelector('progress')!
    const percent = (0.42).toLocaleString(locale, { style: 'percent' })
    assert.equal(progress.getAttribute('aria-valuetext'), percent)
    assert.ok(progress.parentElement!.textContent!.includes(percent))
    assert.ok(progress.parentElement!.textContent!.includes((420).toLocaleString(locale, { style: 'unit', unit: 'byte' })))
    assert.equal(popup()!.querySelector('bdi[dir=ltr]')?.textContent, '26.904.2 → 26.909.1')
    assert.equal(calls.length, beforeSwitch, '换语不触发更新操作')
  }
  await switchLanguage('en-US')
  await click('Continue in background', popup()!)
  assert.equal(popup(), null)
  assert.equal(settingsClosed, false, 'closing update must leave Settings open')

  const offer = async (next = release) => {
    await React.act(async () => publish({ ...next, prompt: true, promptId: ++promptId }))
    await dom.settle()
  }
  await offer({ ...release, canDownload: false, state: 'downloaded', installOnQuit: true } as any)
  assert.match(popup()!.textContent!, /the update will install when you quit/, '仍按其他平台的宿主策略展示退出安装')
  assert.match(popup()!.textContent!, /Restart Acme Desk/)
  await click('Install later', popup()!)

  const ready = { ...release, canDownload: false, state: 'downloaded', installOnQuit: false }
  await offer(ready as any)
  for (const { value: locale } of DESKTOP_LOCALES) {
    await switchLanguage(locale)
    const action = i18n.t('settings.updates.install')
    assert.ok([...popup()!.querySelectorAll('button')].some(button => button.textContent === action))
    assert.ok([...popup()!.querySelectorAll('p')].some(p => p.textContent!.includes(action)))
    assert.equal(calls.some(([name]) => name === 'install'), false)
  }
  await switchLanguage('ar')
  assert.equal(i18n.t('settings.updates.install'), 'إعادة التشغيل والتثبيت')
  await switchLanguage('en-US')
  assert.match(popup()!.textContent!, /Choose “Restart and install”/)
  assert.doesNotMatch(popup()!.textContent!, /install when you quit/)
  await click('Install later', popup()!)
  assert.equal(popup(), null)
  assert.equal(status.state, 'downloaded', '稍后安装保留已下载状态')
  assert.deepEqual(calls.at(-1), ['remind', release.version])
  assert.equal(calls.some(([action]) => action === 'install'), false, '稍后安装只推迟提醒')
  await offer(ready as any)
  installError = 'data_migration_pending'
  await click('Restart and install', popup()!)
  const rejectedInstall = calls.length
  await switchLanguage('ar')
  assert.ok(popup()!.querySelector('[role=alert]')!.textContent!.includes('ثبّت التحديث بعد اكتمال تغيير الموقع'))
  assert.equal(calls.length, rejectedInstall)
  assert.equal(status.state, 'downloaded')
  installError = ''
  await switchLanguage('en-US')
  await click('Restart and install', popup()!)
  assert.deepEqual(calls.at(-1), ['install'])
  assert.match(popup()!.textContent!, /Restarting/)
  for (const state of ['checking', 'downloaded', 'available', 'error', 'installing']) {
    await React.act(async () => publish({ ...release, state, installPending: true }))
    await dom.settle()
    const buttons = [...popup()!.querySelectorAll('button')]
    assert.equal(buttons.length, 1, `${state} 等待安装时不提供取消、稍后或重试操作`)
    assert.equal(buttons[0].disabled, true)
    await React.act(async () => document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await dom.settle()
    assert.equal(useUpdateDialog.getState().open, true, 'Escape 不得关闭已受理的安装')
    assert.equal(settingsClosed, false, '被拦截的 Escape 不得关闭下层设置')
    assert.deepEqual(calls.at(-1), ['install'])
  }

  await offer()
  skipError = 'disk full'
  await click('Skip this version', popup()!)
  assert.match(popup()!.querySelector('[role="alert"]')!.textContent!, /disk full/)
  skipError = 'update_not_available'
  await click('Skip this version', popup()!)
  const afterSkip = calls.length
  await switchLanguage('ja-JP')
  assert.equal(popup()!.querySelector('[role=alert]')!.textContent, 'ダウンロードできる更新はありません。')
  await switchLanguage('ar')
  assert.equal(popup()!.querySelector('[role=alert]')!.textContent, 'لا توجد تحديثات متاحة للتنزيل.')
  assert.equal(calls.length, afterSkip)
  await switchLanguage('en-US')
  skipError = ''
  await click('Skip this version', popup()!)
  assert.equal(popup(), null)
  await offer()
  await click('Remind me later', popup()!)
  assert.deepEqual(calls.at(-1), ['remind', release.version])
  assert.equal(popup(), null)

  await offer()
  await React.act(async () => document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await dom.settle()
  assert.equal(popup(), null, 'Escape dismisses the update')
  assert.equal(settingsClosed, false, 'Escape must not dismiss Settings underneath')
  assert.deepEqual(calls.at(-1), ['remind', release.version])

  checkReply = deferred()
  await React.act(async () => publish({ state: 'none' }))
  await click('Check for updates')
  await click('Cancel', popup()!)
  await React.act(async () => checkReply!.resolve(publish(release)))
  await dom.settle()
  assert.equal(popup(), null, 'late manual-check results must not reopen a dismissed dialog')
  await React.act(async () => publish({ state: 'none', version: '26.904.2', releaseNotes: 'Current version notes' }))
  assert.equal(document.body.textContent!.includes('Current version notes'), false, 'Settings does not inline the changelog')
  await click('View release notes')
  assert.match(popup()!.textContent!, /Current version notes/)
  assert.equal(popup()!.textContent!.includes('Download update'), false)
  assert.match(popup()!.textContent!, /Recent updates/)
  await click('Done', popup()!)
  assert.equal(useUpdateDialog.getState().open, false)
  await click('Release history')
  assert.match(popup()!.textContent!, /Older history notes/)
  assert.match(popup()!.textContent!, /## 26\.904\.2[\s\S]*## 26\.901\.1/)
  assert.equal(popup()!.textContent!.includes('Download update'), false)
  await click('Done', popup()!)
  assert.equal(useUpdateDialog.getState().open, false)

  // 托盘发起的检查没有界面可展示结果，提醒从“正在检查”就来，弹窗原地跟到结果——哪怕结果是“已是最新版本”
  await React.act(async () => publish({ state: 'checking', prompt: true, promptId: ++promptId }))
  await dom.settle()
  assert.match(popup()!.textContent!, /Getting the latest version information/)
  await React.act(async () => publish({ state: 'none', version: '26.904.2', prompt: true, promptId }))
  await dom.settle()
  assert.match(popup()!.textContent!, /latest version of Acme Desk/)
  await click('Done', popup()!)
  assert.equal(popup(), null)
  assert.deepEqual(calls.at(-1), ['remind', release.version], '没有可下载的更新时关闭弹窗不该改动任何偏好')

  await React.act(async () => publish({ state: 'error', message: 'invalid_update_source', prompt: true, promptId: ++promptId }))
  const sourceErrors = new Set<string>()
  for (const { value } of DESKTOP_LOCALES) {
    await switchLanguage(value)
    const reason = popup()!.querySelector('[role=alert]')!.textContent!
    assert.ok(reason.includes('HTTPS') && reason.includes('http://127.0.0.1'), value)
    sourceErrors.add(reason)
  }
  assert.equal(sourceErrors.size, DESKTOP_LOCALES.length)
  await click(i18n.t('settings.updates.close'), popup()!)
  host.platform = 'ohos'
  await React.act(async () => publish({ state: 'unconfigured' }))
  await switchLanguage('fr-FR')
  assert.ok(settings().textContent!.includes('uniquement dans la boutique d’applications'))
  assert.equal(settings().querySelector('[role=checkbox]'), null)
  assert.equal([...settings().querySelectorAll('button')].some(button => button.textContent === i18n.t('settings.updates.check')), false)
})

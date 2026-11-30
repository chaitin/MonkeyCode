/**
 * [INPUT]: 依赖侧栏手机配对入口、配对面板与输码弹窗、React DOM、可控宿主和时钟。
 * [OUTPUT]: 验证二维码生命周期，以及十语切换时保留输入、批准错误与远程访问选择。登录成功以手机消费回执为准。
 * [POS]: 手机配对交互回归；控件原语替换为 DOM，不调用真实账号或手机服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type { i18n as I18n } from 'i18next'
import { create as createStore } from 'zustand'
import type { PairingHost, PairingSession, PairingStatus } from '@monkeyai/host-bridge'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'
import { DESKTOP_LOCALES } from '../../../packages/protocol/src/desktop-locale.ts'
import { pairingQrSvg } from '../src/features/pairing/pairing-qr.ts'
import { MOBILE_APP_DOWNLOAD_URL } from '../src/shared/links.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

async function fixture(t: TestContext, options: { locale?: I18n; remoteCount?: number; remote?: boolean; supported?: boolean; strict?: boolean; create?: PairingHost['create']; approve?: PairingHost['approve'] } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.UTC(2026, 10, 4) })
  const account = createStore(() => ({ account: { id: 'account-a', user: { id: 'account-a' }, server: { url: 'https://server.test' } } }))
  const created: string[] = [], cancelled: string[] = [], approved: { id: string; code: string }[] = []
  let reads = 0
  let status: PairingStatus['status'] = 'pending'
  let pendingStatus: Promise<PairingStatus> | null = null
  let expiresAt = Date.now() + 60_000
  const session = (id: string): PairingSession => ({ pairingId: id, secret: 'secret', qrPayload: `monkeyai-mobile://pair/scan?id=${id}&secret=secret`, expiresIn: 60 })
  const pairing: PairingHost = {
    create: async () => { const id = `pair-${created.length + 1}`; created.push(id); expiresAt = Date.now() + 60_000; return options.create ? options.create() : session(id) },
    status: async id => { reads++; return pendingStatus ?? { pairingId: id, status, expiresAt: new Date(expiresAt).toISOString(), device: { displayName: 'My phone', platform: 'iOS', osVersion: '26' } } },
    approve: async (id, code) => { approved.push({ id, code }); await options.approve?.(id, code) },
    cancel: async id => { cancelled.push(id) },
  }
  const external: string[] = []
  const enabled: boolean[] = []
  const host = {kind:'electron', remoteAccess:{onChanged:()=>()=>{},status: async()=>({supported:options.remoteCount !== undefined, phase:'disabled',device:{enabled:false}}), setEnabled:async(value:boolean)=>{enabled.push(value);return {device:{enabled:value}}}}, pairing: options.supported === false ? undefined : pairing, devices: { list: async () => ({ supported: true, devices: Array.from({length: options.remoteCount ?? 0},()=>({target:{transport:'relay'},executionSupported:true,compatible:true,status:'online',accessState:'enabled'})) }) }, openExternal: async (url: string) => { external.push(url) } }
  const Plain = ({ children, className, id }: React.PropsWithChildren<{ className?: string; id?: string }>) => React.createElement('div', { className, id }, children)
  const DialogContext = React.createContext<(() => void) | null>(null)
  const loader = createSourceLoader({
    'react-i18next': options.locale ? { useTranslation: () => useTranslation(undefined, { i18n: options.locale }) } : fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => React.createElement('svg', { 'aria-hidden': true }) },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/lib/utils': { cn: (...parts: unknown[]) => parts.filter(Boolean).join(' ') },
    '@/services/host': { host, windowTarget: () => options.remote ? { transport: 'relay', name: 'Remote computer' } : null },
    '@/shared/notify-error': { notifyError: () => {} },
    '@/entities/account/store': { useAuth: account },
    './RemoteAccessSection': { RemoteAccessSection: Plain },
    './AddDeviceDialog': { AddDeviceDialog: () => null },
    '@/features/settings/useCloudComputers': { useCloudComputers: () => ({ items: [], machineIds: new Set(), canChange: false }) },
    './CloudComputersSection': { CloudComputersSection: () => null },
    '../ResourceEditor': { ResourceDialog: Plain, ResourceActions: Plain },
    '@monkeyai/ui/components/button': { Button: ({ children, variant: _variant, size: _size, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/input': { Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => React.createElement('input', props) },
    '@monkeyai/ui/components/switch': { Switch: ({ checked, disabled, onCheckedChange }: { checked: boolean; disabled?: boolean; onCheckedChange(value: boolean): void }) =>
      React.createElement('button', { type: 'button', role: 'switch', 'aria-checked': checked, disabled, onClick: () => onCheckedChange(!checked) }) },
    '@monkeyai/ui/components/spinner': { Spinner: () => React.createElement('span', { 'aria-hidden': true }) },
    '@monkeyai/ui/components/dialog': {
      Dialog: ({ open, children, onOpenChange }: React.PropsWithChildren<{ open: boolean; onOpenChange(value: boolean): void }>) => open ? React.createElement(DialogContext.Provider, { value: () => onOpenChange(false) }, React.createElement('div', { role: 'dialog', onKeyDown: (event: React.KeyboardEvent) => { if (event.key === 'Escape') onOpenChange(false) } }, children)) : null,
      DialogContent: Plain,
      DialogClose: ({ render, children }: { render?: React.ReactElement<React.ButtonHTMLAttributes<HTMLButtonElement>>; children?: React.ReactNode }) => {
        const onClick = React.useContext(DialogContext) ?? undefined
        return React.cloneElement(render ?? React.createElement('button'), { onClick }, children)
      },
      DialogHeader: Plain, DialogTitle: Plain, DialogDescription: Plain, DialogFooter: Plain,
    },
  })
  // 复用缓存与弹窗开关都是跨挂载的模块状态，每条用例从干净状态开始。
  ;(loader.load(loader.source('features/pairing/usePhonePairing.ts')) as { clearPairingCache(): void }).clearPairingCache()
  ;(loader.load(loader.source('features/pairing/pairing-dialog.ts')) as { usePairingDialog: { getState(): { close(): void } } }).usePairingDialog.getState().close()
  const navigation = loader.load(loader.source('features/settings/sections.ts')).SETTINGS_SECTIONS as { id: string }[]
  assert.ok(!navigation.some(section => section.id === 'pairing'), 'phone pairing is not a separate settings item')
  const { PhonePairingButton } = loader.load(loader.source('features/pairing/PhonePairingButton.tsx'))
  // 宿主挂在 AppShell，用例里和入口一起渲染，模拟真实挂载关系。
  const { PhonePairingHost } = loader.load(loader.source('features/pairing/PhonePairingHost.tsx'))
  const node = document.createElement('div'); document.body.append(node)
  let root = createRoot(node)
  let mounted = true
  const tree = () => React.createElement(React.Fragment, null, React.createElement(PhonePairingButton), React.createElement(PhonePairingHost))
  const rerender = async () => { await React.act(async () => root.render(options.strict ? React.createElement(React.StrictMode, null, tree()) : tree())) }
  const unmount = async () => { if (!mounted) return; mounted = false; await React.act(async () => root.unmount()) }
  const remount = async () => { await unmount(); root = createRoot(node); mounted = true; await rerender() }
  await rerender()
  t.after(async () => { await unmount(); node.remove() })
  const button = (key: string) => [...node.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent?.includes(key) || value.getAttribute('aria-label') === key)
  const click = async (key: string) => { const target = button(key); assert.ok(target, `missing button: ${key}`); await React.act(async () => target.click()) }
  const advance = async (ms = 1500) => { await React.act(async () => t.mock.timers.tick(ms)) }
  const input = async (value: string) => {
    const field = node.querySelector<HTMLElement>('[role=textbox]')!
    assert.ok(field)
    await React.act(async () => {
      const event = new window.Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', { value: { getData: () => value } })
      field.dispatchEvent(event)
    })
    return field
  }
  const key = async (value: string, init: KeyboardEventInit = {}) => {
    const field = node.querySelector<HTMLElement>('[role=textbox]')!
    assert.ok(field)
    await React.act(async () => field.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...init })))
  }
  const digits = () => [...node.querySelectorAll('[data-pairing-code-slot]')].map(slot => slot.textContent).join('')
  const dialog = () => node.querySelector('[role=dialog]')
  const openDialog = async () => { await click(options.locale?.t('nav.phonePairing') ?? 'nav.phonePairing') }
  // 向导第一步只给下载码，需要看登录码时先点「我已安装好 APP」。
  const showSignIn = async () => { await click(options.locale?.t('settings.pairing.installed') ?? 'settings.pairing.installed') }
  return { enabled, node, host, external, rerender, remount, unmount, account, created, cancelled, approved, reads: () => reads, openDialog, showSignIn, session, pairing, button, click, advance, input, key, digits, dialog, join: async (deadline = 60_000) => { status = 'joined'; expiresAt = Date.now() + deadline; await advance() }, setStatus: (next: PairingStatus['status'], deadline = expiresAt) => { status = next; expiresAt = deadline }, deferStatus: (promise: Promise<PairingStatus>) => { pendingStatus = promise } }
}

for (const [count, optOut] of [[0,false],[1,false],[1,true]] as const) {
  test('配对成功时使用真实设备名，远控按设备数及开关决定：'+[count,optOut],async t=>{
    const f = await fixture(t,{remoteCount:count})
    await f.openDialog(); await f.showSignIn()
    const control=f.dialog()?.querySelector<HTMLButtonElement>('[role=switch]')
    assert.equal(Boolean(control),count>0)
    if(control) {assert.equal(control.getAttribute('aria-checked'),'true'); if(optOut) await React.act(async()=>control.click())}
    await f.join(); await f.input('ABCD-2345'); assert.deepEqual(f.enabled,[])
    f.setStatus('consumed'); await f.advance()
    assert.deepEqual(f.enabled,optOut?[]:[true]); assert.ok(f.dialog()?.textContent?.includes((optOut?'doneTitleNamed':'doneRemoteOpenedNamed')+' deviceName=My phone'))
  })
}

test('the device page no longer mounts a pairing card', async t => {
  const f = await fixture(t)
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/services/host': { host: f.host, windowTarget: () => null },
    '@/shared/notify-error': { notifyError: () => {} },
    '@/entities/account/store': { useAuth: f.account },
    './RemoteAccessSection': { RemoteAccessSection: ({ onRead }: { onRead(): void }) => { React.useEffect(onRead, [onRead]); return null } },
    './AddDeviceDialog': { AddDeviceDialog: () => null },
    '@/features/settings/useCloudComputers': { useCloudComputers: () => ({ items: [], machineIds: new Set(), canChange: false }) },
    './CloudComputersSection': { CloudComputersSection: () => null },
    '../ResourceEditor': { ResourceDialog: () => null, ResourceActions: () => null },
    '@monkeyai/ui/components/button': { Button: () => null },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
  })
  const { DeviceDirectorySection } = loader.load(loader.source('pages/settings/sections/DeviceDirectorySection.tsx'))
  const node = document.createElement('div')
  document.body.append(node)
  const root = createRoot(node)
  t.after(async () => { await React.act(async () => root.unmount()); node.remove() })
  await React.act(async () => root.render(React.createElement(DeviceDirectorySection)))
  assert.equal(node.querySelector('[aria-label="settings.pairing.title"]'), null, 'the phone APP card is gone from Devices')
  assert.deepEqual(f.created, [], 'the page no longer creates a pairing on mount')
})

test('the sidebar entry only starts a pairing session when opened', async t => {
  const f = await fixture(t)
  assert.deepEqual(f.created, [], 'nothing is fetched before the user opens the entry')
  await f.openDialog()
  assert.deepEqual(f.created, ['pair-1'])
  assert.ok(f.dialog())
  // 第一步只有下载码。
  assert.ok(f.dialog()?.querySelector('[aria-label="settings.pairing.downloadQrLabel"] svg'))
  assert.equal(f.dialog()?.querySelector('[aria-label="settings.pairing.qrLabel"]'), null)
})

test('the dialog is a two-step wizard: download QR first, sign-in QR only after confirming the app', async t => {
  const f = await fixture(t)
  await f.openDialog()
  const dialog = () => f.dialog()!
  const signInQr = () => dialog().querySelector('[aria-label="settings.pairing.qrLabel"]')
  // 两个步骤的编号与标题始终保留，只控制内容展开。
  assert.equal(dialog().querySelectorAll('ol li').length, 2)
  assert.ok(dialog().textContent?.includes('settings.pairing.downloadTitle'))
  assert.ok(dialog().textContent?.includes('settings.pairing.quickSignIn'))
  assert.equal(signInQr(), null, 'the sign-in QR stays hidden before the user confirms the install')
  // 收起的步骤正文仍在 DOM 中。编号、连线和按钮也可能带 aria-hidden。
  const collapsed = () => dialog().querySelectorAll('ol li [aria-hidden="true"] p')
  assert.equal(collapsed().length, 1, 'only one step is collapsed at a time')
  assert.ok(collapsed()[0].textContent?.includes('settings.pairing.introduction'), 'step 2 content stays collapsed')

  await f.showSignIn()
  const expected = document.createElement('div')
  expected.innerHTML = pairingQrSvg(f.session('pair-1').qrPayload, 136)
  assert.equal(signInQr()!.innerHTML, expected.innerHTML, 'step 2 renders the sign-in QR as a monkeyai-mobile:// link')
  assert.equal(dialog().querySelector('[aria-label="settings.pairing.downloadQrLabel"]'), null, 'step 1 folds away')
  assert.ok(dialog().textContent?.includes('settings.pairing.downloadTitle'), 'step 1 keeps its title')
  assert.equal(collapsed().length, 1, 'step 1 collapses as step 2 expands')
  assert.ok(collapsed()[0].textContent?.includes('settings.pairing.downloadFromLink'), 'the folded step still identifies the download link')
  assert.ok(dialog().querySelector('[data-testid="pairing-countdown"]'))
})

test('the download step links to the official page', async t => {
  const f = await fixture(t)
  await f.openDialog()
  assert.equal(MOBILE_APP_DOWNLOAD_URL, 'https://work.baizhi.cloud/#clients')
  const link = f.dialog()!.querySelector<HTMLAnchorElement>('a')!
  assert.equal(link.href, MOBILE_APP_DOWNLOAD_URL)
  await React.act(async () => link.click())
  assert.deepEqual(f.external, [MOBILE_APP_DOWNLOAD_URL])
})

test('a scanned phone opens the code form and success waits for the phone to consume it', async t => {
  const confirmation = deferred<void>()
  const f = await fixture(t, { approve: () => confirmation.promise })
  await f.openDialog()
  await f.showSignIn()
  await f.join()
  assert.ok(f.dialog()?.querySelector('[role=textbox]'))
  // 输码阶段只有输入框 + 一行居中的设备名，不再重复长句说明。
  assert.equal(f.dialog()?.querySelectorAll('p').length, 1)
  assert.equal(f.dialog()?.querySelector('p')?.textContent, 'My phone · iOS')
  assert.equal(f.button('settings.pairing.confirm')?.disabled, true)
  await f.input('abcd2efg')
  assert.equal(f.digits(), 'ABCD2EFG')
  await f.click('settings.pairing.confirm')
  await f.click('settings.pairing.confirm')
  assert.deepEqual(f.approved, [{ id: 'pair-1', code: 'ABCD-2EFG' }])
  await React.act(async () => confirmation.resolve())
  assert.ok(f.dialog()?.textContent?.includes('settings.pairing.waitingPhone'))
  f.setStatus('joined')
  await f.advance()
  assert.ok(!f.dialog()?.querySelector('[role=textbox]'), 'a delayed joined state cannot undo approval')
  f.setStatus('consumed')
  await f.advance()
  assert.ok(f.dialog()?.textContent?.includes('settings.pairing.doneTitle'))
  assert.equal(f.dialog()?.querySelector('[role=status]')?.querySelectorAll('p').length, 1, 'success shows only the title below its icon')
  const reads = f.reads()
  await f.advance(120_000)
  assert.equal(f.reads(), reads, 'a completed pairing stops polling')
  assert.equal(f.dialog(), null, 'the success dialog closes itself')
})

test('a delayed approval response preserves a pairing already consumed by the phone', async t => {
  const confirmation = deferred<void>()
  const f = await fixture(t, { approve: () => confirmation.promise })
  await f.openDialog()
  await f.join()
  await f.input('ABCD-2345')
  f.setStatus('consumed')
  await f.advance()
  await React.act(async () => confirmation.resolve())
  assert.ok(f.dialog()?.textContent?.includes('settings.pairing.doneTitle'))
})

test('eight non-editable slots separate two groups of four and automatically submit the eighth character', async t => {
  const f = await fixture(t)
  await f.openDialog()
  await f.join()
  const field = f.dialog()!.querySelector<HTMLElement>('[role=textbox]')!
  assert.equal(f.dialog()!.querySelectorAll('[data-pairing-code-slot]').length, 8)
  const separator = f.dialog()!.querySelector('[data-pairing-code-separator]')!
  assert.equal(separator.textContent, '-')
  assert.equal(field.getAttribute('contenteditable'), 'false')
  assert.equal(f.dialog()!.querySelector('input, textarea, [contenteditable=true]'), null)
  await f.key('a')
  await f.key('Process', { code: 'KeyB' })
  for (const char of ['c', 'd', '0', '1', '中', '2', '3', '4']) await f.key(char)
  assert.deepEqual(f.approved, [], 'seven characters never submit')
  await f.key('Enter')
  assert.deepEqual(f.approved, [], 'Enter cannot submit an incomplete code')
  await f.key('5')
  assert.deepEqual(f.approved, [{ id: 'pair-1', code: 'ABCD-2345' }])
})

test('eight-slot editing supports arrows, delete, backspace, full replacement and formatted paste', async t => {
  const f = await fixture(t)
  await f.openDialog()
  await f.join()
  await f.input('abcd-ef')
  await f.key('ArrowLeft')
  await f.key('2')
  assert.equal(f.digits(), 'ABCDE2')
  await f.key('Backspace')
  await f.key('Backspace')
  assert.equal(f.digits(), 'ABCD')
  await f.key('Home')
  await f.key('Delete')
  assert.equal(f.digits(), 'BCD')
  await f.key('End')
  await f.input('ef')
  assert.equal(f.digits(), 'BCDEF')
  await f.key('a', { metaKey: true })
  await f.key('2')
  assert.equal(f.digits(), '2')
  await f.key('a', { ctrlKey: true })
  await f.key('Backspace')
  assert.equal(f.digits(), '')
  assert.equal(f.button('settings.pairing.confirm')?.disabled, true)
})

test('pasting a localized code accepts separators but never submits a truncated or altered code', async t => {
  const f = await fixture(t)
  await f.openDialog()
  await f.join()
  await f.input('ＡＢ')
  for (const pasted of ['ABCD-23456', 'ABCD-02345', 'Code: ABCD-2345', 'ABCD-②345']) {
    await f.input(pasted)
    assert.equal(f.digits(), 'AB')
    assert.deepEqual(f.approved, [])
  }
  await f.input('\u200eＡＢＣＤ‑٢۳４５\u200e')
  assert.deepEqual(f.approved, [{ id: 'pair-1', code: 'ABCD-2345' }])
})

test('submitting locks all eight slots and a rejected code clears them for another attempt', async t => {
  const pending = deferred<void>()
  let first = true
  const f = await fixture(t, { approve: async () => { if (first) { first = false; await pending.promise; throw new Error('invalid_user_code') } } })
  await f.openDialog()
  await f.join()
  await f.input('ABCD-EFGH')
  await f.click('settings.pairing.confirm')
  assert.equal(f.dialog()!.querySelector('[role=textbox]')?.getAttribute('aria-disabled'), 'true')
  await React.act(async () => pending.resolve())
  assert.equal(f.digits(), '')
  assert.equal(f.dialog()!.querySelector('[role=textbox]')?.getAttribute('aria-invalid'), 'true')
  await f.input('WXYZ-2345')
  assert.deepEqual(f.approved.map(value => value.code), ['ABCD-EFGH', 'WXYZ-2345'])
})

test('an unscanned QR code refreshes at half its lifetime without a manual refresh button', async t => {
  const f = await fixture(t)
  await f.openDialog()
  await f.showSignIn()
  const first = f.dialog()!.querySelector('[aria-label="settings.pairing.qrLabel"]')?.innerHTML
  assert.equal(f.button('settings.pairing.refresh'), undefined)
  await f.advance(29_000)
  assert.deepEqual(f.created, ['pair-1'])
  await f.advance(1000)
  assert.deepEqual(f.created, ['pair-1', 'pair-2'])
  assert.deepEqual(f.cancelled, ['pair-1'])
  assert.notEqual(f.dialog()!.querySelector('[aria-label="settings.pairing.qrLabel"]')?.innerHTML, first)
  assert.ok(!f.dialog()!.textContent?.includes('settings.pairing.expiredTitle'))
})

test('a joined phone that never completes times out inside the dialog', async t => {
  const f = await fixture(t)
  await f.openDialog()
  await f.join(3_000)
  await f.advance(4_000)
  assert.ok(f.dialog()?.textContent?.includes('settings.pairing.expiredTitle'))
  const reads = f.reads()
  await f.advance(30_000)
  assert.equal(f.reads(), reads)
  assert.deepEqual(f.created, ['pair-1'], 'an expired joined session is not refreshed behind the dialog')
})

test('closing the dialog keeps an unscanned session for the next visit', async t => {
  const f = await fixture(t)
  await f.openDialog()
  await f.advance(3_000)
  const reads = f.reads()
  assert.ok(reads > 0)
  await f.click('settings.common.close')
  assert.equal(f.dialog(), null)
  assert.deepEqual(f.cancelled, [], 'an unscanned session is kept for reuse')
  await f.advance(10_000)
  assert.equal(f.reads(), reads, 'closing the entry stops polling')
  // 重新打开：复用同一张码，不再向服务端要新码。
  await f.openDialog()
  assert.deepEqual(f.created, ['pair-1'])
  await f.showSignIn()
  const expected = document.createElement('div')
  expected.innerHTML = pairingQrSvg(f.session('pair-1').qrPayload, 136)
  assert.equal(f.dialog()!.querySelector('[aria-label="settings.pairing.qrLabel"]')!.innerHTML, expected.innerHTML)
  await f.advance()
  assert.ok(f.reads() > reads, 'polling resumes on return')
})

test('a cached QR code past its half-life is replaced on return', async t => {
  const f = await fixture(t)
  await f.openDialog()
  await f.click('settings.common.close')
  await f.advance(31_000)
  await f.openDialog()
  assert.deepEqual(f.created, ['pair-1', 'pair-2'])
})

test('Switching steps keeps the session and a scanned phone is never cached', async t => {
  const f = await fixture(t)
  await f.openDialog()
  await f.showSignIn()
  await f.join()
  await f.click('settings.common.close')
  assert.deepEqual(f.cancelled, ['pair-1'])
  await f.openDialog()
  assert.deepEqual(f.created, ['pair-1', 'pair-2'])
  assert.equal(f.dialog()?.querySelector('[role=textbox]'), null, 'a new session starts at step 1')
})

test('桌面在十语间切换时保留扫码会话、配对码、错误及远程访问选择', async t => {
  const languages = DESKTOP_LOCALES.map(item => item.value)
  const locale = await initTestI18n(...languages)
  const pending = deferred<void>()
  let attempts = 0
  const f = await fixture(t, { locale, remoteCount: 1, approve: async () => {
    if (++attempts === 1) {
      await pending.promise
      throw new Error("Error invoking remote method 'pairing:approve': Error: invalid_user_code")
    }
  } })
  await f.openDialog()
  await f.showSignIn()
  const qr = f.dialog()!.querySelector('[role=img]')!
  const svg = qr.innerHTML
  for (const language of languages) {
    await React.act(async () => { await locale.changeLanguage(language) })
    assert.equal(qr.getAttribute('aria-label'), locale.t('settings.pairing.qrLabel'))
    assert.equal(qr.innerHTML, svg)
    assert.equal(f.dialog()!.querySelector('[data-testid=pairing-countdown]')!.textContent, locale.t('settings.pairing.qrCountdown', { seconds: 29 }))
  }
  await f.join()
  const field = f.dialog()!.querySelector<HTMLElement>('[role=textbox]')!
  const hint = document.getElementById(field.getAttribute('aria-labelledby')!)!
  const control = f.dialog()!.querySelector<HTMLButtonElement>('[role=switch]')!
  await React.act(async () => control.click())
  await f.input('ＡＢ')
  await f.key('Ｃ')
  for (const language of languages) {
    await React.act(async () => { await locale.changeLanguage(language) })
    assert.equal(document.activeElement, field)
    assert.equal(field.dir, 'ltr')
    assert.equal(hint.textContent, locale.t('settings.pairing.codeHint'))
    assert.equal(f.digits(), 'ABC')
  }
  assert.equal(f.approved.length, 0)
  await f.input('Ｄ-٢۳４５')
  assert.equal(control.disabled, true)
  await React.act(async () => pending.resolve())
  for (const language of languages) {
    await React.act(async () => { await locale.changeLanguage(language) })
    assert.equal(f.dialog()!.querySelector('[role=alert]')?.textContent, locale.t('settings.pairing.codeMismatch'))
    assert.equal(f.digits(), '')
    assert.equal(control.getAttribute('aria-checked'), 'false')
  }
  await f.input('WXYZ-6789')
  assert.equal(f.dialog()!.querySelector('[role=status]')?.textContent, locale.t('settings.pairing.waitingPhone'))
  assert.equal(f.dialog()!.textContent?.includes(locale.t('settings.pairing.codeHint')), false)
  f.setStatus('consumed')
  await f.advance()
  assert.equal(f.dialog()!.querySelector('[role=status]')?.textContent, locale.t('settings.pairing.doneTitleNamed', { deviceName: 'My phone' }))
  assert.deepEqual(f.created, ['pair-1'])
  assert.deepEqual(f.approved.map(item => item.code), ['ABCD-2345', 'WXYZ-6789'])
  assert.deepEqual(f.enabled, [])
})

test('失效的配对码停止接受输入，重新打开后创建新码', async t => {
  const f = await fixture(t, { approve: async () => { throw new Error('too_many_attempts') } })
  await f.openDialog()
  await f.join()
  await f.input('ABCD-2345')
  assert.equal(f.dialog()!.querySelector('[role=alert]')?.textContent, 'settings.pairing.attemptsExceeded')
  assert.equal(f.dialog()!.querySelector('[role=textbox]'), null)
  assert.equal(f.button('settings.pairing.confirm'), undefined)
  assert.doesNotMatch(f.dialog()!.textContent!, /codeHint/)
  await f.click('settings.common.close')
  await f.openDialog()
  assert.deepEqual(f.created, ['pair-1', 'pair-2'])
})

test('未确认的批准结果提示先检查手机，保留重试入口并隐藏原始错误', async t => {
  const f = await fixture(t, { approve: async () => { throw new Error('private upstream diagnostic') } })
  await f.openDialog()
  await f.join()
  await f.input('ABCD-2345')
  assert.equal(f.dialog()!.querySelector('[role=alert]')?.textContent, 'settings.pairing.verifyUnavailable')
  assert.doesNotMatch(f.dialog()!.textContent!, /private upstream/)
  assert.equal(f.digits(), '')
  assert.ok(f.dialog()!.querySelector('[role=textbox]'))
  assert.equal(f.approved.length, 1)
})

test('a host without the pairing capability hides the entry', async t => {
  const f = await fixture(t, { supported: false })
  assert.equal(f.button('nav.phonePairing'), undefined)
  assert.deepEqual(f.created, [])
})

test('StrictMode disposes its first creation and Escape closes the dialog', async t => {
  const f = await fixture(t, { strict: true })
  await f.openDialog()
  assert.deepEqual(f.created, ['pair-1', 'pair-2'])
  assert.deepEqual(f.cancelled, ['pair-1'])
  await React.act(async () => f.dialog()!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(f.dialog(), null)
})

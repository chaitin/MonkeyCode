/**
 * [INPUT]: 依赖真实设备页、配对分区与弹窗、React DOM、可控宿主和时钟。
 * [OUTPUT]: 验证手机入口位于设备列表之后、二维码半程换新、八格键盘/粘贴输入、成功/超时及迟到回应隔离。
 * [POS]: 手机 APP 配对交互回归；控件原语替换为 DOM，不调用真实账号或手机服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create as createStore } from 'zustand'
import type { PairingHost, PairingSession, PairingStatus } from '@monkeyai/host-bridge'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { pairingQrSvg } from '../src/pages/settings/sections/pairing-qr.ts'
import { MOBILE_APP_DOWNLOAD_URL } from '../src/shared/links.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

async function fixture(t: TestContext, options: { directory?: boolean; remote?: boolean; supported?: boolean; strict?: boolean; create?: PairingHost['create']; approve?: PairingHost['approve'] } = {}) {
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
  const host = { pairing: options.supported === false ? undefined : pairing, devices: { list: async () => ({ supported: true, devices: [] }) }, openExternal: async (url: string) => { external.push(url) } }
  const Plain = ({ children, className }: React.PropsWithChildren<{ className?: string }>) => React.createElement('div', { className }, children)
  const DialogContext = React.createContext<(() => void) | null>(null)
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => React.createElement('svg', { 'aria-hidden': true }) },
    '@hugeicons/core-free-icons': {},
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
    '@monkeyai/ui/components/dialog': {
      Dialog: ({ open, children, onOpenChange }: React.PropsWithChildren<{ open: boolean; onOpenChange(value: boolean): void }>) => open ? React.createElement(DialogContext.Provider, { value: () => onOpenChange(false) }, React.createElement('div', { role: 'dialog', onKeyDown: (event: React.KeyboardEvent) => { if (event.key === 'Escape') onOpenChange(false) } }, children)) : null,
      DialogContent: ({ children, closeLabel }: React.PropsWithChildren<{ closeLabel: string }>) => {
        const close = React.useContext(DialogContext)
        return React.createElement('div', null, children, React.createElement('button', { 'aria-label': closeLabel, onClick: () => close?.() }))
      },
      DialogHeader: Plain, DialogTitle: Plain, DialogDescription: Plain, DialogFooter: Plain,
    },
  })
  const navigation = loader.load(loader.source('features/settings/sections.ts')).SETTINGS_SECTIONS as { id: string }[]
  assert.ok(!navigation.some(section => section.id === 'pairing'), 'phone pairing is part of Devices, not a separate settings item')
  const name = options.directory ? 'DeviceDirectorySection' : 'PhonePairingSection'
  const View = loader.load(loader.source(`pages/settings/sections/${name}.tsx`))[name]
  const node = document.createElement('div'); document.body.append(node)
  const root = createRoot(node)
  const rerender = async () => { await React.act(async () => root.render(React.createElement(options.strict ? React.StrictMode : React.Fragment, null, React.createElement(View)))) }
  await rerender()
  t.after(async () => { await React.act(async () => root.unmount()); node.remove() })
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
  const key = async (value: string, options: KeyboardEventInit = {}) => {
    const field = node.querySelector<HTMLElement>('[role=textbox]')!
    assert.ok(field)
    await React.act(async () => field.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...options })))
  }
  const digits = () => [...node.querySelectorAll('[data-pairing-code-slot]')].map(slot => slot.textContent).join('')
  return { node, host, external, rerender, account, created, cancelled, approved, reads: () => reads, session, pairing, button, click, advance, input, key, digits, setStatus: (next: PairingStatus['status'], deadline = expiresAt) => { status = next; expiresAt = deadline }, deferStatus: (promise: Promise<PairingStatus>) => { pendingStatus = promise } }
}

test('phone pairing follows the device list and starts only when requested', async t => {
  const f = await fixture(t, { directory: true })
  assert.deepEqual([...f.node.querySelectorAll('section')].map(section => section.getAttribute('aria-label')), ['settings.remoteAccess.thisComputer', 'settings.devices.otherDevices', 'settings.pairing.title'])
  assert.deepEqual(f.created, [])
  assert.equal(f.node.querySelector('[role=dialog]'), null)
  await f.click('settings.pairing.start')
  assert.deepEqual(f.created, ['pair-1'])
  assert.ok(f.node.querySelector('[role=dialog] [aria-label="settings.pairing.qrLabel"] svg'))
  await f.click('settings.common.close')
  assert.deepEqual(f.cancelled, ['pair-1'])
  const reads = f.reads()
  await f.advance(90_000)
  assert.equal(f.reads(), reads)
  assert.equal(f.node.querySelector('[role=dialog]'), null)
})

test('mobile app download shows its QR inline above sign-in without a download button, dialog or pairing request', async t => {
  const f = await fixture(t)
  const text = f.node.textContent ?? ''
  assert.ok(text.indexOf('settings.pairing.downloadTitle') < text.indexOf('settings.pairing.quickSignIn'))
  assert.equal(MOBILE_APP_DOWNLOAD_URL, 'https://work.baizhi.cloud/#clients')
  const link = f.node.querySelector<HTMLAnchorElement>('a')!
  assert.equal(link.href, MOBILE_APP_DOWNLOAD_URL)
  await React.act(async () => link.click())
  assert.deepEqual(f.external, [MOBILE_APP_DOWNLOAD_URL])
  assert.equal(f.button('settings.pairing.download'), undefined)
  assert.equal(f.node.querySelector('[role=dialog]'), null)
  const qr = f.node.querySelector('[aria-label="settings.pairing.downloadQrLabel"]')
  assert.ok(qr)
  assert.ok(qr.querySelector('svg'))
  const expected = document.createElement('div')
  expected.innerHTML = pairingQrSvg('https://work.baizhi.cloud/#clients', 64)
  assert.equal(qr.innerHTML, expected.innerHTML)
  assert.equal(f.node.querySelector('[aria-label="settings.pairing.qrLabel"]'), null)
  await f.advance(90_000)
  assert.deepEqual(f.created, [])
  assert.equal(f.reads(), 0)
  assert.equal(f.node.querySelector('[role=dialog]'), null)
  await f.click('settings.pairing.start')
  assert.deepEqual(f.created, ['pair-1'])
})

test('QR creation failure explains that the server needs updating instead of exposing the request error', async t => {
  const f = await fixture(t, { create: async () => { throw new Error('RequestError: Invalid request') } })
  await f.click('settings.pairing.start')
  const alert = f.node.querySelector('[role=alert]')
  assert.ok(alert)
  assert.ok(alert.textContent?.includes('settings.pairing.unsupportedTitle'))
  assert.ok(alert.textContent?.includes('settings.pairing.updateServer'))
  assert.doesNotMatch(f.node.textContent ?? '', /RequestError|Invalid request/)
  const dialog = f.node.querySelector('[role=dialog]')!
  assert.equal(dialog.querySelectorAll('button').length, 1, 'the close icon is the only action in the failure dialog')
  assert.equal(dialog.querySelector('button')?.textContent, '', 'there is no footer close button')
  const hiddenHeader = dialog.querySelector('.sr-only')
  assert.ok(hiddenHeader?.textContent?.includes('settings.pairing.start'))
  assert.ok(hiddenHeader?.textContent?.includes('settings.pairing.hint'), 'the header is retained only for accessibility')
  await f.advance(60_000)
  assert.equal(f.reads(), 0)
  await f.click('settings.common.close')
  assert.equal(f.node.querySelector('[role=dialog]'), null)
})

test('remote workbenches do not expose the phone entry', async t => {
  const remote = await fixture(t, { directory: true, remote: true })
  assert.equal(remote.button('settings.pairing.start'), undefined)
  assert.deepEqual(remote.created, [])
})

test('a host without the pairing capability keeps the remaining device page usable', async t => {
  const f = await fixture(t, { directory: true, supported: false })
  assert.equal(f.button('settings.pairing.start'), undefined)
  assert.ok(f.node.textContent?.includes('settings.devices.otherDevices'))
})

test('code verification stays in the dialog and reports success only after the phone consumes it', async t => {
  const confirmation = deferred<void>()
  const f = await fixture(t, { approve: () => confirmation.promise })
  await f.click('settings.pairing.start')
  f.setStatus('joined', Date.now() + 90_000)
  await f.advance()
  assert.ok(f.node.querySelector('[role=dialog] [role=textbox]'))
  assert.equal(f.button('settings.pairing.confirm')?.disabled, true)
  await f.input('abcd2efg')
  assert.equal(f.digits(), 'ABCD2EFG')
  await f.click('settings.pairing.confirm')
  await f.click('settings.pairing.confirm')
  assert.deepEqual(f.approved, [{ id: 'pair-1', code: 'ABCD-2EFG' }])
  await React.act(async () => confirmation.resolve())
  assert.ok(f.node.textContent?.includes('settings.pairing.waitingPhone'))
  assert.ok(!f.node.textContent?.includes('settings.pairing.doneTitle'))
  f.setStatus('joined')
  await f.advance()
  assert.equal(f.node.querySelector('[role=textbox]'), null, 'a delayed joined state cannot undo approval')
  f.setStatus('consumed')
  await f.advance()
  assert.ok(f.node.querySelector('[role=dialog]')?.textContent?.includes('settings.pairing.doneTitle'))
  assert.equal(f.node.querySelector('[role=status]')?.querySelectorAll('p').length, 1, 'success shows only the title below its icon')
  const reads = f.reads()
  const creations = f.created.length
  f.host.pairing = { ...f.pairing }
  await f.rerender()
  await f.advance(120_000)
  assert.equal(f.reads(), reads)
  assert.equal(f.created.length, creations, 'neither timers nor a recreated host interface may refresh a completed pairing')
  assert.ok(f.node.textContent?.includes('settings.pairing.doneTitle'))
  assert.ok(!f.node.textContent?.includes('settings.pairing.expiredTitle'))
})

test('eight non-editable slots separate two groups of four and automatically submit the eighth character', async t => {
  const f = await fixture(t)
  await f.click('settings.pairing.start')
  f.setStatus('joined')
  await f.advance()
  const field = f.node.querySelector('[role=textbox]')!
  assert.equal(f.node.querySelectorAll('[data-pairing-code-slot]').length, 8)
  const separator = f.node.querySelector('[data-pairing-code-separator]')!
  assert.equal(separator.textContent, '-')
  assert.equal(separator.previousElementSibling?.hasAttribute('data-pairing-code-slot'), true)
  assert.equal(separator.nextElementSibling?.hasAttribute('data-pairing-code-slot'), true)
  assert.equal(field.getAttribute('contenteditable'), 'false')
  assert.equal(f.node.querySelector('input, textarea, [contenteditable=true]'), null)
  assert.equal(document.activeElement, field)
  await f.key('a')
  await f.key('Process', { code: 'KeyB' })
  for (const key of ['c', 'd', '0', '1', '中', '2', '3', '4']) await f.key(key)
  assert.deepEqual(f.approved, [], 'seven characters never submit')
  await f.key('Enter')
  assert.deepEqual(f.approved, [], 'Enter cannot submit an incomplete code')
  await f.key('5')
  assert.deepEqual(f.approved, [{ id: 'pair-1', code: 'ABCD-2345' }])
})

test('eight-slot editing supports arrows, delete, backspace, full replacement and formatted paste', async t => {
  const f = await fixture(t)
  await f.click('settings.pairing.start')
  f.setStatus('joined')
  await f.advance()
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
  await f.input('ABCD-EF')
  assert.equal(f.digits(), '2ABCDEF')
  await f.key('a', { ctrlKey: true })
  await f.key('Backspace')
  assert.equal(f.digits(), '')
  assert.equal(f.button('settings.pairing.confirm')?.disabled, true)
})

test('submitting locks all eight slots and a rejected code clears them for another attempt', async t => {
  const pending = deferred<void>()
  let first = true
  const f = await fixture(t, { approve: async () => { if (first) { first = false; await pending.promise; throw new Error('invalid_pairing_code') } } })
  await f.click('settings.pairing.start')
  f.setStatus('joined')
  await f.advance()
  await f.input('ABCD-EFGH')
  await f.click('settings.pairing.confirm')
  assert.equal(f.node.querySelector('[role=textbox]')?.getAttribute('aria-disabled'), 'true')
  await f.input('2222-3333')
  await f.key('Backspace')
  assert.equal(f.digits(), 'ABCDEFGH')
  await React.act(async () => pending.resolve())
  assert.equal(f.digits(), '')
  assert.equal(f.node.querySelector('[role=textbox]')?.getAttribute('aria-invalid'), 'true')
  await f.key('z')
  assert.equal(f.digits(), 'Z')
  await f.input('WXYZ-2345')
  assert.deepEqual(f.approved.map(value => value.code), ['ABCD-EFGH', 'WXYZ-2345'])
})

test('timeout stops polling and reopening starts a fresh QR code without a manual refresh button', async t => {
  const f = await fixture(t)
  await f.click('settings.pairing.start')
  assert.equal(f.button('settings.pairing.refresh'), undefined)
  f.setStatus('expired')
  await f.advance()
  assert.ok(f.node.querySelector('[role=dialog]')?.textContent?.includes('settings.pairing.expiredTitle'))
  assert.equal(f.node.querySelector('[aria-label="settings.pairing.qrLabel"]'), null)
  const reads = f.reads()
  await f.advance(30_000)
  assert.equal(f.reads(), reads)
  assert.equal(f.button('settings.pairing.refresh'), undefined)
  await f.click('settings.common.close')
  await f.click('settings.pairing.start')
  assert.deepEqual(f.cancelled, ['pair-1'])
  assert.deepEqual(f.created, ['pair-1', 'pair-2'])
  assert.ok(f.node.querySelector('[aria-label="settings.pairing.qrLabel"]'))
})

test('an unscanned QR code refreshes at half its lifetime without displaying extra QR instructions', async t => {
  const f = await fixture(t)
  await f.click('settings.pairing.start')
  const first = f.node.querySelector('[aria-label="settings.pairing.qrLabel"]')?.innerHTML
  assert.doesNotMatch(f.node.textContent ?? '', /settings\.pairing\.(scan|copyLink|remaining)/)
  await f.advance(29_000)
  assert.deepEqual(f.created, ['pair-1'])
  await f.advance(1000)
  assert.deepEqual(f.created, ['pair-1', 'pair-2'])
  assert.deepEqual(f.cancelled, ['pair-1'])
  assert.notEqual(f.node.querySelector('[aria-label="settings.pairing.qrLabel"]')?.innerHTML, first)
  assert.ok(!f.node.textContent?.includes('settings.pairing.expiredTitle'))
  await f.advance(30_000)
  assert.deepEqual(f.created, ['pair-1', 'pair-2', 'pair-3'])
})

test('the half-life refresh checks for a newly joined phone before replacing its QR code', async t => {
  const f = await fixture(t)
  await f.click('settings.pairing.start')
  await f.advance(29_000)
  f.setStatus('joined', Date.now() + 60_000)
  await f.advance(1000)
  assert.deepEqual(f.created, ['pair-1'])
  assert.deepEqual(f.cancelled, [])
  assert.ok(f.node.querySelector('[role=textbox]'))
  await f.advance(30_000)
  assert.deepEqual(f.created, ['pair-1'], 'typing a pairing code never starts another session')
})

test('joining extends the deadline and a phone that never completes still times out', async t => {
  const f = await fixture(t)
  await f.click('settings.pairing.start')
  const extended = Date.now() + 120_000
  f.setStatus('joined', extended)
  await f.advance()
  await f.advance(60_000)
  assert.ok(f.node.querySelector('[role=textbox]'), 'the original QR deadline does not expire a joined phone')
  await f.input('ABCD-EFGH')
  await f.advance(60_000)
  assert.ok(f.node.textContent?.includes('settings.pairing.expiredTitle'))
})

test('closing during creation disposes the late session and never reopens the dialog', async t => {
  const pending = deferred<PairingSession>()
  const f = await fixture(t, { create: () => pending.promise })
  await f.click('settings.pairing.start')
  await f.click('settings.common.close')
  await React.act(async () => pending.resolve(f.session('late-session')))
  assert.deepEqual(f.cancelled, ['late-session'])
  assert.equal(f.node.querySelector('[role=dialog]'), null)
  await f.advance()
  assert.equal(f.reads(), 0)
})

test('switching accounts closes the dialog and ignores an in-flight status response', async t => {
  const f = await fixture(t, { directory: true })
  await f.click('settings.pairing.start')
  const pending = deferred<PairingStatus>()
  f.deferStatus(pending.promise)
  await f.advance()
  await React.act(async () => f.account.setState({ account: { id: 'account-b', user: { id: 'account-b' }, server: { url: 'https://other.test' } } }))
  await React.act(async () => pending.resolve({ pairingId: 'pair-1', status: 'consumed', expiresAt: new Date(Date.now() + 60_000).toISOString() }))
  assert.equal(f.node.querySelector('[role=dialog]'), null)
  assert.deepEqual(f.cancelled, ['pair-1'])
  const reads = f.reads()
  await f.advance(60_000)
  assert.equal(f.reads(), reads)
})

test('StrictMode disposes its first creation and Escape cancels the active session', async t => {
  const f = await fixture(t, { strict: true })
  await f.click('settings.pairing.start')
  assert.deepEqual(f.created, ['pair-1', 'pair-2'])
  assert.deepEqual(f.cancelled, ['pair-1'])
  await React.act(async () => f.node.querySelector('[role=dialog]')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.deepEqual(f.cancelled, ['pair-1', 'pair-2'])
  assert.equal(f.node.querySelector('[role=dialog]'), null)
})

/**
 * [INPUT]: 依赖真实远程设置组件、React DOM 和宿主状态替身。
 * [OUTPUT]: 验证开关请求、通知重读和迟到响应隔离；远程设备页不得调用本机访问接口。
 * [POS]: 设置页的异步身份边界回归；控件原语只替换为原生表单元素。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import type { DeviceTarget, RemoteServiceStatus } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

function state(enabled: boolean, phase: RemoteServiceStatus['phase'] = enabled ? 'online' : 'disabled'): RemoteServiceStatus {
  return { phase, supported: true, device: { identity: { serverId: 'server', userId: 'user', machineId: 'machine' }, publicKey: 'public', enabled, pendingRevoke: false, generation: 1, registrationVersion: 1, grantVersion: 1 } }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

async function fixture(t: import('node:test').TestContext, initial = state(false), options: { directory?: boolean; target?: DeviceTarget | null; listError?: string } = {}) {
  let logouts = 0
  const account = create(() => ({ account: { id: 'account-a', server: { url: 'https://server.test' } }, logout: async () => { logouts++ } }))
  const listeners = new Set<() => void>()
  const writes: boolean[] = []
  let statusReads = 0, directoryReads = 0
  let value = initial
  const host = { devices: {
    target: async () => options.target ?? null,
    list: async () => { directoryReads++; if (options.listError) throw new Error(options.listError); return { supported: true, devices: [] } },
    open: async () => {},
  }, remoteAccess: {
    status: async (_refresh?: boolean): Promise<RemoteServiceStatus> => { statusReads++; return value },
    setEnabled: async (enabled: boolean): Promise<RemoteServiceStatus> => { writes.push(enabled); value = state(enabled); return value },
    onChanged: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  } }
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ close: () => {} }) },
    '@monkeyai/host-bridge': { getHost: () => host },
    '@/services/host': { host, windowTarget: () => options.target ?? null },
    '@/entities/account/store': { useAuth: account },
    '@/shared/errors': { errorMessage: (error: unknown) => error instanceof Error ? error.message : String(error) },
    '@/shared/notify-error': { notifyError: () => {} },
    '@monkeyai/ui/components/button': { Button: ({ children, variant: _variant, size: _size, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/checkbox': { Checkbox: ({ checked, disabled, onCheckedChange }: { checked: boolean; disabled: boolean; onCheckedChange: (value: boolean) => void }) => React.createElement('button', { role: 'checkbox', 'aria-checked': checked, disabled, onClick: () => onCheckedChange(!checked) }) },
  })
  const component = options.directory ? 'DeviceDirectorySection' : 'RemoteAccessSection'
  const View = loader.load(loader.source(`pages/settings/sections/${component}.tsx`))[component]
  const node = document.createElement('div'); document.body.append(node)
  const root = createRoot(node)
  await React.act(async () => { root.render(React.createElement(React.StrictMode, null, React.createElement(View))) })
  t.after(async () => { await React.act(async () => root.unmount()); node.remove() })
  const checkbox = () => node.querySelector<HTMLButtonElement>('[role=checkbox]')!
  return { node, host, writes, account, listeners, checkbox, reads: () => ({ status: statusReads, directory: directoryReads }), setStatus: (next: RemoteServiceStatus) => { value = next }, logouts: () => logouts }
}

test('remote access settings use the local host and refresh from notifications', async t => {
  const f = await fixture(t)
  assert.equal(f.checkbox().getAttribute('aria-checked'), 'false')
  await React.act(async () => { f.checkbox().click() })
  assert.deepEqual(f.writes, [true])
  assert.equal(f.checkbox().getAttribute('aria-checked'), 'true')
  f.setStatus(state(false))
  await React.act(async () => { f.listeners.forEach(listener => listener()) })
  assert.equal(f.checkbox().getAttribute('aria-checked'), 'false')
})

test('unsupported server cannot be enabled while a saved enable can still be turned off', async t => {
  const unsupported = await fixture(t, { phase: 'unsupported', supported: false })
  assert.equal(unsupported.checkbox().disabled, true)
  const enabled = await fixture(t, { ...state(true, 'error'), supported: false })
  assert.equal(enabled.checkbox().disabled, false)
  await React.act(async () => { enabled.checkbox().click() })
  assert.deepEqual(enabled.writes, [false])
})

test('late status from the previous account cannot enter the new account', async t => {
  const f = await fixture(t)
  const old = deferred<RemoteServiceStatus>()
  f.host.remoteAccess.status = () => old.promise
  await React.act(async () => { f.listeners.forEach(listener => listener()) })
  f.host.remoteAccess.status = async () => state(false)
  await React.act(async () => { f.account.setState({ account: { id: 'account-b', server: { url: 'https://other.test' } } }) })
  await React.act(async () => { old.resolve(state(true)) })
  assert.equal(f.checkbox().getAttribute('aria-checked'), 'false')
  assert.match(f.node.textContent ?? '', /phases.disabled/)
})

test('a remote device settings page never reads or subscribes to local remote access', async t => {
  const target: DeviceTarget = { serverId: 'server', userId: 'user', machineId: 'windows', transport: 'relay', name: 'Windows' }
  const f = await fixture(t, state(false), { directory: true, target })
  assert.match(f.node.textContent ?? '', /remoteSettingsHint name=Windows/)
  assert.equal(f.checkbox(), null)
  assert.deepEqual(f.reads(), { status: 0, directory: 0 })
  assert.equal(f.listeners.size, 0)
  await React.act(async () => { f.account.setState({ account: { id: 'account-b', server: { url: 'https://other.test' } } }) })
  assert.deepEqual(f.reads(), { status: 0, directory: 0 })
  assert.equal(f.listeners.size, 0)
})

test('a local device settings page still loads the directory and local access switch', async t => {
  const f = await fixture(t, state(false), { directory: true })
  assert.ok(f.reads().status > 0)
  assert.ok(f.reads().directory > 0)
  assert.equal(f.listeners.size, 1)
  assert.equal(f.checkbox().getAttribute('aria-checked'), 'false')
  await React.act(async () => { f.checkbox().click() })
  assert.deepEqual(f.writes, [true])
})

test('a login without remote access permission offers to sign out and in again', async t => {
  const denied = await fixture(t, { ...state(false, 'error'), reason: 'permission_denied' })
  assert.match(denied.node.textContent ?? '', /reasons\.permission_denied/)
  const relogin = [...denied.node.querySelectorAll('button')].find(button => button.textContent === 'settings.remoteAccess.relogin')!
  await React.act(async () => { relogin.click() })
  assert.equal(denied.logouts(), 1)
  const other = await fixture(t, { ...state(false, 'error'), reason: 'device_revoked' })
  assert.equal([...other.node.querySelectorAll('button')].some(button => button.textContent === 'settings.remoteAccess.relogin'), false)
  const unknown = await fixture(t, { ...state(false, 'error'), reason: 'device_binding_failed' })
  assert.match(unknown.node.textContent ?? '', /settings\.remoteAccess\.failedWithCode code=device_binding_failed/)
})

test('device list failures name a known reason and stay generic otherwise', async t => {
  const denied = await fixture(t, state(false), { directory: true, listError: 'permission_denied' })
  assert.match(denied.node.textContent ?? '', /settings\.remoteAccess\.reasons\.permission_denied/)
  const unknown = await fixture(t, state(false), { directory: true, listError: 'invalid_device_directory' })
  assert.match(unknown.node.textContent ?? '', /settings\.devices\.failedWithCode code=invalid_device_directory/)
  const generic = await fixture(t, state(false), { directory: true, listError: 'Invalid request' })
  assert.match(generic.node.textContent ?? '', /settings\.devices\.failed(?! code)/)
  assert.doesNotMatch(generic.node.textContent ?? '', /reasons\.Invalid|failedWithCode/)
})

/**
 * [INPUT]: 依赖真实远程设置组件、React DOM、账号 RPC 与宿主状态替身。
 * [OUTPUT]: 验证本机开关名称、确认状态与连接说明，以及十语下的本机撤销和服务端同步结果。验证首次云目录失败、独立 runtime 标签按架构查询、迟到结果丢弃和升级命令复制。覆盖读取失败、撤销恢复、凭据重读、账号隔离、设备列表操作及仅远程行可删除。
 * [POS]: 设置页的异步身份边界回归。使用真实开关，目录按钮和菜单用原生按钮替代。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type { i18n as I18n } from 'i18next'
import { create } from 'zustand'
import type { RuntimeInstallArch } from '@monkeyai/host-bridge'
import type { DeviceDirectory, DeviceTarget, RemoteServiceStatus } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'
import { DESKTOP_LOCALES } from '../../../packages/protocol/src/desktop-locale.ts'

const dom = createMarkdownDom()
window.PointerEvent ??= window.MouseEvent as typeof PointerEvent
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

test('the switch has a stable label and one instruction that follows the confirmed state', async t => {
  const f = await fixture(t)
  const toggle = f.toggle()
  const label = f.node.querySelector('label')!
  const name = document.getElementById(toggle.getAttribute('aria-labelledby')!)
  const hint = document.getElementById(toggle.getAttribute('aria-describedby')!)
  assert.equal(label.control, toggle)
  assert.equal(name?.textContent, 'settings.remoteAccess.allow')
  assert.equal(hint?.textContent, 'settings.remoteAccess.purpose')
  assert.equal(f.node.textContent, name.textContent + hint.textContent)

  await React.act(async () => { label.click() })
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
  assert.equal(hint.textContent, 'settings.remoteAccess.connectHint')
  assert.equal(f.node.textContent, name.textContent + hint.textContent)

  await React.act(async () => { toggle.click() })
  assert.equal(hint.textContent, 'settings.remoteAccess.purpose')
  assert.deepEqual(f.writes, [true, false])
})

function state(enabled: boolean, phase: RemoteServiceStatus['phase'] = enabled ? 'online' : 'disabled'): RemoteServiceStatus {
  return { phase, supported: true, device: { identity: { serverId: 'server', userId: 'user', machineId: 'machine' }, publicKey: 'public', enabled, pendingRevoke: false, generation: 1, registrationVersion: 1, grantVersion: 1 } }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

async function fixture(t: import('node:test').TestContext, initial = state(false), options: { locale?: I18n; directory?: boolean; target?: DeviceTarget | null; listError?: string; readDirectory?: () => Promise<DeviceDirectory>; runtimeRelease?: (arch: RuntimeInstallArch) => Promise<string | null>; devices?: DeviceDirectory['devices']; cloudMachineIds?: string[]; requestAccount?: (method: string) => Promise<unknown>; classifying?: (refreshKey: number) => boolean; indexError?: (refreshKey: number) => boolean; readStatus?: () => Promise<RemoteServiceStatus> } = {}) {
  let logouts = 0
  const reauth: string[] = []
  const account = create(() => ({ account: { id: 'account-a', user: { id: 'account-a' }, server: { url: 'https://server.test' } }, logout: async () => { logouts++ } }))
  const listeners = new Set<() => void>()
  const writes: boolean[] = []
  const opens: { machineId: string; options?: { newWindow?: boolean } }[] = []
  let settingsCloses = 0
  let statusReads = 0, directoryReads = 0
  let value = initial
  const host = { platform: 'darwin', devices: {
    runtimeRelease: options.runtimeRelease ?? (async () => null),
    target: async () => options.target ?? null,
    list: async () => { directoryReads++; if (options.listError) throw new Error(options.listError); if (options.readDirectory) return options.readDirectory(); return { supported: true, devices: options.devices ?? [] } },
    open: async (machineId: string, options?: { newWindow?: boolean }) => { opens.push({ machineId, options }) },
  }, remoteAccess: {
    status: async (_refresh?: boolean): Promise<RemoteServiceStatus> => { statusReads++; return options.readStatus ? options.readStatus() : value },
    setEnabled: async (enabled: boolean): Promise<RemoteServiceStatus> => { writes.push(enabled); value = state(enabled); return value },
    onChanged: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  } }
  const loader = createSourceLoader({
    '@/features/auth/account-recovery': { openReauthentication: (accountId: string) => reauth.push(accountId) },
    './AddDeviceDialog': { AddDeviceDialog: () => null },
    ...(options.requestAccount ? { '@/services/account': { requestAccount: options.requestAccount } } : {
      '@/features/settings/useCloudComputers': { useCloudComputers: (_enabled: boolean, refreshKey: number) => ({ items: [], supported: true, machinesLoading: options.classifying?.(refreshKey), machinesIssue: options.indexError?.(refreshKey) ? { code: 'unavailable', uncertain: false } : null, machineIds: new Set(options.cloudMachineIds), canChange: false }) },
    }),
    './CloudComputersSection': { CloudComputersSection: () => null },
    '../ResourceEditor': { ResourceDialog: () => null, ResourceActions: ({ children }: React.PropsWithChildren) => React.createElement('div', null, children) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    'react-i18next': options.locale ? { useTranslation: () => useTranslation(undefined, { i18n: options.locale }) } : fakeTranslation(),
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ close: () => { settingsCloses++ } }) },
    '@monkeyai/host-bridge': { getHost: () => host },
    '@/services/host': { host, windowTarget: () => options.target ?? null },
    '@/entities/account/store': { useAuth: account },
    '@/shared/errors': { errorMessage: (error: unknown) => error instanceof Error ? error.message : String(error) },
    '@/shared/notify-error': { notifyError: () => {} },
    '@monkeyai/ui/components/button': { Button: ({ children, variant: _variant, size: _size, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenuItem: (props: React.ButtonHTMLAttributes<HTMLButtonElement>) => React.createElement('button', props) },
  })
  const component = options.directory ? 'DeviceDirectorySection' : 'RemoteAccessSection'
  const View = loader.load(loader.source(`pages/settings/sections/${component}.tsx`))[component]
  const node = document.createElement('div'); document.body.append(node)
  const root = createRoot(node)
  await React.act(async () => { root.render(React.createElement(React.StrictMode, null, React.createElement(View))) })
  t.after(async () => { await React.act(async () => root.unmount()); node.remove() })
  const toggle = () => node.querySelector<HTMLButtonElement>('[role=switch]')!
  return { node, host, writes, opens, reauth, settingsCloses: () => settingsCloses, account, listeners, toggle, reads: () => ({ status: statusReads, directory: directoryReads }), setStatus: (next: RemoteServiceStatus) => { value = next }, logouts: () => logouts }
}

test('remote access settings use the local host and refresh from notifications', async t => {
  const f = await fixture(t)
  assert.equal(f.toggle().getAttribute('aria-checked'), 'false')
  await React.act(async () => { f.toggle().click() })
  assert.deepEqual(f.writes, [true])
  assert.equal(f.toggle().getAttribute('aria-checked'), 'true')
  f.setStatus(state(false))
  await React.act(async () => { f.listeners.forEach(listener => listener()) })
  assert.equal(f.toggle().getAttribute('aria-checked'), 'false')
})

test('unsupported server cannot be enabled while a saved enable can still be turned off', async t => {
  const unsupported = await fixture(t, { phase: 'unsupported', supported: false })
  assert.equal(unsupported.toggle(), null)
  assert.match(unsupported.node.textContent ?? '', /settings.remoteAccess.phases.unsupported/)
  const enabled = await fixture(t, { ...state(true, 'error'), supported: false })
  assert.equal(enabled.toggle().disabled, false)
  assert.doesNotMatch(enabled.node.textContent!, /remoteAccess.connectHint/)
  await React.act(async () => { enabled.toggle().click() })
  assert.deepEqual(enabled.writes, [false])
})

test('initial status is pending or unavailable instead of an unchecked switch', async t => {
  const first = deferred<RemoteServiceStatus>()
  const waiting = await fixture(t, state(true), { readStatus: () => first.promise })
  assert.equal(waiting.toggle(), null)
  assert.match(waiting.node.textContent ?? '', /settings.remoteAccess.phases.checking/)
  await React.act(async () => { first.resolve(state(true)) })
  assert.equal(waiting.toggle().getAttribute('aria-checked'), 'true')

  const failed = await fixture(t, state(true), { readStatus: async () => { throw new Error('device_state_unavailable') } })
  assert.equal(failed.toggle(), null)
  assert.match(failed.node.querySelector('[role=alert]')!.textContent!, /device_state_unavailable/)
  assert.deepEqual(failed.writes, [])
})

test('missing device snapshots never report a saved enable as disabled', async t => {
  const f = await fixture(t, state(true))
  for (const phase of ['idle', 'checking', 'disabled', 'error'] as const) {
    f.setStatus({ phase, supported: false, ...(phase === 'error' ? { reason: 'device_state_unavailable' } : {}) })
    await React.act(async () => { f.listeners.forEach(listener => listener()) })
    assert.equal(f.toggle(), null)
    assert.doesNotMatch(f.node.textContent ?? '', /phases.disabled/)
  }
  f.setStatus(state(true))
  await React.act(async () => { f.listeners.forEach(listener => listener()) })
  assert.equal(f.toggle().getAttribute('aria-checked'), 'true')
  assert.deepEqual(f.writes, [])
})

test('a failed refresh retains the confirmed switch and shows the failure', async t => {
  const f = await fixture(t, state(true))
  f.host.remoteAccess.status = async () => { throw new Error('device_state_unavailable') }
  await React.act(async () => { f.listeners.forEach(listener => listener()) })
  assert.equal(f.toggle().getAttribute('aria-checked'), 'true')
  assert.match(f.node.querySelector('[role=alert]')!.textContent!, /device_state_unavailable/)
  assert.deepEqual(f.writes, [])
})

test('late status from the previous account cannot enter the new account', async t => {
  const f = await fixture(t)
  const old = deferred<RemoteServiceStatus>()
  f.host.remoteAccess.status = () => old.promise
  await React.act(async () => { f.listeners.forEach(listener => listener()) })
  f.host.remoteAccess.status = async () => state(false)
  await React.act(async () => { f.account.setState({ account: { id: 'account-b', user: { id: 'account-b' }, server: { url: 'https://other.test' } } }) })
  await React.act(async () => { old.resolve(state(true)) })
  assert.equal(f.toggle().getAttribute('aria-checked'), 'false')
  assert.equal(f.node.querySelector('[role=status]'), null, 'the switch already communicates the settled off state')
})

test('a remote device settings page never reads or subscribes to local remote access', async t => {
  const target: DeviceTarget = { serverId: 'server', userId: 'user', machineId: 'windows', transport: 'relay', name: 'Windows' }
  const f = await fixture(t, state(false), { directory: true, target })
  assert.match(f.node.textContent ?? '', /remoteSettingsHint name=Windows/)
  assert.equal(f.toggle(), null)
  assert.deepEqual(f.reads(), { status: 0, directory: 0 })
  assert.equal(f.listeners.size, 0)
  await React.act(async () => { f.account.setState({ account: { id: 'account-b', user: { id: 'account-b' }, server: { url: 'https://other.test' } } }) })
  assert.deepEqual(f.reads(), { status: 0, directory: 0 })
  assert.equal(f.listeners.size, 0)
})

test('a local device settings page still loads the directory and local access switch', async t => {
  const f = await fixture(t, state(false), { directory: true })
  assert.ok(f.reads().status > 0)
  assert.ok(f.reads().directory > 0)
  assert.equal(f.listeners.size, 1)
  assert.equal(f.toggle().getAttribute('aria-checked'), 'false')
  await React.act(async () => { f.toggle().click() })
  assert.deepEqual(f.writes, [true])
})

test('directory and access are read together and late results cannot insert above a visible section', async t => {
  const directory = deferred<DeviceDirectory>()
  const status = deferred<RemoteServiceStatus>()
  const f = await fixture(t, state(false), { directory: true, readDirectory: () => directory.promise, readStatus: () => status.promise })
  const others = () => f.node.querySelector('[aria-label="settings.devices.otherDevices"]')
  assert.ok(f.reads().directory && f.reads().status)
  assert.equal(others(), null)
  await React.act(async () => directory.resolve({ supported: true, devices: [] }))
  assert.equal(others(), null)
  await React.act(async () => status.resolve(state(false)))
  const empty = others()?.querySelector('p')
  assert.match(empty?.textContent ?? '', /settings.devices.empty/)

  const next = deferred<DeviceDirectory>()
  f.host.devices.list = () => next.promise
  await React.act(async () => f.node.querySelector<HTMLButtonElement>('[aria-label="settings.remoteAccess.refresh"]')!.click())
  assert.equal(others()?.querySelector('p'), empty)
  await React.act(async () => next.resolve({ supported: true, devices: [] }))
})

test('an empty device directory is shown immediately while cloud identities are loading', async t => {
  const f = await fixture(t, state(false), { directory: true, devices: [], classifying: () => true })
  assert.match(f.node.textContent!, /settings.devices.empty/)
  assert.doesNotMatch(f.node.textContent!, /settings.devices.loading/)
})

test('other devices exclude cloud identities outside the current page, including deleted clouds', async t => {
  const remote: DeviceDirectory['devices'][number] = {
    target: { serverId: 'server', userId: 'user', machineId: 'own-computer', transport: 'relay', name: 'Same name' },
    platform: 'linux', arch: 'amd64', deploymentMode: 'standalone', status: 'online', accessState: 'enabled', executionSupported: true, compatible: true,
  }
  const options = { directory: true, classifying: (key: number) => key === 1, indexError: (key: number) => key >= 2, cloudMachineIds: ['unvisited-cloud', 'deleted-cloud'], devices: [
    remote, { ...remote, target: { ...remote.target, machineId: 'unvisited-cloud' } },
    { ...remote, target: { ...remote.target, machineId: 'deleted-cloud' }, status: 'offline' as const },
  ] }
  const f = await fixture(t, state(false), options)
  assert.equal(f.node.querySelectorAll('[data-device-row="remote"]').length, 1)
  const button = f.node.querySelector<HTMLButtonElement>('button[aria-label^="settings.devices.openNamed"]')!
  await React.act(async () => button.click())
  assert.deepEqual(f.opens, [{ machineId: 'own-computer', options: { newWindow: true } }])
  options.devices = [...options.devices, { ...remote, target: { ...remote.target, machineId: 'unknown', name: 'Unclassified device' } }]
  await React.act(async () => f.node.querySelector<HTMLButtonElement>('[aria-label="settings.remoteAccess.refresh"]')!.click())
  assert.equal(f.node.querySelectorAll('[data-device-row="remote"]').length, 1)
  assert.match(f.node.querySelector('[data-device-row="remote"]')!.textContent!, /Same name/)
  const remove = [...f.node.querySelectorAll('button')].find(button => button.textContent === 'settings.devices.removeAction')!
  assert.equal(remove.disabled, true)
  assert.doesNotMatch(f.node.textContent!, /Unclassified device/)
  await React.act(async () => f.node.querySelector<HTMLButtonElement>('[aria-label="settings.remoteAccess.refresh"]')!.click())
  assert.equal(f.node.querySelectorAll('[data-device-row="remote"]').length, 1)
  assert.equal(button.disabled, true)
  assert.equal(remove.disabled, true)
  assert.match(f.node.querySelector('[role=alert]')?.textContent ?? '', /unavailable/)
  assert.doesNotMatch(f.node.textContent!, /Unclassified device/)
})

test('the first cloud index error hides unclassified devices until retry or explicit unsupported', async t => {
  for (const unsupported of [false, true]) {
    let failing = true
    const queried: RuntimeInstallArch[] = []
    const devices: DeviceDirectory['devices'] = ['cloud', 'own'].map((name, index) => ({
      target: { serverId: 'server', userId: 'user', machineId: name, transport: 'relay', name },
      platform: 'linux', arch: index ? 'amd64' : 'arm64', deploymentMode: 'standalone', runtimeVersion: '1.0.0',
      status: 'online', accessState: 'enabled', executionSupported: true, compatible: true,
    }))
    const f = await fixture(t, state(false), { directory: true, devices, runtimeRelease: async arch => { queried.push(arch); return '1.0.1' },
      requestAccount: async method => {
        if (!method.endsWith('/list')) return { data: { items: [] } }
        if (failing) throw new Error('temporary outage')
        if (unsupported) throw Object.assign(new Error('method not found'), { code: -32601 })
        return { data: { page: 1, page_size: 100, items: [{ machine_id: 'cloud' }] } }
      },
    })
    assert.equal(f.node.querySelectorAll('[data-device-row="remote"]').length, 0)
    assert.match(f.node.querySelector('[role=alert]')?.textContent ?? '', /unavailable/)
    assert.deepEqual(queried, [])
    failing = false
    await React.act(async () => f.node.querySelector<HTMLButtonElement>('[aria-label="settings.remoteAccess.refresh"]')!.click())
    assert.equal(f.node.querySelectorAll('[data-device-row="remote"]').length, unsupported ? 2 : 1)
    assert.deepEqual(queried.sort(), unsupported ? ['arm64', 'x64'] : ['x64'])
  }
})

test('standalone update badges use each Linux architecture once and keep offline or unknown versions distinct', async t => {
  type Device = DeviceDirectory['devices'][number]
  const device = (id: string, runtimeVersion?: string, overrides?: Partial<Device>): Device => ({
    target: { serverId: 'server', userId: 'user', machineId: id, transport: 'relay', name: id },
    deploymentMode: 'standalone', platform: 'linux', arch: 'amd64', status: 'online',
    accessState: 'enabled', executionSupported: true, compatible: true, runtimeVersion, ...overrides,
  })
  const devices = [
    device('online', '26.1125.9'), device('offline', '26.904.1', { arch: 'x64', status: 'offline' }),
    device('same', '26.1125.10'), device('ahead', '26.1125.11'), device('unknown'), device('dev', 'dev'),
    device('arm', '26.1125.1', { arch: 'arm64' }), device('unknown-arch', '26.1125.1', { arch: '386' }),
    device('desktop', '26.1125.1', { deploymentMode: 'desktop_managed' }),
    device('updating', '26.1125.1', { status: 'updating' }),
    device('windows', '26.1125.1', { platform: 'windows' }), device('cloud', '26.1125.1'),
  ]
  const queried: RuntimeInstallArch[] = []
  const arm = deferred<string | null>()
  const f = await fixture(t, state(true), { directory: true, devices, cloudMachineIds: ['cloud'], runtimeRelease: async arch => {
    queried.push(arch)
    return arch === 'x64' ? '26.1125.10' : arm.promise
  } })
  const updates = () => [...f.node.querySelectorAll('[data-device-row="remote"]')]
    .filter(row => row.textContent?.includes('settings.devices.runtimeGuide.label'))
    .map(row => row.querySelector('span[title]:not([role=img])')?.getAttribute('title'))
  assert.deepEqual(queried.sort(), ['arm64', 'x64'])
  assert.deepEqual(updates(), ['online', 'offline'])
  const badges = f.node.querySelectorAll<HTMLButtonElement>('button[title="settings.devices.runtimeGuide.hint version=26.1125.10"]')
  assert.equal(badges.length, 2)
  await React.act(async () => badges[1]!.click())
  const dialog = document.querySelector('[role=dialog]')!
  assert.match(dialog.textContent!, /settings.devices.runtimeGuide.title name=offline/)
  assert.match(dialog.textContent!, /installed=26.904.1 version=26.1125.10/)
  assert.match(dialog.textContent!, /settings.devices.runtimeGuide.manual/)
  assert.match(dialog.textContent!, /settings.devices.runtimeGuide.systemd/)
  assert.match(dialog.textContent!, /settings.devices.runtimeGuide.source/)
  const command = 'sudo monkeyai-runtime upgrade'
  assert.equal(dialog.querySelector('code')?.textContent, command)
  const copied: string[] = []
  let writable = false
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => {
    if (!writable) throw new Error('clipboard unavailable')
    copied.push(text)
  } } })
  t.after(() => Reflect.deleteProperty(navigator, 'clipboard'))
  const copy = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'settings.devices.runtimeGuide.copy')!
  await React.act(async () => copy.click())
  assert.equal(dialog.querySelector('[role=alert]')?.textContent, 'settings.devices.runtimeGuide.copyFailed')
  writable = true
  await React.act(async () => copy.click())
  assert.deepEqual(copied, [command])
  assert.equal(copy.textContent, 'settings.devices.install.copied')
  assert.equal(dialog.querySelector('[role=alert]'), null)
  await React.act(async () => dialog.querySelector<HTMLButtonElement>('[data-slot=dialog-close]')!.click())
  const refreshed: RuntimeInstallArch[] = []
  f.host.devices.runtimeRelease = async arch => {
    refreshed.push(arch)
    if (arch === 'x64') throw Error('release_expired')
    return '26.1125.2'
  }
  await React.act(async () => f.node.querySelector<HTMLButtonElement>('[aria-label="settings.remoteAccess.refresh"]')!.click())
  await React.act(async () => arm.resolve('26.1125.1'))
  assert.deepEqual(refreshed.sort(), ['arm64', 'x64'])
  assert.deepEqual(updates(), ['arm'], 'failed checks clear old badges and late results cannot undo a refresh')
})

test('device settings offer one new-window action per remote device and keep Settings open', async t => {
  const remote: DeviceDirectory['devices'][number] = {
    target: { serverId: 'server', userId: 'user', machineId: 'remote', transport: 'relay', name: 'Remote computer' },
    platform: 'linux', arch: 'amd64', deploymentMode: 'desktop_managed', status: 'online', accessState: 'enabled', executionSupported: true, compatible: true,
  }
  const f = await fixture(t, state(false), { directory: true, devices: [
    { ...remote, target: { ...remote.target, machineId: 'local', transport: 'local', name: 'Local computer' } },
    remote,
    { ...remote, target: { ...remote.target, machineId: 'offline', name: 'Offline computer' }, status: 'offline' },
    { ...remote, target: { ...remote.target, machineId: 'disabled', name: 'Disabled access' }, accessState: 'disabled' },
    { ...remote, target: { ...remote.target, machineId: 'unsupported', name: 'Unsupported computer' }, executionSupported: false },
    { ...remote, target: { ...remote.target, machineId: 'incompatible', name: 'Incompatible computer' }, compatible: false },
  ] })
  const buttons = [...f.node.querySelectorAll<HTMLButtonElement>('button')].filter(button => button.getAttribute('aria-label')?.startsWith('settings.devices.openNamed'))
  assert.equal(buttons.length, 1, 'only the available remote device offers an open action')
  assert.equal(buttons[0].textContent, 'settings.devices.openAction', 'opening has a visible action label')
  const renameButtons = [...f.node.querySelectorAll<HTMLButtonElement>('button')].filter(button => button.textContent === 'settings.devices.rename')
  assert.equal(renameButtons.length, 6)
  const removals = [...f.node.querySelectorAll('button')].filter(button => button.textContent === 'settings.devices.removeAction')
  assert.equal(removals.length, 5)
  assert.ok(removals.every(button => button.closest('[data-device-row="remote"]') && !button.disabled))
  assert.ok(renameButtons.every(button => !button.disabled), 'local and unavailable devices can still be renamed')
  assert.equal(f.node.querySelectorAll('[data-device-row]').length, 6, 'this computer appears once, above the remote list')
  assert.ok(![...f.node.querySelectorAll('button')].some(button => button.textContent === 'settings.devices.openInNewWindow'), 'window placement does not add another user-facing choice')
  assert.equal(buttons[0].disabled, false)
  assert.deepEqual(f.opens, [])

  const opening = deferred<void>()
  const recordOpen = f.host.devices.open
  f.host.devices.open = async (machineId, options) => { await recordOpen(machineId, options); await opening.promise }
  await React.act(async () => buttons[0].click())
  assert.deepEqual(f.opens, [{ machineId: 'remote', options: { newWindow: true } }])
  assert.match(f.node.textContent ?? '', /settings.devices.opening/)
  assert.ok(buttons.every(button => button.disabled), 'opening disables repeated requests')
  await React.act(async () => opening.resolve())
  assert.equal(buttons[0].disabled, false)
  assert.equal(buttons[0].textContent, 'settings.devices.openAction')
  assert.equal(f.settingsCloses(), 0, 'opening a device preserves the settings page')

  f.host.devices.open = async () => { throw new Error('device_offline') }
  await React.act(async () => buttons[0].click())
  assert.match(f.node.querySelector('[role="alert"]')!.textContent!, /device_offline/)
  assert.equal(buttons[0].disabled, false, 'failed opens can be retried')
})

test('a login without remote access permission opens account reauthentication', async t => {
  const denied = await fixture(t, { ...state(false, 'error'), reason: 'permission_denied' })
  assert.match(denied.node.textContent ?? '', /reasons\.permission_denied/)
  const relogin = [...denied.node.querySelectorAll('button')].find(button => button.textContent === 'settings.remoteAccess.relogin')!
  await React.act(async () => { relogin.click() })
  assert.equal(denied.logouts(), 0)
  assert.deepEqual(denied.reauth, ['account-a'])
  const other = await fixture(t, { ...state(false, 'error'), reason: 'device_revoked' })
  assert.equal([...other.node.querySelectorAll('button')].some(button => button.textContent === 'settings.remoteAccess.relogin'), false)
  const unknown = await fixture(t, { ...state(false, 'error'), reason: 'device_binding_failed' })
  assert.match(unknown.node.textContent ?? '', /settings\.remoteAccess\.failedWithCode code=device_binding_failed/)
})

test('a revoked device with a saved enable offers one explicit restore', async t => {
  const f = await fixture(t, { ...state(true, 'error'), reason: 'device_revoked' })
  assert.equal(f.toggle().getAttribute('aria-checked'), 'true')
  assert.deepEqual(f.writes, [])
  const restore = [...f.node.querySelectorAll('button')].find(button => button.textContent === 'settings.remoteAccess.restore')!
  await React.act(async () => { restore.click() })
  assert.deepEqual(f.writes, [true])
})

test('a failed restore shows the attempt error and can be retried directly', async t => {
  const f = await fixture(t, { ...state(true, 'error'), reason: 'device_revoked' })
  let calls = 0
  f.host.remoteAccess.setEnabled = async enabled => {
    assert.equal(enabled, true)
    if (++calls === 1) {
      f.setStatus({ ...state(true, 'error'), reason: 'device_binding_failed', restoreRequired: true })
      throw new Error('device_binding_failed')
    }
    f.setStatus(state(true))
    return state(true)
  }
  const restore = () => [...f.node.querySelectorAll('button')].find(b => b.textContent === 'settings.remoteAccess.restore')
  await React.act(async () => { restore()!.click() })
  assert.match(f.node.querySelector('[role=alert]')!.textContent!, /device_binding_failed/)
  assert.ok(restore(), 'the user can retry without refreshing the page or turning access off')
  await React.act(async () => { restore()!.click() })
  assert.equal(calls, 2)
  assert.equal(restore(), undefined)
})

test('离线关闭远程访问后十语均展示本机已关闭及服务器同步失败，切换语言不会重开访问', async t => {
  const languages = DESKTOP_LOCALES.map(item => item.value)
  const locale = await initTestI18n(...languages)
  const initial = state(false, 'revocation_pending')
  initial.device!.pendingRevoke = true
  const f = await fixture(t, { ...initial, reason: 'authorization_state_unavailable' }, { locale })
  const toggle = f.toggle()
  const reads = f.reads()
  for (const language of languages) {
    await React.act(async () => { await locale.changeLanguage(language) })
    assert.equal(f.node.querySelector('[role=status]')?.textContent, locale.t('settings.remoteAccess.phases.revocation_pending'))
    assert.equal(f.node.querySelector('[role=alert]')?.textContent, locale.t('settings.remoteAccess.reasons.authorization_state_unavailable'))
    assert.equal(toggle.getAttribute('aria-checked'), 'false')
    if (language === 'en-US') assert.match(f.node.textContent!, /You can still run tasks here/)
    if (language === 'zh-TW') assert.match(f.node.textContent!, /仍可在這台電腦上執行任務/)
    if (language === 'de-DE') assert.match(f.node.textContent!, /Fernzugriff auf diesen Computer ist deaktiviert/)
  }
  assert.deepEqual(f.writes, [])
  assert.deepEqual(f.reads(), reads)
})

test('a failed credential handoff can be retried without signing out', async t => {
  const f = await fixture(t, { ...state(true, 'paused'), reason: 'credentials_unavailable' })
  const refreshes: boolean[] = []
  f.host.remoteAccess.status = async refresh => {
    refreshes.push(refresh === true)
    return state(true)
  }
  const retry = [...f.node.querySelectorAll('button')].find(b => b.textContent === 'settings.remoteAccess.retryCredentials')
  assert.ok(retry)
  await React.act(async () => { retry.click() })
  assert.deepEqual(refreshes, [true])
  assert.deepEqual(f.writes, [])
  assert.equal(f.logouts(), 0)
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

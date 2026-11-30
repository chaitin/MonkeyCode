/**
 * [INPUT]: 依赖真实设备接入组件、React DOM、账号 store 与可控宿主目录。
 * [OUTPUT]: 验证完整身份匹配、等待上线与打开工作台两阶段、取消、超时和账号切换后的迟到响应隔离。
 * [POS]: 安装收尾交互回归；不连接真实账号或执行设备。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import { useTranslation } from 'react-i18next'
import type { i18n } from 'i18next'
import { DESKTOP_LOCALES } from '../../../packages/protocol/src/desktop-locale.ts'
import type { DeviceDirectory, RemoteDevice } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())
const serverId = '00000000-0000-4000-8000-000000000001'
const userId = '00000000-0000-4000-8000-000000000002'
const machineId = '00000000-0000-4000-8000-000000000003'
const device: RemoteDevice = { target: { serverId, userId, machineId, transport: 'relay', name: 'Installed server' }, platform: 'linux', arch: 'amd64', deploymentMode: 'standalone', status: 'online', accessState: 'enabled', executionSupported: true, compatible: true }
const directory = (devices: RemoteDevice[]): DeviceDirectory => ({ supported: true, serverId, devices })

async function fixture(t: import('node:test').TestContext, list: () => Promise<DeviceDirectory>, open?: () => Promise<void>, locale?: i18n) {
  const account = create(() => ({ account: { id: 'account-a', user: { id: userId }, server: { url: 'http://server.test' } } }))
  const opened: string[] = [], openOptions: unknown[] = []
  let connected = 0, queries = 0
  const loader = createSourceLoader({
    'react-i18next': locale ? { useTranslation: () => useTranslation(undefined, { i18n: locale }) } : fakeTranslation(),
    '@/entities/account/store': { useAuth: account },
    '@/services/host': { host: { devices: { list: async () => { queries++; return list() }, open: async (id: string, options: unknown) => { opened.push(id); openOptions.push(options); await open?.() } } } },
    '@monkeyai/ui/components/input': { Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => React.createElement('input', props) },
    '@monkeyai/ui/components/button': { Button: ({ children, variant: _variant, size: _size, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => React.createElement('button', props, children) },
  })
  const View = loader.load(loader.source('pages/settings/sections/ConnectInstalledDevice.tsx')).ConnectInstalledDevice
  const node = document.createElement('div'); document.body.append(node)
  const root = createRoot(node)
  await React.act(async () => root.render(React.createElement(View, { onConnected: () => { connected++ } })))
  t.after(async () => { await React.act(async () => root.unmount()); node.remove() })
  const submit = async (value = machineId) => {
    const input = node.querySelector('input')!
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await React.act(async () => node.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
  }
  return { node, root, submit, opened, openOptions, account, connected: () => connected, queries: () => queries }
}

test('installed device opens only the exact account/server/machine target', async t => {
  const other = { ...device, target: { ...device.target, userId: 'another-user' } }
  const f = await fixture(t, async () => directory([other, device]))
  await f.submit(machineId.toUpperCase())
  assert.deepEqual(f.opened, [machineId])
  assert.equal(f.connected(), 1)
  assert.deepEqual(f.openOptions, [{ newWindow: true }])
})

test('invalid IDs and revoked or incompatible devices never request an access ticket', async t => {
  for (const invalid of [null, { ...device, status: 'revoked' as const }, { ...device, compatible: false }]) {
    const f = await fixture(t, async () => directory(invalid ? [invalid] : []))
    await f.submit(invalid ? machineId : 'wrong-id')
    assert.equal(f.opened.length, 0)
    assert.ok(f.node.querySelector('[role=alert]'))
    if (!invalid) assert.equal(f.queries(), 0)
  }
})

test('offline device is opened after it becomes online without choosing another device', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  let online = false
  const f = await fixture(t, async () => directory([{ ...device, status: online ? 'online' : 'offline' }]))
  await f.submit()
  assert.equal(f.opened.length, 0)
  online = true
  await React.act(async () => t.mock.timers.tick(3000))
  assert.deepEqual(f.opened, [machineId])
})

test('waiting ends at the deadline and leaves a retryable explanation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const f = await fixture(t, async () => directory([]))
  await f.submit()
  await React.act(async () => t.mock.timers.tick(60_000))
  assert.equal(f.opened.length, 0)
  assert.match(f.node.textContent ?? '', /settings.devices.install.deviceNotOnline/)
  assert.equal(f.node.querySelector('input')!.disabled, false)
})

test('cancel and account changes discard late directory results', async t => {
  for (const changeAccount of [false, true]) {
    let resolve!: (value: DeviceDirectory) => void
    const f = await fixture(t, () => new Promise(done => { resolve = done }))
    await f.submit()
    await React.act(async () => {
      if (changeAccount) f.account.setState(state => ({ account: { ...state.account, id: 'account-b' } }))
      else [...f.node.querySelectorAll('button')].find(button => button.textContent === 'settings.devices.install.cancelWait')!.click()
    })
    await React.act(async () => resolve(directory([device])))
    assert.equal(f.opened.length, 0)
    assert.equal(f.connected(), 0)
  }
})

test('设备上线后状态改为打开工作台，同一请求完成前不再提供取消等待', async t => {
  let finish!: () => void
  const locale = await initTestI18n(...DESKTOP_LOCALES.map(option => option.value))
  const f = await fixture(t, async () => directory([device]), () => new Promise(resolve => { finish = resolve }), locale)
  await f.submit()
  for (const { value } of DESKTOP_LOCALES) {
    await React.act(async () => { await locale.changeLanguage(value) })
    assert.equal(f.node.querySelector('[role=status]')?.textContent, locale.t('settings.devices.install.openingWorkspace'), value)
    assert.ok(!f.node.textContent?.includes(locale.t('settings.devices.install.cancelWait')), value)
    assert.equal(f.node.querySelector('input')?.value, machineId, value)
  }
  assert.equal(f.queries(), 1)
  assert.deepEqual(f.opened, [machineId])
  assert.equal(f.connected(), 0)
  await React.act(async () => finish())
  assert.equal(f.connected(), 1)
  assert.equal(f.node.querySelector('[role=status]'), null)
})

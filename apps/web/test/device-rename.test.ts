/**
 * [INPUT]: 依赖真实设备列表、保存弹窗、React DOM 与可控账号和宿主。
 * [OUTPUT]: 验证离线改名、UTF-8 输入限制、失败重试、迟到列表与账号切换隔离。
 * [POS]: 设备别名交互回归；只替换宿主和弹窗原语，保存生命周期保持真实。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import type { DeviceDirectory, DeviceIdentity } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())
const identity = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003' }

async function fixture(t: TestContext) {
  const account = create(() => ({ account: { id: 'a', user: { id: identity.userId }, server: { url: 'https://server.test' } } }))
  const directory: DeviceDirectory = { supported: true, serverId: identity.serverId, devices: [{ target: { ...identity, transport: 'relay', name: '旧设备名' }, platform: 'linux', arch: 'amd64', deploymentMode: 'standalone', status: 'offline', accessState: 'revoked', executionSupported: true, compatible: true }] }
  const calls: { target: DeviceIdentity; alias: string }[] = [], notices: string[] = []
  const devices = {
    list: async () => directory,
    rename: async (target: DeviceIdentity, alias: string) => { calls.push({ target, alias }) },
  }
  const Plain = ({ children }: React.PropsWithChildren) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    'sonner': { toast: { success: (text: string) => notices.push(text) } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/entities/account/store': { useAuth: account },
    '@/features/settings/store': { useSettings: () => ({}) },
    '@/services/host': { host: { devices }, windowTarget: () => null },
    './RemoteAccessSection': { RemoteAccessSection: ({ onRead }: { onRead(): void }) => { React.useEffect(onRead, [onRead]); return null } },
    './AddDeviceDialog': { AddDeviceDialog: () => null },
    '@/features/settings/useCloudComputers': { useCloudComputers: () => ({ items: [], machineIds: new Set(), canChange: false }) },
    './CloudComputersSection': { CloudComputersSection: () => null },
    '@monkeyai/ui/components/button': { Button: ({ children, variant: _variant, size: _size, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/input': { Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => React.createElement('input', props) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: Plain, DropdownMenuContent: Plain, DropdownMenuTrigger: ({ render, children }: React.PropsWithChildren<{ render: React.ReactElement }>) => React.cloneElement(render, {}, children), DropdownMenuItem: (props: React.ButtonHTMLAttributes<HTMLButtonElement>) => React.createElement('button', props) },
    '@monkeyai/ui/components/dialog': { Dialog: ({ open, children }: React.PropsWithChildren<{ open: boolean }>) => open ? React.createElement('div', { role: 'dialog' }, children) : null, DialogContent: Plain, DialogHeader: Plain, DialogFooter: Plain, DialogTitle: Plain, DialogDescription: Plain },
  })
  const View = loader.load(loader.source('pages/settings/sections/DeviceDirectorySection.tsx')).DeviceDirectorySection
  const node = document.createElement('div'); document.body.append(node)
  const root = createRoot(node)
  await React.act(async () => root.render(React.createElement(View)))
  t.after(async () => { await React.act(async () => root.unmount()); node.remove() })
  const button = (key: string) => {
    const found = [...node.querySelectorAll('button')].find(value => value.textContent === key || value.getAttribute('aria-label') === key)
    assert.ok(found, `missing button: ${key}`)
    return found
  }
  const click = async (key: string) => { await React.act(async () => button(key).click()) }
  const fill = async (value: string) => {
    const input = node.querySelector('input')!
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
  }
  return { account, devices, node, directory, calls, notices, button, click, fill }
}

test('an offline revoked device can be renamed, and a stale list cannot restore the old name', async t => {
  const f = await fixture(t)
  let finish!: (value: DeviceDirectory) => void
  f.devices.list = () => new Promise(resolve => { finish = resolve })
  await f.click('settings.remoteAccess.refresh')
  await f.click('settings.devices.rename')
  await f.fill('  工作电脑  ')
  await f.click('settings.common.save')
  assert.deepEqual(f.calls, [{ target: identity, alias: '工作电脑' }])
  assert.equal(f.node.querySelector('[role=dialog]'), null)
  await React.act(async () => finish(f.directory))
  assert.match(f.node.textContent ?? '', /工作电脑/)
  assert.doesNotMatch(f.node.textContent ?? '', /旧设备名/)
})

test('Chinese aliases respect the byte limit, and whitespace cannot be saved', async t => {
  const f = await fixture(t)
  await f.click('settings.devices.rename')
  for (const value of ['中'.repeat(43), '   ', 'a\u0085b']) {
    await f.fill(value)
    assert.equal(f.button('settings.common.save').disabled, true)
    assert.match(f.node.textContent ?? '', /settings.devices.invalidName/)
  }
  await f.fill('中'.repeat(42) + 'ab')
  assert.equal(f.button('settings.common.save').disabled, false)
  await f.click('settings.common.save')
  assert.equal(f.calls[0].alias, '中'.repeat(42) + 'ab')
})

test('a rejected rename keeps the draft and permits retry without changing the list', async t => {
  const f = await fixture(t)
  f.devices.rename = async () => { throw new Error('remote_access_unavailable') }
  await f.click('settings.devices.rename')
  await f.fill('工作电脑')
  await f.click('settings.common.save')
  assert.equal(f.node.querySelector('input')?.value, '工作电脑')
  assert.match(f.node.querySelector('[role=alert]')?.textContent ?? '', /settings.devices.renameFailed/)
  assert.match(f.node.textContent ?? '', /旧设备名/)
  assert.deepEqual(f.notices, [])
  f.devices.rename = async (target, alias) => { f.calls.push({ target, alias }) }
  await f.click('settings.common.save')
  assert.equal(f.node.querySelector('[role=dialog]'), null)
  assert.equal(f.calls.length, 1)
})

test('switching accounts closes a pending form and ignores its late success', async t => {
  const f = await fixture(t)
  let finish!: () => void
  f.devices.rename = () => new Promise(resolve => { finish = resolve })
  await f.click('settings.devices.rename')
  await f.fill('旧账号新名称')
  await f.click('settings.common.save')
  assert.equal(f.button('settings.common.saving').disabled, true)
  await React.act(async () => f.account.setState({ account: { id: 'b', user: { id: 'b' }, server: { url: 'https://server.test' } } }))
  assert.equal(f.node.querySelector('[role=dialog]'), null)
  await React.act(async () => finish())
  assert.doesNotMatch(f.node.textContent ?? '', /旧账号新名称/)
  assert.deepEqual(f.notices, [])
})

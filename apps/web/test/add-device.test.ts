/**
 * [INPUT]: 依赖真实添加设备组件、React DOM、账号 store 与宿主发行结果。
 * [OUTPUT]: 验证目标架构选择、缺配置出口和实际保存命令；换架构、换版本及迟到回应均隔离。
 * [POS]: 设备添加的交互回归；弹窗原语替换为 DOM，业务组件保持真实。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import type { RuntimeInstallArch, RuntimeInstallAvailability, RuntimeInstallOffer, RuntimeInstallDownloadResult } from '@monkeyai/host-bridge'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

const offer: RuntimeInstallOffer = { available: true, arch: 'x64', version: '26.1019.7', url: 'https://download.test/runtime', sha256: 'a'.repeat(64), size: 100, server: 'http://server.test', serverId: 'server', userId: 'user', command: 'online installation command' }

const offlineCommand = 'offline command for the renamed file'

async function fixture(t: import('node:test').TestContext, response: (arch?: RuntimeInstallArch) => Promise<RuntimeInstallAvailability>, downloadResult?: () => Promise<RuntimeInstallDownloadResult>) {
  const account = create(() => ({ account: { id: 'account-a', user: { id: 'user-a', name: 'User A' }, server: { url: 'http://server.test' } } }))
  const copied: string[] = [], downloads: unknown[] = []
  let refreshes = 0
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text) } } })
  const Plain = ({ children }: React.PropsWithChildren) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => React.createElement('svg', { 'aria-hidden': true }) },
    '@hugeicons/core-free-icons': { ComputerIcon: [], MonitorCloudIcon: [], ServerStack01Icon: [], ArrowRight01Icon: [] },
    '@/entities/account/store': { useAuth: account },
    '@/services/host': { host: { devices: { installation: response, downloadInstaller: async (release: unknown) => { downloads.push(release); return downloadResult ? downloadResult() : { saved: true, localCommand: offlineCommand } } } } },
    '@monkeyai/ui/components/button': { Button: ({ children, variant: _variant, size: _size, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/input': { Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => React.createElement('input', props) },
    '@monkeyai/ui/components/dialog': { Dialog: ({ open, children }: React.PropsWithChildren<{ open: boolean }>) => open ? React.createElement('div', { role: 'dialog' }, children) : null, DialogContent: Plain, DialogHeader: Plain, DialogFooter: Plain, DialogTitle: Plain, DialogDescription: Plain },
  })
  const View = loader.load(loader.source('pages/settings/sections/AddDeviceDialog.tsx')).AddDeviceDialog
  function Wrapper() { const id = account(state => state.account.id); return React.createElement(View, { key: id, onRefresh: () => { refreshes++ } }) }
  const node = document.createElement('div'); document.body.append(node)
  const root = createRoot(node)
  await React.act(async () => root.render(React.createElement(Wrapper)))
  t.after(async () => { await React.act(async () => root.unmount()); node.remove() })
  const click = async (key: string) => {
    const button = [...node.querySelectorAll('button')].find(button => button.textContent?.startsWith(key))
    assert.ok(button, `missing button: ${key}`)
    await React.act(async () => { button.click() })
  }
  await click('settings.devices.add')
  return { node, click, copied, downloads, account, refreshes: () => refreshes }
}

test('unpublished installer explains the missing release and has no actionable command', async t => {
  const f = await fixture(t, async () => ({ available: false, reason: 'not_published' }))
  await f.click('settings.devices.install.standalone')
  assert.match(f.node.textContent ?? '', /settings.devices.install.reasons.not_published/)
  assert.equal(f.node.querySelector('pre'), null)
  assert.equal([...f.node.querySelectorAll('button')].some(button => button.textContent === 'settings.devices.install.copy'), false)
})

test('copying and downloading keep the selected release; offline command uses the transferred file', async t => {
  const f = await fixture(t, async () => offer)
  await f.click('settings.devices.install.standalone')
  await f.click('settings.devices.install.copy')
  assert.deepEqual(f.copied, [offer.command])
  await f.click('settings.devices.install.download')
  assert.deepEqual(f.downloads, [{ arch: offer.arch, version: offer.version, sha256: offer.sha256 }])
  await f.click('settings.devices.install.copy')
  assert.deepEqual(f.copied, [offer.command, offlineCommand])
  await f.click('settings.devices.install.viewDevices')
  assert.equal(f.refreshes(), 1)
})

test('missing download configuration offers the device list without a retry or ID form', async t => {
  const f = await fixture(t, async () => ({ available: false, reason: 'download_not_configured' }))
  await f.click('settings.devices.install.standalone')
  assert.match(f.node.textContent ?? '', /settings.devices.install.reasons.download_not_configured/)
  assert.equal(f.node.querySelector('input'), null)
  assert.equal([...f.node.querySelectorAll('button')].some(button => button.textContent === 'settings.devices.install.retry'), false)
  await f.click('settings.devices.install.viewDevices')
  assert.equal(f.node.querySelector('[role=dialog]'), null)
  assert.equal(f.refreshes(), 1)
})

test('a transient installer failure can be retried without entering the connection flow', async t => {
  let response: RuntimeInstallAvailability = { available: false, reason: 'network_error' }
  const f = await fixture(t, async () => response)
  await f.click('settings.devices.install.standalone')
  assert.equal(f.node.querySelector('input'), null)
  response = offer
  await f.click('settings.devices.install.retry')
  await f.click('settings.devices.install.copy')
  assert.deepEqual(f.copied, [offer.command])
})

test('connecting by ID is independent of installer availability and ignores an abandoned lookup', async t => {
  let finish!: (value: RuntimeInstallAvailability) => void
  let queries = 0
  const f = await fixture(t, () => { queries++; return new Promise(resolve => { finish = resolve }) })
  await f.click('settings.devices.install.connectInstalled')
  assert.ok(f.node.querySelector('input'))
  assert.equal(queries, 0)
  await f.click('settings.devices.install.back')
  await f.click('settings.devices.install.standalone')
  await f.click('settings.devices.install.back')
  await f.click('settings.devices.install.connectInstalled')
  await React.act(async () => finish(offer))
  assert.ok(f.node.querySelector('input'))
  assert.equal(f.node.querySelector('pre'), null)
  assert.equal([...f.node.querySelectorAll('button')].some(button => button.textContent === 'settings.devices.install.copy'), false)
})

test('changing accounts closes the old flow and discards its late installation command', async t => {
  let resolve!: (value: RuntimeInstallAvailability) => void
  const f = await fixture(t, () => new Promise(done => { resolve = done }))
  await f.click('settings.devices.install.standalone')
  await React.act(async () => { f.account.setState(state => ({ account: { ...state.account, id: 'account-b', user: { id: 'user-b', name: 'User B' } } })) })
  await React.act(async () => { resolve(offer) })
  assert.equal(f.node.querySelector('[role=dialog]'), null)
  assert.equal(f.node.querySelector('pre'), null)
})

test('returning during a download resets the next flow and ignores late completion', async t => {
  let finish!: (value: RuntimeInstallDownloadResult) => void
  const pending = new Promise<RuntimeInstallDownloadResult>(resolve => { finish = resolve })
  const f = await fixture(t, async () => offer, () => pending)
  await f.click('settings.devices.install.standalone')
  await f.click('settings.devices.install.download')
  await f.click('settings.devices.install.back')
  await f.click('settings.devices.install.standalone')
  await React.act(async () => finish({ saved: true, localCommand: 'stale offline command' }))
  const download = [...f.node.querySelectorAll('button')].find(button => button.textContent === 'settings.devices.install.download')
  assert.ok(download)
  assert.equal(download.disabled, false)
  await f.click('settings.devices.install.copy')
  assert.equal(f.copied.at(-1), offer.command)
})

test('a newly loaded release requires its own completed download before using an offline command', async t => {
  let release = offer
  const f = await fixture(t, async () => release, async () => ({ saved: true, localCommand: `offline ${release.version}` }))
  await f.click('settings.devices.install.standalone')
  await f.click('settings.devices.install.download')
  await f.click('settings.devices.install.back')
  release = { ...offer, version: '26.1024.1', sha256: 'b'.repeat(64), command: 'new online command' }
  await f.click('settings.devices.install.standalone')
  await f.click('settings.devices.install.copy')
  assert.equal(f.copied.at(-1), release.command)
  await f.click('settings.devices.install.download')
  await f.click('settings.devices.install.copy')
  assert.equal(f.copied.at(-1), `offline ${release.version}`)
})

test('switching architecture discards a late offer and downloads only the selected target', async t => {
  let finish!: (value: RuntimeInstallAvailability) => void
  const queried: (RuntimeInstallArch | undefined)[] = []
  const arm: RuntimeInstallOffer = { ...offer, arch: 'arm64', sha256: 'b'.repeat(64), command: 'arm64 installation command' }
  const f = await fixture(t, arch => {
    queried.push(arch)
    return arch === 'arm64' ? Promise.resolve(arm) : new Promise(resolve => { finish = resolve })
  })
  await f.click('settings.devices.install.standalone')
  await f.click('Linux ARM64')
  await React.act(async () => finish(offer))
  await f.click('settings.devices.install.copy')
  assert.deepEqual(queried, ['x64', 'arm64'])
  assert.deepEqual(f.copied, [arm.command])
  await f.click('settings.devices.install.download')
  assert.deepEqual(f.downloads, [{ arch: 'arm64', version: arm.version, sha256: arm.sha256 }])
  await f.click('Linux x64')
  await React.act(async () => finish(offer))
  await f.click('settings.devices.install.copy')
  assert.equal(f.copied.at(-1), offer.command)
})

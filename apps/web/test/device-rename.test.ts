/**
 * [INPUT]: 依赖真实设备列表、保存弹窗、React DOM 与可控账号和宿主。
 * [OUTPUT]: 验证离线改名、十语移除确认、重连路径、失败重试与迟到回执的语言、UTF-8 输入限制、迟到列表与账号切换隔离。
 * [POS]: 设备列表写入回归；只替换宿主和弹窗原语，保存生命周期保持真实。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { create } from 'zustand'
import type { DeviceDirectory, DeviceIdentity } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())
const identity = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003' }

async function fixture(t: TestContext, i18n?: Awaited<ReturnType<typeof initTestI18n>>, mode: 'desktop_managed' | 'standalone' = 'standalone') {
  const account = create(() => ({ account: { id: 'a', user: { id: identity.userId }, server: { url: 'https://server.test' } } }))
  const directory: DeviceDirectory = { supported: true, serverId: identity.serverId, devices: [{ target: { ...identity, transport: 'relay', name: '旧设备名' }, platform: 'linux', arch: 'amd64', deploymentMode: mode, status: 'offline', accessState: 'revoked', executionSupported: true, compatible: true }] }
  const calls: { target: DeviceIdentity; alias: string }[] = [], notices: string[] = []
  const removals: DeviceIdentity[] = []
  const devices = {
    list: async () => directory,
    remove: async (target: DeviceIdentity) => { removals.push(target) },
    rename: async (target: DeviceIdentity, alias: string) => { calls.push({ target, alias }) },
  }
  const Plain = ({ children }: React.PropsWithChildren) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    'react-i18next': i18n ? createRequire(import.meta.url)('react-i18next') : fakeTranslation(),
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
  const view = React.createElement(View)
  const provider = createRequire(import.meta.url)('react-i18next').I18nextProvider
  await React.act(async () => root.render(i18n ? React.createElement(provider, { i18n }, view) : view))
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
  return { account, devices, node, directory, calls, removals, notices, button, click, fill }
}

test('removing an offline device requires confirmation and a successful response', async t => {
  const f = await fixture(t)
  const confirm = async () => {
    const submit = f.node.querySelector<HTMLButtonElement>('[role=dialog] button[type=submit]')!
    await React.act(async () => submit.click())
  }
  await f.click('settings.devices.removeAction')
  assert.match(f.node.querySelector('[role=dialog]')!.textContent!, /settings.devices.removeTitle name=旧设备名/)
  assert.match(f.node.querySelector('[role=dialog]')!.textContent!, /settings.devices.removeStandalone/)
  await f.click('settings.common.cancel')
  assert.deepEqual(f.removals, [])

  let finish!: (value: DeviceDirectory) => void
  f.devices.list = () => new Promise(resolve => { finish = resolve })
  await f.click('settings.remoteAccess.refresh')
  await f.click('settings.devices.removeAction')
  const remove = f.devices.remove
  f.devices.remove = async () => { throw new Error('permission_denied') }
  await confirm()
  assert.ok(f.node.querySelector('[data-device-row=remote]'))
  assert.match(f.node.querySelector('[role=alert]')!.textContent!, /settings.devices.removeDenied/)
  f.devices.remove = async () => { throw new Error('remote_access_unavailable') }
  await confirm()
  assert.match(f.node.querySelector('[role=alert]')!.textContent!, /settings.devices.removeUnconfirmed/)
  assert.ok(f.node.querySelector('[data-device-row=remote]'))
  f.devices.remove = remove
  await confirm()
  assert.deepEqual(f.removals, [identity])
  assert.equal(f.node.querySelector('[role=dialog]'), null)
  assert.equal(f.node.querySelector('[data-device-row=remote]'), null)
  await React.act(async () => finish(f.directory))
  assert.match(f.node.textContent!, /settings.devices.empty/)
})

test('a pending removal is sent once and its receipt cannot remove the same machine from a new account', async t => {
  const f = await fixture(t)
  let finish!: () => void
  f.devices.remove = target => {
    f.removals.push(target)
    return new Promise(resolve => { finish = resolve })
  }
  await f.click('settings.devices.removeAction')
  const confirm = f.node.querySelector<HTMLButtonElement>('[role=dialog] button[type=submit]')!
  await React.act(async () => { confirm.click(); confirm.click() })
  assert.deepEqual(f.removals, [identity])
  assert.equal(confirm.disabled, true)

  const other = { ...f.directory.devices[0], target: { ...f.directory.devices[0].target, userId: 'user-b', name: '另一账号的电脑' } }
  f.devices.list = async () => ({ ...f.directory, devices: [other] })
  await React.act(async () => f.account.setState({ account: { id: 'b', user: { id: 'user-b' }, server: { url: 'https://server.test' } } }))
  await React.act(async () => finish())
  assert.equal(f.node.querySelector('[role=dialog]'), null)
  assert.match(f.node.querySelector('[data-device-row=remote]')!.textContent!, /另一账号的电脑/)
  assert.deepEqual(f.notices, [])
})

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


for (const mode of ['desktop_managed', 'standalone'] as const) {
  test(`移除 ${mode} 设备时按当前语言显示重连方式、未确认错误和最终回执`, async t => {
    const languages = ['zh-CN', 'en-US', 'zh-TW', 'ja-JP', 'ko-KR', 'es-419', 'fr-FR', 'de-DE', 'ru-RU', 'ar']
    const locale = await initTestI18n(...languages)
    const f = await fixture(t, locale, mode)
    await f.click(locale.t('settings.devices.removeAction'))
    const dialog = f.node.querySelector<HTMLElement>('[role=dialog]')!
    const submit = dialog.querySelector<HTMLButtonElement>('[type=submit]')!
    f.devices.remove = async target => { f.removals.push(target); throw new Error('authorization_state_unavailable') }
    await React.act(async () => submit.click())
    for (const language of languages) {
      await React.act(async () => { await locale.changeLanguage(language) })
      assert.ok(dialog.textContent?.includes(locale.t('settings.devices.removeTitle', { name: '旧设备名' })))
      assert.ok(dialog.textContent?.includes(locale.t(mode === 'standalone' ? 'settings.devices.removeStandalone' : 'settings.devices.removeDesktop')))
      assert.equal(dialog.querySelector('[role=alert]')?.textContent, locale.t('settings.devices.removeUnconfirmed'))
      assert.equal(submit.textContent, locale.t('settings.devices.removeAction'))
      assert.deepEqual(f.removals, [identity])
    }
    let finish!: () => void
    f.devices.remove = target => { f.removals.push(target); return new Promise(resolve => { finish = resolve }) }
    await React.act(async () => submit.click())
    await React.act(async () => { await locale.changeLanguage('ja-JP') })
    assert.ok(submit.disabled)
    assert.equal(submit.textContent, locale.t('settings.devices.removing'))
    await React.act(async () => finish())
    assert.equal(f.notices.at(-1), locale.t('settings.devices.removed'))
    assert.deepEqual(f.removals, [identity, identity])
  })
}

test('韩文设备名按 UTF-8 字节数校验，切换语言保留草稿和保存结果', async t => {
  const locale = await initTestI18n('ko-KR', 'ar')
  const f = await fixture(t, locale)
  await f.click(locale.t('settings.devices.rename'))
  const name = '한'.repeat(42) + 'AB'
  await f.fill(name + 'C')
  assert.equal(f.button(locale.t('settings.common.save')).disabled, true)
  const invalid = locale.t('settings.devices.invalidName')
  assert.match(invalid, /128바이트/)
  assert.ok(f.node.textContent?.includes(invalid))
  await f.fill(name)
  f.devices.rename = async () => { throw new Error('invalid_device_alias') }
  await f.click(locale.t('settings.common.save'))
  await React.act(async () => { await locale.changeLanguage('ar') })
  assert.equal(f.node.querySelector('input')?.value, name)
  assert.equal(f.node.querySelector('[role=alert]')?.textContent, locale.t('settings.devices.invalidName'))
  f.devices.rename = async (target, alias) => { f.calls.push({ target, alias }) }
  await f.click(locale.t('settings.common.save'))
  assert.deepEqual(f.calls, [{ target: identity, alias: name }])
  assert.equal(f.notices.at(-1), locale.t('settings.devices.renamed'))
})

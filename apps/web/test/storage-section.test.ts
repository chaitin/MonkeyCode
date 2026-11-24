/**
 * [INPUT]: 依赖存储分区源码、DOM 替身、翻译替身与宿主数据位置接口替身。
 * [OUTPUT]: 验证平台与能力共同筛选设置、存储分区只在 Windows 上列出，以及位置与状态展示（含按平台的凭据提示）、迁移确认只回传计划 token、迁移与重新开始两种方式、删除旧数据选项和环境变量锁定。
 * [POS]: 验证远程窗口隔离本机存储，缺少应用设置宿主时深链回退到设备配置。迁移执行由桌面端测试覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { DataLocationPlan, DataLocationStatus, HostPlatform } from '@monkeyai/host-bridge'
import { ErrorCode } from '@monkeyai/protocol'
import { settingsSections } from '../src/features/settings/sections.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

test('平台与能力共同筛选设置：Win7 保留存储，关闭浏览器控制', () => {
  const legacy = settingsSections('win32', { browserControl: false }).map(section => section.id)
  assert.ok(legacy.includes('storage'))
  assert.ok(!legacy.includes('browser'))
  assert.ok(settingsSections('win32').some(section => section.id === 'browser'))
  assert.ok(!settingsSections('darwin', { browserControl: false }).some(section => section.id === 'storage' || section.id === 'browser'))
})

type Props = { children?: React.ReactNode; open?: boolean; onClick?: () => void; disabled?: boolean; checked?: boolean; onCheckedChange?: (checked: boolean) => void; value?: string; onValueChange?: (value: string) => void }
const box = ({ children }: Props) => React.createElement('div', null, children)
const RadioContext = React.createContext<{ value?: string; onValueChange?: (value: string) => void }>({})

async function mount(t: { after: (fn: () => Promise<void>) => void }, status: DataLocationStatus, options: { kind?: 'electron' | 'browser'; platform?: string; plan?: DataLocationPlan; remote?: boolean } = {}) {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const applied: unknown[][] = []
  const errors: unknown[] = []
  const plan: DataLocationPlan = options.plan ?? { token: 'token-1', target: 'D:\\MonkeyAI', mode: 'copy', bytes: 3 * 1024 ** 3, freeBytes: 200 * 1024 ** 3, copyFits: true }
  const host = {
    kind: options.kind ?? 'electron',
    platform: options.platform ?? 'darwin',
    dataLocation: {
      get: async () => { assert.ok(!options.remote, 'remote windows must not query local storage'); return status },
      usage: async () => { assert.ok(!options.remote, 'remote windows must not measure local storage'); return { bytes: 1.5 * 1024 ** 3, files: 1200 } },
      pick: async () => plan,
      apply: async (...args: unknown[]) => { applied.push(args) },
    },
  }
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@/services/host': { host, windowTarget: () => options.remote ? { transport: 'relay' } : null },
    '@/shared/notify-error': { notifyError: (error: unknown) => errors.push(error) },
    '../shared': { PathRow: ({ label, path }: { label: string; path: string }) => React.createElement('div', null, `${label}=${path || '-'}`) },
    '@monkeyai/ui/components/alert': { Alert: box, AlertDescription: box },
    '@monkeyai/ui/components/badge': { Badge: ({ children }: Props) => React.createElement('span', null, children) },
    '@monkeyai/ui/components/button': { Button: ({ children, onClick, disabled }: Props) => React.createElement('button', { onClick, disabled }, children) },
    '@monkeyai/ui/components/spinner': { Spinner: () => React.createElement('span') },
    '@monkeyai/ui/components/checkbox': { Checkbox: ({ checked, onCheckedChange }: Props) => React.createElement('input', { type: 'checkbox', checked, onChange: (event: { target: { checked: boolean } }) => onCheckedChange?.(event.target.checked) }) },
    '@monkeyai/ui/components/radio-group': {
      RadioGroup: ({ value, onValueChange, children }: Props) => React.createElement(RadioContext.Provider, { value: { value, onValueChange } }, React.createElement('div', { role: 'radiogroup' }, children)),
      RadioGroupItem: function RadioGroupItem({ value, disabled }: Props) {
        const group = React.useContext(RadioContext)
        return React.createElement('input', { type: 'radio', value, disabled, checked: group.value === value, onChange: () => group.onValueChange?.(value ?? '') })
      },
    },
    '@monkeyai/ui/components/alert-dialog': {
      AlertDialog: ({ open, children }: Props) => (open ? React.createElement('div', { role: 'dialog' }, children) : null),
      AlertDialogContent: box,
      AlertDialogHeader: box,
      AlertDialogFooter: box,
      AlertDialogTitle: box,
      AlertDialogDescription: box,
      AlertDialogCancel: ({ children }: Props) => React.createElement('button', null, children),
      AlertDialogAction: ({ children, onClick }: Props) => React.createElement('button', { onClick }, children),
    },
  })
  const { StorageSection } = loader.load(loader.source('pages/settings/sections/StorageSection.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    dom.close()
  })
  await React.act(async () => root.render(React.createElement(StorageSection)))
  await React.act(async () => { await Promise.resolve() })
  const button = (label: string) => [...container.querySelectorAll('button')].find((element) => element.textContent === label)
  const click = async (element: { click: () => void } | undefined) => {
    assert.ok(element)
    await React.act(async () => { element.click(); await Promise.resolve() })
  }
  return { container, applied, errors, button, click }
}

const custom: DataLocationStatus = {
  dir: 'D:\\MonkeyAI',
  defaultDir: 'C:\\Users\\u\\AppData\\Roaming\\MonkeyAI',
  source: 'custom',
  cleanup: { dir: 'C:\\Users\\u\\AppData\\Roaming\\MonkeyAI', state: 'failed', error: ErrorCode.credentialsLocked },
  lastResult: { ok: false, code: ErrorCode.dataLocationVerifyFailed, from: 'D:\\MonkeyAI', to: 'E:\\MonkeyAI', finishedAt: new Date().toISOString() },
}

test('storage shows where the data lives, how much space it uses and what happened last', async (t) => {
  const { container, button } = await mount(t, custom)
  const text = container.textContent ?? ''
  assert.match(text, /settings\.storage\.current=D:\\MonkeyAI/)
  assert.match(text, /1\.5 GB/)
  assert.match(text, /settings\.storage\.source\.custom/)
  assert.match(text, /settings\.storage\.lastFailed reason=errors\.codes\.data_location_verify_failed/)
  assert.match(text, /settings\.storage\.cleanupLocked dir=C:\\Users\\u\\AppData\\Roaming\\MonkeyAI/)
  // 迁回系统盘就是再选一次位置，没有单独的“恢复默认位置”入口
  assert.deepEqual([...container.querySelectorAll('button')].map((element) => element.textContent), ['settings.storage.change'])
  assert.ok(button('settings.storage.change'))
})

test('on Windows the kept-old-data notice does not send the user to a keychain', async (t) => {
  const { container } = await mount(t, custom, { platform: 'win32' })
  const text = container.textContent ?? ''
  assert.match(text, /settings\.storage\.cleanupLockedWindows dir=C:\\Users\\u\\AppData\\Roaming\\MonkeyAI/)
  assert.doesNotMatch(text, /settings\.storage\.cleanupLocked dir=/)
})

test('an old migration result stops showing after a week', async (t) => {
  const stale = { ...custom, cleanup: null, lastResult: { ...custom.lastResult!, finishedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString() } }
  const { container } = await mount(t, stale)
  assert.doesNotMatch(container.textContent ?? '', /settings\.storage\.lastFailed/)
})

test('confirming a move sends only the plan token and keeps the old data by default', async (t) => {
  const { container, applied, button, click } = await mount(t, { ...custom, cleanup: null, lastResult: null })
  await click(button('settings.storage.change'))
  const dialog = container.querySelector('[role="dialog"]')
  assert.ok(dialog)
  assert.match(dialog.textContent ?? '', /D:\\MonkeyAI/)
  assert.match(dialog.textContent ?? '', /settings\.storage\.copySize size=3\.0 GB/)
  assert.match(dialog.textContent ?? '', /settings\.storage\.freeSpace size=200\.0 GB/)
  assert.equal((dialog.querySelector('input[type="checkbox"]') as HTMLInputElement).checked, false)
  assert.match(dialog.textContent ?? '', /settings\.storage\.keepSourceHint/, 'keeping the old data explains that older conversations may still use it')
  assert.equal((dialog.querySelector('input[type="radio"][value="move"]') as HTMLInputElement).checked, true, '默认迁移现有数据')
  await click(button('settings.storage.confirmMove'))
  assert.deepEqual(applied, [['token-1', { deleteSource: false, startFresh: false }]])
})

test('deleting the old data is an explicit choice', async (t) => {
  const { container, applied, button, click } = await mount(t, { ...custom, cleanup: null, lastResult: null })
  await click(button('settings.storage.change'))
  const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement
  await React.act(async () => { checkbox.click() })
  assert.equal(checkbox.checked, true)
  assert.doesNotMatch(container.textContent ?? '', /settings\.storage\.keepSourceHint/)
  await click(button('settings.storage.confirmMove'))
  assert.deepEqual(applied, [['token-1', { deleteSource: true, startFresh: false }]])
})

test('starting fresh keeps the current data where it is and never deletes it', async (t) => {
  const { container, applied, button, click } = await mount(t, { ...custom, cleanup: null, lastResult: null })
  await click(button('settings.storage.change'))
  // 先勾了删除，再改成重新开始：删除选项收起，也不会被带上
  await React.act(async () => { (container.querySelector('input[type="checkbox"]') as HTMLInputElement).click() })
  await React.act(async () => { (container.querySelector('input[type="radio"][value="fresh"]') as HTMLInputElement).click() })
  assert.equal(container.querySelector('input[type="checkbox"]'), null)
  assert.match(container.textContent ?? '', /settings\.storage\.freshDesc dir=D:\\MonkeyAI/, '说清楚当前数据留在哪里')
  await click(button('settings.storage.confirmSwitch'))
  assert.deepEqual(applied, [['token-1', { deleteSource: false, startFresh: true }]])
})

test('when the current data does not fit, only starting fresh is offered', async (t) => {
  const plan: DataLocationPlan = { token: 'token-3', target: 'F:\\MonkeyAI', mode: 'copy', bytes: 30 * 1024 ** 3, freeBytes: 2 * 1024 ** 3, copyFits: false }
  const { container, applied, button, click } = await mount(t, { ...custom, cleanup: null, lastResult: null }, { plan })
  await click(button('settings.storage.change'))
  const move = container.querySelector('input[type="radio"][value="move"]') as HTMLInputElement
  assert.equal(move.disabled, true)
  assert.equal((container.querySelector('input[type="radio"][value="fresh"]') as HTMLInputElement).checked, true)
  assert.match(container.textContent ?? '', /settings\.storage\.noSpaceForMove/)
  await click(button('settings.storage.confirmSwitch'))
  assert.deepEqual(applied, [['token-3', { deleteSource: false, startFresh: true }]])
})

test('adopting existing data never offers to delete anything', async (t) => {
  const plan: DataLocationPlan = { token: 'token-2', target: 'E:\\MonkeyAI', mode: 'adopt', bytes: 0, freeBytes: null, copyFits: true }
  const { container, applied, button, click } = await mount(t, { ...custom, cleanup: null, lastResult: null }, { plan })
  await click(button('settings.storage.change'))
  assert.match(container.textContent ?? '', /settings\.storage\.adoptDesc/)
  assert.equal(container.querySelector('input[type="checkbox"]'), null)
  assert.equal(container.querySelector('input[type="radio"]'), null, '目标已有数据时没有迁移或重新开始的选项')
  await click(button('settings.storage.confirmSwitch'))
  assert.deepEqual(applied, [['token-2', { deleteSource: false, startFresh: false }]])
})

test('a location fixed by the environment cannot be changed from settings', async (t) => {
  const { container, button } = await mount(t, { ...custom, source: 'env', cleanup: null, lastResult: null })
  assert.match(container.textContent ?? '', /settings\.storage\.envLocked/)
  assert.equal(button('settings.storage.change')?.disabled, true)
})

test('the browser build has no storage controls', async (t) => {
  const { container } = await mount(t, custom, { kind: 'browser' })
  assert.equal(container.textContent, 'settings.storage.unsupported')
})

test('the storage section is listed only on Windows', () => {
  const ids = (platform: HostPlatform) => settingsSections(platform).map((section) => section.id)
  assert.ok(ids('win32').includes('storage'))
  for (const platform of ['darwin', 'linux', 'web'] as const) {
    assert.deepEqual(ids(platform), ids('win32').filter((id) => id !== 'storage'), `${platform} 只少存储一项`)
  }
})


test('remote Windows windows hide storage and direct rendering performs no local queries', async t => {
  assert.equal(settingsSections('win32', undefined, true).some(section => section.id === 'storage'), false)
  assert.equal(settingsSections('win32', undefined, false).some(section => section.id === 'storage'), true)
  const f = await mount(t, custom, { platform: 'win32', remote: true })
  assert.deepEqual(f.errors, [])
  assert.ok(f.container.textContent?.includes('settings.storage.unsupported'))
  assert.ok(!f.container.textContent?.includes('settings.storage.measuring'))
})


test('a remote window without application settings resolves a storage deep link to device configuration', () => {
  let remote = false
  const loader = createSourceLoader({
    react: { useCallback: (callback: unknown) => callback },
    'react-router': { useLocation: () => ({ search: '?settings=storage', pathname: '/', hash: '', state: null }), useNavigate: () => () => {} },
    '@/services/host': { host: { platform: 'win32' }, windowTarget: () => remote ? { transport: 'relay' } : null },
    './sections': { settingsSections },
  })
  const { useSettingsDialog } = loader.load(loader.source('features/settings/useSettingsDialog.ts'))
  assert.equal(useSettingsDialog().section, 'storage')
  remote = true
  const settings = useSettingsDialog()
  assert.equal(settings.section, 'models')
  assert.equal(settings.sections.some((section: { id: string }) => section.id === 'storage'), false)
})

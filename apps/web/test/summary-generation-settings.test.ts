/**
 * [INPUT]: 真实外观设置组件与配置 store，隔离其他分区（含知识库）、保存请求及 React DOM。
 * [OUTPUT]: 验证仅保留生成开关、旧配置默认关闭、保存中禁用、失败回显和配置请求接线。
 * [POS]: 工具摘要生成开关的设置回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { ConfigView } from '../src/features/settings/store'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

async function fixture(t: TestContext) {
  const requests: { tool_summaries?: boolean; tool_use_summaries?: boolean }[] = []
  const errors: string[] = []
  let save: () => Promise<void> = async () => {}
  const state = {
    config: { display: { tool_summaries: false } } as ConfigView | null,
    saveDisplay: async (patch: (typeof requests)[number]) => {
      requests.push(patch)
      await save()
      state.config = { ...state.config!, display: { ...state.config!.display, ...patch } }
    },
  }
  const stub = (name: string) => ({ [name]: () => null })
  const dependencies: Record<string, unknown> = {
    '@hugeicons/core-free-icons': {}, '@hugeicons/react': { HugeiconsIcon: () => null },
    'react-i18next': fakeTranslation(),
    'sonner': { toast: { error: (value: string) => errors.push(value) } },
    '@/features/settings/store': { useSettings: (select: (value: typeof state) => unknown) => select(state) },
    '@/services/host': { host: { kind: 'web' } },
    '@/shared/prefs/store': { usePrefs: (select: (value: unknown) => unknown) => select({ theme: 'light', locale: 'zh-CN', update() {} }) },
    '@/shared/i18n': { LOCALES: [], setLocale() {} },
    '@/shared/errors': { errorMessage: (error: Error) => error.message },
    './shared': { RefreshResources: () => null, useSettingsData: () => state },
    '@/features/browser-control/BrowserControl': stub('BrowserConnectionSettings'),
    '@monkeyai/ui/components/button': { Button: ({ variant: _variant, size: _size, ...props }: any) => React.createElement('button', props) },
    '@monkeyai/ui/components/checkbox': { Checkbox: ({ checked, disabled, onCheckedChange }: any) => React.createElement('input', { type: 'checkbox', checked, disabled, onChange: (event: React.ChangeEvent<HTMLInputElement>) => onCheckedChange(event.target.checked) }) },
    './sections/BillingSection': { BillingSection: () => null, BillingRefresh: () => null },
  }
  for (const name of ['AccentControl', 'BackgroundControl', 'InterfaceSizeControl']) dependencies['./' + name] = stub(name)
  for (const name of ['AccountSection', 'DeviceDirectorySection', 'DiagnosticsSection', 'ExpertsSection', 'LinuxDesktopEntrySection', 'ModelsSection', 'GoalsSection', 'RulesSection', 'ShortcutsSection', 'SkillsSection', 'KnowledgeBasesSection', 'StorageSection', 'ToolsSection', 'UpdatesSection']) dependencies['./sections/' + name] = stub(name)
  const loader = createSourceLoader(dependencies)
  const { SettingsSection } = loader.load(loader.source('pages/settings/SettingsSection.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  const refresh = () => React.act(async () => root.render(React.createElement(SettingsSection, { section: 'appearance' })))
  await refresh()
  const boxes = () => [...container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')]
  return { requests, errors, state, refresh, boxes, setSave: (value: typeof save) => { save = value } }
}

test('外观页仅保留生成开关，旧配置默认关闭且可以手动开启和关闭', async t => {
  const f = await fixture(t)
  assert.deepEqual(f.boxes().map(box => box.checked), [false])
  await React.act(async () => f.boxes()[0]!.click())
  await f.refresh()
  assert.deepEqual(f.requests, [{ tool_use_summaries: true }])
  assert.deepEqual(f.boxes().map(box => box.checked), [true])
  await React.act(async () => f.boxes()[0]!.click())
  await f.refresh()
  assert.deepEqual(f.requests.at(-1), { tool_use_summaries: false })
  assert.deepEqual(f.boxes().map(box => box.checked), [false])
})

test('保存中禁用开关，失败后保留原值并提示错误，未加载配置不允许修改', async t => {
  const f = await fixture(t)
  let reject!: (error: Error) => void
  f.setSave(() => new Promise((_, fail) => { reject = fail }))
  await React.act(async () => f.boxes()[0]!.click())
  assert.ok(f.boxes().every(box => box.disabled))
  await React.act(async () => reject(new Error('save_failed')))
  assert.deepEqual(f.errors, ['save_failed'])
  assert.deepEqual(f.boxes().map(box => box.checked), [false])
  assert.ok(f.boxes().every(box => !box.disabled))
  f.state.config = null
  await f.refresh()
  assert.deepEqual(f.boxes().map(box => box.checked), [false])
  assert.ok(f.boxes().every(box => box.disabled))
})

test('生成偏好通过执行设备配置接口保存并刷新视图', async () => {
  let config = { viewRevision: 1, display: { tool_summaries: false, tool_use_summaries: true }, skillPackages: [] } as unknown as ConfigView
  const requests: { method: string; params: unknown }[] = []
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async (method: string, params: { tool_use_summaries?: boolean }) => {
      requests.push({ method, params })
      config = { ...config, viewRevision: config.viewRevision + 1, display: { ...config.display, ...params } }
      return { _meta: { configRead: { version: 1, viewRevision: config.viewRevision } } }
    } }) },
    '@/services/host': { host: {}, windowTarget: () => ({ transport: 'relay' }) },
    '@/services/acp/config-reads': { clientConfigReads: { read: async () => structuredClone(config) } },
  })
  const { useSettings } = loader.load(loader.source('features/settings/store.ts')) as typeof import('../src/features/settings/store')
  await useSettings.getState().load()
  await useSettings.getState().saveDisplay({ tool_use_summaries: false })
  assert.deepEqual(requests, [{ method: '_monkeyai/config/display/set', params: { tool_use_summaries: false } }])
  assert.deepEqual(useSettings.getState().config?.display, { tool_summaries: false, tool_use_summaries: false })
})

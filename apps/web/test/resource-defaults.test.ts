/**
 * [INPUT]: 依赖真实默认启用开关、资源目录 hook、共享 DOM 环境与设置及账号替身。
 * [OUTPUT]: 验证开关确认后更新和旧设备的升级提示，排序快照与实时筛选分离，重开、异步目录及账号切换正确重建排序。
 * [POS]: 资源默认值的状态与排序回归；原位可见性由浏览器回归覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import type { ResourceLibraryEntry, useResourceLibrary } from '../src/features/settings/resource-library'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const dom = createMarkdownDom()
Object.defineProperty(document.defaultView!, 'PointerEvent', { value: document.defaultView!.MouseEvent })
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

async function fixture(t: TestContext, options: { enabled?: boolean; save?: () => Promise<void>; beforeEnable?: () => boolean | Promise<boolean>; tool?: boolean } = {}) {
  const notices: { text: string; id?: string | number }[] = [], errors: string[] = [], writes: [string, boolean][] = [], toolWrites: [string, string, boolean][] = []
  const settings = create(() => ({
    config: { resourcePreferences: { enabled: { resource: options.enabled ?? false }, tool_states: {} } },
    setResourceEnabled: async (id: string, enabled: boolean) => {
      writes.push([id, enabled])
      await options.save?.()
      settings.setState(state => ({ config: { resourcePreferences: { ...state.config.resourcePreferences, enabled: { ...state.config.resourcePreferences.enabled, [id]: enabled } } } }))
    },
    setToolEnabled: async (server: string, name: string, enabled: boolean) => { toolWrites.push([server, name, enabled]) },
  }))
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@/features/settings/store': { useSettings: settings },
    sonner: { toast: { success: (text: string, options: { id?: string | number }) => notices.push({ text, id: options.id }), error: (text: string) => errors.push(text) } },
  })
  const { ResourceToggle, ToolToggle } = loader.load(loader.source('features/settings/ResourceToggle.tsx'))
  const node = document.body.appendChild(document.createElement('div')), root = createRoot(node)
  t.after(async () => { await React.act(async () => root.unmount()); node.remove() })
  await React.act(async () => root.render(options.tool
    ? React.createElement(ToolToggle, { server: 'server', name: '工具' })
    : React.createElement(ResourceToggle, { id: 'resource', name: '代码审查', beforeEnable: options.beforeEnable })))
  const toggle = () => node.querySelector<HTMLElement>('[role="switch"]')!
  return { notices, errors, writes, toolWrites, toggle, click: () => React.act(async () => { toggle().click() }) }
}

test('default switches show the confirmed state in place without extra success notifications', async t => {
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  const f = await fixture(t, { save: () => pending })
  const original = f.toggle()
  await f.click()
  assert.equal(f.toggle().getAttribute('aria-disabled'), 'true')
  assert.equal(f.toggle().getAttribute('aria-checked'), 'false')
  assert.equal(f.notices.length, 0, '不能在保存确认前提示已开启')
  await React.act(async () => { finish(); await pending })
  assert.equal(f.toggle().getAttribute('aria-checked'), 'true')
  assert.equal(f.toggle(), original)
  await f.click()
  assert.equal(f.toggle().getAttribute('aria-checked'), 'false')
  assert.equal(f.toggle(), original)
  assert.equal(f.notices.length, 0)
  assert.deepEqual(f.writes, [['resource', true], ['resource', false]])
})

test('failed saves keep the previous value and report only the error', async t => {
  const f = await fixture(t, { save: async () => { throw new Error('保存失败') } })
  await f.click()
  assert.equal(f.toggle().getAttribute('aria-checked'), 'false')
  assert.notEqual(f.toggle().getAttribute('aria-disabled'), 'true')
  assert.deepEqual(f.notices, [])
  assert.deepEqual(f.errors, ['保存失败'])
})

test('旧设备的默认开关保留原值并提示更新执行设备', async t => {
  const f = await fixture(t, { save: async () => { throw new Error('default_resource_changes_unavailable') } })
  await f.click()
  assert.equal(f.toggle().getAttribute('aria-checked'), 'false')
  assert.deepEqual(f.errors, ['errors.codes.default_resource_changes_unavailable'])
})

test('a connector awaiting credentials neither saves nor announces success', async t => {
  let finish!: (value: boolean) => void
  let checks = 0
  const permission = new Promise<boolean>(resolve => { finish = resolve })
  const f = await fixture(t, { beforeEnable: () => { checks++; return permission } })
  await f.click()
  assert.equal(checks, 1)
  assert.deepEqual(f.writes, [])
  assert.deepEqual(f.notices, [])
  await React.act(async () => { finish(false); await permission })
  assert.equal(f.toggle().getAttribute('aria-checked'), 'false')
  assert.deepEqual(f.writes, [])
  assert.deepEqual(f.notices, [])
})

test('ordinary tool switches do not announce a new-conversation default', async t => {
  const f = await fixture(t, { tool: true })
  await f.click()
  assert.deepEqual(f.toolWrites, [['server', '工具', false]])
  assert.deepEqual(f.notices, [])
})

const entry = (id: string, defaultUse = false): ResourceLibraryEntry<string> => ({ id, name: id, category: 'team', defaultUse, value: id })

async function libraryFixture(t: TestContext, entries: ResourceLibraryEntry<string>[]) {
  const catalog = create(() => ({ entries, account: 'first' }))
  const loader = createSourceLoader({
    '@/entities/account/store': { useAuth: (select: (state: unknown) => unknown) => {
      const id = catalog(state => state.account)
      return select({ account: { user: { id }, server: { url: 'https://example.test' } } })
    } },
  })
  const { useResourceLibrary: useLibrary } = loader.load(loader.source('features/settings/resource-library.ts')) as { useResourceLibrary: typeof useResourceLibrary }
  let library!: ReturnType<typeof useResourceLibrary<string>>
  function Probe() { library = useLibrary(catalog(state => state.entries)); return null }
  const node = document.body.appendChild(document.createElement('div')), root = createRoot(node)
  t.after(async () => { await React.act(async () => root.unmount()); node.remove() })
  const mount = () => React.act(async () => root.render(React.createElement(React.StrictMode, null, React.createElement(Probe))))
  await mount()
  return {
    library: () => library,
    order: () => library.visible.map(entry => entry.id),
    update: (entries: ResourceLibraryEntry<string>[], account = catalog.getState().account) => React.act(async () => { catalog.setState({ entries, account }) }),
    reopen: async () => { await React.act(async () => root.render(null)); await mount() },
  }
}

test('resource toggles preserve the visit order while filters use current defaults; reopening sorts again', async t => {
  const f = await libraryFixture(t, [entry('A'), entry('B'), entry('Z', true)])
  assert.deepEqual(f.order(), ['Z', 'A', 'B'])
  await f.update([entry('A'), entry('B', true), entry('Z')])
  assert.deepEqual(f.order(), ['Z', 'A', 'B'])
  assert.equal(f.library().visible.find(entry => entry.id === 'B')!.defaultUse, true)
  await React.act(async () => f.library().changeText('B'))
  assert.deepEqual(f.order(), ['B'])
  await React.act(async () => f.library().clear())
  assert.deepEqual(f.order(), ['Z', 'A', 'B'], '清除搜索不重新提取默认启用排序')
  await React.act(async () => f.library().changeDefaultOnly(true))
  assert.deepEqual(f.order(), ['B'], '默认启用筛选读取最新保存状态')
  await React.act(async () => f.library().clear())
  await React.act(async () => f.library().changeCategory('mine'))
  await React.act(async () => f.library().changeCategory('team'))
  assert.deepEqual(f.order(), ['Z', 'A', 'B'], '同一分区的来源切换不改变本次顺序')
  await f.reopen()
  assert.deepEqual(f.order(), ['B', 'A', 'Z'])
})

test('late catalogs and newly added resources get their initial default rank without moving existing choices', async t => {
  const f = await libraryFixture(t, [])
  await f.update([entry('A'), entry('Z', true)])
  assert.deepEqual(f.order(), ['Z', 'A'])
  await f.update([entry('A', true), entry('Z'), entry('Y', true)])
  assert.deepEqual(f.order(), ['Y', 'Z', 'A'])
  await f.update([entry('A', true), entry('Y')])
  assert.deepEqual(f.order(), ['Y', 'A'], '目录移除仍立即反映，已有项保留本次排序依据')
})

test('switching accounts resets default ranks even when resource IDs are the same', async t => {
  const f = await libraryFixture(t, [entry('A'), entry('Z', true)])
  await f.update([entry('A', true), entry('Z')], 'second')
  assert.deepEqual(f.order(), ['A', 'Z'])
  await f.update([entry('A'), entry('Z', true)])
  assert.deepEqual(f.order(), ['A', 'Z'])
})

test('account reset discards ranks captured before the old config is cleared', async t => {
  const previous = [entry('A'), entry('Z', true)]
  const f = await libraryFixture(t, previous)
  // 路由先按新账号重建页面，连接 effect 随后清空旧配置，再异步读入新账号配置。
  await f.update(previous, 'second')
  await f.update([])
  await f.update([entry('A', true), entry('Z')])
  assert.deepEqual(f.order(), ['A', 'Z'], '新账号的首次目录应读取自己的默认启用状态')
})

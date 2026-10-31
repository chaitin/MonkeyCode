/**
 * [INPUT]: 真实工具状态、工作台面板与隔离 DOM。
 * [OUTPUT]: 验证侧栏不显示文件数量及数量不落盘、多工具共存、独立关闭、账号隔离、刷新恢复、对话框内排列菜单的共享状态、拖动/键盘排序、缩放与终端显式创建。
 * [POS]: 可组合工作台交互回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import * as icons from '@hugeicons/core-free-icons'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import type { WorkbenchTool } from '../src/shared/session-ui-state.ts'

function storage(t: { after(fn: () => void): void }) {
  const data = new Map<string, string>()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) } })
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'localStorage', previous); else Reflect.deleteProperty(globalThis, 'localStorage') })
  return data
}

test('tools coexist, close independently, and restore by account without starting terminals', t => {
  storage(t)
  const loader = createSourceLoader({})
  const { useWorkspacePanel: store } = loader.load(loader.source('features/workspace/store.ts'))
  const scope = { accountId: 'a', sessionId: 's' }, other = { accountId: 'b', sessionId: 's' }
  store.getState().restore(scope, true)
  for (const tool of ['browser', 'files', 'changes', 'terminal']) store.getState().showTool(scope, tool)
  assert.deepEqual(store.getState().views['a:s'].panels, ['canvas', 'browser', 'files', 'changes', 'terminal'])
  store.getState().replaceTool(scope, 'canvas', 'files')
  assert.deepEqual(store.getState().views['a:s'].panels, ['browser', 'files', 'changes', 'terminal'], '画布内切换替换当前画布，不追加窗口')
  store.getState().showTool(scope, 'canvas')
  store.getState().replaceTool(scope, 'canvas', 'browser')
  assert.equal(store.getState().views['a:s'].panels.filter((id: string) => id === 'browser').length, 1, '目标已经打开时只收起画布')
  store.getState().closeTool(scope, 'files')
  store.getState().showTool(scope, 'canvas')
  store.getState().reorder(scope, ['canvas', 'browser', 'changes', 'terminal'])
  assert.deepEqual(store.getState().views['a:s'].panels, ['canvas', 'browser', 'changes', 'terminal'])
  store.getState().restore(other)
  assert.equal(store.getState().visible, false)
  assert.deepEqual(store.getState().views['b:s'].panels, [])
  store.setState({ views: {}, visible: false, scope: null })
  store.getState().restore(scope, true)
  assert.deepEqual(store.getState().views['a:s'].panels, ['canvas', 'browser', 'changes', 'terminal'])
  const beforeFolder = store.getState().views['a:s'].panels
  store.getState().openDirectory(scope, 'docs')
  store.getState().selectFile(scope, { source: 'workspace', path: 'a.md', mode: 'preview' })
  assert.deepEqual(store.getState().views['a:s'].panels, beforeFolder, '打开文件夹或文件不追加面板')
  store.getState().selectFile(scope, { source: 'git', path: 'b.md', mode: 'changes' })
  store.getState().fileMode(scope, 'content', 'files')
  assert.equal(store.getState().views['a:s'].files.mode, 'content')
  assert.equal(store.getState().views['a:s'].changes.mode, 'changes')
  store.getState().fileList(scope, 'changes')
  assert.equal(store.getState().views['a:s'].files.path, 'a.md')
  assert.equal(store.getState().views['a:s'].changes, null)
  const order = [...store.getState().views['a:s'].panels].reverse()
  store.getState().reorder(scope, order)
  store.getState().reorder(scope, ['browser', 'browser'])
  assert.deepEqual(store.getState().views['a:s'].panels, order)
  store.getState().restore(other)
  store.getState().setLayout(other, 'columns')
  store.getState().setLayout(scope, 'rows')
  assert.equal(store.getState().views['a:s'].layout, 'rows')
  assert.equal(store.getState().views['b:s'].layout, 'columns', '排列方式按账号隔离')
  store.getState().close()
  store.setState({ views: {} })
  store.getState().restore(scope, true)
  assert.deepEqual(store.getState().views['a:s'].panels, [], '关闭所有面板后刷新不能重新打开默认画布')
  assert.equal(store.getState().views['a:s'].layout, 'rows', '排列方式从对话框菜单修改后可以恢复，且不主动打开工具')
  const saved = JSON.stringify(localStorage.getItem('monkeyai.session-ui.a:s'))
  store.getState().setChangeCount(scope, 4)
  assert.equal(JSON.stringify(localStorage.getItem('monkeyai.session-ui.a:s')), saved, '查询数量不落盘')
  store.setState({ views: {} })
  store.getState().restore(scope, true)
  assert.equal(store.getState().views['a:s'].changeCount, undefined, '刷新后不恢复过期数量')
})

test('layout preferences sanitize unsupported tools and invalid split sizes', t => {
  const data = storage(t)
  const loader = createSourceLoader({})
  const state = loader.load(loader.source('shared/session-ui-state.ts'))
  data.set('monkeyai.session-ui.a:s', JSON.stringify({ workbenchPanels: ['canvas', 'browser', 'canvas', 'unknown'], workbenchLayout: 'floating', workbenchColumnSizes: [0, 100], workbenchRowSizes: [30, 70] }))
  assert.deepEqual(state.readSessionUiState('a:s'), { workbenchPanels: ['canvas', 'browser'], workbenchRowSizes: [30, 70] })
})

test('five tool buttons omit file counts, reflect independent state and only an explicit terminal open creates intent', async t => {
  const dom = createMarkdownDom()
  storage(t)
  const { createRoot } = await import('react-dom/client')
  const scope = { accountId: 'a', sessionId: 's' }
  let intents = 0, terminalAvailable = true
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    'react-i18next': fakeTranslation(),
    '@/services/terminal/index.ts': { clientTerminals: { subscribe: () => () => {}, snapshot: () => terminalAvailable, session: () => ({ firstOpen: async () => { intents++ }, report() {} }) } },
    '@/features/workspace/useContextPanel': { useContextPanel: () => {
      const view = store((s: any) => s.views['a:s'])
      return { scope, view, layout: view?.layout ?? 'grid', setLayout: (layout: 'grid' | 'columns' | 'rows') => store.getState().setLayout(scope, layout), panels: view?.panels ?? [], showTool: (tool: WorkbenchTool) => store.getState().showTool(scope, tool), closeTool: (tool: WorkbenchTool) => store.getState().closeTool(scope, tool) }
    } },
  })
  const { useWorkspacePanel: store } = loader.load(loader.source('features/workspace/store.ts'))
  store.getState().restore(scope, true)
  store.getState().showTool(scope, 'terminal')
  const { WorkbenchToolButtons } = loader.load(loader.source('features/workspace/WorkbenchPanels.tsx'))
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(WorkbenchToolButtons)))
  assert.equal(container.querySelectorAll('button[aria-controls^="workbench-"]').length, 5)
  assert.equal(intents, 0)
  await React.act(async () => store.getState().setChangeCount(scope, 3))
  assert.equal(container.querySelector('.workspace-change-badge'), null, '文件数量不显示在侧栏入口')
  const changes = container.querySelector<HTMLButtonElement>('[aria-controls$="-changes"]')!
  assert.equal(changes.textContent, 'workbench.changes')
  assert.equal(changes.getAttribute('aria-label')?.includes('files.changed'), false)
  await React.act(async () => store.getState().setChangeCount(scope, 0))
  assert.equal(container.querySelector('.workspace-change-badge'), null)
  const button = (tool: string) => container.querySelector<HTMLButtonElement>(`[aria-controls$="-${tool}"]`)!
  await React.act(async () => button('browser').click())
  assert.equal(button('browser').getAttribute('aria-pressed'), 'true')
  assert.equal(button('canvas').getAttribute('aria-pressed'), 'true')
  await React.act(async () => button('terminal').click())
  assert.equal(intents, 0, '收起终端不创建进程')
  await React.act(async () => button('terminal').click())
  assert.equal(intents, 1)
  terminalAvailable = false
  await React.act(async () => root.render(React.createElement(WorkbenchToolButtons)))
  assert.equal(button('terminal').disabled, false, '能力消失后仍可以关闭已打开的终端')
  await React.act(async () => button('terminal').click())
  assert.equal(button('terminal').disabled, true)
})

test('pane close/reopen, reorder, layout changes and keyboard resizing preserve mounted content', async t => {
  const dom = createMarkdownDom()
  storage(t)
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({ '@hugeicons/core-free-icons': icons, 'react-i18next': fakeTranslation(), '@/features/workspace/useContextPanel': {}, '@/services/terminal/index.ts': {} })
  const { useWorkspacePanel: workspaceStore } = loader.load(loader.source('features/workspace/store.ts'))
  const { WorkbenchPanels, normalizedTracks, resizeTracks } = loader.load(loader.source('features/workspace/WorkbenchPanels.tsx'))
  const scope = { accountId: 'a', sessionId: 's' }
  let panels: WorkbenchTool[] = ['canvas', 'browser', 'files', 'changes', 'terminal'], mounts = 0
  function Content({ tool, active }: { tool: string; active: boolean }) {
    React.useEffect(() => { mounts++ }, [])
    return React.createElement('textarea', { 'data-tool': tool, 'data-active': String(active), defaultValue: tool })
  }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = () => root.render(React.createElement(WorkbenchPanels, { scope, panels,
    onClose: (tool: WorkbenchTool) => { panels = panels.filter(id => id !== tool); render() },
    onReorder: (next: WorkbenchTool[]) => { panels = next; render() },
    renderPanel: (tool: string, active: boolean) => React.createElement(Content, { tool, active }),
  }))
  await React.act(async () => render())
  const draft = container.querySelector<HTMLTextAreaElement>('[data-tool="canvas"]')!
  draft.value = '未保存的编辑'
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="workbench.close name=workbench.canvas"]')!.click())
  assert.ok(draft.closest('[hidden]'))
  panels = ['canvas', ...panels]
  await React.act(async () => render())
  assert.equal(draft.closest('[hidden]'), null)
  assert.equal(draft.value, '未保存的编辑')
  const handle = container.querySelector<HTMLButtonElement>('[aria-label^="workbench.canvas ·"]')!
  await React.act(async () => handle.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  assert.equal(panels[1], 'canvas')
  await React.act(async () => workspaceStore.getState().setLayout(scope, 'rows'))
  assert.equal(container.querySelector('.workbench')?.getAttribute('data-layout'), 'rows')
  const separator = container.querySelector<HTMLElement>('[role="separator"]')!
  const before = Number(separator.getAttribute('aria-valuenow'))
  await React.act(async () => separator.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  assert.equal(Number(separator.getAttribute('aria-valuenow')), before + 3)
  assert.equal(container.querySelector('[data-tool="canvas"]'), draft)
  assert.equal(mounts, 5)
  panels = ['canvas']
  await React.act(async () => render())
  assert.equal(container.querySelector('.workbench-layout-toolbar'), null, '单个工具不显示排列工具条')
  panels = []
  await React.act(async () => render())
  assert.equal(container.querySelector('.workbench-layout-toolbar'), null, '没有工具时不显示排列工具条')
  assert.equal(container.querySelectorAll('.workbench-pane:not([hidden])').length, 0)
  panels = ['canvas']
  await React.act(async () => render())
  assert.equal(container.querySelector('[data-tool="canvas"]'), draft)
  assert.equal(draft.value, '未保存的编辑')
  assert.deepEqual(normalizedTracks(undefined, 3), [100 / 3, 100 / 3, 100 / 3])
  assert.deepEqual(resizeTracks([50, 50], 0, 100), [90, 10])
  assert.deepEqual(resizeTracks([50, 50], 0, -100), [10, 90])
})

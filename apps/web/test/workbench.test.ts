/**
 * [INPUT]: 真实工具状态、工作台面板、宿主能力替身与隔离 DOM。
 * [OUTPUT]: 验证纯图标工具入口、无会话标题的菜单与显式会话归属、独立勾选、不显示文件数量及数量不落盘、多工具共存、独立关闭、账号隔离、刷新恢复、对话框内排列菜单的共享状态、拖动/键盘排序、缩放与终端显式创建；预览工具上方不增加会话名或工具标题。
 * [POS]: 可组合工作台交互回归；Win7 关闭设计能力后菜单、导航与布局恢复均不出现画布；导航按钮不作为拖动手柄，排序仍保留独立拖动与键盘入口。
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
  const loader = createSourceLoader({ '@/services/host': { host: {} } })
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

test('hosts without design remove saved canvases and reject canvas opens without replacing other tools', t => {
  const data = storage(t)
  const loader = createSourceLoader({ '@/services/host': { host: { features: { design: false } } } })
  const { useWorkspacePanel: store } = loader.load(loader.source('features/workspace/store.ts'))
  const scope = { accountId: 'a', sessionId: 's' }
  data.set('monkeyai.session-ui.a:s', JSON.stringify({ workbenchPanels: ['browser', 'canvas', 'files'], workbenchLayout: 'rows' }))
  store.getState().restore(scope, true)
  assert.deepEqual(store.getState().views['a:s'].panels, ['browser', 'files'])
  assert.equal(store.getState().views['a:s'].layout, 'rows')
  assert.equal(store.getState().visible, true)
  assert.deepEqual(JSON.parse(data.get('monkeyai.session-ui.a:s')!).workbenchPanels, ['browser', 'files'])
  store.getState().selectFile(scope, { source: 'workspace', path: 'draft.md', mode: 'preview' })
  const before = store.getState()
  store.getState().showTool(scope, 'canvas')
  store.getState().replaceTool(scope, 'files', 'canvas')
  assert.equal(store.getState(), before, '拒绝画布时不关闭现有文件或改变选择')
  store.setState({ views: {} })
  store.getState().restore(scope, true)
  assert.deepEqual(store.getState().views['a:s'].panels, ['browser', 'files'])
  data.set('monkeyai.session-ui.legacy', JSON.stringify({ workbenchPanels: ['canvas'], workspaceOpen: true }))
  for (const sessionId of ['legacy', 'new']) {
    store.getState().restore({ ...scope, sessionId }, true)
    assert.deepEqual(store.getState().views['a:' + sessionId].panels, [])
    assert.equal(store.getState().visible, false, '旧版画布布局与设计默认布局均不留下空工作区')
  }
})

test('hosts without design hide canvas in the tool menu, surface navigation and mounted panels', async t => {
  const dom = createMarkdownDom()
  const data = storage(t)
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    'react-i18next': fakeTranslation(),
    '@/services/host': { host: { features: { design: false } } },
    '@/services/terminal/index.ts': { clientTerminals: { subscribe: () => () => {}, snapshot: () => false } },
  })
  const { useWorkspacePanel: store } = loader.load(loader.source('features/workspace/store.ts'))
  const { WorkbenchToolButtons, WorkbenchPanels } = loader.load(loader.source('features/workspace/WorkbenchPanels.tsx'))
  const { DesignSurfaceNavigation } = loader.load(loader.source('features/workspace/DesignSurfaceNavigation.tsx'))
  const scope = { accountId: 'a', sessionId: 's' }
  data.set('monkeyai.session-ui.a:s', JSON.stringify({ workbenchPanels: ['canvas', 'files'] }))
  store.getState().restore(scope, true)
  function Workspace() {
    const view = store((state: any) => state.views['a:s'])
    return React.createElement(React.Fragment, null,
      React.createElement(WorkbenchToolButtons, { scope, sessionTitle: 's', panels: view.panels, layout: view.layout ?? 'grid',
        onOpen: (tool: WorkbenchTool) => store.getState().showTool(scope, tool), onClose() {}, onLayoutChange() {},
      }),
      React.createElement(WorkbenchPanels, { scope, panels: view.panels, onClose() {}, onReorder() {}, renderPanel: (tool: WorkbenchTool) => tool,
        renderNavigation: (tool: WorkbenchTool) => React.createElement(DesignSurfaceNavigation, { active: tool, deck: false, terminalAvailable: false, onCanvas() {}, onBrowser() {}, onWorkspace() {} }),
      }))
  }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(Workspace)))
  const nav = container.querySelector('nav')!
  assert.deepEqual([...nav.querySelectorAll('button')].map(button => button.getAttribute('aria-label')), ['workspace.tabs.browser', 'workspace.tabs.files', 'workspace.tabs.changes', 'workspace.tabs.terminal'])
  assert.equal(container.querySelector('[data-tool="canvas"]'), null)
  await React.act(async () => container.querySelector<HTMLButtonElement>('.workbench-tool-button')!.click())
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')]
  assert.deepEqual(items.map(item => item.getAttribute('aria-label')), ['workbench.browser', 'workbench.files', 'workbench.changes', 'workbench.terminal'])
  await React.act(async () => items[0].click())
  assert.deepEqual(store.getState().views['a:s'].panels, ['files', 'browser'])
  assert.equal(container.querySelector('[data-tool="canvas"]'), null)
})

test('layout preferences sanitize unsupported tools and invalid split sizes', t => {
  const data = storage(t)
  const loader = createSourceLoader({})
  const state = loader.load(loader.source('shared/session-ui-state.ts'))
  data.set('monkeyai.session-ui.a:s', JSON.stringify({ workbenchPanels: ['canvas', 'browser', 'canvas', 'unknown'], workbenchLayout: 'floating', workbenchColumnSizes: [0, 100], workbenchRowSizes: [30, 70] }))
  assert.deepEqual(state.readSessionUiState('a:s'), { workbenchPanels: ['canvas', 'browser'], workbenchRowSizes: [30, 70] })
})

test('session tool menu keeps independent state and only an explicit terminal open creates intent', async t => {
  const dom = createMarkdownDom()
  storage(t)
  const { createRoot } = await import('react-dom/client')
  const scope = { accountId: 'a', sessionId: 's' }, other = { accountId: 'a', sessionId: 'other' }
  let currentScope = scope, intents = 0, terminalAvailable = true
  const terminalScopes: unknown[] = []
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    'react-i18next': fakeTranslation(),
    '@/services/terminal/index.ts': { clientTerminals: { subscribe: () => () => {}, snapshot: () => terminalAvailable, session: (target: unknown) => { terminalScopes.push(target); return { firstOpen: async () => { intents++ }, report() {} } } } },
  })
  const { useWorkspacePanel: store } = loader.load(loader.source('features/workspace/store.ts'))
  store.getState().restore(scope, true)
  store.getState().showTool(scope, 'terminal')
  const { WorkbenchToolButtons } = loader.load(loader.source('features/workspace/WorkbenchPanels.tsx'))
  function Tools() {
    const view = store((state: any) => state.views[currentScope.accountId + ':' + currentScope.sessionId])
    return React.createElement(WorkbenchToolButtons, {
      key: currentScope.sessionId, scope: currentScope, sessionTitle: currentScope.sessionId,
      panels: view?.panels ?? [], layout: view?.layout ?? 'grid',
      onOpen: (tool: WorkbenchTool) => store.getState().showTool(currentScope, tool),
      onClose: (tool: WorkbenchTool) => store.getState().closeTool(currentScope, tool),
      onLayoutChange: (layout: 'grid' | 'columns' | 'rows') => store.getState().setLayout(currentScope, layout),
    })
  }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(Tools)))
  const trigger = () => container.querySelector<HTMLButtonElement>('button')!
  const openMenu = async () => { await React.act(async () => trigger().click()) }
  const item = (tool: string) => document.querySelector<HTMLElement>('[role="menuitemcheckbox"][aria-controls$="-' + tool + '"]')!
  await openMenu()
  assert.equal(document.querySelectorAll('[role="menuitemcheckbox"][aria-controls^="workbench-"]').length, 5)
  assert.ok(document.querySelector('.workbench-tools-menu')?.textContent?.trim().startsWith('workbench.browser'), '工具菜单直接从浏览器开始，不重复显示会话标题')
  assert.equal(intents, 0)
  assert.equal(trigger().getAttribute('aria-label'), 'workbench.forSession title=s')
  assert.equal(trigger().textContent?.trim(), '', '工具入口不展示文字')
  assert.equal(trigger().querySelectorAll('svg').length, 1, '只显示一个工具图标，不带下拉箭头')
  await React.act(async () => store.getState().setChangeCount(scope, 3))
  assert.equal(document.querySelector('.workspace-change-badge'), null, '工具菜单不显示文件数量')
  assert.equal(item('changes').textContent, 'workbench.changes')
  await React.act(async () => store.getState().restore(other))
  await React.act(async () => item('browser').click())
  assert.deepEqual(store.getState().views['a:s'].panels, ['canvas', 'terminal', 'browser'])
  assert.deepEqual(store.getState().views['a:other'].panels, [], '工具操作使用标题所属会话，不跟随全局选中项')
  await openMenu()
  assert.equal(item('browser').getAttribute('aria-checked'), 'true')
  assert.equal(item('canvas').getAttribute('aria-checked'), 'true')
  await React.act(async () => item('terminal').click())
  assert.equal(intents, 0, '收起终端不创建进程')
  await openMenu()
  await React.act(async () => item('terminal').click())
  assert.equal(intents, 1)
  assert.deepEqual(terminalScopes, [scope])
  terminalAvailable = false
  await React.act(async () => root.render(React.createElement(Tools)))
  await openMenu()
  assert.notEqual(item('terminal').getAttribute('aria-disabled'), 'true', '能力消失后仍可以关闭已打开的终端')
  await React.act(async () => item('terminal').click())
  await openMenu()
  assert.equal(item('terminal').getAttribute('aria-disabled'), 'true')
  currentScope = other
  await React.act(async () => root.render(React.createElement(Tools)))
  assert.equal(trigger().getAttribute('aria-expanded'), 'false', '切换会话关闭旧菜单')
  assert.equal(trigger().getAttribute('aria-label'), 'workbench.forSession title=other')
  await openMenu()
  assert.equal(item('browser').getAttribute('aria-checked'), 'false')
  await React.act(async () => item('files').click())
  assert.deepEqual(store.getState().views['a:other'].panels, ['files'])
})

test('injected five-tool navigation remains separate from the dedicated reorder handle', async t => {
  const dom = createMarkdownDom()
  storage(t)
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({ '@hugeicons/core-free-icons': icons, 'react-i18next': fakeTranslation(), '@/services/terminal/index.ts': {} })
  const { WorkbenchPanels } = loader.load(loader.source('features/workspace/WorkbenchPanels.tsx'))
  const { DesignSurfaceNavigation } = loader.load(loader.source('features/workspace/DesignSurfaceNavigation.tsx'))
  const scope = { accountId: 'a', sessionId: 's' }
  let panels: WorkbenchTool[] = ['changes']
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  const replacements: string[][] = []
  const replace = (from: WorkbenchTool, to: WorkbenchTool) => { replacements.push([from, to]); panels = panels.map(tool => tool === from ? to : tool); render() }
  const render = () => root.render(React.createElement(WorkbenchPanels, {
    scope, panels, onClose() {}, onReorder: (next: WorkbenchTool[]) => { panels = next; render() },
    renderPanel: () => React.createElement('textarea', { defaultValue: 'draft' }),
    renderNavigation: (tool: WorkbenchTool) => React.createElement(DesignSurfaceNavigation, {
      active: tool, deck: false, terminalAvailable: false,
      onCanvas: () => replace(tool, 'canvas'), onBrowser: () => replace(tool, 'browser'), onWorkspace: (tab: WorkbenchTool) => replace(tool, tab),
    }),
  }))
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => render())
  const nav = container.querySelector('.design-surface-navigation')!
  assert.equal(nav.querySelectorAll('button').length, 5)
  for (const button of nav.querySelectorAll('button')) {
    assert.equal(button.getAttribute('draggable'), null)
    assert.equal(button.closest('.workbench-pane-drag'), null)
  }
  assert.equal(container.querySelector<HTMLElement>('.workbench-pane-drag')!.hidden, true)
  assert.equal(nav.querySelector<HTMLButtonElement>('[aria-label="workspace.tabs.terminal"]')!.disabled, true)
  await React.act(async () => nav.querySelector<HTMLButtonElement>('[aria-label="workspace.tabs.files"]')!.click())
  assert.deepEqual(replacements, [['changes', 'files']])
  assert.deepEqual(panels, ['files'], '切换替换当前面板，不追加面板')
  panels = ['files', 'browser']
  await React.act(async () => render())
  const handle = container.querySelector<HTMLButtonElement>('[data-tool="files"] .workbench-pane-drag')!
  assert.equal(handle.hidden, false)
  assert.equal(handle.draggable, true)
  assert.equal(handle.querySelectorAll('svg').length, 1, '独立手柄只放抓手，不重复工具入口')
  await React.act(async () => handle.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  assert.deepEqual(panels, ['browser', 'files'])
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
  assert.equal(container.querySelector('.workbench')?.firstElementChild?.className, 'workbench-grid-scroll', '预览区不增加会话名或工具标题行')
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

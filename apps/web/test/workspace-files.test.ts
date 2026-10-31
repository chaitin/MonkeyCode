/**
 * [INPUT]: 依赖实际工作区组件、文件协议、设备目标与可控宿主边界。
 * [OUTPUT]: 验证变更范围菜单、单一数量角标、普通目录直出文件，以及文件导航、PPTX交付预览去除重复工具栏而保留画布入口、目标终端能力与远程浏览器隔离。
 * [POS]: 工作区界面回归；保留目标文件访问，显式隔离不支持的原生交互。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, extname, resolve } from 'node:path'
import * as React from 'react'
import { createInstance } from 'i18next'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { workspaceBreadcrumbs, workspaceRelativePath, parentDirectory } from '../src/features/workspace/workspace-path.ts'
import zhCN from '../src/shared/i18n/locales/zh-CN.ts'
import { WORKSPACE_IMAGE_DRAG_TYPE } from '../src/shared/workspace-image-drag.ts'
import { TerminalClient } from '../src/services/terminal/client.ts'
import { TERMINAL_PROFILE, type TerminalState } from '@monkeyai/protocol'
import type { ClientContext } from '@agentclientprotocol/sdk'

const require = createRequire(import.meta.url)
const ts = require('typescript')

test('workspace paths produce clickable ancestors and retain workspace boundaries across platforms', () => {
  assert.deepEqual(workspaceBreadcrumbs('/project/docs/api/readme.md', '/project'), [
    { label: 'project', path: '' }, { label: 'docs', path: 'docs' }, { label: 'api', path: 'docs/api' }, { label: 'readme.md', path: 'docs/api/readme.md' },
  ])
  assert.equal(parentDirectory('docs/api/readme.md'), 'docs/api')
  assert.equal(parentDirectory('readme.md'), '')
  assert.equal(workspaceRelativePath('C:\\Project\\docs\\a.md', 'c:\\project'), 'docs/a.md')
  assert.equal(workspaceRelativePath('\\\\HOST\\share\\work\\a.md', '\\\\host\\share\\work'), 'a.md')
  assert.equal(workspaceRelativePath('C:\\', 'C:\\'), '')
  assert.equal(workspaceRelativePath('/a.md', '/'), 'a.md')
  // 消息附件的引用是 file: URI：解码后按工作区相对路径处理，面包屑才不显示编码串
  assert.equal(workspaceRelativePath('file:///project/.monkeyai/uploads/attachment-1/1-%E8%8F%9C.xlsx', '/project'), '.monkeyai/uploads/attachment-1/1-菜.xlsx')
  for (const path of ['/outside/a.md', '/project-copy/a.md', '../private.txt', '/']) assert.equal(workspaceRelativePath(path, '/project'), null)
})

async function fixture(t: TestContext, options: { git?: boolean; gitCount?: number; emptySession?: boolean; content?: string; paginated?: boolean; office?: boolean; remote?: boolean; terminal?: boolean; design?: boolean; deck?: boolean; previewActive?: boolean; onShowCanvas?(): void } = {}) {
  const dom = createMarkdownDom()
  const window = document.defaultView!
  const keys = ['HTMLInputElement', 'HTMLButtonElement', 'HTMLDivElement', 'HTMLAnchorElement', 'SVGElement', 'Document', 'ShadowRoot']
  const saved = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key))
  keys.forEach(key => Object.defineProperty(globalThis, key, { configurable: true, value: (window as any)[key] }))
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: window.MouseEvent })
  const { createRoot } = await import('react-dom/client')
  const i18n = createInstance()
  await i18n.init({ lng: 'zh-CN', resources: { 'zh-CN': { translation: zhCN } }, interpolation: { escapeValue: false } })
  const scope = { accountId: 'account', sessionId: 's' }
  let terminalState: TerminalState = { runtimeInstanceId: crypto.randomUUID(), sessionId: 's', state: 'empty', deleting: false, slotRevision: 0, cols: 0, rows: 0, initialSize: { cols: 0, rows: 0 }, firstSeq: 1, lastSeq: 0, controlGeneration: 0 }
  const requests: { method: string; params: any }[] = []
  const errors: unknown[] = []
  const nativeMounts: string[] = []
  let failList = false, failRead = false, failChanges = false, holdPath: string | null = null
  let release: (() => void) | undefined
  const sessionFiles = options.emptySession ? [] : [{ path: '/project/docs/session.md', operation: 'updated', toolCallId: 'write', messageId: 'm' }]
  const listing = (path: string, offset: number) => {
    const entries = offset ? [{ name: 'tail.md', kind: 'file' }]
      : path ? [{ name: 'Architecture.md', kind: 'file' }, { name: 'nested', kind: 'directory' }]
        : [{ name: 'docs', kind: 'directory' }, { name: 'poster.png', kind: 'file' }, { name: 'README.md', kind: 'file' }, ...(options.office ? [{ name: 'report.docx', kind: 'file' }] : [])]
    return {
      path: '/canonical/project/' + path,
      entries: entries.map(item => ({ ...item, path: '/canonical/project/' + (path ? path + '/' : '') + item.name })),
      nextOffset: options.paginated && path && !offset ? 2 : null,
    }
  }
  const agent = { request: async (method: string, params: any) => {
    requests.push({ method, params })
    if (method === '_monkeyai/terminal/get') return structuredClone(terminalState)
    if (method === '_monkeyai/terminal/open') {
      terminalState = { ...terminalState, ...params, state: 'running', slotRevision: params.expectedRevision + 1, initialSize: { cols: params.cols, rows: params.rows } }
      return structuredClone(terminalState)
    }
    if (method === '_monkeyai/workspace/list') {
      if (failList) { failList = false; throw new Error('Read failed') }
      if (holdPath === params.path) { holdPath = null; await new Promise<void>(resolve => { release = resolve }) }
      return listing(params.path, params.offset)
    }
    if (method === '_monkeyai/workspace/changes') {
      if (failChanges) { failChanges = false; throw new Error('Changes failed') }
      return { git: options.git !== false, files: options.git === false ? [] : Array.from({ length: options.gitCount ?? 1 }, (_, index) => ({ path: index ? '/project/other.md' : '/project/docs/git.md', operation: 'updated', staged: false })) }
    }
    if (method === '_monkeyai/workspace/diff') return { path: params.path, diff: '@@ change @@\n-old\n+new', truncated: false, untracked: false }
    if (method === '_monkeyai/workspace/read' || method === '_monkeyai/session/files/preview') {
      if (failRead) { failRead = false; throw new Error('Refresh failed') }
      if (options.office && /\.(docx|pptx)$/i.test(params.path)) return { path: params.path, kind: 'unavailable', reason: 'binary' }
      return { path: params.path, kind: 'markdown', content: options.content ?? '# Document content', ...(method.includes('/session/') ? { tool: { id: 'write', name: 'Write', status: 'completed' } } : {}) }
    }
    throw new Error('Unexpected request: ' + method)
  } }
  const endpoint = { httpBase: 'http://127.0.0.1:12345', token: 'test' }
  const terminals = new TerminalClient(async () => endpoint)
  if (options.terminal) terminals.attach(agent as unknown as ClientContext, endpoint, { version: 1, profile: TERMINAL_PROFILE, runtimeInstanceId: terminalState.runtimeInstanceId, maxTerminals: 8, maxAttachmentsPerTerminal: 4, maxInputBytes: 16384 })
  const dependencies: Record<string, any> = {
    '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
    'react-i18next': { useTranslation: () => ({ t: i18n.t }) },
    '@/services/acp': { connect: async () => agent },
    '@/services/terminal/index.ts': { clientTerminals: terminals },
    '@/services/host': { windowTarget: () => options.remote ? { transport: 'relay' } : null, host: { kind: 'electron', revealInFolder: async () => { throw new Error('Could not open folder') } } },
    '@/shared/notify-error': { notifyError: (error: unknown) => errors.push(error) },
    '@/features/sessions/store': { useSessions: (select: any) => select({ views: { s: { cwd: '/project', files: sessionFiles } } }) },
    '@/shared/markdown/Markdown': { Markdown: ({ text }: any) => React.createElement('article', null, text) },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => React.createElement('pre', null, 'Recorded change') },
    './BrowserPane': { BrowserPane: () => { nativeMounts.push('browser'); return React.createElement('div', null, 'Browser') } },
    './TerminalPane': { TerminalPane: () => { nativeMounts.push('terminal'); return React.createElement('div', null, 'Terminal') } },
    './HtmlPreview': { HtmlPreview: () => React.createElement('div', null, 'HTML preview') },
    './OfficePreview': { OfficePreview: ({ path }: { path: string }) => React.createElement('div', { 'data-office-preview': path }, 'Office preview') },
  }
  const cache = new Map<string, any>()
  function load(file: string): any {
    if (cache.has(file)) return cache.get(file)
    const module = { exports: {} }
    cache.set(file, module.exports)
    const code = ts.transpileModule(readFileSync(file, 'utf8'), { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
    new Function('require', 'exports', 'module', code)((name: string) => {
      if (name in dependencies) return dependencies[name]
      if (name.endsWith('.css')) return {}
      let target = name.startsWith('@/') ? resolve(import.meta.dirname, '../src', name.slice(2))
        : name.startsWith('@monkeyai/ui/components/') ? resolve(import.meta.dirname, '../../../packages/ui/src/components', name.split('/').at(-1)!)
        : name.startsWith('.') ? resolve(dirname(file), name) : undefined
      if (target) { if (!extname(target)) target += existsSync(target + '.tsx') ? '.tsx' : '.ts'; return load(target) }
      return createRequire(file)(name)
    }, module.exports, module)
    cache.set(file, module.exports)
    return module.exports
  }
  const { useWorkspacePanel, EMPTY_WORKSPACE } = load(resolve(import.meta.dirname, '../src/features/workspace/store.ts'))
  dependencies['@/features/workspace/useContextPanel'] = { useContextPanel: () => {
    const view = useWorkspacePanel((state: any) => state.views['account:s'] ?? EMPTY_WORKSPACE)
    const visible = useWorkspacePanel((state: any) => state.visible)
    return { visible, scope, view, show: (tab: any) => useWorkspacePanel.getState().show(scope, tab), hide: () => useWorkspacePanel.getState().close(), openFile: (file: any, mode: any) => useWorkspacePanel.getState().selectFile(scope, { ...file, source: 'session', mode }) }
  } }
  const { WorkspacePanel } = load(resolve(import.meta.dirname, '../src/features/workspace/WorkspacePanel.tsx'))
  const { DesignSurfaceNavigation } = load(resolve(import.meta.dirname, '../src/features/workspace/DesignSurfaceNavigation.tsx'))
  const navigation = options.design || options.onShowCanvas ? React.createElement(DesignSurfaceNavigation, {
    active: 'files', deck: Boolean(options.deck), previewActive: options.previewActive, terminalAvailable: Boolean(options.terminal), onCanvas: options.onShowCanvas ?? (() => {}),
    onBrowser: () => useWorkspacePanel.getState().show(scope, 'browser'), onWorkspace: (tab: any) => useWorkspacePanel.getState().show(scope, tab),
  }) : undefined
  useWorkspacePanel.getState().show(scope, 'files')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    release?.()
    await React.act(async () => root.unmount())
    terminals.detach()
    container.remove()
    dom.close()
    keys.forEach((key, index) => saved[index] ? Object.defineProperty(globalThis, key, saved[index]!) : Reflect.deleteProperty(globalThis, key))
  })
  await React.act(async () => root.render(React.createElement(WorkspacePanel, { cwd: '/project', files: sessionFiles, navigation, navigationOnly: options.deck })))
  await dom.settle()
  const visible = <T extends Element>(elements: T[]) => elements.filter(element => !element.closest('[hidden]'))
  const button = (name: string) => {
    const result = visible([...document.querySelectorAll<HTMLButtonElement>('button')]).find(element => element.getAttribute('aria-label') === name || element.textContent?.trim() === name)
    assert.ok(result, 'Missing button: ' + name)
    return result
  }
  const click = async (name: string) => { await React.act(async () => button(name).click()); await dom.settle() }
  const current = () => useWorkspacePanel.getState().views['account:s']
  const refresh = () => button('刷新')
  const show = async (tab: string) => { await React.act(async () => useWorkspacePanel.getState().show(scope, tab)); await dom.settle() }
  return { container, dom, current, requests, errors, nativeMounts, scope, store: useWorkspacePanel, button, click, show, refresh,
    active: (selector: string) => visible([...container.querySelectorAll<HTMLElement>(selector)])[0],
    failList: () => { failList = true }, failRead: () => { failRead = true }, failChanges: () => { failChanges = true }, hold: (path: string) => { holdPath = path }, release: async () => { await React.act(async () => release?.()); await dom.settle() },
  }
}

test('files navigate by directory and breadcrumbs; returning from a file preserves the listing and scroll position', async t => {
  const f = await fixture(t)
  assert.equal(f.current().directory, '')
  assert.equal(f.button('上一级目录').disabled, true)
  assert.ok(f.refresh().querySelector('svg'))
  assert.equal(f.refresh().textContent, '')
  await f.click('docs')
  assert.equal(f.current().directory, 'docs')
  const scroller = f.active('.workspace-pane-scroll')
  scroller.scrollTop = 120
  await React.act(async () => scroller.dispatchEvent(new document.defaultView!.Event('scroll', { bubbles: true })))
  const before = f.requests.filter(request => request.method.endsWith('/list')).length
  await f.click('Architecture.md')
  assert.equal(f.current().files.path, 'docs/Architecture.md', 'navigation uses the visible relative path, not a symlink-resolved absolute path')
  assert.ok(f.active('.workspace-file-view').textContent?.includes('Document content'))
  assert.equal(f.button('打开目录 docs').disabled, false)
  await f.click('返回所在目录')
  assert.equal(f.current().directory, 'docs')
  assert.equal(f.active('.workspace-pane-scroll').scrollTop, 120)
  assert.equal(f.requests.filter(request => request.method.endsWith('/list')).length, before)
  await f.click('nested')
  assert.equal(f.current().directory, 'docs/nested')
  await f.click('打开目录 docs')
  assert.equal(f.current().directory, 'docs')
  await f.click('上一级目录')
  assert.equal(f.current().directory, '')
})

test('workspace images expose their session-relative path for internal canvas dragging', async t => {
  const f = await fixture(t)
  const image = f.button('poster.png')
  const text = f.button('README.md')
  assert.equal(image.draggable, true)
  assert.equal(text.draggable, false)
  const values = new Map<string, string>()
  const dataTransfer = { effectAllowed: 'none', setData: (type: string, value: string) => values.set(type, value) }
  const event = new document.defaultView!.Event('dragstart', { bubbles: true })
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
  await React.act(async () => image.dispatchEvent(event))
  assert.equal(dataTransfer.effectAllowed, 'copy')
  assert.deepEqual(JSON.parse(values.get(WORKSPACE_IMAGE_DRAG_TYPE)!), { sessionId: 's', path: 'poster.png', name: 'poster.png' })
})

test('chat references use the source session for reading and keep it while navigating the containing directory', async t => {
  const f = await fixture(t)
  const origin = { sessionId: 'child-session', cwd: '/child-project' }
  await React.act(async () => f.store.getState().selectFile(f.scope, { source: 'workspace', path: 'docs/child.md', mode: 'content', origin, position: { line: 1 } }))
  await f.dom.settle()
  assert.deepEqual(f.requests.filter(request => request.method.endsWith('/read')).at(-1)?.params, { sessionId: 'child-session', path: 'docs/child.md' })
  assert.equal(f.active('.file-panel-source [data-line="1"]')?.textContent, '# Document content')
  assert.equal(f.active('.file-panel-source')?.textContent, '# Document content')
  await f.click('返回所在目录')
  assert.deepEqual(f.current().directoryOrigin, origin)
  assert.deepEqual(f.requests.filter(request => request.method.endsWith('/list')).at(-1)?.params, { sessionId: 'child-session', path: 'docs', offset: 0 })
  await f.click('Architecture.md')
  assert.deepEqual(f.current().files.origin, origin)
  assert.equal(f.requests.filter(request => request.method.endsWith('/read')).at(-1)?.params.sessionId, 'child-session')
})

test('source line navigation preserves the complete file including empty lines and updates without rereading', async t => {
  const content = 'first\r\n\r\n目标行\r\nlast\r\n'
  const f = await fixture(t, { content })
  const file = { source: 'workspace', path: 'docs/lines.md', mode: 'content' }
  for (const line of [3, 2, 50]) {
    await React.act(async () => f.store.getState().selectFile(f.scope, { ...file, position: { line } }))
    await f.dom.settle()
    assert.equal(f.active('.file-panel-source')?.textContent, content)
    const mark = f.active('.file-panel-source-selection')
    if (line === 50) assert.equal(mark, undefined)
    else assert.equal(mark?.dataset.line, String(line))
  }
  assert.equal(f.requests.filter(request => request.method.endsWith('/read')).length, 1)
})

test('a workspace hosted on the design surface uses the shared left navigation without a separate return action', async t => {
  let returned = 0
  const f = await fixture(t, { onShowCanvas: () => { returned++ } })
  await f.click('docs')
  await f.click('Architecture.md')
  assert.ok(f.active('.workspace-file-view'))
  assert.deepEqual([...f.container.querySelectorAll('.workspace-header .design-surface-navigation button')].map(button => button.textContent?.trim()), ['画布', '文件', '浏览器', '变更', '终端'])
  assert.equal(f.container.querySelector('.workspace-collapse'), null)
  assert.equal(f.container.querySelector('.workspace-tab-list'), null)
  await f.click('画布')
  assert.equal(returned, 1)
  assert.equal(f.current().files.path, 'docs/Architecture.md', '返回画布不清空文件选择或改写工作区文件')
})

test('PPTX delivery preview removes the duplicate toolbar while preserving native preview and canvas navigation', async t => {
  let returned = 0
  const f = await fixture(t, { design: true, deck: true, previewActive: true, office: true, onShowCanvas: () => { returned++ } })
  await React.act(async () => f.store.getState().selectFile(f.scope, { source: 'workspace', path: 'presentation.pptx', mode: 'preview', label: '交付预览' }))
  await f.dom.settle()
  assert.ok(f.active('[data-office-preview="presentation.pptx"]'))
  const navigation = f.container.querySelector('.workspace-header .design-surface-navigation')!
  assert.deepEqual([...navigation.querySelectorAll(':scope > button')].map(button => button.textContent?.trim()), ['画布', '预览'])
  assert.deepEqual([...navigation.querySelectorAll('.design-surface-secondary button')].map(button => button.textContent?.trim()), ['浏览器', '变更', '文件', '终端'])
  assert.equal(navigation.querySelector('[aria-label="画布"]')?.getAttribute('aria-pressed'), 'false')
  assert.equal(navigation.querySelector('[aria-label="预览"]')?.getAttribute('aria-pressed'), 'true')
  assert.ok(navigation.querySelector('[aria-label="预览"] svg circle'), '预览沿用画布页的眼睛图标')
  await f.click('预览')
  assert.equal(f.current().files.path, 'presentation.pptx', '点击已选中的预览不重开或修改当前文件')
  assert.equal(f.active('.workspace-file-view .workspace-toolbar'), undefined, '去掉产生遮挡提示的返回、路径及刷新行')
  assert.equal(f.active('.workspace-file-view [aria-label="返回所在目录"]'), undefined)
  await f.click('画布')
  assert.equal(returned, 1, '统一画布导航仍然可以返回')
  assert.equal(f.current().files.path, 'presentation.pptx', '隐藏工具栏不改写文件选择或产物路径')
})

test('ordinary workspace PPTX previews retain file navigation and refresh without a canvas return entry', async t => {
  const f = await fixture(t, { office: true })
  await React.act(async () => f.store.getState().selectFile(f.scope, { source: 'workspace', path: 'presentation.pptx', mode: 'preview' }))
  await f.dom.settle()
  assert.ok(f.active('[data-office-preview="presentation.pptx"]'))
  assert.ok(f.active('.workspace-file-view .workspace-toolbar'))
  assert.ok(f.refresh())
  await f.click('返回所在目录')
  assert.equal(f.current().files, null)
})

test('a PPT workspace keeps full shared navigation while preserving the actual file viewer', async t => {
  const f = await fixture(t, { design: true, deck: true, office: true })
  await f.click('report.docx')
  assert.ok(f.active('[data-office-preview]'))
  assert.deepEqual([...f.container.querySelectorAll('.workspace-header button')].map(button => button.textContent?.trim()), ['画布', '文件', '预览', '浏览器', '变更', '终端'])
  assert.equal(f.container.querySelector('.workspace-header [aria-label="文件"]')?.getAttribute('aria-pressed'), 'true')
  assert.equal(f.container.querySelector('.workspace-tab-list'), null)
  assert.equal(f.container.querySelector('.workspace-collapse'), null)
  assert.ok(f.refresh(), '文件刷新与查看器操作不被移除')
})

test('one refresh action reloads the current folder/file, retains content on failure, and folder-reveal failures do not clear the preview', async t => {
  const f = await fixture(t)
  await f.click('docs')
  f.failList()
  await f.click('刷新')
  assert.equal(f.current().directory, 'docs')
  assert.ok(f.active('.workspace-pane-scroll').textContent?.includes('无法读取这个目录'))
  assert.equal(f.refresh().disabled, false)
  await f.click('Architecture.md')
  const before = f.requests.length
  await f.click('内容')
  await f.click('预览')
  assert.equal(f.requests.length, before, 'view modes reuse the loaded content')
  f.failRead()
  await f.click('刷新')
  assert.ok(f.active('.workspace-file-view').textContent?.includes('显示上次读取的内容'))
  assert.ok(f.active('.workspace-file-view').textContent?.includes('Document content'))
  await f.click('在文件夹中显示')
  assert.equal(f.errors.length, 1)
  assert.ok(f.active('.workspace-file-view').textContent?.includes('Document content'))
  await f.show('terminal')
  await f.show('files')
  assert.equal(f.current().files.path, 'docs/Architecture.md')
})

test('changes return to the selected source, while path navigation opens the containing folder in Files', async t => {
  const f = await fixture(t)
  await f.show('changes')
  const scroller = f.active('.workspace-pane-scroll')
  scroller.scrollTop = 80
  await React.act(async () => scroller.dispatchEvent(new document.defaultView!.Event('scroll', { bubbles: true })))
  const before = f.requests.filter(request => request.method.endsWith('/changes')).length
  await React.act(async () => f.active('.changed-file-row').click())
  await f.dom.settle()
  assert.equal(f.current().changes.mode, 'changes')
  await f.click('返回变更列表')
  assert.equal(f.current().changesSource, 'git')
  assert.equal(f.active('.workspace-pane-scroll').scrollTop, 80)
  assert.equal(f.requests.filter(request => request.method.endsWith('/changes')).length, before)
  await f.click(zhCN.workspace.changes.source)
  const source = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(item => item.textContent?.includes(zhCN.workspace.changes.session))!
  assert.ok(source)
  await React.act(async () => source.click())
  await f.dom.settle()
  assert.equal(f.current().changesSource, 'session')
  assert.equal(f.active('.workspace-pane-scroll').scrollTop, 0, 'each changes source retains its own scroll position')
  const row = f.active('.changed-file-row')
  await React.act(async () => row.click())
  await f.dom.settle()
  assert.equal(f.current().changes.mode, 'changes')
  assert.ok(f.active('.workspace-file-view').textContent?.includes('Recorded change'))
  await f.click('返回变更列表')
  assert.equal(f.current().changesSource, 'session')
  await React.act(async () => f.active('.changed-file-row').click())
  await f.dom.settle()
  await f.click('打开目录 docs')
  assert.equal(f.current().tab, 'files')
  assert.equal(f.current().directory, 'docs')
  await f.show('changes')
  assert.equal(f.current().changes.path, '/project/docs/session.md')
})

test('Git changes use an inline scope menu and keep the file count only on navigation', async t => {
  const f = await fixture(t, { gitCount: 2 })
  await f.show('changes')
  assert.equal(f.active('.workspace-view-modes, .workspace-view-caption'), undefined)
  assert.equal(f.active('.workspace-toolbar')?.nextElementSibling?.className, 'workspace-pane-scroll')
  assert.equal(f.active('.workspace-tab-count')?.textContent, '2')
  assert.equal(f.current().changeCount, 2)
  assert.ok(f.active('.workspace-toolbar-actions .workspace-changes-scope'))
  await f.click(zhCN.workspace.changes.source)
  const choices = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
  assert.deepEqual(choices.map(item => item.textContent), [zhCN.workspace.changes.workingTree, zhCN.workspace.changes.session])
  assert.equal(choices[0].getAttribute('aria-checked'), 'true')
  await React.act(async () => choices[1].click())
  await f.dom.settle()
  assert.equal(f.button(zhCN.workspace.changes.source).getAttribute('aria-expanded'), 'false')
  assert.equal(f.button(zhCN.workspace.changes.source).textContent, zhCN.workspace.changes.conversationChanges)
  assert.equal(f.current().changesSource, 'session')
  assert.equal(f.active('.workspace-tab-count')?.textContent, '1')
  assert.equal(f.current().changeCount, 1)
  assert.equal(f.active('.changed-file-list')?.textContent?.includes('session.md'), true)
  await f.click(zhCN.workspace.changes.source)
  const all = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(item => item.textContent === zhCN.workspace.changes.workingTree)!
  await React.act(async () => all.click())
  await f.dom.settle()
  assert.equal(f.current().changeCount, 2)
  assert.equal(f.active('.workspace-tab-count')?.textContent, '2')
})

test('ordinary folders show conversation files without a scope row, menu or Git notice', async t => {
  const f = await fixture(t, { git: false })
  await f.show('changes')
  assert.equal(f.active('.workspace-view-modes, .workspace-view-caption, .workspace-changes-scope, .workspace-pane-notice'), undefined)
  assert.equal(f.active('.workspace-toolbar')?.nextElementSibling?.className, 'workspace-pane-scroll')
  assert.equal(f.active('.changed-file-list')?.textContent?.includes('session.md'), true)
  assert.equal(f.active('.workspace-tab-count')?.textContent, '1')
  assert.equal(f.current().changeCount, 1)
})

test('empty ordinary folders omit the count and Git lookup errors retain a working refresh', async t => {
  const f = await fixture(t, { git: false, emptySession: true })
  f.failChanges()
  await f.show('changes')
  assert.equal(f.active('[role="alert"]')?.textContent?.trim(), zhCN.workspace.changes.error)
  assert.equal(f.active('.workspace-changes-scope, .workspace-tab-count'), undefined)
  await f.click('刷新')
  assert.equal(f.active('[role="alert"], .workspace-changes-scope, .workspace-tab-count'), undefined)
  assert.equal(f.current().changeCount, 0)
  assert.equal(f.active('.file-panel-empty')?.textContent, zhCN.files.empty)
  const scope = f.store.getState().scope
  f.store.getState().setChangeCount({ accountId: 'other', sessionId: 's' }, 7)
  assert.equal(f.current().changeCount, 0, '数量按账号与对话隔离')
  assert.deepEqual(f.store.getState().scope, scope, '后台数量更新不抢当前工作区')
})

test('paginated folders retain loaded entries after viewing a file and refresh from the first page', async t => {
  const f = await fixture(t, { paginated: true })
  await f.click('docs')
  await f.click(zhCN.workspace.files.more)
  assert.equal(f.requests.at(-1)?.params.offset, 2)
  assert.ok(f.active('.workspace-directory-list').textContent?.includes('Architecture.md'))
  const before = f.requests.filter(request => request.method.endsWith('/list')).length
  await f.click('tail.md')
  await f.click('返回所在目录')
  assert.equal(f.current().directory, 'docs')
  assert.ok(f.active('.workspace-directory-list').textContent?.includes('tail.md'))
  assert.equal(f.requests.filter(request => request.method.endsWith('/list')).length, before)
  await f.click('刷新')
  assert.equal(f.requests.at(-1)?.params.offset, 0)
  assert.equal(f.active('.workspace-directory-list').textContent?.includes('tail.md'), false)
  assert.ok(f.button(zhCN.workspace.files.more))
})

test('deep paths expose omitted ancestors in a menu and navigate to the chosen directory', async t => {
  const f = await fixture(t)
  await React.act(async () => f.store.getState().openDirectory(f.scope, 'one/two/three'))
  await f.dom.settle()
  await f.click('Architecture.md')
  await f.click('查看上级目录')
  const ancestor = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'one/two')
  assert.ok(ancestor)
  await React.act(async () => ancestor.click())
  await f.dom.settle()
  assert.equal(f.current().directory, 'one/two')
  assert.equal(f.current().files, null)
  assert.equal(f.requests.at(-1)?.params.path, 'one/two')
})

test('late directory responses cannot replace the current folder and browsing state is isolated by account', async t => {
  const f = await fixture(t)
  f.hold('docs')
  await f.click('docs')
  assert.equal(f.refresh().disabled, true)
  await f.click('打开目录 project')
  await f.release()
  assert.equal(f.current().directory, '')
  assert.ok(f.active('.workspace-directory-list').textContent?.includes('README.md'))
  assert.equal(f.active('.workspace-directory-list').textContent?.includes('Architecture.md'), false)
  await React.act(async () => f.store.getState().openDirectory({ accountId: 'another', sessionId: 's' }, 'private'))
  assert.equal(f.current().directory, '')
})

test('office documents preview through the office host instead of showing a binary notice', async t => {
  const f = await fixture(t, { office: true })
  await f.click('report.docx')
  assert.equal(f.current().files.path, 'report.docx')
  const view = f.active('.workspace-file-view')
  assert.ok(view.querySelector('[data-office-preview]'), 'office preview renders')
  assert.equal(view.textContent?.includes(zhCN.files.unavailable.binary), false, 'binary notice is suppressed for office files')
})

test('a remote runtime without terminal capability retains files and never mounts native terminal or browser views', async t => {
  const f = await fixture(t, { remote: true })
  assert.ok(f.requests.some(request => request.method === '_monkeyai/workspace/list'))
  const terminal = f.button('终端')
  assert.equal(terminal.getAttribute('aria-disabled'), 'true')
  assert.equal(terminal.title, zhCN.errors.codes.terminal_unavailable)
  await f.click('终端')
  assert.equal(f.current().tab, 'files', 'disabled terminal entry cannot switch tabs')
  for (const tab of ['terminal', 'browser']) {
    await f.show(tab)
    assert.equal(f.active('[role="status"]').textContent, tab === 'terminal' ? zhCN.errors.codes.terminal_unavailable : zhCN.errors.codes.remote_host_unsupported)
    assert.deepEqual(f.nativeMounts, [])
    await f.click('文件')
    assert.equal(f.current().tab, 'files')
  }
  assert.deepEqual(f.nativeMounts, [], 'hidden keepMounted panes must not initialize a local native service')
})

test('negotiated remote terminal restores without creating and an explicit tab click opens exactly once', async t => {
  const f = await fixture(t, { remote: true, terminal: true })
  assert.notEqual(f.button('终端').getAttribute('aria-disabled'), 'true')
  await f.show('terminal')
  assert.ok(f.nativeMounts.includes('terminal'))
  assert.equal(f.requests.filter(request => request.method === '_monkeyai/terminal/open').length, 0)
  await f.click('文件'); await f.click('终端')
  assert.equal(f.requests.filter(request => request.method === '_monkeyai/terminal/open').length, 1)
  await f.click('文件'); await f.click('终端')
  assert.equal(f.requests.filter(request => request.method === '_monkeyai/terminal/open').length, 1)
  assert.equal(f.nativeMounts.includes('browser'), false)
})


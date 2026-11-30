/**
 * [INPUT]: 依赖实际工作区组件、文件协议、设备目标与可控宿主边界。
 * [OUTPUT]: 验证左右两种界面方向下的目录树调宽与取消、对话新文件自动刷新、范围切换与空筛选恢复、空目录打开与远程隔离、收起保留读取器、分页与差异，以及文件名相对路径提示、完整路径复制、来源会话、PPTX、目标终端能力与远程浏览器隔离。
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
import { workspaceAbsolutePath, workspaceBreadcrumbs, workspaceRelativePath, parentDirectory } from '../src/features/workspace/workspace-path.ts'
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
  assert.equal(workspaceAbsolutePath('docs/说明.md', '/project'), '/project/docs/说明.md')
  assert.equal(workspaceAbsolutePath('file:///tmp/%E8%8F%9C.xlsx', '/project'), '/tmp/菜.xlsx')
  assert.equal(workspaceAbsolutePath('file:///C:/Docs/a%20b.txt', '/project'), 'C:/Docs/a b.txt')
  assert.equal(workspaceAbsolutePath('file://server/share/a%20b.txt', '/project'), '//server/share/a b.txt')
  assert.equal(workspaceRelativePath('file://server/share/work/a.txt', '//server/share/work'), 'a.txt')
  assert.equal(workspaceAbsolutePath('docs/a.md', ''), 'docs/a.md', '没有来源目录时不能虚构根路径')
  for (const path of ['/outside/a.md', '/project-copy/a.md', '../private.txt', '/']) assert.equal(workspaceRelativePath(path, '/project'), null)
})

async function fixture(t: TestContext, options: { git?: boolean; gitCount?: number; untracked?: boolean; emptySession?: boolean; emptyWorkspace?: boolean; content?: string; paginated?: boolean; office?: boolean; remote?: boolean; terminal?: boolean; design?: boolean; deck?: boolean; onShowCanvas?(): void } = {}) {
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
  const openedDirectories: string[] = []
  const requests: { method: string; params: any }[] = []
  const errors: unknown[] = []
  const notices: { kind: string; text: string }[] = []
  const nativeMounts: string[] = []
  let failList = false, failRead = false, failChanges = false, holdPath: string | null = null
  let release: (() => void) | undefined
  let sessionFiles = options.emptySession ? [] : [{ path: '/project/docs/session.md', operation: 'updated', toolCallId: 'write', messageId: 'm' }]
  const addedFiles: { name: string; kind: string }[] = []
  const listing = (path: string, offset: number) => {
    const entries = options.emptyWorkspace ? [] : offset ? [{ name: 'tail.md', kind: 'file' }]
      : path ? [{ name: 'Architecture.md', kind: 'file' }, { name: 'nested', kind: 'directory' }]
        : [{ name: 'docs', kind: 'directory' }, { name: 'poster.png', kind: 'file' }, { name: 'README.md', kind: 'file' }, ...(options.office ? [{ name: 'report.docx', kind: 'file' }] : [])]
    return {
      path: '/canonical/project/' + path,
      entries: [...entries, ...(!path ? addedFiles : [])].map(item => ({ ...item, path: '/canonical/project/' + (path ? path + '/' : '') + item.name })),
      nextOffset: options.paginated && path && !offset ? 2 : null,
    }
  }
  const agent = { request: async (method: string, params: any) => {
    requests.push({ method, params })
    if (method === '_monkeyai/terminal/list') return { runtimeInstanceId: terminalState.runtimeInstanceId, activeCount: terminalState.state === 'running' ? 1 : 0, maxTerminals: 8, items: terminalState.state === 'running' ? [terminalState] : [] }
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
      return { git: options.git !== false, files: options.git === false ? [] : Array.from({ length: options.gitCount ?? 1 }, (_, index) => ({ path: index ? '/project/other.md' : '/project/docs/git.md', operation: options.untracked ? 'created' : 'updated', staged: !options.untracked })) }
    }
    if (method === '_monkeyai/workspace/diff') return { path: params.path, diff: options.untracked ? '' : '@@ change @@\n-old\n+new', truncated: false, untracked: Boolean(options.untracked) }
    if (method === '_monkeyai/workspace/read' || method === '_monkeyai/session/files/preview') {
      if (failRead) { failRead = false; throw new Error('Refresh failed') }
      if (options.office && /\.(docx|pptx)$/i.test(params.path)) return { path: params.path, kind: 'unavailable', reason: 'binary' }
      return { path: params.path, kind: 'markdown', content: options.content ?? '# Document content', ...(method.includes('/session/') ? { tool: { id: 'write', name: 'Write', status: 'completed', input: { file_path: params.path, content: 'Recorded change' } } } : {}) }
    }
    throw new Error('Unexpected request: ' + method)
  } }
  const endpoint = { httpBase: 'http://127.0.0.1:12345', token: 'test' }
  const terminals = new TerminalClient(async () => endpoint)
  if (options.terminal) terminals.attach(agent as unknown as ClientContext, endpoint, { version: 1, profile: TERMINAL_PROFILE, runtimeInstanceId: terminalState.runtimeInstanceId, maxTerminals: 8, maxAttachmentsPerTerminal: 4, maxInputBytes: 16384 })
  const dependencies: Record<string, any> = {
    '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
    'react-i18next': { useTranslation: () => ({ t: i18n.t, i18n }) },
    'sonner': { toast: { success: (text: string) => notices.push({ kind: 'success', text }), error: (text: string) => notices.push({ kind: 'error', text }) } },
    '@/services/acp': { connect: async () => agent },
    '@/services/terminal/index.ts': { clientTerminals: terminals },
    '@/services/host': { windowTarget: () => options.remote ? { transport: 'relay' } : null, host: { kind: 'electron', openDirectory: async (path: string) => { openedDirectories.push(path) }, revealInFolder: async () => { throw new Error('Could not open folder') } } },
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
    active: 'files', terminalAvailable: Boolean(options.terminal), onCanvas: options.onShowCanvas ?? (() => {}),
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
    const result = visible([...document.querySelectorAll<HTMLButtonElement>('button')]).find(element => element.getAttribute('aria-label') === name || element.textContent?.trim() === name || element.querySelector('.files-tree-name')?.textContent === name)
    assert.ok(result, 'Missing button: ' + name)
    return result
  }
  const click = async (name: string) => { await React.act(async () => button(name).click()); await dom.settle() }
  const current = () => useWorkspacePanel.getState().views['account:s']
  const refresh = () => button('刷新')
  const show = async (tab: string) => { await React.act(async () => useWorkspacePanel.getState().show(scope, tab)); await dom.settle() }
  return { container, dom, current, requests, openedDirectories, errors, notices, nativeMounts, scope, store: useWorkspacePanel, button, click, show, refresh,
    addFile: async (name: string) => {
      addedFiles.push({ name, kind: 'file' })
      sessionFiles = [...sessionFiles, { path: '/project/' + name, operation: 'created', toolCallId: 'new-write', messageId: 'new-message' }]
      await React.act(async () => root.render(React.createElement(WorkspacePanel, { cwd: '/project', files: sessionFiles, navigation, navigationOnly: options.deck })))
      await dom.settle()
    },
    active: (selector: string) => visible([...container.querySelectorAll<HTMLElement>(selector)])[0],
    failList: () => { failList = true }, failRead: () => { failRead = true }, failChanges: () => { failChanges = true }, hold: (path: string) => { holdPath = path }, release: async () => { await React.act(async () => release?.()); await dom.settle() },
  }
}

test('the tree stays beside the reader; collapsing preserves selection, preview and scroll', async t => {
  const f = await fixture(t)
  await f.click('docs')
  assert.equal(f.current().directory, '', '展开目录不改变文件位置')
  const scroller = f.active('.files-tree-scroll')
  scroller.scrollTop = 120
  const before = f.requests.filter(request => request.method.endsWith('/list')).length
  await f.click('Architecture.md')
  assert.equal(f.current().files.path, 'docs/Architecture.md')
  const reader = f.active('.workspace-file-view')
  assert.ok(reader.textContent?.includes('Document content'))
  assert.equal(f.active('[role="treeitem"][aria-selected="true"]')?.dataset.path, 'docs/Architecture.md')
  await f.click('收起目录树')
  assert.equal(f.active('.files-tree-scroll'), undefined)
  assert.equal(f.active('.workspace-file-view'), reader)
  await f.click('展开目录树')
  assert.equal(f.active('.files-tree-scroll'), scroller)
  assert.equal(scroller.scrollTop, 120)
  assert.equal(f.requests.filter(request => request.method.endsWith('/list')).length, before)
  await f.click('docs')
  assert.equal(f.active('.workspace-file-view'), reader, '折叠文件夹不关闭右侧文件')
})

test('new conversation files refresh the tree while keeping expanded directories and the reader', async t => {
  const f = await fixture(t, { emptySession: true })
  await f.click('docs')
  await f.click('README.md')
  const reader = f.active('.workspace-file-view')
  await f.addFile('new.ts')
  assert.ok(f.button('new.ts'))
  assert.equal(f.button('docs').getAttribute('aria-expanded'), 'true')
  assert.equal(f.current().files.path, 'README.md')
  assert.equal(f.active('.workspace-file-view'), reader, '刷新目录不重挂当前预览')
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

test('file tree resizing commits on release, cancels cleanly and keeps the reader mounted', async t => {
  const f = await fixture(t)
  await f.click('README.md')
  const reader = f.active('.workspace-file-view'), container = f.active('.files-workspace'), tree = f.active('.files-tree')
  const window = document.defaultView!
  let extent = 900
  container.getBoundingClientRect = () => new window.DOMRect(0, 0, extent, 600)
  tree.getBoundingClientRect = () => new window.DOMRect(0, 0, Math.min(parseFloat(container.style.getPropertyValue('--files-tree-width')), extent - 320), 600)
  const handle = () => f.active('.files-tree-resize')
  const pointer = async (type: string, x: number, target: EventTarget = window) => {
    const event = new window.MouseEvent(type, { bubbles: true, clientX: x, button: 0 })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    await React.act(async () => target.dispatchEvent(event))
  }
  await pointer('pointerdown', 208, handle())
  await pointer('pointermove', 308)
  assert.equal(container.style.getPropertyValue('--files-tree-width'), '308px')
  assert.equal(f.current().treeWidth, undefined, '拖动期间不逐帧保存偏好')
  assert.ok(document.querySelector('.files-tree-resize-shield'))
  await pointer('pointercancel', 308)
  assert.equal(container.style.getPropertyValue('--files-tree-width'), '208px')
  assert.equal(document.querySelector('.files-tree-resize-shield'), null)
  await pointer('pointerdown', 208, handle())
  await pointer('pointermove', 308)
  await pointer('pointerup', 308)
  assert.equal(f.current().treeWidth, 308)
  assert.equal(f.active('.workspace-file-view'), reader)
  await f.click('收起目录树')
  assert.equal(handle(), undefined)
  await f.click('展开目录树')
  assert.equal(container.style.getPropertyValue('--files-tree-width'), '308px')
  assert.equal(f.active('.workspace-file-view'), reader)
  const key = async (key: string) => React.act(async () => handle().dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true })))
  await key('End')
  assert.equal(f.current().treeWidth, 480)
  extent = 700
  await key('ArrowLeft')
  assert.equal(f.current().treeWidth, 356, '窗口缩小时按实际显示宽度调节，给正文保留空间')
  await key('Home')
  assert.equal(f.current().treeWidth, 180)
  await React.act(async () => handle().dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })))
  assert.equal(f.current().treeWidth, 208)
  document.documentElement.dir = 'rtl'
  await key('ArrowLeft')
  assert.equal(f.current().treeWidth, 232)
  await key('ArrowRight')
  assert.equal(f.current().treeWidth, 208)
  await pointer('pointerdown', 400, handle())
  await pointer('pointermove', 348)
  await pointer('pointerup', 348)
  assert.equal(f.current().treeWidth, 260, '向左拖动右侧目录树的边缘应增宽')
  await React.act(async () => handle().dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })))
  await pointer('pointerdown', 400, handle())
  await pointer('pointermove', 348)
  document.documentElement.dir = 'ltr'
  await pointer('pointerup', 348)
  assert.equal(f.current().treeWidth, 208, '拖动途中切换阅读方向时保留原宽度')
  await pointer('pointerdown', 208, handle())
  await pointer('pointermove', 320)
  await React.act(async () => window.dispatchEvent(new window.Event('blur')))
  assert.equal(container.style.getPropertyValue('--files-tree-width'), '208px')
  assert.equal(document.querySelector('.files-tree-resize-shield'), null)
  await pointer('pointerdown', 208, handle())
  await pointer('pointermove', 320)
  await React.act(async () => f.store.getState().close())
  assert.equal(document.querySelector('.files-tree-resize-shield'), null, '关闭工具必须清理拖动遮罩')
})

test('chat references use the source session for reading and keep it while navigating the containing directory', async t => {
  const f = await fixture(t)
  const copied: string[] = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text) } } })
  const origin = { sessionId: 'child-session', cwd: '/child-project' }
  await React.act(async () => f.store.getState().selectFile(f.scope, { source: 'workspace', path: 'docs/child.md', mode: 'content', origin, position: { line: 1 } }))
  await f.dom.settle()
  assert.deepEqual(f.requests.filter(request => request.method.endsWith('/read')).at(-1)?.params, { sessionId: 'child-session', path: 'docs/child.md' })
  assert.equal(f.active('.file-panel-source [data-line="1"]')?.textContent, '# Document content')
  assert.equal(f.active('.file-panel-source')?.textContent, '# Document content')
  await React.act(async () => f.active('.workspace-file-title').focus())
  await f.dom.settle()
  assert.equal(document.querySelector('.workspace-file-path-tooltip')?.textContent, 'docs/child.md', '提示相对于文件来源会话的工作区')
  await React.act(async () => f.active('.workspace-file-title').blur())
  await f.click('复制完整路径')
  assert.deepEqual(copied, ['/child-project/docs/child.md'], '复制文件来源会话的路径，不使用当前会话目录')
  assert.ok(f.button('已复制'))
  assert.deepEqual(f.notices, [{ kind: 'success', text: '路径已复制' }])
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('denied') } } })
  await f.click('已复制')
  assert.deepEqual(f.notices.at(-1), { kind: 'error', text: '复制失败，请重试' })
  assert.deepEqual(f.current().directoryOrigin, origin)
  assert.deepEqual(f.requests.filter(request => request.method.endsWith('/list')).at(-1)?.params, { sessionId: 'child-session', path: 'docs', offset: 0 })
  await f.click('Architecture.md')
  assert.deepEqual(f.current().files.origin, origin)
  assert.equal(f.requests.filter(request => request.method.endsWith('/read')).at(-1)?.params.sessionId, 'child-session')
})

test('reselecting a file in the tree preserves its exact device reference and source position', async t => {
  const f = await fixture(t)
  const fileRef = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', sessionId: 's', path: 'README.md' }
  const selection = { source: 'workspace', path: 'README.md', mode: 'content', fileRef, label: '说明文档', position: { line: 1 } }
  await React.act(async () => f.store.getState().selectFile(f.scope, selection))
  await f.dom.settle()
  const before = f.requests.filter(request => request.method.endsWith('/read')).length
  await f.click('README.md')
  assert.deepEqual(f.current().files, selection)
  assert.equal(f.requests.filter(request => request.method.endsWith('/read')).length, before)
})

test('source line navigation preserves the complete file including empty lines and updates without rereading', async t => {
  const content = 'first\r\n\r\n目标行\r\nlast\r\n'
  const f = await fixture(t, { content })
  const file = { source: 'workspace', path: 'docs/lines.md', mode: 'content' }
  for (const line of [3, 2, 50]) {
    await React.act(async () => f.store.getState().selectFile(f.scope, { ...file, position: { line } }))
    await f.dom.settle()
    assert.equal(f.active('.file-panel-source')?.textContent, content.replaceAll('\r\n', '\n'))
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
  assert.deepEqual([...f.container.querySelectorAll('.workspace-header .design-surface-navigation button')].map(button => button.textContent?.trim()), ['文件', '画布', '浏览器', '终端'])
  assert.equal(f.container.querySelector('.workspace-collapse'), null)
  assert.equal(f.container.querySelector('.workspace-tab-list'), null)
  await f.click('画布')
  assert.equal(returned, 1)
  assert.equal(f.current().files.path, 'docs/Architecture.md', '返回画布不清空文件选择或改写工作区文件')
})

test('PPTX delivery preview shares the file workspace while preserving native preview and canvas navigation', async t => {
  let returned = 0
  const f = await fixture(t, { design: true, deck: true, office: true, onShowCanvas: () => { returned++ } })
  await React.act(async () => f.store.getState().selectFile(f.scope, { source: 'workspace', path: 'presentation.pptx', mode: 'preview', label: '交付预览' }))
  await f.dom.settle()
  assert.ok(f.active('[data-office-preview="presentation.pptx"]'))
  const navigation = f.container.querySelector('.workspace-header .design-surface-navigation')!
  assert.deepEqual([...navigation.querySelectorAll(':scope > button')].map(button => button.textContent?.trim()), ['文件'])
  assert.deepEqual([...navigation.querySelectorAll('.design-surface-secondary button')].map(button => button.textContent?.trim()), ['画布', '浏览器', '终端'])
  assert.equal(navigation.querySelector('[aria-label="画布"]')?.getAttribute('aria-pressed'), 'false')
  assert.equal(navigation.querySelector('[aria-label="文件"]')?.getAttribute('aria-pressed'), 'true')
  assert.equal(navigation.querySelector('[aria-label="预览"]'), null, 'PPTX 预览归属于文件工具')
  await f.click('文件')
  assert.equal(f.current().files.path, 'presentation.pptx', '点击已选中的文件工具不重开或修改当前文件')
  assert.ok(f.active('.workspace-file-view .workspace-toolbar'), '交付预览沿用统一文件工具栏')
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
  await f.click('README.md')
  assert.equal(f.current().files.path, 'README.md')
})

test('a PPT workspace keeps full shared navigation while preserving the actual file viewer', async t => {
  const f = await fixture(t, { design: true, deck: true, office: true })
  await f.click('report.docx')
  assert.ok(f.active('[data-office-preview]'))
  assert.deepEqual([...f.container.querySelectorAll('.workspace-header button')].map(button => button.textContent?.trim()), ['文件', '画布', '浏览器', '终端'])
  assert.equal(f.container.querySelector('.workspace-header [aria-label="文件"]')?.getAttribute('aria-pressed'), 'true')
  assert.equal(f.container.querySelector('.workspace-tab-list'), null)
  assert.equal(f.container.querySelector('.workspace-collapse'), null)
  assert.ok(f.refresh(), '文件刷新与查看器操作不被移除')
})

test('one refresh action reloads the current folder/file, retains content on failure, and folder-reveal failures do not clear the preview', async t => {
  const f = await fixture(t)
  await f.click('docs')
  f.failList()
  await f.click('刷新文件列表')
  assert.equal(f.current().directory, '')
  assert.ok(f.active('.files-tree-scroll').textContent?.includes('无法读取这个目录'))
  assert.equal(f.button('刷新文件列表').disabled, false)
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

test('an untracked Git file shows its current lines with no prior version', async t => {
  const f = await fixture(t, { untracked: true, content: 'أصل / source' })
  await f.show('changes')
  await f.click('git.md')
  assert.equal(f.active('.files-diff-basis').textContent, 'Git 未跟踪文件的当前内容')
  assert.equal(f.active('.file-diff-lines').dir, 'ltr')
  assert.equal(f.active('.file-diff-line[data-diff="add"] code').textContent, 'أصل / source')
  assert.equal(f.active('.file-diff-line[data-diff="remove"]'), undefined)
})

test('Git and conversation scopes use one file selection and retain exact operation references', async t => {
  const f = await fixture(t)
  await f.show('changes')
  assert.equal(f.current().tab, 'files', '旧入口迁入文件工具')
  await f.click('git.md')
  assert.equal(f.current().files.mode, 'changes')
  assert.ok(f.active('.workspace-diff [data-diff="add"] code')?.textContent?.includes('new'))
  assert.ok(f.active('.files-diff-basis')?.textContent?.includes('Git HEAD'))
  assert.match(f.button('git.md').getAttribute('aria-description')!, /已暂存/)
  await f.click('文件范围')
  const choices = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
  assert.deepEqual(choices.map(item => item.querySelector('.files-scope-option > span')?.textContent), ['工作区文件', '本次对话改动', 'Git 未提交改动'])
  await React.act(async () => choices[1].click())
  await f.dom.settle()
  assert.equal(f.current().fileScope, 'session')
  assert.equal(f.current().files.path, '/project/docs/git.md', '范围筛选不改右侧选择')
  await f.click('session.md')
  assert.ok(f.active('.workspace-file-view').textContent?.includes('Recorded change'))
  assert.equal(f.current().files.toolCallId, 'write')
  assert.equal(f.current().files.messageId, 'm')
  assert.equal(f.current().changes, undefined)
  await f.click('内容')
  assert.equal(f.current().files.mode, 'content')
  await f.click('收起目录树')
  assert.equal(f.current().files.path, '/project/docs/session.md')
})

test('ordinary folders retain all files and conversation scopes but omit Git', async t => {
  const f = await fixture(t, { git: false })
  await f.show('changes')
  assert.equal(f.current().fileScope, 'all')
  assert.ok(f.button('README.md'))
  await f.click('文件范围')
  const choices = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
  assert.deepEqual(choices.map(item => item.querySelector('.files-scope-option > span')?.textContent), ['工作区文件', '本次对话改动'])
  await React.act(async () => choices[0].click())
  await f.dom.settle()
  assert.ok(f.button('README.md'))
  assert.equal(f.active('.workspace-tab-count'), undefined)
})

test('a failed Git refresh keeps the selected file and supports retry', async t => {
  const f = await fixture(t)
  await f.show('changes')
  await f.click('git.md')
  f.failChanges()
  await f.click('刷新文件列表')
  assert.ok(f.active('[role="alert"]'))
  assert.equal(f.current().fileScope, 'git')
  assert.ok(f.active('.workspace-diff'))
  await f.click('刷新文件列表')
  assert.equal(f.active('[role="alert"]'), undefined)
})

test('pagination survives collapsing and refresh reveals the selected later-page file', async t => {
  const f = await fixture(t, { paginated: true })
  await f.click('docs')
  await f.click(zhCN.workspace.files.more)
  assert.equal(f.requests.at(-1)?.params.offset, 2)
  await f.click('tail.md')
  const before = f.requests.filter(request => request.method.endsWith('/list')).length
  await f.click('收起目录树'); await f.click('展开目录树')
  assert.ok(f.button('tail.md'))
  assert.equal(f.requests.filter(request => request.method.endsWith('/list')).length, before)
  await f.click('刷新文件列表')
  assert.equal(f.current().files.path, 'docs/tail.md')
  assert.ok(f.button('tail.md'), '刷新后加载到当前文件所在分页')
})

test('deep files keep a compact title and reveal their path in the tree', async t => {
  const f = await fixture(t)
  await React.act(async () => f.store.getState().selectFile(f.scope, { source: 'workspace', path: 'one/two/three/Architecture.md', mode: 'content' }))
  await f.dom.settle()
  const title = f.active('.workspace-file-title')
  assert.equal(title.textContent, 'Architecture.md')
  assert.equal(title.querySelector('svg'), null, '文件名前不保留重复的通用图标')
  assert.equal(title.hasAttribute('title'), false, '共享提示不叠加系统原生提示')
  await React.act(async () => title.focus())
  await f.dom.settle()
  assert.equal(document.querySelector('.workspace-file-path-tooltip')?.textContent, 'one/two/three/Architecture.md')
  assert.equal(f.active('[role="treeitem"][aria-selected="true"]')?.dataset.path, 'one/two/three/Architecture.md')
})

test('files outside the workspace form a separate group and are never enumerated', async t => {
  const f = await fixture(t)
  await React.act(async () => f.store.getState().selectFile(f.scope, { source: 'workspace', path: '/tmp/mc-doc.json', mode: 'content' }))
  await f.dom.settle()
  assert.equal(f.active('.files-tree-section')?.textContent, '工作区外')
  assert.equal(f.active('[role="treeitem"][aria-selected="true"]')?.dataset.path, '/tmp/mc-doc.json')
  assert.equal(f.requests.some(request => request.method.endsWith('/list') && request.params.path.startsWith('/tmp')), false)
  assert.equal(f.active('.workspace-file-title')?.textContent, 'mc-doc.json')
  await React.act(async () => f.active('.workspace-file-title').focus())
  await f.dom.settle()
  assert.equal(document.querySelector('.workspace-file-path-tooltip')?.textContent, '/tmp/mc-doc.json', '工作区外文件保留完整路径')
})

test('late directory replies remain cached behind collapsed folders and isolate accounts', async t => {
  const f = await fixture(t)
  f.hold('docs')
  await f.click('docs')
  assert.equal(f.button('刷新文件列表').disabled, true)
  await f.click('docs')
  await f.release()
  assert.ok(f.button('README.md'))
  assert.equal(f.container.querySelector('[data-path="docs/Architecture.md"]'), null)
  await f.click('docs')
  assert.ok(f.button('Architecture.md'))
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



test('an empty conversation filter explains missing files and returns to the complete workspace', async t => {
  const f = await fixture(t, { emptySession: true })
  await React.act(async () => f.store.getState().setFileScope(f.scope, 'session'))
  await f.dom.settle()
  assert.match(f.active('.files-tree-empty').textContent!, /本次对话还没有改动文件/)
  await f.click('查看全部文件')
  assert.equal(f.current().fileScope, 'all')
  assert.ok(f.button('README.md'))
  await React.act(async () => f.store.getState().selectFile(f.scope, { source: 'session', path: '/project/docs/session.md', mode: 'content' }))
  await f.dom.settle()
  assert.equal(f.current().fileScope, 'all', '从对话打开文件不应隐式过滤其他文件')
  assert.ok(f.button('README.md'))
})

test('the workspace folder can be opened when the tree is empty, but never on a remote controller', async t => {
  const f = await fixture(t, { emptyWorkspace: true, emptySession: true, git: false })
  assert.match(f.active('.files-tree-empty').textContent!, /空/)
  await f.click('打开工作区目录')
  assert.deepEqual(f.openedDirectories, ['/project'])
  assert.equal(f.current().files, null)
})

test('a remote workspace does not offer a local folder action', async t => {
  const f = await fixture(t, { remote: true, emptyWorkspace: true, emptySession: true })
  assert.equal(f.container.querySelector('[aria-label="打开工作区目录"]'), null)
})

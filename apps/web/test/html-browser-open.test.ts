/**
 * [INPUT]: 真实交付卡片、文件目录、文件读取器、工作区状态和浏览器面板，按持续批注及原生视口可见性契约隔离宿主与文件读取。
 * [OUTPUT]: 验证本机 HTML 默认进可批注浏览器、源码返回、来源会话、设计预览分流及其他文件和远程文件不变。
 * [POS]: HTML 默认打开行为回归；不访问用户文件、不启动服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { BrowserAnnotationCommand, BrowserState, BrowserTarget } from '@monkeyai/host-bridge'
import type { SessionFilePreview } from '@monkeyai/protocol'
import type { FileSelection } from '../src/features/workspace/store.ts'
import type { FileTreeNode } from '../src/features/workspace/file-tree.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

async function fixture(t: TestContext, options: { remote?: boolean; native?: boolean } = {}) {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const scope = { accountId: 'a', sessionId: 's' }
  const navigations: Array<{ target: BrowserTarget; url: string }> = [], picks: BrowserTarget[] = []
  const reads: Array<{ sessionId: string; path: string }> = []
  const states = new Map<string, BrowserState>()
  const listeners = new Set<(state: BrowserState) => void>()
  let read: (request: { sessionId: string; path: string }) => Promise<SessionFilePreview> = async request => {
    reads.push(request)
    const path = request.path.startsWith('/') ? request.path : '/work/' + request.path
    const kind = /\.html?$/i.test(path) ? 'html' : /\.md$/i.test(path) ? 'markdown' : /\.png$/i.test(path) ? 'image' : 'text'
    return { path, kind, content: '<html><body><canvas></canvas><script>window.game = true</script></body></html>', imageUrl: 'data:image/png;base64,test' } as SessionFilePreview
  }
  const browser = {
    restore: async (target: BrowserTarget) => ({ activeTabId: 'main', tabs: [...states.values()].filter(state => state.sessionId === target.sessionId) }),
    navigate: async (target: BrowserTarget, url: string, id?: number) => {
      navigations.push({ target, url })
      const state: BrowserState = { ...target, tabId: target.tabId ?? 'main', url, title: '贪吃蛇', loading: false, documentReady: true, canGoBack: false, canGoForward: false, ...(id === undefined ? {} : { navigation: { id, url } }) }
      states.set(target.sessionId, state)
      return state
    },
    onState: (listener: (state: BrowserState) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }, onFocusAddress: () => () => {}, show: async () => {}, hide: async () => {},
    capture: async () => '',
    annotate: async (target: BrowserTarget, command: BrowserAnnotationCommand) => { if (command.type === 'start') picks.push(target) },
    close: async () => {},
  }
  const TabsContext = React.createContext('')
  const wrapper = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const directory = { directories: { '': { data: { entries: [{ name: 'index.html', kind: 'file' }, { name: 'README.md', kind: 'file' }], nextOffset: null } } }, changes: { git: false, files: [] }, changesLoading: false, search: { query: '' }, load: async () => {}, refresh() {} }
  const dependencies: Record<string, unknown> = {
    'react-i18next': fakeTranslation(),
    'react-router': { useMatch: () => ({ params: { id: 's' } }) },
    '@/entities/account/store': { useAuth: (select: (state: unknown) => unknown) => select({ account: { id: 'a' } }) },
    '@/services/host': { host: { kind: options.native === false ? 'browser' : 'electron', browser: options.native === false ? undefined : browser }, windowTarget: () => options.remote ? { transport: 'relay' } : null },
    '@/services/acp': { connect: async () => ({}) },
    '@/services/acp/files': { clientFiles: { preview: async (_agent: unknown, request: { sessionId: string; path: string }) => read(request) } },
    '@/services/terminal/index.ts': { clientTerminals: { subscribe: () => () => {}, snapshot: () => false } },
    '@/services/design': { onDesignNotification: () => () => {} },
    '@/services/design/availability': { useDesignAvailable: () => true },
    '@/entities/design-canvas/store': { useDesignCanvas: { getState: () => ({}) } },
    '@/features/sessions/store': { useSessions: { getState: () => ({}) } },
    '@/shared/errors': { errorMessage: String },
    sonner: { toast: { success() {}, error() {}, info() {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': new Proxy({}, { get: () => ({}) }),
    '@monkeyai/ui/components/button': { Button: ({ children, variant: _variant, size: _size, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/input': { Input: React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>((props, ref) => React.createElement('input', { ...props, ref })) },
    '@monkeyai/ui/components/tabs': {
      Tabs: ({ value, children }: { value: string; children?: React.ReactNode }) => React.createElement(TabsContext.Provider, { value }, children),
      TabsContent: ({ value, children }: { value: string; children?: React.ReactNode }) => React.createElement('div', { hidden: React.useContext(TabsContext) !== value }, children),
      TabsList: wrapper, TabsTrigger: wrapper,
    },
    '@monkeyai/ui/components/dropdown-menu': {
      DropdownMenu: wrapper, DropdownMenuContent: wrapper, DropdownMenuSeparator: () => null,
      DropdownMenuTrigger: ({ render, children }: { render?: React.ReactElement; children?: React.ReactNode }) => render ? React.cloneElement(render, {}, children) : React.createElement('button', null, children),
      DropdownMenuItem: ({ children, onClick, disabled }: { children?: React.ReactNode; onClick?: () => void; disabled?: boolean }) => React.createElement('button', { type: 'button', onClick, disabled }, children),
      DropdownMenuSeparator: () => null,
    },
    './SessionWorkspace': { useWorkspaceToolsOnRight: () => undefined },
    './useWorkspaceFiles': { useWorkspaceFiles: () => directory },
    './FilesPane': { FilesPane: ({ nodes, onSelect }: { nodes: FileTreeNode[]; onSelect(node: FileTreeNode): void }) => React.createElement('div', null, nodes.map(node => React.createElement('button', { key: node.path, 'data-tree-path': node.path, onClick: () => onSelect(node) }, node.name))) },
    './FileTreeResize': { FileTreeResize: () => null, fileTreeSizing: {} },
    './WorkspaceToolbar': { WorkspaceToolbar: ({ actions }: { actions?: React.ReactNode }) => React.createElement('div', null, actions), WorkspaceViewModes: () => null },
    './FileSource': { FileSource: () => React.createElement('pre', { 'data-source': true }, '源码') },
    './FileChanges': { FileChanges: () => React.createElement('pre', { 'data-diff': true }, '改动') },
    './HtmlPreview': { HtmlPreview: () => React.createElement('div', { 'data-old-html': true }, '旧预览') },
    './MarkdownPreview': { MarkdownPreview: ({ content }: { content: string }) => React.createElement('div', { 'data-markdown': true }, content) },
    './OfficePreview': { OfficePreview: () => React.createElement('div', { 'data-office': true }) },
    './VideoFilePreview': { VideoFilePreview: () => React.createElement('div', { 'data-video': true }) },
    './NativeViewport': { NativeViewport: ({ active, onVisibilityChange, children }: React.PropsWithChildren<{ active?: boolean; onVisibilityChange?: (visible: boolean) => void }>) => {
      const notify = React.useRef(onVisibilityChange)
      notify.current = onVisibilityChange
      React.useLayoutEffect(() => { notify.current?.(Boolean(active)); return () => notify.current?.(false) }, [active])
      return React.createElement('div', null, children)
    } },
    './TerminalPane': { TerminalPane: () => null },
    './embedded-browser-lease': { useEmbeddedBrowserHolder: () => null },
    '@/features/workspace/embedded-browser-lease': { claimEmbeddedBrowser() {}, releaseEmbeddedBrowser() {} },
    './DesignBrowserSurface': { DesignBrowserSurface: () => React.createElement('div', { 'data-design-preview': true }) },
    '@/features/workspace/WorkbenchTools': { WorkbenchTools: ({ renderPanel, renderCanvas }: { renderPanel(tool: string, active: boolean): React.ReactNode; renderCanvas(): React.ReactNode }) => React.createElement(React.Fragment, null, renderCanvas(), renderPanel('browser', true)) },
    '@/features/browser-control/BrowserControl': { BrowserControlPanel: () => null },
  }
  const loader = createSourceLoader(dependencies)
  const { useWorkspacePanel: store } = loader.load(loader.source('features/workspace/store.ts')) as typeof import('../src/features/workspace/store')
  const { useContextPanel } = loader.load(loader.source('features/workspace/useContextPanel.ts')) as typeof import('../src/features/workspace/useContextPanel')
  const { WorkspacePanel } = loader.load(loader.source('features/workspace/WorkspacePanel.tsx'))
  const { DeliverableCard } = loader.load(loader.source('features/sessions/DeliverableCards.tsx'))
  const { deliverableMode } = loader.load(loader.source('features/sessions/deliverables.ts'))
  const annotation = { available: true, find: () => undefined, save: () => true }
  function App() {
    const panel = useContextPanel()
    return React.createElement(React.Fragment, null,
      React.createElement(DeliverableCard, { item: { id: 'html', kind: 'file', target: 'index.html', title: '贪吃蛇', index: 0, verifiedAt: 1 }, sessionId: 's', cwd: '/work', onOpenFile: panel.openWorkspaceFile }),
      ...panel.panels.map(tool => React.createElement(WorkspacePanel, { key: tool, fixedTab: tool, cwd: '/work', active: true, annotation })),
    )
  }
  const mount = document.createElement('div'); document.body.append(mount)
  const root = createRoot(mount)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(App)))
  const view = () => store.getState().views['a:s']!
  const select = async (file: FileSelection) => React.act(async () => { store.getState().selectFile(scope, file); store.getState().showTool(scope, 'files') })
  const click = async (selector: string) => React.act(async () => { const button = mount.querySelector<HTMLButtonElement>(selector); assert.ok(button, selector); button.click() })
  const button = (label: string) => [...mount.querySelectorAll<HTMLButtonElement>('button')].find(element => element.textContent === label && !element.closest('[hidden]'))
  return { root, mount, scope, store, view, select, click, button, navigations, picks, reads, deliverableMode, loader,
    readWith: (next: typeof read) => { read = next },
    emit: async (url: string) => React.act(async () => { const state = { ...states.values().next().value!, url }; listeners.forEach(listener => listener(state)) }),
  }
}

test('未标记预览类型的 HTML 交付也默认预览，其他文件沿用原规则', async t => {
  const f = await fixture(t)
  for (const target of ['index.html', '/work/中文 页面.HTM']) {
    assert.equal(f.deliverableMode({ target }, true), 'preview')
    assert.equal(f.deliverableMode({ target }, false), 'content')
  }
  assert.equal(f.deliverableMode({ target: 'main.py' }), 'content')
  assert.equal(f.deliverableMode({ target: 'README.md' }), 'preview')
})

test('点击 HTML 交付进入现有可批注浏览器，并能返回源码', async t => {
  const f = await fixture(t)
  await f.click('.deliverable-link')
  assert.equal(f.navigations.at(-1)?.url, 'file:///work/index.html')
  assert.deepEqual(f.view().panels, ['browser'], '用浏览器承接文件入口，不额外留下临时文件面板')
  const annotate = f.mount.querySelector<HTMLButtonElement>('button[aria-label="webAnnotation.toggleOn"]')
  assert.ok(annotate)
  assert.equal(annotate.disabled, false)
  await React.act(async () => annotate.click())
  assert.equal(f.picks.at(-1)?.sessionId, 's')
  await f.emit('https://example.com/')
  assert.equal(f.button('workspace.browser.viewSource'), undefined, '离开来源文件不显示错误的源码入口')
  await f.emit('file:///work/index.html')
  const source = f.button('workspace.browser.viewSource')
  assert.ok(source)
  await React.act(async () => source.click())
  assert.equal(f.view().files?.mode, 'content')
  assert.ok(f.mount.querySelector('[data-source]'))
  assert.deepEqual(f.view().panels, ['files'])
  assert.equal(f.navigations.length, 1, '源码返回不重复导航')
})

test('文件树 HTML 入口同样打开浏览器，保留其他工具且可重复打开', async t => {
  const f = await fixture(t)
  await React.act(async () => { f.store.getState().showTool(f.scope, 'terminal'); f.store.getState().showTool(f.scope, 'files') })
  await f.click('[data-tree-path="index.html"]')
  assert.equal(f.navigations.at(-1)?.url, 'file:///work/index.html')
  assert.deepEqual(f.view().panels, ['terminal', 'browser'])
  await React.act(async () => f.button('workspace.browser.viewSource')!.click())
  await f.click('[data-tree-path="index.html"]')
  assert.equal(f.navigations.length, 2)
  assert.deepEqual(f.view().panels, ['terminal', 'browser'])
})

test('再次打开同一文档时重新读取；较早的读取不能盖过新版', async t => {
  const f = await fixture(t)
  const file = { source: 'workspace', path: 'README.md', mode: 'preview' } as const
  let content = '初稿'
  const preview = (): SessionFilePreview => ({ path: file.path, kind: 'markdown', content })
  const shown = () => f.mount.querySelector('[data-markdown]')?.textContent
  f.readWith(async () => preview())
  await f.select(file)
  assert.equal(shown(), '初稿')

  let finishOld!: (result: SessionFilePreview) => void
  f.readWith(() => new Promise(resolve => { finishOld = resolve }))
  await f.select(file)
  assert.equal(shown(), undefined, '读取期间不把初稿当成新版显示')
  content = '定稿'
  f.readWith(async () => preview())
  await f.click('[data-tree-path="README.md"]')
  assert.equal(shown(), '定稿')
  await React.act(async () => finishOld({ ...preview(), content: '过期稿' }))
  assert.equal(shown(), '定稿')
  assert.equal(f.view().fileTabs?.length, 1)
})

test('浏览器已打开时复用唯一实例并保留终端', async t => {
  const f = await fixture(t)
  await React.act(async () => {
    f.store.getState().showTool(f.scope, 'terminal')
    f.store.getState().showTool(f.scope, 'browser')
  })
  await f.click('.deliverable-link')
  await f.click('.deliverable-link')
  assert.equal(f.navigations.length, 2)
  assert.equal(f.view().panels?.filter(tool => tool === 'browser').length, 1)
  assert.ok(f.view().panels?.includes('terminal'))
  assert.equal(f.mount.querySelectorAll('.design-browser-address').length, 1)
})

test('来自其他会话的 HTML 使用来源浏览器作用域，设计预览不覆盖显式文件导航', async t => {
  const f = await fixture(t)
  const origin = { sessionId: 'child', cwd: '/child-work' }
  await f.select({ source: 'workspace', path: '/child-work/中文 page.html', origin, mode: 'preview' })
  assert.equal(f.navigations.at(-1)?.target.sessionId, 'child')
  assert.equal(f.navigations.at(-1)?.url, 'file:///child-work/%E4%B8%AD%E6%96%87%20page.html')
  assert.deepEqual(f.view().navigation?.file?.origin, origin)
  const { SessionTools } = f.loader.load(f.loader.source('pages/SessionTools.tsx'))
  function Canvas({ onPreview }: { onPreview?: (id: string) => void }) {
    return React.createElement('button', { 'data-preview-node': true, onClick: () => onPreview?.('node') }, '预览画布')
  }
  function Session() {
    const navigation = f.store(state => state.views['a:s']?.navigation ?? null)
    return React.createElement(SessionTools, {
      sessionId: 's', scope: f.scope, design: true, cwd: '/work', panels: ['browser'], navigation,
      preview: { designPath: '/design', nodes: [], deck: false }, onOpenPanel() {}, onReplacePanel() {}, onClosePanel() {},
    }, React.createElement(Canvas))
  }
  await React.act(async () => f.root.render(React.createElement(Session)))
  assert.equal(f.mount.querySelector('[data-design-preview]'), null)
  assert.ok(f.mount.querySelector('.design-browser-address'))
  await f.click('[data-preview-node]')
  assert.ok(f.mount.querySelector('[data-design-preview]'), '再次主动预览画布时退出文件导航')
  assert.equal(f.view().navigation?.file, undefined)
})

test('源码和变更不自动跳转，非 HTML 文件保留原预览', async t => {
  const f = await fixture(t)
  for (const mode of ['content', 'changes'] as const) {
    await f.select({ source: 'workspace', path: 'index.html', mode })
    assert.equal(f.navigations.length, 0)
  }
  for (const path of ['README.md', 'poster.png', 'report.pdf', 'report.docx', 'report.xlsx', 'report.pptx', 'video.mp4']) {
    await f.select({ source: 'workspace', path, mode: 'preview' })
    assert.equal(f.view().tab, 'files', path)
    assert.equal(f.navigations.length, 0, path)
  }
})

test('远程 HTML 和没有内置浏览器的宿主继续使用原文件预览', async t => {
  for (const options of [{ remote: true }, { native: false }]) await t.test(JSON.stringify(options), async t => {
    const f = await fixture(t, options)
    await f.click('.deliverable-link')
    assert.equal(f.view().files?.mode, 'content', '无显式预览声明的交付在远程和无内置宿主保持原默认模式')
    await f.select({ source: 'workspace', path: 'index.html', mode: 'preview' })
    assert.equal(f.navigations.length, 0)
    assert.ok(f.mount.querySelector('[data-old-html]'))
  })
})

test('失效的文件读取不能把用户切走的新文件重定向到浏览器', async t => {
  const f = await fixture(t)
  let release!: (value: SessionFilePreview) => void
  f.readWith(async request => request.path === 'index.html' ? new Promise(resolve => { release = resolve }) : { path: '/work/main.ts', kind: 'text', content: 'const value = 1' })
  await f.select({ source: 'workspace', path: 'index.html', mode: 'preview' })
  await f.select({ source: 'workspace', path: 'main.ts', mode: 'content' })
  await React.act(async () => release({ path: '/work/index.html', kind: 'html', content: '<h1>旧页面</h1>' }))
  assert.equal(f.view().files?.path, 'main.ts')
  assert.equal(f.navigations.length, 0)
})

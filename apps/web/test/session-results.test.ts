/**
 * [INPUT]: 依赖 node:test、组件加载器、共享浏览器地址转换、真实文件协调器及工作区预览组件。
 * [OUTPUT]: 验证聊天文件入口真正展开面板且保留来源、工作区改动文件选择、文件 HTML 滚动兜底、资源释放、动画期间的原生视图恢复与诊断事件。
 * [POS]: web/test 的工作区交互回归；宿主与绘制调度由测试替身控制。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createInstance } from 'i18next'
import * as presentation from '../src/entities/tool-call/presentation.ts'
import * as preview from '../src/shared/file-preview.ts'
import * as nativeViewport from '../src/features/workspace/native-viewport.ts'
import * as nativeViewportDiagnostics from '../src/features/workspace/native-viewport-diagnostics.ts'
import { browserUrl, type NativeViewportDiagnostic } from '@monkeyai/host-bridge'
import type { DeviceFileRef } from '@monkeyai/protocol'
import * as htmlArtifact from '../src/entities/design-canvas/html-artifact.ts'
import * as workspacePath from '../src/features/workspace/workspace-path.ts'
import zhCN from '../src/shared/i18n/locales/zh-CN.ts'
import enUS from '../src/shared/i18n/locales/en-US.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import { TerminalClient } from '../src/services/terminal/client.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const tick = () => new Promise((resolve) => setImmediate(resolve))
const file = { path: '/project/games/snake.html', operation: 'created', toolCallId: 'write', messageId: 'reply' }
function elements(node: any): any[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  return node?.props ? [node, ...elements(node.props.children)] : []
}
function text(node: any): string {
  if (Array.isArray(node)) return node.map(text).join(' ')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return node?.props ? text(node.props.children) : ''
}

async function fixture(language = 'zh-CN') {
  const i18n = createInstance()
  await i18n.init({ lng: language, fallbackLng: false, resources: { 'zh-CN': { translation: zhCN }, 'en-US': { translation: enUS } }, interpolation: { escapeValue: false } })
  let cells: any[] = [],
    cursor = 0,
    effects: (() => void)[] = []
  const opened: any[] = [],
    requests: any[] = []
  let respond: (params: any) => Promise<any> = async (params) => ({
    path: params.path,
    kind: 'html',
    content: '<h1>Snake</h1><script>let score = 0</script>',
    tool: { id: 'write', name: 'Write', input: { file_path: params.path, content: 'old' }, status: 'completed' },
  })
  const panel: any = { target: { accountId: 'account', sessionId: 's' }, show() {}, hide() {}, openFile: (...args: unknown[]) => opened.push(args) }
  const dependencies: Record<string, any> = {
    react: {
      useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
      useMemo: (compute: () => unknown) => compute(),
      useCallback: (callback: unknown) => callback,
      useState(initial: any) {
        const values = cells,
          index = cursor++
        if (!(index in values)) values[index] = initial
        return [
          values[index],
          (value: any) => {
            values[index] = typeof value === 'function' ? value(values[index]) : value
          },
        ]
      },
      useEffect(effect: () => (() => void) | void, deps: unknown[]) {
        const values = cells,
          index = cursor++,
          previous = values[index]
        if (!previous || deps.some((dep, i) => dep !== previous.deps[i]))
          effects.push(() => {
            previous?.cleanup?.()
            values[index] = { deps, cleanup: effect() }
          })
      },
      useRef(initial: unknown) {
        const index = cursor++
        if (!(index in cells)) cells[index] = { current: initial }
        return cells[index]
      },
    },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': { useTranslation: () => ({ t: i18n.t }) },
    '@hugeicons/react': { HugeiconsIcon: 'Icon' },
    '@/shared/FileTypeIcon': { FileTypeIcon: 'FileTypeIcon' },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/collapsible': new Proxy({}, { get: (_, key) => String(key) }),
    '@monkeyai/ui/components/button': { Button: 'Button' },
    '@monkeyai/ui/components/spinner': { Spinner: 'Spinner' },
    '@monkeyai/host-bridge': { browserUrl },
    '@/features/workspace/useContextPanel': { useContextPanel: () => panel },
    '@/shared/markdown/Markdown': { Markdown: 'Markdown' },
    '@/services/host': { host: { revealInFolder: async () => {} }, windowTarget: () => null },
    '@/services/terminal/index.ts': { clientTerminals: new TerminalClient(async () => null) },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    '@/entities/design-canvas/html-artifact': htmlArtifact,
    '@/services/acp': {
      connect: async () => ({
        request: async (_: string, params: unknown) => {
          requests.push(params)
          return respond(params)
        },
      }),
    },
    './embedded-browser-lease': { useEmbeddedBrowserHolder: () => null },
    './WorkspaceDeliverables': { WorkspaceDeliverables: 'WorkspaceDeliverables' },
    './SessionWorkspace': { useWorkspaceToolsOnRight: () => null },
    './store': {
      useWorkspacePanel: {
        getState: () => ({
          fileMode: (scope: unknown, mode: unknown) => opened.push({ scope, mode }),
          fileList() {},
          show: (scope: unknown, tab: unknown) => opened.push({ scope, tab }),
        }),
      },
    },
    '@/entities/tool-call/ToolDetails': { ToolDetails: 'ToolDetails' },
    './HtmlPreview': { HtmlPreview: 'HtmlPreview' },
    './MarkdownPreview': { MarkdownPreview: 'MarkdownPreview' },
    './FileSource': { FileSource: 'FileSource' },
    './FileChanges': { FileChanges: 'FileChanges' },
    './OfficePreview': { OfficePreview: 'OfficePreview' },
    './VideoFilePreview': { VideoFilePreview: 'VideoFilePreview' },
    './office-preview.css': {},
    './WorkspaceToolbar': { WorkspaceToolbar: 'WorkspaceToolbar', WorkspaceViewModes: 'WorkspaceViewModes' },
    './workspace-path': workspacePath,
    './HtmlPreviewViewport': { HtmlPreviewViewport: 'HtmlPreviewViewport' },
    './NativeViewport': { NativeViewport: 'NativeViewport' },
    './native-viewport': nativeViewport,
    './native-viewport-diagnostics': nativeViewportDiagnostics,
    './native-viewport.css': {},
    './tool-presentation': presentation,
    '@/entities/tool-call/presentation': presentation,
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    './file-preview': preview,
    '@/shared/file-preview': preview,
    '@/shared/session-ui-state': { readSessionUiState: () => ({}), writeSessionUiState() {} },
    '@/entities/session-file/ChangedFileList': { ChangedFileList: 'ChangedFileList' },
    './session-results.css': {},
    './task-progress.css': {},
    './changed-files.css': {},
    './file-panel.css': {},
  }
  dependencies.react.useLayoutEffect = dependencies.react.useEffect
  const fileLoader = createSourceLoader({ '@/services/host': dependencies['@/services/host'] })
  dependencies['@/services/acp/files'] = fileLoader.load(fileLoader.source('services/acp/files.ts'))
  const load = (name: string) => {
    const code = ts.transpileModule(readFileSync(new URL('../src/' + name, import.meta.url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText
    const module = { exports: {} as any }
    new Function('require', 'exports', 'module', code)(
      (id: string) => {
        assert.ok(id in dependencies, id)
        return dependencies[id]
      },
      module.exports,
      module,
    )
    return module.exports
  }
  const mount = (component: any, props: any, attach?: (tree: any) => void) => {
    const values: any[] = []
    return {
      props,
      render() {
        cells = values
        cursor = 0
        effects = []
        const tree = component(props)
        attach?.(tree)
        for (const effect of effects) effect()
        return tree
      },
      dispose() {
        for (const value of values) value?.cleanup?.()
      },
    }
  }
  return {
    load,
    mount,
    panel,
    opened,
    requests,
    dependencies,
    i18n,
    setResponder: (fn: typeof respond) => {
      respond = fn
    },
  }
}

test('workspace orders frequent tools first and file view mode changes keep the same content component', async () => {
  const f = await fixture()
  Object.assign(f.panel, { visible: true, scope: { accountId: 'account', sessionId: 's' }, view: { tab: 'changes', files: null, changes: null, navigation: null } })
  f.dependencies['@/features/sessions/store'] = { useSessions: (select: any) => select({ views: { s: { cwd: '/project', files: [] } } }) }
  f.dependencies['@monkeyai/ui/components/tabs'] = new Proxy({}, { get: (_, key) => String(key) })
  for (const name of ['BrowserPane', 'TerminalPane', 'FilesWorkspace']) f.dependencies['./' + name] = { [name]: name }
  f.dependencies['../sessions/session-results.css'] = {}
  f.dependencies['./workspace.css'] = {}
  const { WorkspacePanel } = f.load('features/workspace/WorkspacePanel.tsx')
  // 工作目录与改动文件由壳层传入，面板不再读会话 store
  const body = WorkspacePanel({ cwd: '/project', files: [] })
  const mounted = f.mount(body.type, body.props)
  const render = () => mounted.render()
  const initial = render()
  assert.deepEqual(
    elements(initial)
      .filter((node) => node.type === 'TabsTrigger')
      .map((node) => node.props.value),
    ['files', 'terminal'],
  )
  assert.deepEqual(
    elements(initial)
      .filter((node) => node.type === 'TabsTrigger')
      .map((node) => text(node).trim()),
    ['文件', '终端'],
  )
  assert.equal(elements(initial).find((node) => node.type === 'FilesWorkspace').props.active, true)
  f.panel.view.tab = 'files'
  f.panel.view.files = { source: 'workspace', path: file.path, mode: 'content' }
  const first = elements(render()).find(node => node.type === 'FilesWorkspace')
  f.panel.view.files = { ...f.panel.view.files, mode: 'preview' }
  assert.equal(elements(render()).find(node => node.type === 'FilesWorkspace').key, first.key)

})

test('the composer plan starts compact, shows the current step, and expands without struck-through completed items', async () => {
  for (const language of ['zh-CN', 'en-US']) {
    const f = await fixture(language)
    const { TaskProgress } = f.load('shared/ui/TaskProgress.tsx')
    const task = f.mount(TaskProgress, {
      plan: [
        { content: 'Build project', status: 'completed' },
        { content: 'Run checks', status: 'in_progress' },
      ],
      running: true,
    })
    const closed = task.render()
    assert.equal(closed.props.open, false)
    assert.ok(text(closed).includes('Run checks'))
    // 运行中标题行只放文字，不挂转圈也不扫光（动的是回复末尾的活动行）；展开后正在做的那一步是执行过程同款的静态节点
    const shining = (tree: any) => elements(tree).filter((node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('activity-shine'))
    assert.equal(shining(closed).length, 0)
    assert.equal(elements(closed).some((node) => node.type === 'Spinner'), false)
    assert.ok(text(closed).includes(f.i18n.t('taskProgress.count', { done: 1, total: 2 })))
    assert.equal(
      elements(closed).some((node) => node.type === 'ol'),
      false,
    )
    closed.props.onOpenChange(true)
    const expanded = task.render()
    assert.equal(elements(expanded).filter((node) => node.type === 'li').length, 2)
    assert.equal(elements(expanded).filter((node) => node.props?.className === 'running-node').length, 1)
    assert.equal(
      elements(expanded).some((node) => node.type === 's' || node.type === 'del' || node.props.className?.includes('line-through')),
      false,
    )
    task.props.running = false
    task.props.plan[1].status = 'completed'
    assert.ok(text(task.render()).includes(f.i18n.t('taskProgress.completed')))
    assert.equal(task.render().props.open, false, 'the finished plan returns to its compact summary')
    task.props.activity = 'awaitingApproval'
    assert.ok(text(task.render()).includes(f.i18n.t('composer.activity.awaitingApproval')))
  }
})

test('workspace changed files open a closed side panel and retain the selected result and other tools', async () => {
  const f = await fixture()
  f.dependencies.zustand = require('zustand')
  const { useWorkspacePanel, EMPTY_WORKSPACE } = f.load('features/workspace/store.ts')
  const store = Object.assign((select: any) => select(useWorkspacePanel.getState()), { getState: useWorkspacePanel.getState })
  f.dependencies['react-router'] = { useMatch: () => ({ params: { id: 's' } }) }
  f.dependencies['@/entities/account/store'] = { useAuth: (select: any) => select({ account: { id: 'account' } }) }
  f.dependencies['@/features/workspace/store'] = { useWorkspacePanel: store, EMPTY_WORKSPACE }
  const { useContextPanel } = f.load('features/workspace/useContextPanel.ts')
  const changedFiles = f.load('entities/session-file/ChangedFileList.tsx')
  f.dependencies['@/entities/session-file/ChangedFileList'] = changedFiles
  const { ChangedFileList } = changedFiles
  const onOpenFile = useContextPanel().openFile
  assert.equal(useContextPanel().visible, false)
  const listView = f.mount(ChangedFileList, { files: [file, { ...file, path: '/project/src/index.ts', operation: 'updated' }], cwd: '/project', onSelect: onOpenFile })
  const quick = elements(listView.render()).find(node => node.props.className?.includes('changed-file-row '))
  assert.ok(text(quick).includes('snake.html'))
  quick.props.onClick()
  assert.equal(useContextPanel().visible, true, '预览按钮必须打开面板，不能只更新隐藏的文件选择')
  assert.deepEqual(useContextPanel().panels, ['files'])
  assert.deepEqual(useContextPanel().view.files, { source: 'session', path: file.path, fileRef: undefined, toolCallId: 'write', messageId: 'reply', mode: 'preview' })
  useContextPanel().hide()
  useContextPanel().showTool('canvas')
  useContextPanel().showTool('browser')
  quick.props.onClick()
  quick.props.onClick()
  assert.deepEqual(useContextPanel().panels, ['canvas', 'browser', 'files'], '重新打开与重复点击不替换已有工具，也不重复追加面板')
  useContextPanel().hide()
  const german = require('../src/shared/i18n/locales/de-DE.ts').default
  f.i18n.addResourceBundle('de-DE', 'translation', german)
  await f.i18n.changeLanguage('de-DE')
  const deleted = { ...file, path: '/project/مجلد/removed.html', operation: 'deleted' }
  const list = f.mount(ChangedFileList, { files: [file, deleted], cwd: '/project', onSelect: onOpenFile }).render()
  const [addedRow, deletedRow] = elements(list).filter(node => node.props.className?.includes('changed-file-row '))
  assert.ok(text(addedRow).includes('snake.html') && text(addedRow).includes('games'))
  assert.equal(text(elements(deletedRow).find(node => node.props['data-operation'] === 'deleted')), 'Gelöscht')
  assert.deepEqual(elements(deletedRow).filter(node => node.type === 'bdi').map(text), ['removed.html', 'مجلد'])
  deletedRow.props.onClick()
  assert.equal(useContextPanel().visible, true, '展开列表里的文件也能打开已关闭的面板')
  assert.deepEqual(useContextPanel().panels, ['files'])
  assert.equal(useContextPanel().view.files.path, deleted.path)
  assert.equal(useContextPanel().view.files.mode, 'changes')
})

test('workspace selection merges legacy changes and retains the other tools and is scoped to the current account and conversation', async () => {
  const f = await fixture()
  f.dependencies.zustand = require('zustand')
  const { useWorkspacePanel, EMPTY_WORKSPACE } = f.load('features/workspace/store.ts')
  let account = 'one',
    session = 's'
  const store = Object.assign((select: any) => select(useWorkspacePanel.getState()), { getState: useWorkspacePanel.getState })
  f.dependencies['react-router'] = { useMatch: () => ({ params: { id: session } }) }
  f.dependencies['@/entities/account/store'] = { useAuth: (select: any) => select({ account: { id: account } }) }
  f.dependencies['@/features/workspace/store'] = { useWorkspacePanel: store, EMPTY_WORKSPACE }
  const { useContextPanel } = f.load('features/workspace/useContextPanel.ts')
  assert.equal(useContextPanel().visible, false)
  useContextPanel().show()
  assert.equal(useContextPanel().view.tab, 'files')
  for (const tab of ['terminal', 'files', 'changes']) {
    useContextPanel().show(tab)
    assert.equal(useContextPanel().view.tab, tab === 'changes' ? 'files' : tab)
  }
  useContextPanel().openFile(file, 'preview')
  assert.equal(useContextPanel().visible, true)
  assert.equal(useContextPanel().view.files.path, file.path)
  useContextPanel().show('terminal')
  useContextPanel().hide()
  useContextPanel().show()
  assert.equal(useContextPanel().view.tab, 'terminal')
  assert.equal(useContextPanel().view.files.path, file.path)
  useContextPanel().showBrowser('embedded')
  assert.equal(useContextPanel().view.tab, 'browser')
  assert.equal(useContextPanel().view.browserBackend, 'embedded')
  useWorkspacePanel.getState().browse({ accountId: account, sessionId: session }, 'https://example.test')
  assert.equal(useContextPanel().view.browserBackend, 'embedded')
  assert.equal(useContextPanel().view.navigation.url, 'https://example.test')
  session = 'other'
  assert.equal(useContextPanel().visible, false)
  session = 's'
  account = 'two'
  assert.equal(useContextPanel().visible, false)
  useContextPanel().show()
  assert.equal(useContextPanel().view.tab, 'files')
  assert.equal(useContextPanel().view.files, null)
})

test('workspace file and directory entry points open their panel while preserving reference metadata and scope', async () => {
  const f = await fixture()
  f.dependencies.zustand = require('zustand')
  const { useWorkspacePanel, EMPTY_WORKSPACE } = f.load('features/workspace/store.ts')
  const store = Object.assign((select: any) => select(useWorkspacePanel.getState()), { getState: useWorkspacePanel.getState })
  let session: string | undefined = 's', account = 'account'
  f.dependencies['react-router'] = { useMatch: () => session ? { params: { id: session } } : null }
  f.dependencies['@/entities/account/store'] = { useAuth: (select: any) => select({ account: { id: account } }) }
  f.dependencies['@/features/workspace/store'] = { useWorkspacePanel: store, EMPTY_WORKSPACE }
  const { useContextPanel } = f.load('features/workspace/useContextPanel.ts')
  const origin = { sessionId: 'original', cwd: '/original' }
  const fileRef: DeviceFileRef = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', sessionId: 'original', path: 'docs/readme.md' }
  const position = { line: 12, column: 3 }
  useContextPanel().openWorkspaceFile('docs/readme.md', { mode: 'content', label: '说明文档', origin, fileRef, position })
  assert.equal(useContextPanel().visible, true)
  assert.deepEqual(useContextPanel().panels, ['files'])
  assert.deepEqual(useContextPanel().view.files, { source: 'workspace', path: 'docs/readme.md', mode: 'content', label: '说明文档', origin, fileRef, position })
  useContextPanel().openWorkspaceFile('game.html')
  assert.equal(useContextPanel().view.files.mode, 'preview')
  assert.deepEqual(useContextPanel().panels, ['files'])
  useContextPanel().hide()
  useContextPanel().showTool('canvas')
  useContextPanel().openWorkspaceFile('docs', { kind: 'directory', origin })
  assert.equal(useContextPanel().visible, true)
  assert.deepEqual(useContextPanel().panels, ['canvas', 'files'])
  assert.equal(useContextPanel().view.directory, 'docs')
  assert.deepEqual(useContextPanel().view.directoryOrigin, origin)
  assert.equal(useContextPanel().view.files, null)
  useContextPanel().openWorkspaceFile('.', { kind: 'directory', origin })
  assert.equal(useContextPanel().view.directory, '')
  assert.deepEqual(useContextPanel().panels, ['canvas', 'files'])
  useContextPanel().hide()
  useContextPanel().openBrowser('https://example.test/source')
  assert.equal(useContextPanel().visible, true, '点击网址必须展开已关闭的浏览器面板')
  assert.deepEqual(useContextPanel().panels, ['browser'])
  assert.equal(useContextPanel().view.browserBackend, 'embedded')
  assert.equal(useContextPanel().view.navigation.url, 'https://example.test/source')
  const firstNavigation = useContextPanel().view.navigation.id
  useContextPanel().showTool('files')
  useContextPanel().openBrowser('https://example.test/source')
  assert.deepEqual(useContextPanel().panels, ['browser', 'files'])
  assert.ok(useContextPanel().view.navigation.id > firstNavigation, '重复点击同一网址也提交新的导航意图')

  session = 'other'
  assert.equal(useContextPanel().visible, false)
  useContextPanel().openFile(file)
  assert.deepEqual(useContextPanel().panels, ['files'])
  assert.equal(useWorkspacePanel.getState().views['account:s'].files, null)
  account = 'two'
  assert.equal(useContextPanel().visible, false)
  useContextPanel().openWorkspaceFile('two.md')
  assert.deepEqual(useContextPanel().panels, ['files'])
  assert.equal(useWorkspacePanel.getState().views['account:other'].files.path, file.path)
  session = undefined
  const before = useWorkspacePanel.getState()
  useContextPanel().openFile(file)
  useContextPanel().openWorkspaceFile('ignored.md')
  useContextPanel().openWorkspaceFile('ignored', { kind: 'directory' })
  assert.equal(useWorkspacePanel.getState(), before, '没有会话时不改动其他会话的面板')
})

test('file previews load through ACP, delegate HTML rendering, and reuse content when switching to changes', async () => {
  const f = await fixture()
  const { FileViewer } = f.load('features/workspace/FileViewer.tsx')
  const mounted = f.mount(FileViewer, {
    scope: { accountId: 'account', sessionId: 's' },
    cwd: '/project',
    active: true,
    file: { source: 'session', path: file.path, toolCallId: 'write', mode: 'preview' },
  })
  mounted.render()
  await tick()
  const preview = elements(mounted.render()).find((node) => node.type === 'HtmlPreview')
  assert.deepEqual(preview.props.scope, { accountId: 'account', sessionId: 's' })
  assert.equal(preview.props.path, file.path)
  assert.ok(preview.props.content.includes('<h1>Snake</h1>'))
  assert.match(preview.props.content, /data-monkeyai-file-scroll/)
  assert.doesNotMatch(preview.props.content, /data-monkeyai-responsive-guard|data-monkeyai-fit/)
  mounted.props.file = { ...mounted.props.file, mode: 'content' }
  const source = elements(mounted.render()).find(node => node.type === 'FileSource')
  assert.equal(source.props.content, '<h1>Snake</h1><script>let score = 0</script>')
  assert.deepEqual(f.requests[0], { sessionId: 's', path: file.path, toolCallId: 'write', messageId: undefined })
  mounted.props.file = { ...mounted.props.file, mode: 'changes' }
  assert.equal(
    elements(mounted.render()).some((node) => node.type === 'FileChanges'),
    true,
  )
  assert.equal(f.requests.length, 1)
  mounted.dispose()
})

test('video files open as playable previews, preserve their source session, and keep unavailable files protected', async () => {
  const f = await fixture()
  const { preferredMode } = f.load('entities/session-file/ChangedFileList.tsx')
  assert.equal(preferredMode({ path: 'clip.webm', operation: 'created' }), 'preview')
  assert.equal(preferredMode({ path: 'clip.webm', operation: 'deleted' }), 'changes')
  const { FileViewer } = f.load('features/workspace/FileViewer.tsx')
  const path = '/original/clips/example.MP4'
  f.setResponder(async params => ({ path: params.path, kind: 'unavailable', reason: 'too_large', tool: { id: 'video' } }))
  const mounted = f.mount(FileViewer, {
    scope: { accountId: 'account', sessionId: 'current' }, cwd: '/current', active: true,
    file: { source: 'workspace', path, mode: 'content', origin: { sessionId: 'original', cwd: '/original' } },
  })
  mounted.render()
  await tick()
  const rendered = mounted.render()
  const video = elements(rendered).find(node => node.type === 'VideoFilePreview')
  assert.ok(video, '二进制/过大的视频不应继续显示无法预览')
  assert.ok(elements(rendered).some(node => node.props.className === 'file-panel-body file-panel-video'), '文件视频应使用独立的自适应预览区')
  assert.deepEqual(video.props.scope, { accountId: 'account', sessionId: 'original' })
  assert.equal(video.props.path, path)
  assert.equal(video.props.active, true)
  assert.equal(elements(rendered).some(node => node.props.className === 'file-panel-notice'), false)
  mounted.props.active = false
  assert.equal(elements(mounted.render()).find(node => node.type === 'VideoFilePreview').props.active, false)
  mounted.dispose()

  for (const reason of ['missing', 'not_file']) {
    f.setResponder(async () => ({ path, kind: 'unavailable', reason }))
    const missing = f.mount(FileViewer, { scope: { accountId: 'account', sessionId: 's' }, cwd: '/', active: true, file: { source: 'workspace', path, mode: 'preview' } })
    missing.render()
    await tick()
    const view = missing.render()
    assert.equal(elements(view).some(node => node.type === 'VideoFilePreview'), false)
    assert.equal(elements(view).some(node => node.props.className?.includes('file-panel-video')), false)
    assert.ok(text(view).includes(f.i18n.t('files.unavailable.' + reason)))
    missing.dispose()
  }
  f.dependencies['@/services/host'].windowTarget = () => ({ transport: 'relay' })
  f.setResponder(async params => ({ path: params.path, kind: 'unavailable', reason: 'binary' }))
  const remote = f.mount(FileViewer, { scope: { accountId: 'account', sessionId: 's' }, cwd: '/', active: true, file: { source: 'workspace', path, mode: 'preview' } })
  remote.render()
  await tick()
  assert.equal(elements(remote.render()).some(node => node.type === 'VideoFilePreview'), true, '远程视频进入复用宿主鉴权传输的播放器')
  remote.dispose()
})

test('closing a preview discards its late response and project entry points give a useful fallback', async () => {
  const f = await fixture()
  let resolve!: (data: unknown) => void
  f.setResponder(
    async () =>
      new Promise((done) => {
        resolve = done
      }),
  )
  const { FileViewer } = f.load('features/workspace/FileViewer.tsx')
  const props = { scope: { accountId: 'account', sessionId: 's' }, cwd: '/project', active: true, file: { source: 'session', path: file.path, mode: 'preview' } }
  const mounted = f.mount(FileViewer, { ...props })
  mounted.render()
  await tick()
  mounted.dispose()
  resolve({ path: file.path, kind: 'html', content: 'OLD_ACCOUNT_CONTENT', tool: {} })
  await tick()
  assert.equal(text(mounted.render()).includes('OLD_ACCOUNT_CONTENT'), false)
  assert.equal(
    elements(mounted.render()).some((node) => node.type === 'HtmlPreview'),
    false,
  )
  assert.equal(preview.htmlRequiresServer('<script type="module" src="/src/main.tsx"></script>'), true)
  assert.equal(preview.htmlRequiresServer('<canvas></canvas><script>const a = 1</script>'), false)
  f.setResponder(async () => ({ path: file.path, kind: 'html', content: '<script src="/src/main.tsx"></script>', tool: {} }))
  const projectEntry = f.mount(FileViewer, { ...props })
  projectEntry.render()
  await tick()
  const fallback = projectEntry.render()
  assert.equal(
    elements(fallback).some((node) => node.type === 'HtmlPreview'),
    false,
  )
  assert.ok(text(fallback).includes(f.i18n.t('workspace.files.needsServer')))
  projectEntry.dispose()
})

test('desktop HTML previews use independent URLs and revoke them on content changes and close', async () => {
  const f = await fixture()
  const created: unknown[][] = [], revoked: string[] = []
  f.dependencies['@/services/host'].host = {
    kind: 'electron',
    htmlPreview: {
      create: async (...args: unknown[]) => { created.push(args); return `monkeyai-preview://file/${created.length}.html` },
      revoke: async (url: string) => { revoked.push(url) },
    },
  }
  const { HtmlPreview } = f.load('features/workspace/HtmlPreview.tsx')
  const props = { scope: { accountId: 'account', sessionId: 's' }, path: file.path, content: '<h1>Game</h1>' }
  const workspace = f.mount(HtmlPreview, props)
  const native = workspace.render()
  const mounted = f.mount(native.type, { ...native.props })
  assert.equal(mounted.render().props.role, 'status')
  await tick()
  const frame = mounted.render()
  assert.equal(frame.type, 'HtmlPreviewViewport')
  assert.equal(frame.props.url, 'monkeyai-preview://file/1.html')
  assert.deepEqual(created[0], [props.scope, file.path, '<h1>Game</h1>'])
  props.content = '<h1>Updated</h1>'
  Object.assign(mounted.props, workspace.render().props)
  assert.equal(mounted.render().props.role, 'status')
  assert.deepEqual(revoked, ['monkeyai-preview://file/1.html'])
  await tick()
  assert.equal(mounted.render().props.url, 'monkeyai-preview://file/2.html')
  mounted.dispose()
  assert.deepEqual(revoked, ['monkeyai-preview://file/1.html', 'monkeyai-preview://file/2.html'])
})

test('closing an HTML preview before its URL arrives revokes the late result', async () => {
  const f = await fixture()
  let resolve!: (url: string) => void
  const revoked: string[] = []
  f.dependencies['@/services/host'].host = {
    kind: 'electron',
    htmlPreview: { create: () => new Promise(done => { resolve = done }), revoke: async (url: string) => { revoked.push(url) } },
  }
  const { HtmlPreview } = f.load('features/workspace/HtmlPreview.tsx')
  const native = f.mount(HtmlPreview, { scope: { accountId: 'account', sessionId: 's' }, path: file.path, content: 'game' }).render()
  const mounted = f.mount(native.type, native.props)
  mounted.render()
  mounted.dispose()
  resolve('monkeyai-preview://file/late.html')
  await tick()
  assert.deepEqual(revoked, ['monkeyai-preview://file/late.html'])
})

test('native previews cache decoded frames, tolerate capture failures, and cancel obsolete hides and page captures', async t => {
  const f = await fixture()
  const shown: unknown[][] = [], hidden: string[] = [], observers: any[] = []
  const diagnostics: NativeViewportDiagnostic[] = []
  f.dependencies['@/services/host'].host.reportNativeViewport = async (entry: NativeViewportDiagnostic) => { diagnostics.push(entry) }
  const frames = new Map<number, () => void>(), timers = new Map<number, { callback: () => void; delay: number }>()
  const listeners = new Map<string, (event?: unknown) => void>()
  let overlays: { x: number; y: number; width: number; height: number }[] = []
  let captures = 0, handle = 0
  let capture = () => Promise.reject<string>(new Error('capture_failed'))
  let decode = () => Promise.resolve()
  const rect = { x: 100, y: 200, width: 300, height: 400 }
  const box = (value: typeof rect) => ({ ...value, left: value.x, top: value.y, right: value.x + value.width, bottom: value.y + value.height })
  class MotionElement {}
  let motionEnd = 600
  const motion = { pending: false, playState: 'running', effect: { getComputedTiming: () => ({ endTime: motionEnd }) } }
  let popup = Object.assign(new MotionElement(), { localName: 'div', getAttribute: (name: string) => name === 'role' ? 'menu' : null, contains: (node: unknown) => node === popup, getClientRects: () => overlays.map(box), closest: () => null, hasAttribute: () => false, matches: () => true, getAnimations: () => [motion] })
  const popupStyle = { visibility: 'visible', opacity: '1' }
  const document = {
    body: {}, visibilityState: 'visible',
    querySelectorAll: (selector: string) => !selector.includes('sidebar-container') && overlays.length ? [popup] : [],
    elementsFromPoint: () => [popup],
    addEventListener: (name: string, callback: () => void) => listeners.set(name, callback),
    removeEventListener: (name: string) => listeners.delete(name),
  }
  // 视口不在内嵌浏览器和圆角面板里：closest 找不到祖先，原生视图的边界不裁圆角
  const element = { ownerDocument: document, getBoundingClientRect: () => box(rect), closest: () => null }
  const layer = { style: { backgroundImage: '' }, dataset: {} as Record<string, string> }
  const globals: Record<string, unknown> = {
    document,
    window: {
      addEventListener: (name: string, callback: () => void) => listeners.set(name, callback),
      removeEventListener: (name: string) => listeners.delete(name),
    },
    requestAnimationFrame: (callback: () => void) => { frames.set(++handle, callback); return handle },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    setTimeout: (callback: () => void, delay: number) => { timers.set(++handle, { callback, delay }); return handle },
    clearTimeout: (id: number) => timers.delete(id),
    getComputedStyle: () => popupStyle,
    Element: MotionElement,
    Image: class { src = ''; decode() { return decode() } },
  }
  class Observer {
    disconnected = false
    callback: () => void
    constructor(callback: () => void) { this.callback = callback; observers.push(this) }
    observe() {}
    disconnect() { this.disconnected = true }
  }
  Object.assign(globals, { ResizeObserver: Observer, MutationObserver: Observer })
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key) })
  }
  const props = {
    surface: 'browser', identity: 'preview', snapshotKey: 'page-1', active: true, className: 'preview',
    show: async (...args: unknown[]) => { shown.push(args) },
    hide: async () => { hidden.push('preview') },
    capture: () => { captures++; return capture() },
    onError: () => assert.fail('unexpected native view error'),
  }
  const { NativeViewport } = f.load('features/workspace/NativeViewport.tsx')
  const mounted = f.mount(NativeViewport, props, tree => {
    tree.props.ref.current = element
    elements(tree).find(node => node.props.className === 'native-viewport-snapshot').props.ref.current = layer
  })
  mounted.render()
  const flush = () => { const pending = [...frames.values()]; frames.clear(); for (const callback of pending) callback() }
  const runTimer = (delay: number) => {
    for (const [id, timer] of [...timers]) if (timer.delay === delay) { timers.delete(id); timer.callback() }
  }
  const changed = async () => { observers.at(-1).callback([]); flush(); await tick() }
  flush()
  await tick()
  assert.deepEqual(shown, [[{ ...rect, radius: 0 }]])
  assert.equal(diagnostics.at(-1)?.state, 'visible')
  runTimer(100)
  await tick()
  assert.equal(captures, 1, 'prewarm the cache after the native view has painted')
  assert.equal(layer.style.backgroundImage, '', 'a failed first capture leaves no broken image')
  overlays = [{ x: 0, y: 250, width: 80, height: 100 }]
  await changed()
  assert.deepEqual(hidden, [])
  overlays[0].width = 160
  popupStyle.opacity = '0'
  await changed()
  assert.deepEqual(hidden, [], 'a fully transparent first animation frame is not an obstruction')
  listeners.get('animationstart')!({ target: popup })
  flush()
  popupStyle.opacity = '0.25'
  flush(); await tick()
  flush(); flush()
  assert.deepEqual(hidden, ['preview'], 'opacity changes hide the view during the animation without a DOM mutation or animationend')
  motion.playState = 'finished'
  flush(); flush()
  assert.equal(frames.size, 0, 'tracking stops when the finite animation finishes')
  motionEnd = Number.POSITIVE_INFINITY
  motion.playState = 'running'
  listeners.get('animationstart')!({ target: popup })
  flush(); flush(); flush()
  assert.equal(frames.size, 0, 'an infinite animation does not keep scanning the DOM')
  motionEnd = 600
  motion.playState = 'finished'
  popupStyle.opacity = '1'
  assert.ok('obscured' in layer.dataset && !('ready' in layer.dataset), 'with no cached frame, show the temporary placeholder instead of a white viewport')
  assert.ok(text(mounted.render()).includes('关闭弹层后恢复'))
  assert.equal(diagnostics.at(-1)?.state, 'obscured')
  assert.equal(diagnostics.at(-1)?.obstruction?.element.role, 'menu')
  assert.equal(diagnostics.at(-1)?.obstruction?.reason, 'hit-test')
  assert.equal(diagnostics.at(-1)?.snapshotReady, false)
  const reportsBeforeRepeatedMutation = diagnostics.length
  await changed()
  assert.equal(diagnostics.length, reportsBeforeRepeatedMutation, 'unrelated DOM mutations do not repeat an unchanged obstruction log')
  const previousBlocker = diagnostics.at(-1)!.obstruction!.element.instance
  popup = Object.assign(new MotionElement(), popup)
  await changed()
  assert.equal(diagnostics.length, reportsBeforeRepeatedMutation + 1, 'a replacement blocker is reported even while visibility remains obscured')
  assert.notEqual(diagnostics.at(-1)!.obstruction!.element.instance, previousBlocker)
  assert.deepEqual(hidden, ['preview'], 'diagnostic changes do not issue another native hide')

  capture = () => Promise.resolve('data:image/png;base64,frame')
  overlays = []
  await changed()
  runTimer(100)
  await tick()
  const cached = layer.style.backgroundImage
  assert.equal(cached, 'url("data:image/png;base64,frame")')
  assert.ok('ready' in layer.dataset)
  decode = () => Promise.reject(new Error('invalid_image'))
  capture = () => Promise.resolve('data:image/png;base64,corrupt')
  runTimer(1000)
  await tick()
  assert.equal(layer.style.backgroundImage, cached, 'decode errors retain the previous good image')
  decode = () => Promise.resolve()
  capture = () => Promise.reject(new Error('capture_failed'))
  overlays = [{ ...rect }, { ...rect, x: 200 }]
  await changed()
  flush(); flush()
  assert.equal(hidden.length, 2)
  assert.equal(layer.style.backgroundImage, cached, 'capture errors use the decoded cache')
  const hiddenCaptures = captures
  runTimer(1000); await tick()
  assert.equal(captures, hiddenCaptures, 'hidden previews do not keep taking screenshots')
  overlays.pop()
  await changed()
  assert.equal(shown.length, 2, 'closing a submenu does not restore a still-obscured view')
  overlays = []
  rect.width = 500
  await changed()
  assert.deepEqual(shown.at(-1), [{ ...rect, radius: 0 }])
  assert.equal(layer.style.backgroundImage, cached, 'keep the cache behind the restored live view')

  let finish!: (value: string) => void
  capture = () => new Promise(resolve => { finish = resolve })
  overlays = [{ ...rect }]
  await changed()
  runTimer(250); flush(); flush()
  assert.equal(hidden.length, 3, 'a slow capture cannot block a menu indefinitely')
  assert.equal(layer.style.backgroundImage, cached)
  overlays = []
  await changed()
  finish('data:image/png;base64,slow')
  await tick()
  flush(); flush()
  assert.equal(hidden.length, 3, 'late results must not hide a restored view')

  overlays = [{ ...rect }]
  await changed()
  overlays = []
  await changed()
  finish('data:image/png;base64,rapid')
  await tick()
  runTimer(250); flush(); flush()
  assert.equal(hidden.length, 3, 'rapid menu open/close cancels pending hiding')

  capture = () => Promise.resolve('data:image/png;base64,closing')
  overlays = [{ ...rect }]
  await changed()
  flush(); flush()
  assert.ok('obscured' in layer.dataset)
  const shownBeforeFade = shown.length
  motion.playState = 'running'
  listeners.get('transitionrun')!({ target: popup })
  flush()
  popupStyle.opacity = '0'
  flush(); await tick()
  assert.equal(shown.length, shownBeforeFade + 1, 'a fully faded popup restores the native view even before it unmounts')
  motion.playState = 'idle'
  listeners.get('transitioncancel')!({ target: popup })
  flush(); flush()
  assert.equal(frames.size, 0, 'a cancelled transition stops its tracking loop')
  assert.equal('obscured' in layer.dataset, false, 'restoring the view also removes the misleading overlay placeholder')
  assert.equal(diagnostics.at(-1)?.state, 'visible')
  assert.equal(diagnostics.at(-1)?.obstruction, null)
  popupStyle.opacity = '1'
  overlays = []
  await changed()
  capture = () => new Promise(resolve => { finish = resolve })

  runTimer(100)
  await tick()
  props.snapshotKey = 'page-2'
  mounted.render()
  assert.equal(layer.style.backgroundImage, '', 'navigation immediately discards the previous page cache')
  finish('data:image/png;base64,old-page')
  await tick()
  assert.equal(layer.style.backgroundImage, '', 'the old page capture cannot repopulate the cache')
  flush(); await tick()
  motion.playState = 'running'
  listeners.get('animationstart')!({ target: popup })
  props.active = false
  mounted.render()
  const inactiveCaptures = captures
  runTimer(100); runTimer(1000); await tick()
  assert.equal(captures, inactiveCaptures)
  assert.equal(layer.style.backgroundImage, '')
  mounted.dispose()
  assert.equal(diagnostics.at(-1)?.state, 'released')
  assert.equal(listeners.size, 0)
  assert.ok(observers.every(observer => observer.disconnected))
  assert.equal(timers.size, 0)
  assert.equal(frames.size, 0)
})

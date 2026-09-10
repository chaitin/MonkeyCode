import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createInstance } from 'i18next'
import * as presentation from '../src/features/sessions/tool-presentation.ts'
import * as preview from '../src/features/sessions/file-preview.ts'
import zhCN from '../src/shared/i18n/locales/zh-CN.ts'
import enUS from '../src/shared/i18n/locales/en-US.ts'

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
    },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': { useTranslation: () => ({ t: i18n.t }) },
    '@hugeicons/react': { HugeiconsIcon: 'Icon' },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/collapsible': new Proxy({}, { get: (_, key) => String(key) }),
    '@monkeyai/ui/components/button': { Button: 'Button' },
    '@monkeyai/ui/components/spinner': { Spinner: 'Spinner' },
    '@/shared/layout/useContextPanel': { useContextPanel: () => panel },
    '@/shared/markdown/Markdown': { Markdown: 'Markdown' },
    '@/services/host': { host: { revealInFolder: async () => {} } },
    '@/services/acp': {
      connect: async () => ({
        request: async (_: string, params: unknown) => {
          requests.push(params)
          return respond(params)
        },
      }),
    },
    './store': {
      useWorkspacePanel: {
        getState: () => ({
          fileMode: (scope: unknown, mode: unknown) => opened.push({ scope, mode }),
          fileList() {},
          show: (scope: unknown, tab: unknown) => opened.push({ scope, tab }),
        }),
      },
    },
    '@/features/sessions/ToolDetails': { ToolDetails: 'ToolDetails' },
    './tool-presentation': presentation,
    '@/features/sessions/tool-presentation': presentation,
    './file-preview': preview,
    '@/features/sessions/file-preview': preview,
    './ChangedFiles': { ChangedFileList: 'ChangedFileList' },
    './session-results.css': {},
    '../sessions/file-panel.css': {},
  }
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
  const mount = (component: any, props: any) => {
    const values: any[] = []
    return {
      props,
      render() {
        cells = values
        cursor = 0
        effects = []
        const tree = component(props)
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
  for (const name of ['BrowserPane', 'TerminalPane', 'FilesPane', 'ChangesPane', 'FileViewer']) f.dependencies['./' + name] = { [name]: name }
  f.dependencies['../sessions/session-results.css'] = {}
  f.dependencies['./workspace.css'] = {}
  const { WorkspacePanel } = f.load('features/workspace/WorkspacePanel.tsx')
  const body = WorkspacePanel()
  const render = () => body.type(body.props)
  const initial = render()
  assert.deepEqual(
    elements(initial)
      .filter((node) => node.type === 'TabsTrigger')
      .map((node) => node.props.value),
    ['changes', 'files', 'terminal', 'browser'],
  )
  assert.deepEqual(
    elements(initial)
      .filter((node) => node.type === 'TabsTrigger')
      .map((node) => text(node).trim()),
    ['文件变动', '文件', '终端', '浏览器'],
  )
  assert.equal(elements(initial).find((node) => node.type === 'ChangesPane').props.active, true)
  f.panel.view.tab = 'files'
  f.panel.view.files = { source: 'workspace', path: file.path, mode: 'content' }
  const first = elements(render()).find((node) => node.type === 'FileViewer')
  f.panel.view.files = { ...f.panel.view.files, mode: 'preview' }
  assert.equal(elements(render()).find((node) => node.type === 'FileViewer').key, first.key)
})

test('the composer plan starts compact, shows the current step, and expands without struck-through completed items', async () => {
  for (const language of ['zh-CN', 'en-US']) {
    const f = await fixture(language)
    const { TaskProgress } = f.load('features/sessions/TaskProgress.tsx')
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
    assert.ok(text(closed).includes(f.i18n.t('taskProgress.count', { done: 1, total: 2 })))
    assert.equal(
      elements(closed).some((node) => node.type === 'ol'),
      false,
    )
    closed.props.onOpenChange(true)
    const expanded = task.render()
    assert.equal(elements(expanded).filter((node) => node.type === 'li').length, 2)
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

test('reply file summaries remain visible with the side panel closed and open the selected result directly', async () => {
  const f = await fixture()
  const { ReplyFiles, ChangedFileList } = f.load('features/sessions/ChangedFiles.tsx')
  f.panel.target = null
  const summary = f.mount(ReplyFiles, { files: [file, { ...file, path: '/project/src/index.ts', operation: 'updated' }], cwd: '/project' })
  const closed = summary.render()
  assert.equal(closed.props.open, false)
  assert.ok(text(closed).includes('2 个文件有改动'))
  const quick = elements(closed).find((node) => node.props.className?.includes('reply-file-preview '))
  assert.ok(text(quick).includes('snake.html'))
  quick.props.onClick()
  assert.deepEqual(f.opened[0], [file, 'preview'])
  closed.props.onOpenChange(true)
  assert.equal(
    elements(summary.render()).some((node) => node.type === ChangedFileList),
    true,
  )
  const list = f.mount(ChangedFileList, { files: [file, { ...file, path: '/project/removed.html', operation: 'deleted' }], cwd: '/project' }).render()
  const rows = elements(list).filter((node) => node.props.className?.includes('changed-file-row '))
  assert.ok(text(rows[0]).includes('snake.html') && text(rows[0]).includes('games'))
  rows[1].props.onClick()
  assert.equal(f.opened.at(-1)[1], 'changes')
})

test('workspace selection preserves all four tabs and is scoped to the current account and conversation', async () => {
  const f = await fixture()
  f.dependencies.zustand = require('zustand')
  const { useWorkspacePanel, EMPTY_WORKSPACE } = f.load('features/workspace/store.ts')
  let account = 'one',
    session = 's'
  const store = Object.assign((select: any) => select(useWorkspacePanel.getState()), { getState: useWorkspacePanel.getState })
  f.dependencies['react-router'] = { useMatch: () => ({ params: { id: session } }) }
  f.dependencies['@/features/auth/store'] = { useAuth: (select: any) => select({ account: { id: account } }) }
  f.dependencies['@/features/workspace/store'] = { useWorkspacePanel: store, EMPTY_WORKSPACE }
  const { useContextPanel } = f.load('shared/layout/useContextPanel.ts')
  assert.equal(useContextPanel().visible, false)
  useContextPanel().show()
  assert.equal(useContextPanel().view.tab, 'changes')
  for (const tab of ['terminal', 'files', 'changes']) {
    useContextPanel().show(tab)
    assert.equal(useContextPanel().view.tab, tab)
  }
  useContextPanel().openFile(file, 'preview')
  assert.equal(useContextPanel().view.changes.path, file.path)
  useContextPanel().show('terminal')
  useContextPanel().hide()
  useContextPanel().show()
  assert.equal(useContextPanel().view.tab, 'terminal')
  assert.equal(useContextPanel().view.changes.path, file.path)
  session = 'other'
  assert.equal(useContextPanel().visible, false)
  session = 's'
  account = 'two'
  assert.equal(useContextPanel().visible, false)
  useContextPanel().show()
  assert.equal(useContextPanel().view.tab, 'changes')
  assert.equal(useContextPanel().view.changes, null)
})

test('file previews load through ACP, isolate HTML scripts, and reuse content when switching to changes', async () => {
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
  const frame = elements(mounted.render()).find((node) => node.type === 'iframe')
  assert.equal(frame.props.sandbox, 'allow-scripts')
  assert.equal(frame.props.referrerPolicy, 'no-referrer')
  assert.ok(frame.props.srcDoc.includes("connect-src 'none'"))
  assert.ok(frame.props.srcDoc.includes('<h1>Snake</h1>'))
  assert.deepEqual(f.requests[0], { sessionId: 's', path: file.path, toolCallId: 'write', messageId: undefined })
  mounted.props.file = { ...mounted.props.file, mode: 'changes' }
  assert.equal(
    elements(mounted.render()).some((node) => node.type === 'ToolDetails'),
    true,
  )
  assert.equal(f.requests.length, 1)
  mounted.dispose()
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
    elements(mounted.render()).some((node) => node.type === 'iframe'),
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
    elements(fallback).some((node) => node.type === 'iframe'),
    false,
  )
  assert.ok(text(fallback).includes(f.i18n.t('workspace.files.needsServer')))
  projectEntry.dispose()
})

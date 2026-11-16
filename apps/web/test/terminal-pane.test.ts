/**
 * [INPUT]: 依赖真实终端服务、传输、xterm 解析器及 JSDOM 的 DOM 与 MutationObserver。
 * [OUTPUT]: 验证浅色字符层与终端容器白底一致及壁纸使用显式 RGBA 透明色后恢复，验证恢复、显示缓存、剪贴板和退出；本机链接展开浏览器，打开外部链接失败不改变终端连接。
 * [POS]: 终端界面迁移回归；只替换网络、字体布局与菜单外壳。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as React from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import * as icons from '@hugeicons/core-free-icons'
import type { ClientContext } from '@agentclientprotocol/sdk'
import * as protocol from '@monkeyai/protocol'
import { TerminalClient } from '../src/services/terminal/client.ts'
import { installFakeWebSocket, type FakeWebSocket } from './helpers/fake-websocket.ts'

const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')
const { Terminal } = require('@xterm/xterm')
const ts = require('typescript')
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
const clipboard = { copied: [] as string[], text: '' }
Object.defineProperty(dom.window.navigator, 'clipboard', {
  configurable: true,
  value: { writeText: async (text: string) => { clipboard.copied.push(text) }, readText: async () => clipboard.text },
})
const previous = new Map<string, PropertyDescriptor | undefined>()
for (const [name, value] of Object.entries({
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  MutationObserver: dom.window.MutationObserver,
  IS_REACT_ACT_ENVIRONMENT: true,
  ResizeObserver: class { observe() {} disconnect() {} },
})) {
  previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
  Object.defineProperty(globalThis, name, { configurable: true, value })
}
const { createRoot } = await import('react-dom/client')
after(() => {
  dom.window.close()
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  }
})

const compile = (path: string) => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText
const evaluate = (compiled: string, dependencies: Record<string, unknown>) => {
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', compiled)((name: string) => { assert.ok(name in dependencies, name); return dependencies[name] }, module.exports, module)
  return module.exports
}
const terminalClipboard = evaluate(compile('../src/features/workspace/terminal-clipboard.ts'), {})
const tick = () => new Promise(resolve => setTimeout(resolve, 1))
async function until(predicate: () => boolean) {
  const deadline = Date.now() + 3000
  while (!predicate() && Date.now() < deadline) await tick()
  assert.ok(predicate(), 'terminal client made progress')
}

// 字体和像素布局留给浏览器测试；这里保留真实 xterm 解析、输入与显示缓冲。
class ParsingTerminal extends Terminal {
  writes = 0
  focused = 0
  selection = ''
  keyHandler: ((event: unknown) => boolean) | null = null
  constructor(options: unknown) { super(options) }
  open() {}
  focus() { this.focused++ }
  hasSelection() { return this.selection.length > 0 }
  getSelection() { return this.selection }
  selectAll() { this.selection = 'ALL' }
  cleared = 0
  clear() { this.cleared++; super.clear() }
  attachCustomKeyEventHandler(handler: (event: unknown) => boolean) { this.keyHandler = handler }
  write(data: string | Uint8Array, callback?: () => void) { super.write(data, () => { this.writes++; callback?.() }) }
}
class LayoutAddon { activate() {} proposeDimensions() { return { cols: 80, rows: 24 } } dispose() {} }

function setup(t: TestContext, platform: string, failure?: string, remote = false) {
  const sockets = installFakeWebSocket(t)
  const scope = { accountId: 'account', sessionId: 'session' }
  const endpoint: protocol.RuntimeEndpoint = { httpBase: 'http://127.0.0.1:12345', token: 'test', ...(remote ? { target: { serverId: crypto.randomUUID(), userId: crypto.randomUUID(), machineId: crypto.randomUUID(), transport: 'relay' as const, name: 'remote' } } : {}) }
  let state: protocol.TerminalState = { sessionId: scope.sessionId, runtimeInstanceId: crypto.randomUUID(), terminalId: crypto.randomUUID(), slotRevision: 1, state: 'running', deleting: false,
    title: '会话', shell: 'zsh', cwd: '/project', cols: 80, rows: 24, initialSize: { cols: 80, rows: 24 }, firstSeq: 1, lastSeq: 1, controlGeneration: 1 }
  if (failure) state = { ...state, state: 'failed', lastError: failure, lastSeq: 0 }
  const history: protocol.TerminalServerFrame[] = [{ type: 'output', seq: 1, data: protocol.terminalBase64(new TextEncoder().encode('\x1b]2;/project\x07')) }]
  const written: string[] = []
  const terminals: ParsingTerminal[] = []
  const counters = { opens: 0 }
  const external: string[] = [], notifications: unknown[] = []
  const workspaceActions: unknown[][] = []
  const agent = { request: async (method: string) => {
    if (method.endsWith('/get')) return structuredClone(state)
    if (method.endsWith('/open')) { counters.opens++; throw new Error('restoring the pane must not open a shell') }
    if (method.endsWith('/list')) return { runtimeInstanceId: state.runtimeInstanceId, activeCount: 1, maxTerminals: 8, items: [structuredClone(state)] }
    throw new Error(method)
  } } as unknown as ClientContext
  const client = new TerminalClient(async () => endpoint)
  client.attach(agent, endpoint, { version: 1, profile: protocol.TERMINAL_PROFILE, runtimeInstanceId: state.runtimeInstanceId, maxTerminals: 8, maxAttachmentsPerTerminal: 4, maxInputBytes: 16384 })
  const entry = client.session(scope)
  class TrackedTerminal extends ParsingTerminal {
    constructor(options: unknown) {
      super(options)
      ;(this as any)._core.textarea = document.createElement('textarea')
      terminals.push(this)
    }
  }
  const dependencies: Record<string, unknown> = {
    react: React, 'react/jsx-runtime': require('react/jsx-runtime'), '@monkeyai/protocol': protocol,
    '@hugeicons/react': { HugeiconsIcon }, '@hugeicons/core-free-icons': icons,
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '@monkeyai/ui/components/button': { Button: ({ variant: _variant, size: _size, ...props }: any) => React.createElement('button', props) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@monkeyai/ui/components/context-menu': {
      ContextMenu: ({ children, onOpenChange, onOpenChangeComplete }: any) => React.createElement(React.Fragment, null,
        React.createElement('button', { 'data-menu': 'open', onClick: () => onOpenChange(true, {}) }),
        React.createElement('button', { 'data-menu': 'close', onClick: () => onOpenChangeComplete(false) }), children),
      ContextMenuTrigger: React.forwardRef((props: any, ref: any) => React.createElement('div', { ...props, ref })),
      ContextMenuContent: ({ children }: any) => React.createElement('div', { role: 'menu' }, children),
      ContextMenuItem: ({ children, disabled, onClick }: any) => React.createElement('button', { role: 'menuitem', disabled, onClick }, children),
      ContextMenuSeparator: () => null,
      ContextMenuShortcut: ({ children }: any) => React.createElement('kbd', null, children),
    },
    '@monkeyai/host-bridge': { browserUrl: (url: string) => url },
    '@/services/host': { host: { kind: 'electron', platform, openExternal: async (url: string) => { external.push(url); throw new Error('browser failed') } } },
    '@/services/terminal/index.ts': { clientTerminals: client },
    '@/shared/errors': { friendlyError: (value: unknown) => String(value) },
    '@/shared/notify-error': { notifyError: (error: unknown) => notifications.push(error) },
    '@/shared/theme/ThemeProvider': { useIsDark: () => false },
    './TerminalListDialog': { TerminalListDialog: () => null },
    './store': { useWorkspacePanel: { getState: () => ({ browse: (...args: unknown[]) => workspaceActions.push(['browse', ...args]), showTool: (...args: unknown[]) => workspaceActions.push(['showTool', ...args]) }) } },
    './terminal-clipboard': terminalClipboard,
    '@xterm/xterm': { Terminal: TrackedTerminal }, '@xterm/addon-fit': { FitAddon: LayoutAddon },
    '@xterm/addon-unicode-graphemes': require('@xterm/addon-unicode-graphemes'),
    '@xterm/addon-web-links': { WebLinksAddon: LayoutAddon }, '@xterm/xterm/css/xterm.css': {},
  }
  dependencies['./terminal-display'] = evaluate(compile('../src/features/workspace/terminal-display.ts'), dependencies)
  const module = evaluate(compile('../src/features/workspace/TerminalSessionPane.tsx'), dependencies)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => { root.unmount(); client.detach() }); container.remove() })
  const accept = async (socket: FakeWebSocket) => {
    const original = socket.send.bind(socket)
    socket.send = (text: string) => {
      original(text)
      const frame = JSON.parse(text)
      if (frame.type === 'input') {
        const bytes = protocol.terminalBytes(frame.data)
        written.push(new TextDecoder().decode(bytes))
        queueMicrotask(() => socket.receive(JSON.stringify({ type: 'input_ack', inputSeq: frame.inputSeq, writtenBytes: bytes.length })))
      }
    }
    socket.open(protocol.TERMINAL_SUBPROTOCOL)
    await until(() => socket.sent.some(frame => frame.type === 'attach'))
    const attach = socket.sent.find(frame => frame.type === 'attach'), id = crypto.randomUUID()
    socket.receive(JSON.stringify({ type: 'attached', ...state, attachmentId: id, controller: { attachmentId: id, name: 'Desktop' }, replayTo: state.lastSeq, viewId: attach.viewId, viewGeneration: attach.viewGeneration }))
    for (const frame of history) if ('seq' in frame && frame.seq > attach.afterSeq) socket.receive(JSON.stringify(frame))
    socket.receive(JSON.stringify({ type: 'replay_end', seq: state.lastSeq }))
    await until(() => entry.snapshot().phase === 'ready')
  }
  const render = async (active: boolean) => {
    const before = sockets.length
    await React.act(async () => root.render(React.createElement(module.TerminalSessionPane, { scope, active, entry })))
    if (active && !failure) await React.act(async () => { await until(() => sockets.length > before); await accept(sockets.at(-1)!) })
    else if (active) await React.act(async () => until(() => entry.snapshot().info !== null))
  }
  const emit = async (frame: protocol.TerminalServerFrame & { seq: number }) => {
    history.push(frame); state = { ...state, lastSeq: frame.seq }
    await React.act(async () => {
      const socket = sockets.at(-1)!
      socket.receive(JSON.stringify(frame))
      await until(() => socket.sent.some(message => message.type === 'ack' && message.seq === frame.seq))
    })
  }
  const send = (data: string) => emit({ type: 'output', seq: state.lastSeq + 1, data: protocol.terminalBase64(new TextEncoder().encode(data)) })
  const exit = () => emit({ type: 'exit', seq: state.lastSeq + 1, reason: 'exited', exitCode: 0 })
  return { entry, terminals, counters, written, container, sockets, render, send, exit, external, notifications, workspaceActions }
}

test('light terminal background matches the white panel and wallpaper stays transparent', async t => {
  const f = setup(t, 'darwin')
  await f.render(true)
  const term = f.terminals[0]!
  assert.equal(term.options.theme.background, '#ffffff')
  const css = readFileSync(new URL('../src/features/workspace/terminal.css', import.meta.url), 'utf8')
  assert.match(css, /\.workspace-terminal\s*\{\s*background:\s*#ffffff;/)
  try {
    await React.act(async () => {
      document.documentElement.setAttribute('data-custom-background', '')
      await tick()
    })
    assert.equal(term.options.theme.background, '#00000000')
  } finally {
    await React.act(async () => {
      document.documentElement.removeAttribute('data-custom-background')
      await tick()
    })
  }
  assert.equal(term.options.theme.background, '#ffffff')
})

test('titles survive hiding and continuous replay without creating another shell or display', async t => {
  const f = setup(t, 'darwin')
  const title = () => (f.entry.display as { title?: string } | null)?.title
  await f.render(true)
  assert.equal(title(), '/project')
  await f.send('\x1b]0;npm run build\x07')
  assert.equal(title(), 'npm run build')
  await f.send('\x1b]2;node server.js')
  assert.equal(title(), 'npm run build', 'incomplete OSC leaves the last title')
  await f.send('\x1b\\')
  assert.equal(title(), 'node server.js')
  await f.send('\x1b]2;\x07')
  assert.equal(title(), '')
  await f.send('\x1b]2;/project\x07')
  const old = f.sockets[0], firstView = old.sent.find(frame => frame.type === 'attach')
  await f.render(false)
  old.receive(JSON.stringify({ type: 'output', seq: 999, data: protocol.terminalBase64(new TextEncoder().encode('late old output')) }))
  await f.render(true)
  assert.equal(f.counters.opens, 0)
  assert.equal(f.terminals.length, 1, 'continuous restore reuses the original display')
  assert.equal(title(), '/project')
  assert.equal(f.sockets[1].sent.find(frame => frame.type === 'attach').viewId, firstView.viewId)
})

test('keyboard and context menu retain selection, paste normalization and focus; exit disables paste', async t => {
  const f = setup(t, 'darwin')
  clipboard.copied.length = 0
  await f.render(true)
  const term = f.terminals[0]!
  assert.ok(term.keyHandler)
  assert.equal(term.focused, 1)
  let prevented = 0
  const key = (code: string, mods: Partial<{ meta: boolean; ctrl: boolean; shift: boolean }> = {}) => ({
    type: 'keydown', code, key: code.slice(3).toLowerCase(), metaKey: mods.meta ?? false, ctrlKey: mods.ctrl ?? false, shiftKey: mods.shift ?? false, altKey: false,
    preventDefault: () => { prevented++ },
  })
  assert.equal(term.keyHandler!(key('KeyC', { meta: true })), false)
  await tick()
  assert.deepEqual(clipboard.copied, [])
  term.selection = 'hello world'
  assert.equal(term.keyHandler!(key('KeyC', { meta: true })), false)
  await tick()
  assert.deepEqual(clipboard.copied, ['hello world'])
  assert.equal(prevented, 2)
  assert.equal(term.keyHandler!(key('KeyC', { ctrl: true })), true)
  assert.equal(term.keyHandler!({ ...key('KeyC', { meta: true }), type: 'keyup' }), true)
  clipboard.text = 'echo pasted\n'
  await React.act(async () => { assert.equal(term.keyHandler!(key('KeyV', { meta: true })), false); await until(() => f.written.length > 0) })
  assert.deepEqual(f.written, ['echo pasted\r'])
  // ⌘K 清屏，并且吃掉这个键，不落到全局快捷键上去打开搜索
  const before = prevented
  assert.equal(term.keyHandler!(key('KeyK', { meta: true })), false)
  assert.equal(term.cleared, 1)
  assert.equal(prevented, before + 1)
  const menuItems = () => Array.from(f.container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
  assert.deepEqual(menuItems().map(item => item.textContent), ['workspace.terminal.copy⌘C', 'workspace.terminal.paste⌘V', 'workspace.terminal.selectAll⌘A', 'workspace.terminal.clear⌘K'])
  assert.equal(menuItems()[0]!.disabled, true)
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('[data-menu="open"]')!.click())
  assert.deepEqual(menuItems().map(item => item.disabled), [false, false, false, false])
  await React.act(async () => menuItems()[0]!.click())
  await tick()
  assert.deepEqual(clipboard.copied, ['hello world', 'hello world'])
  await React.act(async () => menuItems()[2]!.click())
  assert.equal(term.selection, 'ALL')
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('[data-menu="close"]')!.click())
  assert.equal(term.focused, 2)
  await f.exit()
  assert.equal(f.sockets[0].readyState, 3, 'completed output releases the terminal attachment')
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('[data-menu="open"]')!.click())
  assert.deepEqual(menuItems().map(item => item.disabled), [false, true, false, false])
})

test('a failed startup displays the runtime error instead of a successful zero exit', async t => {
  const f = setup(t, 'darwin', 'terminal_protocol_failed')
  await f.render(true)
  assert.match(f.container.querySelector('[role="alert"]')?.textContent ?? '', /terminal_protocol_failed/)
  assert.equal(f.container.textContent?.includes('workspace.terminal.exited'), false)
  assert.ok([...f.container.querySelectorAll('button')].some(button => button.textContent === 'workspace.terminal.retry'))
  assert.equal(f.sockets.length, 0)
})

test('local terminal links reveal the browser panel and preserve the terminal connection', async t => {
  const f = setup(t, 'darwin')
  await f.render(true)
  const activate = f.terminals[0]!.options.linkHandler.activate
  await React.act(async () => activate(new dom.window.MouseEvent('click'), 'http://localhost:3000'))
  const scope = { accountId: 'account', sessionId: 'session' }
  assert.deepEqual(f.workspaceActions, [['browse', scope, 'http://localhost:3000/'], ['showTool', scope, 'browser']])
  assert.equal(f.entry.snapshot().phase, 'ready')
  assert.equal(f.counters.opens, 0)
})

test('remote loopback links stay on the target and an external browser failure does not disconnect the terminal', async t => {
  const f = setup(t, 'darwin', undefined, true)
  await f.render(true)
  const activate = f.terminals[0]!.options.linkHandler.activate
  await React.act(async () => activate(new dom.window.MouseEvent('click'), 'http://localhost:3000'))
  assert.deepEqual(f.external, [])
  assert.match(f.container.textContent ?? '', /workspace\.terminal\.remoteLink/)
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('.workspace-terminal-notice button')!.click())
  assert.equal(clipboard.copied.at(-1), 'http://localhost:3000/')
  await React.act(async () => activate(new dom.window.MouseEvent('click'), 'https://example.com'))
  await until(() => f.notifications.length === 1)
  assert.deepEqual(f.external, ['https://example.com/'])
  assert.equal(f.entry.snapshot().phase, 'ready')
  assert.equal(f.entry.snapshot().controlling, true)
  assert.equal(f.entry.snapshot().error, null)
  await React.act(async () => { f.entry.input(new TextEncoder().encode('echo still-connected\r')); await until(() => f.written.length === 1) })
  assert.deepEqual(f.written, ['echo still-connected\r'])
})

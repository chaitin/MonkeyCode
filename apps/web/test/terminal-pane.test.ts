import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as React from 'react'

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
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText
const evaluate = (compiled: string, resolve: (name: string) => unknown) => {
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', compiled)(resolve, module.exports, module)
  return module.exports
}
// 纯逻辑模块只有类型导入，直接用真实实现
const terminalClipboard = evaluate(compile('../src/features/workspace/terminal-clipboard.ts'), (name) => { throw new Error('unexpected import ' + name) })
const tick = () => new Promise(resolve => setTimeout(resolve, 1))
async function until(predicate: () => boolean) {
  for (let i = 0; !predicate() && i < 200; i++) await tick()
  assert.ok(predicate(), 'terminal output was processed')
}

// Rendering and font geometry need a browser; keep the real xterm buffer, OSC parser and input path.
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
  attachCustomKeyEventHandler(handler: (event: unknown) => boolean) { this.keyHandler = handler }
  write(data: string, callback?: () => void) {
    super.write(data, () => { this.writes++; callback?.() })
  }
}
class LayoutAddon { activate() {} fit() {} dispose() {} }

function setup(platform: string) {
  const scope = { accountId: 'account', sessionId: 'session' }
  const snapshot = { ...scope, id: 'terminal', title: 'zsh', cwd: '/project', output: '\x1b]2;/project\x07', sequence: 0, running: true }
  const listeners = new Set<(event: unknown) => void>()
  const terminals: ParsingTerminal[] = []
  const acknowledgements: number[] = []
  const written: string[] = []
  const counters = { opens: 0 }
  class TrackedTerminal extends ParsingTerminal {
    constructor(options: unknown) {
      super(options)
      // paste() clears the hidden textarea that open() would normally create
      ;(this as any)._core.textarea = document.createElement('textarea')
      terminals.push(this)
    }
  }
  const host = {
    kind: 'electron',
    platform,
    terminal: {
      onData: (callback: (event: unknown) => void) => { listeners.add(callback); return () => listeners.delete(callback) },
      open: async () => { counters.opens++; return { ...snapshot } },
      resize: async () => {}, detach: async () => {}, close: async () => {},
      write: async (_scope: unknown, _id: string, data: string) => { written.push(data) },
      acknowledge: async (_scope: unknown, _id: string, sequence: number) => { acknowledgements.push(sequence) },
    },
  }
  const dependencies: Record<string, unknown> = {
    react: React, 'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: ({ variant: _variant, size: _size, ...props }: any) => React.createElement('button', props) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    // 菜单本身由 Base UI 负责；这里只保留打开、关闭回调和菜单项的可用状态
    '@monkeyai/ui/components/context-menu': {
      ContextMenu: ({ children, onOpenChange, onOpenChangeComplete }: any) => React.createElement(React.Fragment, null,
        React.createElement('button', { 'data-menu': 'open', onClick: () => onOpenChange(true, {}) }),
        React.createElement('button', { 'data-menu': 'close', onClick: () => onOpenChangeComplete(false) }),
        children),
      ContextMenuTrigger: React.forwardRef((props: any, ref: any) => React.createElement('div', { ...props, ref })),
      ContextMenuContent: ({ children }: any) => React.createElement('div', { role: 'menu' }, children),
      ContextMenuItem: ({ children, disabled, onClick }: any) => React.createElement('button', { role: 'menuitem', disabled, onClick }, children),
      ContextMenuSeparator: () => null,
      ContextMenuShortcut: ({ children }: any) => React.createElement('kbd', null, children),
    },
    '@monkeyai/host-bridge': { browserUrl: (url: string) => url },
    '@/services/host': { host }, '@/shared/theme/ThemeProvider': { useIsDark: () => false },
    './store': { useWorkspacePanel: { getState: () => ({ browse() {} }) } },
    './terminal-clipboard': terminalClipboard,
    '@xterm/xterm': { Terminal: TrackedTerminal }, '@xterm/addon-fit': { FitAddon: LayoutAddon },
    '@xterm/addon-web-links': { WebLinksAddon: LayoutAddon }, '@xterm/xterm/css/xterm.css': {},
  }
  const module = evaluate(compile('../src/features/workspace/TerminalPane.tsx'), (name: string) => {
    assert.ok(name in dependencies, name)
    return dependencies[name]
  })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const render = async (active: boolean) => {
    await React.act(async () => { root.render(React.createElement(module.TerminalPane, { scope, active })) })
  }
  const dispatch = async (event: Record<string, unknown>) => {
    await React.act(async () => {
      for (const listener of listeners) listener({ ...scope, id: snapshot.id, ...event })
      await tick()
    })
  }
  const send = async (data: string) => {
    snapshot.output += data
    const sequence = ++snapshot.sequence
    await React.act(async () => {
      for (const listener of listeners) listener({ ...scope, id: snapshot.id, sequence, data })
      await until(() => acknowledgements.includes(sequence))
    })
  }
  const dispose = async () => {
    await React.act(async () => root.unmount())
    container.remove()
  }
  return { scope, snapshot, listeners, terminals, counters, written, container, render, send, dispatch, dispose }
}

test('shell title sequences update the toolbar during replay and streaming, with fallback and listener cleanup', async t => {
  const { snapshot, scope, listeners, terminals, counters, container, render, send, dispose } = setup('darwin')
  t.after(dispose)
  const title = () => container.querySelector('.workspace-pane-toolbar > span')!

  await render(true)
  await React.act(async () => { await until(() => terminals[0]?.writes > 0) })
  assert.equal(title().textContent, '/project')
  await send('\x1b]0;npm run build\x07')
  assert.equal(title().textContent, 'npm run build')
  assert.equal(title().getAttribute('title'), 'npm run build')
  await send('\x1b]2;node server.js')
  assert.equal(title().textContent, 'npm run build', 'incomplete OSC does not change the title')
  await send('\x1b\\')
  assert.equal(title().textContent, 'node server.js')
  await send('\x1b]2;\x07')
  assert.equal(title().textContent, 'zsh', 'empty titles retain a useful shell label')
  await send('\x1b]2;/project\x07')
  await React.act(async () => {
    for (const listener of listeners) listener({ ...scope, accountId: 'other', id: snapshot.id, sequence: 100, data: '\x1b]2;wrong account\x07' })
    await tick()
  })
  assert.equal(title().textContent, '/project')
  await render(false)
  assert.equal(listeners.size, 0)
  await render(true)
  await React.act(async () => { await until(() => terminals[1]?.writes > 0) })
  assert.equal(counters.opens, 2)
  assert.equal(listeners.size, 1)
  assert.equal(title().textContent, '/project')
})

test('keyboard shortcuts and the context menu copy the selection, paste into the shell and hand focus back', async t => {
  const { terminals, written, container, render, dispatch, dispose } = setup('darwin')
  t.after(dispose)
  clipboard.copied.length = 0
  await render(true)
  await React.act(async () => { await until(() => terminals[0]?.writes > 0) })
  const term = terminals[0]!
  assert.ok(term.keyHandler, 'custom key handler is attached')
  assert.equal(term.focused, 1, 'terminal takes focus once its output is replayed')
  let prevented = 0
  const key = (code: string, mods: Partial<{ meta: boolean; ctrl: boolean; shift: boolean }> = {}) => ({
    type: 'keydown', code, key: code.slice(3).toLowerCase(), metaKey: mods.meta ?? false, ctrlKey: mods.ctrl ?? false, shiftKey: mods.shift ?? false, altKey: false,
    preventDefault: () => { prevented++ },
  })

  assert.equal(term.keyHandler!(key('KeyC', { meta: true })), false, 'Cmd+C is always handled here')
  await tick()
  assert.deepEqual(clipboard.copied, [], 'nothing to copy without a selection')
  term.selection = 'hello world'
  assert.equal(term.keyHandler!(key('KeyC', { meta: true })), false)
  await tick()
  assert.deepEqual(clipboard.copied, ['hello world'])
  assert.equal(prevented, 2)
  assert.equal(term.keyHandler!(key('KeyC', { ctrl: true })), true, 'Ctrl+C still reaches xterm and interrupts the shell')
  assert.equal(term.keyHandler!({ ...key('KeyC', { meta: true }), type: 'keyup' }), true)

  clipboard.text = 'echo pasted\n'
  assert.equal(term.keyHandler!(key('KeyV', { meta: true })), false)
  await React.act(async () => { await until(() => written.length > 0) })
  assert.deepEqual(written, ['echo pasted\r'], 'pasted text goes through xterm so newlines become carriage returns')

  const menuItems = () => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
  assert.deepEqual(menuItems().map((item) => item.textContent), ['workspace.terminal.copy⌘C', 'workspace.terminal.paste⌘V', 'workspace.terminal.selectAll⌘A', 'workspace.terminal.clear'])
  assert.equal(menuItems()[0]!.disabled, true, 'copy is disabled until the menu opens and sees a selection')
  await React.act(async () => { container.querySelector<HTMLButtonElement>('[data-menu="open"]')!.click() })
  assert.deepEqual(menuItems().map((item) => item.disabled), [false, false, false, false])
  await React.act(async () => { menuItems()[0]!.click() })
  await tick()
  assert.deepEqual(clipboard.copied, ['hello world', 'hello world'])
  await React.act(async () => { menuItems()[2]!.click() })
  assert.equal(term.selection, 'ALL')
  await React.act(async () => { container.querySelector<HTMLButtonElement>('[data-menu="close"]')!.click() })
  assert.equal(term.focused, 2, 'closing the menu returns focus to the terminal')

  await dispatch({ sequence: 1, exitCode: 0 })
  await React.act(async () => { container.querySelector<HTMLButtonElement>('[data-menu="open"]')!.click() })
  assert.deepEqual(menuItems().map((item) => item.disabled), [false, true, false, false], 'paste is unavailable once the shell has exited')
})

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

const compiled = ts.transpileModule(readFileSync(new URL('../src/features/workspace/TerminalPane.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText
const tick = () => new Promise(resolve => setTimeout(resolve, 1))
async function until(predicate: () => boolean) {
  for (let i = 0; !predicate() && i < 200; i++) await tick()
  assert.ok(predicate(), 'terminal output was processed')
}

test('shell title sequences update the toolbar during replay and streaming, with fallback and listener cleanup', async t => {
  const scope = { accountId: 'account', sessionId: 'session' }
  const snapshot = { ...scope, id: 'terminal', title: 'zsh', cwd: '/project', output: '\x1b]2;/project\x07', sequence: 0, running: true }
  const listeners = new Set<(event: unknown) => void>()
  const terminals: any[] = []
  const acknowledgements: number[] = []
  let opens = 0
  // Rendering and font geometry need a browser; keep the real xterm buffer and OSC parser.
  class ParsingTerminal extends Terminal {
    writes = 0
    constructor(options: unknown) { super(options); terminals.push(this) }
    open() {}
    focus() {}
    write(data: string, callback?: () => void) {
      super.write(data, () => { this.writes++; callback?.() })
    }
  }
  class LayoutAddon { activate() {} fit() {} dispose() {} }
  const host = {
    kind: 'electron',
    terminal: {
      onData: (callback: (event: unknown) => void) => { listeners.add(callback); return () => listeners.delete(callback) },
      open: async () => { opens++; return { ...snapshot } },
      resize: async () => {}, write: async () => {}, detach: async () => {}, close: async () => {},
      acknowledge: async (_scope: unknown, _id: string, sequence: number) => { acknowledgements.push(sequence) },
    },
  }
  const dependencies: Record<string, unknown> = {
    react: React, 'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: ({ variant: _variant, size: _size, ...props }: any) => React.createElement('button', props) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@monkeyai/host-bridge': { browserUrl: (url: string) => url },
    '@/services/host': { host }, '@/shared/theme/ThemeProvider': { useIsDark: () => false },
    './store': { useWorkspacePanel: { getState: () => ({ browse() {} }) } },
    '@xterm/xterm': { Terminal: ParsingTerminal }, '@xterm/addon-fit': { FitAddon: LayoutAddon },
    '@xterm/addon-web-links': { WebLinksAddon: LayoutAddon }, '@xterm/xterm/css/xterm.css': {},
  }
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', compiled)((name: string) => {
    assert.ok(name in dependencies, name)
    return dependencies[name]
  }, module.exports, module)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    container.remove()
  })
  const render = async (active: boolean) => {
    await React.act(async () => { root.render(React.createElement(module.exports.TerminalPane, { scope, active })) })
  }
  const title = () => container.querySelector('.workspace-pane-toolbar > span')!
  const send = async (data: string) => {
    snapshot.output += data
    const sequence = ++snapshot.sequence
    await React.act(async () => {
      for (const listener of listeners) listener({ ...scope, id: snapshot.id, sequence, data })
      await until(() => acknowledgements.includes(sequence))
    })
  }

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
  assert.equal(opens, 2)
  assert.equal(listeners.size, 1)
  assert.equal(title().textContent, '/project')
})

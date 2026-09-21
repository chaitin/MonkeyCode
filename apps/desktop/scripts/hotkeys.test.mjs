import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => (id in dependencies ? dependencies[id] : require(id)), module.exports, module)
  return module.exports
}

const bridge = loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/hotkeys.ts', import.meta.url)))

function fixture(platform) {
  const previous = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  const handlers = new Map()
  const sent = []
  const owner = { isDestroyed: () => false, webContents: { send: (channel, value) => sent.push([channel, value]) } }
  const module = loadModule(fileURLToPath(new URL('../src/main/hotkeys.ts', import.meta.url)), {
    '@monkeyai/host-bridge': bridge,
    './ipc': { handle: (channel, validate, handler) => handlers.set(channel, (...args) => handler({}, ...validate(args))) },
  })
  module.setupHotkeys()
  return {
    ...module,
    owner,
    sent,
    set: combos => handlers.get('hotkeys:set')(combos),
    restore: () => (previous ? Object.defineProperty(process, 'platform', previous) : Reflect.deleteProperty(process, 'platform')),
  }
}

const keyDown = extra => ({ type: 'keyDown', key: 'b', code: 'KeyB', meta: false, control: false, alt: false, shift: false, ...extra })

test('the renderer hotkey list is normalized on the way in and junk is rejected', (t) => {
  const host = fixture('darwin')
  t.after(host.restore)
  assert.deepEqual(host.validateHotkeys(['MOD+Shift+B', 'mod+,']), ['mod+shift+b', 'mod+,'])
  for (const bad of [undefined, 'mod+b', [1], [''], ['mod+'], ['ctrl+b'], ['mod+shift+shift+b'], Array.from({ length: 33 }, () => 'mod+b')]) {
    assert.throws(() => host.validateHotkeys(bad), /invalid_hotkeys/, JSON.stringify(bad))
  }
})

test('keys pressed inside a native view come back to the page, and only the registered ones', (t) => {
  const host = fixture('darwin')
  t.after(host.restore)
  host.set(['mod+b', 'mod+shift+b'])

  assert.equal(host.forwardHotkey(host.owner, keyDown({ meta: true })), true)
  assert.deepEqual(host.sent.at(-1), ['app:hotkey', 'mod+b'])
  // Caps Lock 把 key 变成 'B'，物理键位没变，照样命中
  assert.equal(host.forwardHotkey(host.owner, keyDown({ key: 'B', meta: true })), true)
  assert.equal(host.forwardHotkey(host.owner, keyDown({ meta: true, shift: true })), true)
  assert.deepEqual(host.sent.at(-1), ['app:hotkey', 'mod+shift+b'])

  const before = host.sent.length
  // 没注册的组合、抬键、以及 macOS 上的 Ctrl+B（留给终端）都不转发
  for (const input of [keyDown({ meta: true, alt: true }), keyDown({ control: true }), keyDown({ meta: true, type: 'keyUp' }), keyDown({ meta: true, code: 'KeyN' })]) {
    assert.equal(host.forwardHotkey(host.owner, input), false)
  }
  assert.equal(host.sent.length, before)
})

test('the modifier follows the platform: Ctrl outside macOS, and Cmd there is not a shortcut', (t) => {
  const host = fixture('win32')
  t.after(host.restore)
  host.set(['mod+b'])
  assert.equal(host.forwardHotkey(host.owner, keyDown({ control: true })), true)
  assert.equal(host.forwardHotkey(host.owner, keyDown({ meta: true })), false)
})

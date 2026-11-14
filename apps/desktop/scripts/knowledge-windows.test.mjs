/**
 * [INPUT]: 依赖知识库窗口入口、真实 preload 和 IPC、账号及窗口替身。
 * [OUTPUT]: 验证账号和资源校验、原生窗口复用、单窗关闭、未保存确认与切账号清理。
 * [POS]: 知识库原生入口的宿主回归；不请求真实服务端。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url), ts = require('typescript')
const id = '10000000-0000-4000-8000-000000000001'
const otherId = '10000000-0000-4000-8000-000000000002'

function load(path, dependencies) {
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => dependencies[id] ?? require(id), module.exports, module)
  return module.exports
}
function fixture() {
  let current = { id: 'account', user: { id: 'me' }, server: { url: 'https://example.test' } }, changed, host
  const created = [], handlers = new Map(), calls = [], prompts = []
  let discard = false, allowUnload = true
  const ipc = {
    text: (v, error, max = 4096) => { if (typeof v !== 'string' || !v || v.length > max) throw Error(error); return v },
    record: (v, error) => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error(error); return v },
    handle: (name, validate, fn) => handlers.set(name, (...args) => fn({}, ...validate(args))),
    rendererAlive: owner => owner.alive,
  }
  const { setupKnowledgeWindows } = load('../src/main/knowledge-windows.ts', {
    electron: { app: { getLocale: () => 'zh-CN' }, dialog: { showMessageBox: async (_window, options) => { prompts.push(options); return { response: discard ? 1 : 0 } }, showMessageBoxSync: () => discard ? 1 : 0 } },
    './prefs': { readPrefs: () => ({}) }, './locale': { resolveLocale: () => 'zh-CN' },
    './ipc': ipc, './accounts': { currentAccount: () => current, addAccountChangeListener: fn => { changed = fn } },
  })
  setupKnowledgeWindows(id => {
    const owner = new EventEmitter()
    const window = Object.assign(new EventEmitter(), { isDestroyed: () => owner.dead, destroy: () => { owner.dead = true; owner.emit('closed') } })
    Object.assign(owner, { id, dead: false, alive: true, shown: 0, reloads: 0,
      isDestroyed() { return this.dead }, show() { this.shown++ },
      nativeWindow() { return window },
      webContents: Object.assign(new EventEmitter(), { reload: () => { owner.reloads++ }, executeJavaScript: async () => allowUnload }),
    })
    created.push(owner); return owner
  })
  load('../src/preload/bridge.ts', { electron: {
    contextBridge: { exposeInMainWorld: (_key, value) => { host = value } },
    ipcRenderer: { invoke: async (channel, ...args) => { calls.push({ channel, args }); return handlers.get(channel)(...args) }, on() {} },
  } }).exposeHostApi(() => '')
  return { host, created, calls, prompts, draft: value => { allowUnload = !value }, discard: value => { discard = value }, change: value => { current = value; changed() } }
}

test('knowledge cards use a scoped native IPC, reuse the same page and recreate only a closed window', async () => {
  const f = fixture(), scope = { userId: 'me', serverUrl: 'https://example.test' }
  await f.host.knowledgeBases.open(scope, id)
  await f.host.knowledgeBases.open(scope, id)
  assert.equal(f.created.length, 1)
  assert.equal(f.created[0].shown, 2)
  assert.deepEqual(f.calls[0], { channel: 'knowledge:open', args: [scope, id] })
  await f.host.knowledgeBases.open(scope, otherId)
  f.created[0].nativeWindow().destroy()
  assert.equal(f.created[1].dead, false, 'closing one library leaves the other alive')
  await f.host.knowledgeBases.open(scope, id)
  assert.equal(f.created.length, 3)
  f.created[2].alive = false
  await f.host.knowledgeBases.open(scope, id)
  assert.equal(f.created[2].reloads, 1)
  f.change(null)
  assert.ok(f.created.every(owner => owner.dead))
  await assert.rejects(f.host.knowledgeBases.open(scope, id), /no_active_account/)
})

test('old account scopes and arbitrary paths never reach the native window factory', async () => {
  const f = fixture(), scope = { userId: 'me', serverUrl: 'https://example.test' }
  for (const bad of ['../other', 'https://evil.test', '', id + '/extra']) await assert.rejects(f.host.knowledgeBases.open(scope, bad), /invalid_request/)
  await assert.rejects(f.host.knowledgeBases.open({ ...scope, userId: 'other' }, id), /device_target_changed/)
  await assert.rejects(f.host.knowledgeBases.open({ ...scope, serverUrl: 'https://other.test' }, id), /device_target_changed/)
  assert.equal(f.created.length, 0)
})


test('native close checks the embedded draft, keeps editing by default and discards only on confirmation', async () => {
  const f = fixture(), scope = { userId: 'me', serverUrl: 'https://example.test' }
  await f.host.knowledgeBases.open(scope, id)
  const owner = f.created[0], window = owner.nativeWindow()
  f.draft(true)
  let prevented = 0
  window.emit('close', { preventDefault() { prevented++ } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(prevented, 1)
  assert.equal(owner.dead, false)
  assert.equal(f.prompts[0].defaultId, 0)
  assert.equal(f.prompts[0].cancelId, 0)
  let reloadAllowed = false
  owner.webContents.emit('will-prevent-unload', { preventDefault() { reloadAllowed = true } })
  assert.equal(reloadAllowed, false)
  f.discard(true)
  owner.webContents.emit('will-prevent-unload', { preventDefault() { reloadAllowed = true } })
  assert.equal(reloadAllowed, true)
  window.emit('close', { preventDefault() {} })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(owner.dead, true)
  await f.host.knowledgeBases.open(scope, id)
  f.draft(false)
  f.created[1].nativeWindow().emit('close', { preventDefault() {} })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.created[1].dead, true)
  assert.equal(f.prompts.length, 2, 'clean close does not ask to discard')
})

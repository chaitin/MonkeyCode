/**
 * [INPUT]: 依赖日志模块、共享协议、可注入路径规则与隔离文件目录。
 * [OUTPUT]: 验证日志轮转、诊断入口、原生视口上报校验与跨平台目录约定。
 * [POS]: 日志边界回归；真实文件权限按宿主能力校验，路径规则分别覆盖 POSIX 和 Windows。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { format } from 'node:util'
import * as protocol from '@monkeyai/protocol'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const compile = file => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const code = compile('../src/main/logging.ts')
const ipcCode = compile('../src/main/ipc.ts')

function fixture(t, pathApi = require('node:path')) {
  const dir = mkdtempSync(join(tmpdir(), 'monkeyai-logging-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // 模块加载时会记住原始 console；先换成记录器，接管后的回显才能验证
  const printed = { log: [], info: [], warn: [], error: [] }
  const saved = { log: console.log, info: console.info, warn: console.warn, error: console.error }
  for (const name of Object.keys(saved)) console[name] = (...args) => printed[name].push(format(...args))
  t.after(() => Object.assign(console, saved))
  const handlers = new Map()
  const opened = []
  let openFailure = ''
  const webContents = { mainFrame: {} }
  const window = { id: 7, webContents }
  const event = { sender: webContents, senderFrame: webContents.mainFrame }
  const electron = {
    app: { getVersion: () => '1.2.3', getName: () => 'MonkeyAI Test', isPackaged: false, setAppLogsPath: () => {}, getPath: () => dir },
    shell: { openPath: async path => { opened.push(path); return openFailure } },
    ipcMain: { handle: (name, fn) => handlers.set(name, (...args) => fn(event, ...args)) },
    BrowserWindow: { fromWebContents: contents => (contents === webContents ? window : null) },
  }
  const ipc = { exports: {} }
  new Function('require', 'exports', 'module', ipcCode)(name => name === 'electron' ? electron : require(name), ipc.exports, ipc)
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(name => name === 'electron' ? electron : name === './ipc' ? ipc.exports : name === 'node:path' ? pathApi : require(name), module.exports, module)
  return { dir, file: join(dir, 'main.log'), logging: module.exports, printed, handlers, opened, failOpen: value => { openFailure = value } }
}

const lines = file => readFileSync(file, 'utf8').trimEnd().split('\n')

test('log lines carry time, level and source; console output and runtime streams are recorded and echoed', t => {
  const f = fixture(t)
  f.logging.setupLogging(f.dir)
  f.logging.writeLog('warn', 'main', 'hello')
  console.log('formatted %s', 'value')
  console.error(new Error('boom').message)
  const stderr = f.logging.runtimeOutputLogger('stderr')
  stderr.write('[runtime] ready\n[runtime] [engine] listening on stdio\npart')
  stderr.write('ial line\n\n')
  stderr.flush()
  const stdout = f.logging.runtimeOutputLogger('stdout')
  stdout.write('bare')
  stdout.flush()
  // 设计能力进程：带前缀的归 design，它崩溃时没前缀的堆栈也归 design，不能冒充 runtime
  const design = f.logging.runtimeOutputLogger('stderr', 'design')
  design.write('[design] ready version=dev\nError: sharp failed to load\n')
  design.flush()
  const written = lines(f.file)
  assert.match(written[0], /^\d{4}-\d{2}-\d{2}T[\d:.]+Z info {2}main {4}MonkeyAI 1\.2\.3 starting on /)
  assert.match(written[1], /^\S+ warn {2}main {4}hello$/)
  assert.match(written[2], /^\S+ info {2}main {4}formatted value$/)
  assert.match(written[3], /^\S+ error main {4}boom$/)
  assert.match(written[4], /^\S+ info {2}runtime ready$/)
  assert.match(written[5], /^\S+ info {2}engine {2}listening on stdio$/)
  assert.match(written[6], /^\S+ info {2}runtime partial line$/, 'half lines across chunks are joined')
  assert.match(written[7], /^\S+ info {2}runtime bare$/, 'a trailing line without newline is written on flush')
  assert.match(written[8], /^\S+ info {2}design {2}ready version=dev$/)
  assert.match(written[9], /^\S+ info {2}design {2}Error: sharp failed to load$/)
  assert.equal(written.length, 10)
  assert.deepEqual(f.printed.log, ['formatted value', '[runtime] ready', '[engine] listening on stdio', '[runtime] partial line', '[runtime] bare', '[design] ready version=dev', '[design] Error: sharp failed to load'], 'everything still reaches the original console exactly once')
  assert.deepEqual(f.printed.error, ['boom'])
  assert.equal(f.logging.currentLogSize(), statSync(f.file).size)
  assert.equal(f.logging.logsDirectory(), f.dir)
  assert.equal(f.logging.currentLogFile(), f.file)
  f.logging.flushLogs()
  assert.match(lines(f.file).at(-1), /main {4}quitting$/)
})

test('the log rotates by size and keeps a bounded history in order', t => {
  const f = fixture(t)
  f.logging.setupLogging(f.dir, { maxBytes: 300, history: 2 })
  for (let index = 0; index < 40; index++) f.logging.writeLog('info', 'main', `line ${index} ${'x'.repeat(40)}`)
  assert.ok(existsSync(f.file) && existsSync(`${f.file}.1`) && existsSync(`${f.file}.2`))
  assert.equal(existsSync(`${f.file}.3`), false, 'history beyond the limit is deleted')
  const last = file => Number(/line (\d+)/.exec(lines(file).at(-1))[1])
  assert.ok(last(`${f.file}.2`) < last(`${f.file}.1`) && last(`${f.file}.1`) < last(f.file), 'older files hold older lines')
  assert.equal(last(f.file), 39)
  assert.ok(statSync(f.file).size <= 300)
  assert.equal(f.logging.currentLogSize(), statSync(f.file).size)
  // 重新打开时接着已有文件的大小算
  f.logging.setupLogging(f.dir, { maxBytes: 300, history: 2 })
  assert.equal(f.logging.currentLogSize(), statSync(f.file).size)
})

test('diagnostics IPC reports versions with the log location and opens the log folder', async t => {
  const f = fixture(t)
  f.logging.setupLogging(f.dir)
  f.logging.setupDiagnosticsIpc(() => 'ready', () => ({ osName: 'linux', osVersion: '6.0.0', hostname: 'dev-box' }))
  const info = await f.handlers.get('diagnostics:get')()
  assert.equal(info.name, 'MonkeyAI Test')
  assert.equal(info.version, '1.2.3')
  assert.equal(info.runtime, 'ready')
  assert.equal(info.arch, process.arch)
  assert.equal(info.logsDirectory, f.dir)
  assert.equal(info.logFile, f.file)
  assert.equal(info.logFileSize, statSync(f.file).size)
  await f.handlers.get('diagnostics:openLogs')()
  assert.deepEqual(f.opened, [f.dir])
  f.failOpen('no file manager')
  // 跨 IPC 只传 message：错误码作为 message，openPath 的原因留在 cause
  await assert.rejects(f.handlers.get('diagnostics:openLogs')(), error => error.message === 'logs_open_failed' && error.cause === 'no file manager')
})

function viewportDiagnostic() {
  return {
    viewportId: 'viewport-test', surface: 'browser', state: 'obscured', snapshotReady: false,
    viewport: { x: 500, y: 100, width: 500, height: 600 },
    obstruction: {
      reason: 'hit-test',
      element: { instance: 1, tag: 'div', role: 'menu', slot: 'dropdown-menu-content', path: 'body > div:nth-child(2)' },
      bounds: { x: 450, y: 200, width: 300, height: 200 }, overlap: { x: 500, y: 200, width: 250, height: 200 },
      style: { opacity: '1', visibility: 'visible', display: 'block', pointerEvents: 'auto', zIndex: '50' },
      inert: false, open: true, closed: false,
    },
  }
}

test('viewport diagnostics pass through preload into main.log with structural fields only', async t => {
  const f = fixture(t)
  f.logging.setupLogging(f.dir)
  f.logging.setupDiagnosticsIpc(() => 'ready', () => ({ osName: 'linux', osVersion: '6.0.0', hostname: 'dev-box' }))
  let host
  const electron = {
    contextBridge: { exposeInMainWorld: (_name, value) => { host = value } },
    ipcRenderer: { invoke: async (channel, ...args) => f.handlers.get(channel)(...args), on() {} },
  }
  const exports = {}
  new Function('require', 'exports', compile('../src/preload/bridge.ts'))(name => {
    if (name === '@monkeyai/protocol') return protocol
    assert.equal(name, 'electron')
    return electron
  }, exports)
  exports.exposeHostApi(() => '')
  const diagnostic = viewportDiagnostic()
  diagnostic.url = 'https://private.test/?token=SECRET'
  diagnostic.obstruction.element.textContent = 'PRIVATE_CONTENT'
  diagnostic.obstruction.image = 'PRIVATE_SCREENSHOT'
  await host.reportNativeViewport(diagnostic)
  const entry = JSON.parse(lines(f.file).at(-1).split('[native-viewport] ')[1])
  assert.equal(entry.windowId, 7)
  assert.equal(entry.viewportId, 'viewport-test')
  assert.equal(entry.obstruction.reason, 'hit-test')
  assert.deepEqual(entry.obstruction.overlap, { x: 500, y: 200, width: 250, height: 200 })
  assert.equal(entry.snapshotReady, false)
  assert.doesNotMatch(readFileSync(f.file, 'utf8'), /SECRET|PRIVATE_CONTENT|PRIVATE_SCREENSHOT|private\.test/)
  await host.reportNativeViewport({ ...viewportDiagnostic(), state: 'visible', obstruction: null, snapshotReady: true })
  const restored = JSON.parse(lines(f.file).at(-1).split('[native-viewport] ')[1])
  assert.equal(restored.state, 'visible')
  assert.equal(restored.obstruction, null)
})

test('viewport diagnostic IPC rejects malformed, oversized and contradictory records before logging', t => {
  const f = fixture(t)
  f.logging.setupLogging(f.dir)
  f.logging.setupDiagnosticsIpc(() => 'ready', () => ({ osName: 'linux', osVersion: '6.0.0', hostname: 'dev-box' }))
  const report = f.handlers.get('diagnostics:native-viewport')
  const before = readFileSync(f.file, 'utf8')
  for (const mutate of [
    value => { value.surface = 'unknown' },
    value => { value.state = 'unknown' },
    value => { value.state = 'visible' },
    value => { value.obstruction = null },
    value => { value.obstruction.reason = 'unknown' },
    value => { value.obstruction.element.instance = 0 },
    value => { value.viewport.x = Number.NaN },
    value => { value.viewport.width = -1 },
    value => { value.obstruction.overlap.width = Number.POSITIVE_INFINITY },
    value => { value.snapshotReady = 'false' },
    value => { value.obstruction.element.role = 'x'.repeat(129) },
    value => { value.obstruction.element.path = 'x'.repeat(1025) },
  ]) {
    const value = viewportDiagnostic()
    mutate(value)
    assert.throws(() => report(value), /invalid_request/)
  }
  for (const value of [undefined, null, [], 'message']) assert.throws(() => report(value), /invalid_request/)
  assert.equal(readFileSync(f.file, 'utf8'), before)
})

for (const { name, pathApi, dataDirectory, expected } of [
  { name: 'posix', pathApi: posix, dataDirectory: '/Users/me/Library/Application Support/MonkeyAI', expected: '/Users/me/Library/Application Support/MonkeyAI/logs' },
  { name: 'win32', pathApi: win32, dataDirectory: 'C:\\Users\\me\\AppData\\Roaming\\MonkeyAI', expected: 'C:\\Users\\me\\AppData\\Roaming\\MonkeyAI\\logs' },
]) {
  test(`${name}: log directory resolution follows the platform path convention`, t => {
    const { logging } = fixture(t, pathApi)
    assert.equal(logging.resolveLogsDirectory(dataDirectory), expected)
  })
}

test('logs live under the data directory and restrict permissions on POSIX', t => {
  const { dir, logging } = fixture(t)
  // 三个平台统一放在数据目录下，不进系统日志收集范围；指定了独立数据目录的实例自然各自一份
  assert.equal(logging.resolveLogsDirectory(dir), join(dir, 'logs'))
  assert.equal(logging.resolveLogsDirectory(join(dir, 'separate profile')), join(dir, 'separate profile', 'logs'))
  const directory = join(dir, 'nested', 'logs')
  logging.setupLogging(directory)
  logging.writeLog('info', 'main', 'hello')
  if (process.platform !== 'win32') {
    assert.equal(statSync(directory).mode & 0o777, 0o700)
    assert.equal(statSync(join(directory, 'main.log')).mode & 0o777, 0o600)
  }
})

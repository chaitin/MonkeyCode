/**
 * [INPUT]: 依赖日志模块、共享协议、隔离控制台与文件目录，以及真实子进程管道。
 * [OUTPUT]: 验证断管后落盘、轮转、读取和 ACP 超时诊断的 IPC 链路与字段白名单及目录约定。
 * [POS]: 日志边界回归；覆盖同步与异步输出故障，真实文件权限按宿主能力校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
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
  // 隔离 console 和 process，故障注入不影响测试进程的输出与异常处理。
  const printed = { log: [], info: [], warn: [], error: [] }
  const attempts = { log: 0, info: 0, warn: 0, error: 0 }
  const failures = {}
  const console = Object.fromEntries(Object.keys(printed).map(name => [name, (...args) => {
    attempts[name]++
    const stream = name === 'warn' || name === 'error' ? 'stderr' : 'stdout'
    if (failures[stream]) throw failures[stream]
    printed[name].push(format(...args))
  }]))
  const hostProcess = Object.assign(new EventEmitter(), {
    platform: process.platform, arch: process.arch, versions: process.versions,
    stdout: new EventEmitter(), stderr: new EventEmitter(),
  })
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
  new Function('require', 'exports', 'module', 'console', 'process', code)(name => name === 'electron' ? electron : name === './ipc' ? ipc.exports : name === 'node:path' ? pathApi : require(name), module.exports, module, console, hostProcess)
  return { dir, file: join(dir, 'main.log'), logging: module.exports, console, process: hostProcess, printed, attempts, failures, handlers, opened, failOpen: value => { openFailure = value } }
}

const lines = file => readFileSync(file, 'utf8').trimEnd().split('\n')

test('log lines carry time, level and source; console output and runtime streams are recorded and echoed', t => {
  const f = fixture(t)
  f.logging.setupLogging(f.dir)
  f.logging.writeLog('warn', 'main', 'hello')
  f.console.log('formatted %s', 'value')
  f.console.error(new Error('boom').message)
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

const pipeError = (code = 'EPIPE') => Object.assign(new Error(`${code}: broken output`), { code })

test('a synchronous broken console cannot interrupt runtime lines, flushes or main logging', t => {
  const f = fixture(t)
  f.logging.setupLogging(f.dir)
  f.failures.stdout = pipeError()
  const runtime = f.logging.runtimeOutputLogger('stderr')
  assert.doesNotThrow(() => {
    runtime.write('[runtime] first\n[runtime] [engine] second\ntail')
    runtime.flush()
    f.console.log('main %s', 'log')
    f.console.info('main info')
    f.console.warn('healthy warning')
    f.failures.stderr = pipeError()
    f.console.error('error while disconnected')
    f.console.warn('warning while disconnected')
    f.logging.flushLogs()
  })
  assert.deepEqual(lines(f.file).slice(1).map(line => line.slice(line.indexOf(' ') + 1).trimEnd()), [
    'info  runtime first', 'info  engine  second', 'info  runtime tail',
    'info  main    main log', 'info  main    main info', 'warn  main    healthy warning',
    'error main    error while disconnected', 'warn  main    warning while disconnected', 'info  main    quitting',
  ])
  assert.deepEqual(f.attempts, { log: 1, info: 0, warn: 1, error: 1 }, 'failed streams are not retried; healthy stderr still works')
})

for (const stream of ['stdout', 'stderr']) {
  test(`${stream} asynchronous pipe failures stop only its echo while file logging continues`, t => {
    const f = fixture(t)
    f.logging.setupLogging(f.dir)
    assert.doesNotThrow(() => f.process[stream].emit('error', pipeError()))
    // 重复初始化不能恢复已经断开的管道，也不能重复添加监听器。
    f.logging.setupLogging(f.dir)
    assert.doesNotThrow(() => f.process[stream].emit('error', pipeError()))
    f.console.log('stdout record')
    f.console.error('stderr record')
    assert.equal(f.printed.log.length, stream === 'stdout' ? 0 : 1)
    assert.equal(f.printed.error.length, stream === 'stderr' ? 0 : 1)
    assert.match(readFileSync(f.file, 'utf8'), /stdout record\n.*stderr record\n/)
    assert.equal(f.process[stream].listenerCount('error'), 1)
    assert.equal(f.process.listenerCount('uncaughtExceptionMonitor'), 1)
    assert.equal(f.process.listenerCount('uncaughtException'), 0)
  })
}

test('closed streams are skipped and unrelated console or stream errors still propagate', t => {
  const f = fixture(t)
  f.logging.setupLogging(f.dir)
  const bug = new TypeError('unexpected console failure')
  f.failures.stdout = bug
  assert.throws(() => f.console.log('record before unexpected failure'), error => error === bug)
  assert.match(readFileSync(f.file, 'utf8'), /record before unexpected failure/)
  assert.throws(() => f.process.stderr.emit('error', bug), error => error === bug)
  f.process.stdout.destroyed = true
  f.process.stderr.writableEnded = true
  assert.doesNotThrow(() => {
    f.console.log('destroyed stdout')
    f.console.error('ended stderr')
  })
  assert.equal(f.attempts.log, 1)
  assert.equal(f.attempts.error, 0)
  assert.match(readFileSync(f.file, 'utf8'), /destroyed stdout\n.*ended stderr\n/)
})

test('file write and rotation failures remain harmless when stderr is also broken', t => {
  const f = fixture(t)
  f.logging.setupLogging(f.dir, { maxBytes: 300, history: 2 })
  f.failures.stderr = pipeError()
  mkdirSync(`${f.file}.2`)
  assert.doesNotThrow(() => f.logging.writeLog('info', 'main', `rotation failed ${'x'.repeat(300)}`))
  assert.match(readFileSync(f.file, 'utf8'), /rotation failed/)
  rmSync(f.dir, { recursive: true, force: true })
  assert.doesNotThrow(() => {
    f.logging.writeLog('info', 'main', 'cannot append')
    f.logging.writeLog('info', 'main', 'still cannot append')
  })
  assert.equal(f.attempts.error, 1)
  mkdirSync(f.dir)
  f.logging.writeLog('info', 'main', 'disk recovered')
  assert.match(readFileSync(f.file, 'utf8'), /disk recovered/)
})

test('a real child survives both output pipes closing and continues writing its log', { timeout: 10_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'monkeyai-broken-pipe-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const child = spawn(process.execPath, ['--input-type=commonjs', '-e', `
    const { Console } = require('node:console');
    const localRequire = require('node:module').createRequire(${JSON.stringify(import.meta.url)});
    // Electron 的控制台可能把写错误直接抛出；使用相同的严格输出语义。
    global.console = new Console({ stdout: process.stdout, stderr: process.stderr, ignoreErrors: false });
    const loggingModule = { exports: {} };
    new Function('require', 'exports', 'module', ${JSON.stringify(code)})(
      name => name === 'electron' ? { app: { getVersion: () => 'test' } } : name === './ipc' ? {} : localRequire(name),
      loggingModule.exports, loggingModule
    );
    const logging = loggingModule.exports;
    logging.setupLogging(${JSON.stringify(dir)});
    process.once('message', () => {
      const runtime = logging.runtimeOutputLogger('stderr');
      runtime.write('[runtime] before async failure\\n[runtime] [engine] still running\\n');
      console.error('stderr after disconnect');
      setImmediate(() => {
        runtime.write('[runtime] after async failure\\ntrailing output');
        runtime.flush();
        console.info('main after disconnect');
        logging.flushLogs();
        process.disconnect();
      });
    });
    process.send('ready');
  `], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
  t.after(() => { if (child.exitCode === null) child.kill() })
  const exit = once(child, 'exit')
  assert.deepEqual(await once(child, 'message'), ['ready', undefined])
  const closed = Promise.all([once(child.stdout, 'close'), once(child.stderr, 'close')])
  child.stdout.destroy()
  child.stderr.destroy()
  await closed
  child.send('write')
  assert.deepEqual(await exit, [0, null], readFileSync(join(dir, 'main.log'), 'utf8'))
  const log = readFileSync(join(dir, 'main.log'), 'utf8')
  for (const message of ['before async failure', 'still running', 'stderr after disconnect', 'after async failure', 'trailing output', 'main after disconnect', 'quitting']) assert.ok(log.includes(message), message)
  assert.doesNotMatch(log, /uncaughtException/)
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

function preloadHost(f) {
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
  return host
}

test('viewport diagnostics pass through preload into main.log with structural fields only', async t => {
  const f = fixture(t)
  f.logging.setupLogging(f.dir)
  f.logging.setupDiagnosticsIpc(() => 'ready', () => ({ osName: 'linux', osVersion: '6.0.0', hostname: 'dev-box' }))
  const host = preloadHost(f)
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

test('ACP timeouts pass through preload to main.log with bounded metadata only', async t => {
  const f = fixture(t)
  f.logging.setupLogging(f.dir)
  f.logging.setupDiagnosticsIpc(() => 'ready', () => ({ osName: 'linux', osVersion: '6.0.0', hostname: 'dev-box' }))
  const host = preloadHost(f)
  const diagnostic = { method: '_monkeyai/session/queue', sessionId: 'session-1', transport: 'local', timeoutMs: 30000, elapsedMs: 30025 }
  await host.reportAcpTimeout({ ...diagnostic, windowId: 99, params: { text: 'PRIVATE_MESSAGE' }, token: 'SECRET', url: 'https://private.test' })
  const entry = JSON.parse(lines(f.file).at(-1).split('[acp-timeout] ')[1])
  assert.deepEqual(entry, { windowId: 7, ...diagnostic })
  assert.match(lines(f.file).at(-1), / warn /)
  assert.doesNotMatch(readFileSync(f.file, 'utf8'), /PRIVATE_MESSAGE|SECRET|private\.test/)

  const creating = { method: 'session/new', transport: 'relay', timeoutMs: 180000, elapsedMs: 180010 }
  await host.reportAcpTimeout(creating)
  assert.deepEqual(JSON.parse(lines(f.file).at(-1).split('[acp-timeout] ')[1]), { windowId: 7, ...creating })
  const before = readFileSync(f.file, 'utf8')
  for (const patch of [
    { method: 'https://private.test' }, { method: 'session/new\nPRIVATE_MESSAGE' }, { method: 'x'.repeat(129) },
    { sessionId: '/private/path' }, { sessionId: 'x'.repeat(129) }, { transport: 'unknown' },
    { timeoutMs: 0 }, { timeoutMs: NaN }, { elapsedMs: -1 }, { elapsedMs: Infinity },
  ]) await assert.rejects(host.reportAcpTimeout({ ...diagnostic, ...patch }), /invalid_request/)
  assert.equal(readFileSync(f.file, 'utf8'), before)
})

test('session read diagnostics pass through preload to main.log and reject free text', async t => {
  const f = fixture(t)
  f.logging.setupLogging(f.dir)
  f.logging.setupDiagnosticsIpc(() => 'ready', () => ({ osName: 'linux', osVersion: '6.0.0', hostname: 'dev-box' }))
  const host = preloadHost(f)
  const diagnostic = {
    requestId: '11111111-2222-4333-8444-555555555555', sessionId: 'session-1',
    machineId: '22222222-2222-4333-8444-555555555555', connectionId: '33333333-2222-4333-8444-555555555555',
    method: '_monkeyai/session/messages', event: 'slow', stage: 'body', elapsedMs: 10000, stageMs: 9000, bytes: 16384, status: 200,
  }
  await host.reportSessionRead({ ...diagnostic, windowId: 99, url: 'https://private.test/?token=SECRET', error: 'PRIVATE_ERROR', body: 'PRIVATE_BODY' })
  const entry = JSON.parse(lines(f.file).at(-1).split('[session-read] ')[1])
  assert.deepEqual(entry, { windowId: 7, ...diagnostic })
  assert.match(lines(f.file).at(-1), / warn /)
  assert.doesNotMatch(readFileSync(f.file, 'utf8'), /SECRET|PRIVATE_|private\.test/)
  const before = readFileSync(f.file, 'utf8')
  for (const patch of [
    { requestId: 'SECRET' }, { sessionId: '/private/path' }, { machineId: 'SECRET' }, { connectionId: 'SECRET' },
    { method: 'session/new' }, { event: 'unknown' }, { stage: 'unknown' }, { elapsedMs: -1 }, { stageMs: NaN },
    { bytes: Infinity }, { status: 999 }, { reason: 'PRIVATE_ERROR' },
  ]) await assert.rejects(host.reportSessionRead({ ...diagnostic, ...patch }), /invalid_request/)
  assert.equal(readFileSync(f.file, 'utf8'), before)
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

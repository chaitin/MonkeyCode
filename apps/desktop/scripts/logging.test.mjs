import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { format } from 'node:util'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const compile = file => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const code = compile('../src/main/logging.ts')
const ipcCode = compile('../src/main/ipc.ts')

function fixture(t) {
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
  const window = { webContents }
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
  new Function('require', 'exports', 'module', code)(name => name === 'electron' ? electron : name === './ipc' ? ipc.exports : require(name), module.exports, module)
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
  const written = lines(f.file)
  assert.match(written[0], /^\d{4}-\d{2}-\d{2}T[\d:.]+Z info {2}main {4}MonkeyAI 1\.2\.3 starting on /)
  assert.match(written[1], /^\S+ warn {2}main {4}hello$/)
  assert.match(written[2], /^\S+ info {2}main {4}formatted value$/)
  assert.match(written[3], /^\S+ error main {4}boom$/)
  assert.match(written[4], /^\S+ info {2}runtime ready$/)
  assert.match(written[5], /^\S+ info {2}engine {2}listening on stdio$/)
  assert.match(written[6], /^\S+ info {2}runtime partial line$/, 'half lines across chunks are joined')
  assert.match(written[7], /^\S+ info {2}runtime bare$/, 'a trailing line without newline is written on flush')
  assert.equal(written.length, 8)
  assert.deepEqual(f.printed.log, ['formatted value', '[runtime] ready', '[engine] listening on stdio', '[runtime] partial line', '[runtime] bare'], 'everything still reaches the original console exactly once')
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
  f.logging.setupDiagnosticsIpc(() => 'ready')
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

test('the logs directory follows the app name on macOS and the data directory elsewhere or when isolated', t => {
  const { logging } = fixture(t)
  const base = { name: 'MonkeyAI Dev', home: '/Users/me', userData: '/Users/me/Library/Application Support/MonkeyAI Dev', isolated: false }
  // macOS 按应用名放在 ~/Library/Logs 下，开发版和正式版因名字不同而分开；不能依赖 CFBundleName（开发模式下是 Electron）
  assert.equal(logging.resolveLogsDirectory({ ...base, platform: 'darwin' }), '/Users/me/Library/Logs/MonkeyAI Dev')
  assert.equal(logging.resolveLogsDirectory({ ...base, platform: 'darwin', name: 'MonkeyAI' }), '/Users/me/Library/Logs/MonkeyAI')
  // Windows / Linux 放在数据目录下
  assert.equal(logging.resolveLogsDirectory({ ...base, platform: 'win32', userData: 'C:\\Users\\me\\AppData\\Roaming\\MonkeyAI' }), join('C:\\Users\\me\\AppData\\Roaming\\MonkeyAI', 'logs'))
  assert.equal(logging.resolveLogsDirectory({ ...base, platform: 'linux', userData: '/home/me/.config/MonkeyAI' }), '/home/me/.config/MonkeyAI/logs')
  // 指定了独立数据目录的实例（测试、多开）日志也跟着走，不和正常实例混在一起
  assert.equal(logging.resolveLogsDirectory({ ...base, platform: 'darwin', userData: '/tmp/monkeyai-test', isolated: true }), '/tmp/monkeyai-test/logs')
})

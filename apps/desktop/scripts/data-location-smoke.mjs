/**
 * [INPUT]: 依赖真实 Electron、数据位置的启动解析、迁移与恢复模块，以及隔离的 appData 目录；受限 CI 容器可显式设置 MONKEYAI_TEST_NO_SANDBOX=1。
 * [OUTPUT]: 验证迁移模式在真实 Chromium 下经暂存目录复制数据、显示进度窗口、写回位置记录并请求重启；重新开始时不复制也不删原数据；
 *           进度页的取消按钮真的中止迁移；位置不可用时不建空目录并按用户选择改用默认位置。
 * [POS]: 自定义数据存储位置的集成回归；默认位置与位置记录都放在临时目录里，不读写用户 profile。设置里只有 Windows 能更改位置，发行构建只在 Windows 上跑它。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { electronBinary, electronEnvironment, electronSmokeArguments } from './electron-environment.mjs'
import { locationPaths } from '../src/main/data-location.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-data-location-smoke-'))

// 主进程模块转成 CommonJS 放进临时目录；工作区包换成同目录下的转写结果
const modules = {
  protocol: '../../../packages/protocol/src/errors.ts',
  'data-location': '../src/main/data-location.ts',
  'data-transfer': '../src/main/data-transfer.ts',
  'data-migration': '../src/main/data-migration.ts',
  locale: '../src/main/locale.ts',
}
for (const [name, path] of Object.entries(modules)) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  writeFileSync(join(directory, `${name}.cjs`), compiled
    .replaceAll('require("@monkeyai/protocol")', 'require("./protocol.cjs")')
    .replace(/require\("\.\/(data-location|data-transfer|locale)(?:\.ts)?"\)/g, 'require("./$1.cjs")')
    .replaceAll('require("./logging")', 'require("./logging.cjs")'))
}
writeFileSync(join(directory, 'logging.cjs'), 'exports.writeLog = (level, scope, message) => console.error(`[${level}] ${message}`)\n')

writeFileSync(join(directory, 'main.cjs'), String.raw`
const { app, dialog } = require('electron');
const { join } = require('node:path');
const { locationPaths, resolveStartup } = require('./data-location.cjs');
const { runMigration, runRecovery } = require('./data-migration.cjs');
const report = (value) => process.stdout.write(JSON.stringify(value) + '\n');
// 与 index.ts 相同的顺序：先定应用名和默认位置，再解析，ready 前设好 userData
app.setPath('appData', process.env.SMOKE_APPDATA);
app.setName('MonkeyAI Smoke');
const defaultDir = join(app.getPath('appData'), app.getName());
// 与 index.ts 一样按平台定位置记录；Windows 上的 %LOCALAPPDATA% 换成临时目录
const location = locationPaths({ platform: process.platform, localAppData: process.env.SMOKE_LOCALAPPDATA, appData: app.getPath('appData'), name: app.getName() });
const startup = resolveStartup({ defaultDir, ...location });
app.setPath('userData', startup.userData);
app.on('window-all-closed', () => {});
app.relaunch = () => report({ event: 'relaunch', kind: startup.kind, userData: app.getPath('userData') });
const scenario = process.env.SMOKE_SCENARIO;
// 小数据量的迁移几乎瞬间完成：退出前等进度页检查完，最多等 8 秒
let pageChecked;
const pageDone = new Promise((resolve) => { pageChecked = resolve; });
setTimeout(() => pageChecked(), 8000).unref();
const exit = app.exit.bind(app);
app.exit = (code) => { (startup.kind === 'migrate' ? pageDone : Promise.resolve()).then(() => exit(code)); };
dialog.showMessageBox = async (...args) => {
  const options = args.at(-1);
  report({ event: 'dialog', message: options.message, buttons: options.buttons });
  // 恢复模式：第一次选“使用默认位置”，确认框里再点“使用默认位置”；取消迁移的确认框选“取消迁移”
  if (options.buttons.length === 4) return { response: 2 };
  return { response: 1 };
};
app.whenReady().then(() => {
  app.on('browser-window-created', (_event, win) => {
    win.webContents.once('did-finish-load', () => {
      const read = '[document.title, typeof window.render, document.getElementById("cancel").textContent]';
      win.webContents.executeJavaScript(read)
        .then((page) => {
          report({ event: 'page', page });
          // 像用户一样点进度页上的取消按钮（迁移正在等发起它的进程退出，复制还没开始）
          if (scenario === 'cancel') return win.webContents.executeJavaScript('document.getElementById("cancel").click()', true);
        })
        .catch((error) => report({ event: 'page-error', error: String(error) }))
        .finally(() => pageChecked());
    });
  });
});
report({ event: 'startup', kind: startup.kind, userData: startup.userData });
const paths = { defaultDir, locationFile: location.file, recoveryDir: location.recoveryDir };
if (startup.kind === 'migrate') runMigration(startup, paths);
else if (startup.kind === 'recover') runRecovery(startup, paths);
else { report({ event: 'unexpected', kind: startup.kind }); app.exit(3); }
setTimeout(() => { process.stderr.write('data location smoke timed out\n'); app.exit(2); }, 30000).unref();
`)

const localAppDataFor = (appData) => join(appData, '..', 'LocalAppData')

function run(appData, scenario) {
  const child = spawn(electronBinary(), electronSmokeArguments(join(directory, 'main.cjs')), { env: { ...electronEnvironment(), SMOKE_APPDATA: appData, SMOKE_LOCALAPPDATA: localAppDataFor(appData), SMOKE_SCENARIO: scenario }, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = '', stderr = ''
  child.stdout.on('data', (chunk) => { stdout += chunk })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  const timer = setTimeout(() => child.kill('SIGKILL'), 35000)
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code) => {
      clearTimeout(timer)
      const events = stdout.trim().split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line))
      resolve({ code, events, stderr })
    })
  })
}

function write(path, content) {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
}

function seed(dir) {
  write(join(dir, 'accounts.json'), '{"accounts":[]}')
  write(join(dir, 'Local State'), '{"os_crypt":{}}')
  write(join(dir, 'prefs.json'), '{"locale":"zh-CN"}')
  write(join(dir, 'profiles', 'u1', 'workspaces', 'chat-1', 'big.bin'), Buffer.alloc(8 * 1024 * 1024, 7))
  write(join(dir, 'Cache', 'data_0'), 'cache')
  write(join(dir, '.monkeyai-data.json'), JSON.stringify({ dataId: 'old', createdAt: new Date().toISOString() }))
}

const paths = (appData) => locationPaths({ platform: process.platform, localAppData: localAppDataFor(appData), appData, name: 'MonkeyAI Smoke' })
const recordFile = (appData) => paths(appData).file
const readRecord = (appData) => JSON.parse(readFileSync(recordFile(appData), 'utf8'))
const pending = (from, to, extra = {}) => ({ id: 'smoke', from, to, mode: 'copy', createdTarget: true, deleteSource: true, createdAt: new Date().toISOString(), ...extra })

try {
  // --- 迁移：默认位置的数据复制到 D/MonkeyAI，旧数据登记在新位置上删除 ---
  const appData = join(directory, 'migrate', 'appData')
  const defaultDir = join(appData, 'MonkeyAI Smoke')
  const target = join(directory, 'migrate', 'D', 'MonkeyAI')
  mkdirSync(target, { recursive: true })
  seed(defaultDir)
  write(recordFile(appData), JSON.stringify({ version: 1, pending: pending(defaultDir, target) }))
  const migrated = await run(appData, 'migrate')
  assert.equal(migrated.code, 0, migrated.stderr)
  assert.deepEqual(migrated.events[0], { event: 'startup', kind: 'migrate', userData: join(target, '.migration', 'shell') })
  const page = migrated.events.find((event) => event.event === 'page')
  assert.ok(page, '进度窗口应在 Chromium 里加载: ' + JSON.stringify(migrated.events))
  assert.deepEqual(page.page, ['正在迁移 MonkeyAI 数据', 'function', '取消迁移'])
  assert.ok(migrated.events.some((event) => event.event === 'relaunch'), '迁移结束后应请求重启')
  const record = readRecord(appData)
  assert.equal(record.dataDir, target)
  assert.equal(record.pending, undefined)
  assert.equal(record.lastResult.ok, true)
  assert.deepEqual(record.cleanup, [{ dir: defaultDir, for: target }])
  assert.equal(readFileSync(join(target, 'profiles', 'u1', 'workspaces', 'chat-1', 'big.bin')).length, 8 * 1024 * 1024)
  assert.equal(JSON.parse(readFileSync(join(target, '.monkeyai-data.json'), 'utf8')).dataId, record.dataId)
  assert.equal(existsSync(join(target, '.monkeyai-incomplete')), false)
  assert.equal(existsSync(join(target, 'Cache')), false, '可再生缓存不复制')
  assert.ok(existsSync(join(target, '.migration', 'shell')), '迁移窗口的 Chromium 数据只在目标的临时目录里')
  assert.deepEqual(readdirSync(join(target, '.migration', 'copy')), [], '复制先进暂存目录，核对完整个挪到位')
  assert.match(readFileSync(join(target, 'logs', 'data-migration.log'), 'utf8'), /migration finished: copy/)

  // --- 重新开始：不复制，新位置只有数据目录标识，原位置的数据原样保留、也不登记删除 ---
  const freshAppData = join(directory, 'fresh', 'appData')
  const freshDefault = join(freshAppData, 'MonkeyAI Smoke')
  const freshTarget = join(directory, 'fresh', 'D', 'MonkeyAI')
  mkdirSync(freshTarget, { recursive: true })
  seed(freshDefault)
  write(recordFile(freshAppData), JSON.stringify({ version: 1, pending: { ...pending(freshDefault, freshTarget), mode: 'fresh' } }))
  const fresh = await run(freshAppData, 'fresh')
  assert.equal(fresh.code, 0, fresh.stderr)
  assert.ok(fresh.events.some((event) => event.event === 'relaunch'), '切换后应请求重启')
  assert.equal(fresh.events.find((event) => event.event === 'page')?.page[0], '正在切换 MonkeyAI 数据位置', '不复制时窗口不说“迁移”')
  const freshRecord = readRecord(freshAppData)
  assert.equal(freshRecord.dataDir, freshTarget)
  assert.equal(freshRecord.cleanup, undefined, '重新开始时不删原位置的数据')
  assert.equal(JSON.parse(readFileSync(join(freshTarget, '.monkeyai-data.json'), 'utf8')).dataId, freshRecord.dataId)
  assert.equal(existsSync(join(freshTarget, 'accounts.json')), false, '一个文件也不复制')
  assert.ok(existsSync(join(freshDefault, 'profiles', 'u1', 'workspaces', 'chat-1', 'big.bin')))

  // --- 取消：点进度页上的取消按钮，迁移真的中止，原数据不动 ---
  const cancelAppData = join(directory, 'cancel', 'appData')
  const cancelDefault = join(cancelAppData, 'MonkeyAI Smoke')
  const cancelTarget = join(directory, 'cancel', 'D', 'MonkeyAI')
  mkdirSync(cancelTarget, { recursive: true })
  seed(cancelDefault)
  // 发起迁移的“上一个实例”设成本测试进程：它一直活着，迁移就停在等它退出的阶段
  write(recordFile(cancelAppData), JSON.stringify({ version: 1, pending: pending(cancelDefault, cancelTarget, { pid: process.pid }) }))
  const cancelled = await run(cancelAppData, 'cancel')
  assert.equal(cancelled.code, 0, cancelled.stderr)
  const confirm = cancelled.events.find((event) => event.event === 'dialog')
  assert.deepEqual(confirm?.buttons, ['继续迁移', '取消迁移'], '取消按钮先确认: ' + JSON.stringify(cancelled.events))
  assert.ok(cancelled.events.some((event) => event.event === 'relaunch'), '取消后回到原位置重启')
  const cancelRecord = readRecord(cancelAppData)
  assert.equal(cancelRecord.dataDir, undefined)
  assert.equal(cancelRecord.pending, undefined)
  assert.equal(cancelRecord.lastResult.code, 'data_location_cancelled')
  assert.deepEqual(readdirSync(cancelTarget), ['.migration'], '一个文件也没有复制过去')
  assert.ok(existsSync(join(cancelDefault, 'accounts.json')))

  // --- 位置不可用：不建空目录，按用户选择改用默认位置 ---
  const recoverAppData = join(directory, 'recover', 'appData')
  const missing = join(directory, 'recover', 'USB', 'MonkeyAI')
  write(recordFile(recoverAppData), JSON.stringify({ version: 1, dataDir: missing, dataId: 'gone' }))
  const recovered = await run(recoverAppData, 'recover')
  assert.equal(recovered.code, 0, recovered.stderr)
  assert.equal(recovered.events[0].kind, 'recover')
  assert.equal(recovered.events[0].userData, paths(recoverAppData).recoveryDir, '恢复界面用位置记录旁边的私有目录启动')
  const dialogs = recovered.events.filter((event) => event.event === 'dialog')
  assert.equal(dialogs.length, 2)
  assert.ok(dialogs[0].message.includes(missing))
  assert.ok(recovered.events.some((event) => event.event === 'relaunch'))
  assert.equal(existsSync(missing), false, '不可用的位置不会被建成空目录')
  assert.deepEqual(readRecord(recoverAppData), { version: 1 })
  // 恢复界面自己的日志下次正常启动就删了：用户的决定记进接下来要用的数据目录
  assert.match(readFileSync(join(recoverAppData, 'MonkeyAI Smoke', 'logs', 'data-migration.log'), 'utf8'), /data location unavailable \(missing\).*switched to the default location/)

  console.log('Data location verified in Electron: ' + JSON.stringify({ migrated: { page: page.page }, fresh: readdirSync(freshTarget).sort(), cancelled: cancelRecord.lastResult.code, recovered: { dialogs: dialogs.map((entry) => entry.buttons.length) } }))
} finally {
  rmSync(directory, { recursive: true, force: true })
}

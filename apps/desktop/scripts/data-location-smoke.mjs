/**
 * [INPUT]: 依赖真实 Electron、正式的数据目录与日志启动入口、迁移与恢复模块，以及隔离的 appData 目录；受限 CI 容器可显式设置 MONKEYAI_TEST_NO_SANDBOX=1。
 * [OUTPUT]: 验证真实 Chromium 的复制、切换与恢复。切换已有数据使用目标目录的身份和偏好；重新开始保留原数据；
 *           覆盖十语启动失败、换盘重试、手动重启与迁移失败原因。进度页的取消按钮真的中止迁移；回退默认位置按平台展示入口，POSIX 普通账号另验只读数据目录的德语提示。
 * [POS]: 自定义数据存储位置的集成回归；默认位置与位置记录都放在临时目录里，不读写用户 profile。设置里只有 Windows 能更改位置，发行构建只在 Windows 上跑它。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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
  'data-startup': '../src/main/data-startup.ts',
  logging: '../src/main/logging.ts',
  locale: '../src/main/locale.ts',
  'data-transfer': '../src/main/data-transfer.ts',
  'data-migration': '../src/main/data-migration.ts',
  'desktop-locale': '../../../packages/protocol/src/desktop-locale.ts',
  'migration-copy': '../src/main/migration-copy.ts',
}
for (const [name, path] of Object.entries(modules)) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  writeFileSync(join(directory, `${name}.cjs`), compiled
    .replaceAll('require("@monkeyai/protocol")', 'require("./protocol.cjs")')
    .replaceAll('require("@monkeyai/host-bridge")', 'require("./desktop-locale.cjs")')
    .replace(/require\("\.\/(data-location|data-transfer|data-startup|migration-copy|logging|locale)(?:\.ts)?"\)/g, 'require("./$1.cjs")')
    .replaceAll('require("./ipc")', 'require("./ipc.cjs")'))
}
// 启动与迁移不会注册工作台 IPC；使用真实日志初始化和文件写入。
writeFileSync(join(directory, 'ipc.cjs'), '')

writeFileSync(join(directory, 'main.cjs'), String.raw`
const { app, dialog } = require('electron');
const { join } = require('node:path');
const fs = require('node:fs');
const { prepareDataStartup } = require('./data-startup.cjs');
const { runMigration, runRecovery } = require('./data-migration.cjs');
const report = (value) => fs.writeSync(1, JSON.stringify(value) + '\n');
app.setPath('appData', process.env.SMOKE_APPDATA);
app.setName('MonkeyAI Smoke');
const scenario = process.env.SMOKE_SCENARIO;
dialog.showErrorBox = (title, detail) => report({ event: 'fatal', title, detail, ready: app.isReady() });
if (scenario === 'system-language') app.getPreferredSystemLanguages = () => ['xx', 'zh-Hant-HK', 'en-US'];
const { startup, dataPaths: paths } = prepareDataStartup(process.env.SMOKE_OVERRIDE);
const { defaultDir } = paths;
app.on('window-all-closed', () => {});
app.relaunch = () => {
  if (scenario === 'restart-failed') throw new Error('SMOKE_RELAUNCH');
  report({ event: 'relaunch', kind: startup.kind, userData: app.getPath('userData') });
};
if (scenario === 'readonly') {
  // 合法的数据目录与系统临时目录都隔离在当前测试里，分别使用兄弟目录。
  app.setPath('temp', join(process.env.SMOKE_APPDATA, '..', 'system-temp'));
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [join(process.env.SMOKE_APPDATA, '..', 'readonly-data')] });
}
// 小数据量的迁移几乎瞬间完成：退出前等进度页检查完，最多等 8 秒
let pageChecked;
const pageDone = new Promise((resolve) => { pageChecked = resolve; });
setTimeout(() => pageChecked(), 8000).unref();
const exit = app.exit.bind(app);
app.exit = (code) => { (startup.kind === 'migrate' ? pageDone : Promise.resolve()).then(() => exit(code)); };
let chooseReadOnly = true;
let recoveryStep = 0;
dialog.showMessageBox = async (...args) => {
  const options = args.at(-1);
  report({ event: 'dialog', message: options.message, detail: options.detail, buttons: options.buttons });
  if (scenario === 'recovery-write-failed' && options.buttons.length === 2) {
    fs.renameSync(paths.locationFile, paths.locationFile + '.original');
    fs.mkdirSync(paths.locationFile);
  }
  if ((scenario === 'swap-drive' || scenario === 'swap-quit') && recoveryStep++ === 0) {
    // 位置相同，后来接入的数据盘有自己的标识与语言。同时更新位置记录中的待清理任务。
    const record = JSON.parse(fs.readFileSync(paths.locationFile, 'utf8'));
    fs.mkdirSync(record.dataDir, { recursive: true });
    fs.writeFileSync(join(record.dataDir, '.monkeyai-data.json'), JSON.stringify({ dataId: 'other-disk', createdAt: new Date().toISOString() }));
    fs.writeFileSync(join(record.dataDir, 'prefs.json'), JSON.stringify({ locale: 'ja-JP' }));
    record.cleanup = [{ dir: join(defaultDir, '..', 'old-data'), for: record.dataDir }];
    fs.writeFileSync(paths.locationFile, JSON.stringify(record));
    return { response: 0 };
  }
  if (scenario === 'swap-quit') return { response: 3 };
  if (scenario === 'invalid-on-retry' && recoveryStep++ === 0) {
    fs.writeFileSync(paths.locationFile, 'damaged record');
    return { response: 0 };
  }
  if (scenario === 'readonly') {
    if (options.type === 'error') return { response: 0 };
    const response = chooseReadOnly ? 1 : 3;
    chooseReadOnly = false;
    return { response };
  }
  // 恢复模式：第一次选“使用默认位置”，确认框里再点“使用默认位置”；取消迁移的确认框选“取消迁移”
  if (options.buttons.length === 4) return { response: 2 };
  return { response: 1 };
};
app.whenReady().then(() => {
  app.on('browser-window-created', (_event, win) => {
    win.webContents.once('did-finish-load', () => {
      const read = '[document.title, document.getElementById("cancel").getClientRects().length ? document.getElementById("cancel").textContent : null, document.documentElement.lang, document.documentElement.dir]';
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
if (startup.kind === 'migrate') runMigration(startup, paths);
else if (startup.kind === 'recover') runRecovery(startup, paths);
else if (startup.kind === 'normal' && scenario === 'inspect') {
  app.whenReady().then(() => {
    const prefs = JSON.parse(require('node:fs').readFileSync(join(app.getPath('userData'), 'prefs.json'), 'utf8'));
    report({ event: 'profile', locale: prefs.locale, dataDir: app.getPath('userData') });
    app.exit(0);
  });
}
else { report({ event: 'unexpected', kind: startup.kind }); app.exit(3); }
setTimeout(() => { process.stderr.write('data location smoke timed out\n'); app.exit(2); }, 30000).unref();
`)

const localAppDataFor = (appData) => join(appData, '..', 'LocalAppData')

function run(appData, scenario, override) {
  const child = spawn(electronBinary(), electronSmokeArguments(join(directory, 'main.cjs')), { env: { ...electronEnvironment(), SMOKE_APPDATA: appData, LOCALAPPDATA: localAppDataFor(appData), SMOKE_SCENARIO: scenario, SMOKE_OVERRIDE: override }, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = '', stderr = ''
  child.stdout.on('data', (chunk) => { stdout += chunk })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  const timer = setTimeout(() => child.kill('SIGKILL'), 35000)
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code) => {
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

function seed(dir, locale = 'zh-CN') {
  write(join(dir, 'accounts.json'), '{"accounts":[]}')
  write(join(dir, 'Local State'), '{"os_crypt":{}}')
  write(join(dir, 'prefs.json'), JSON.stringify({ locale }))
  write(join(dir, 'profiles', 'u1', 'workspaces', 'chat-1', 'big.bin'), Buffer.alloc(8 * 1024 * 1024, 7))
  write(join(dir, 'Cache', 'data_0'), 'cache')
  write(join(dir, '.monkeyai-data.json'), JSON.stringify({ dataId: 'old', createdAt: new Date().toISOString() }))
}

const paths = (appData) => locationPaths({ platform: process.platform, localAppData: localAppDataFor(appData), appData, name: 'MonkeyAI Smoke' })
const recordFile = (appData) => paths(appData).file
const readRecord = (appData) => JSON.parse(readFileSync(recordFile(appData), 'utf8'))
const pending = (from, to, extra = {}) => ({ id: 'smoke', from, to, mode: 'copy', createdTarget: true, deleteSource: true, createdAt: new Date().toISOString(), ...extra })
const { migrationCopy } = require(join(directory, 'migration-copy.cjs'))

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
  assert.deepEqual(page.page, ['正在迁移百智办公数据', '取消迁移', 'zh-CN', 'ltr'])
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
  seed(freshDefault, 'ar')
  write(recordFile(freshAppData), JSON.stringify({ version: 1, pending: { ...pending(freshDefault, freshTarget), mode: 'fresh' } }))
  const fresh = await run(freshAppData, 'fresh')
  assert.equal(fresh.code, 0, fresh.stderr)
  assert.ok(fresh.events.some((event) => event.event === 'relaunch'), '切换后应请求重启')
  assert.deepEqual(fresh.events.find((event) => event.event === 'page')?.page, ['جارٍ تغيير موقع بيانات MonkeyAI', null, 'ar', 'rtl'])
  const freshRecord = readRecord(freshAppData)
  assert.equal(freshRecord.dataDir, freshTarget)
  assert.equal(freshRecord.cleanup, undefined, '重新开始时不删原位置的数据')
  assert.equal(JSON.parse(readFileSync(join(freshTarget, '.monkeyai-data.json'), 'utf8')).dataId, freshRecord.dataId)
  assert.equal(existsSync(join(freshTarget, 'accounts.json')), false, '一个文件也不复制')
  assert.ok(existsSync(join(freshDefault, 'profiles', 'u1', 'workspaces', 'chat-1', 'big.bin')))

  // --- 使用目标已有的数据：切换窗口采用原偏好，重启后使用目标自己的身份和语言 ---
  const adoptAppData = join(directory, 'adopt', 'appData')
  const source = join(adoptAppData, 'MonkeyAI Smoke')
  const existing = join(directory, 'adopt', 'existing')
  seed(source, 'de-DE')
  seed(existing, 'ja-JP')
  write(join(existing, '.monkeyai-data.json'), JSON.stringify({ dataId: 'existing', createdAt: new Date().toISOString() }))
  write(join(existing, 'profiles', 'target-only.txt'), 'existing workspace')
  write(join(source, 'profiles', 'source-only.txt'), 'old workspace')
  write(recordFile(adoptAppData), JSON.stringify({ version: 1, pending: pending(source, existing, { mode: 'adopt', createdTarget: false, deleteSource: false }) }))
  const adopted = await run(adoptAppData, 'adopt')
  assert.equal(adopted.code, 0, adopted.stderr)
  assert.deepEqual(adopted.events.find(event => event.event === 'page')?.page, ['Speicherort der MonkeyAI-Daten wird geändert', null, 'de-DE', 'ltr'])
  assert.ok(adopted.events.some(event => event.event === 'relaunch'))
  const adoptedRecord = readRecord(adoptAppData)
  assert.equal(adoptedRecord.dataDir, existing)
  assert.equal(adoptedRecord.dataId, 'existing')
  assert.equal(adoptedRecord.cleanup, undefined)
  const reopened = await run(adoptAppData, 'inspect')
  assert.equal(reopened.code, 0, reopened.stderr)
  assert.deepEqual(reopened.events.find(event => event.event === 'profile'), { event: 'profile', locale: 'ja-JP', dataDir: existing })
  assert.equal(readFileSync(join(existing, 'profiles', 'target-only.txt'), 'utf8'), 'existing workspace')
  assert.equal(readFileSync(join(source, 'profiles', 'source-only.txt'), 'utf8'), 'old workspace')
  assert.equal(existsSync(join(existing, 'profiles', 'source-only.txt')), false)

  // --- 位置已经切换，只有自动重启失败：原语言提示手动打开，再启动时直接进入目标数据 ---
  write(recordFile(adoptAppData), JSON.stringify({ version: 1, pending: pending(source, existing, { mode: 'adopt', deleteSource: false }) }))
  const restartFailed = await run(adoptAppData, 'restart-failed')
  assert.equal(restartFailed.code, 1, restartFailed.stderr)
  assert.deepEqual(restartFailed.events.find(event => event.event === 'fatal'), {
    event: 'fatal', title: 'MonkeyAI konnte nicht automatisch neu starten', detail: 'Öffnen Sie MonkeyAI erneut, um fortzufahren.\n\nSMOKE_RELAUNCH', ready: true,
  })
  assert.equal(readRecord(adoptAppData).lastResult.ok, true)
  assert.equal(readRecord(adoptAppData).pending, undefined)
  const manualRestart = await run(adoptAppData, 'inspect')
  assert.equal(manualRestart.code, 0, manualRestart.stderr)
  assert.deepEqual(manualRestart.events.find(event => event.event === 'profile'), { event: 'profile', locale: 'ja-JP', dataDir: existing })
  assert.equal(readFileSync(join(source, 'profiles', 'source-only.txt'), 'utf8'), 'old workspace')

  // --- 写不进目录标识：直接使用旧数据、从空目录开始都没有复制步骤 ---
  for (const mode of ['adopt', 'fresh']) {
    const appData = join(directory, mode + '-failure', 'appData')
    const original = join(appData, 'MonkeyAI Smoke')
    const blockedTarget = join(appData, '..', 'target')
    seed(original, 'ja-JP')
    if (mode === 'adopt') {
      write(join(blockedTarget, 'accounts.json'), '[]')
      write(join(blockedTarget, 'Local State'), '{}')
    }
    mkdirSync(join(blockedTarget, mode === 'adopt' ? '.monkeyai-data.json' : '.monkeyai-incomplete'), { recursive: true })
    write(recordFile(appData), JSON.stringify({ version: 1, pending: pending(original, blockedTarget, { mode, createdTarget: false, deleteSource: false }) }))
    const failedSwitch = await run(appData, mode)
    assert.equal(failedSwitch.code, 0, failedSwitch.stderr)
    const failedDialog = failedSwitch.events.find(event => event.event === 'dialog')
    const japanese = migrationCopy['ja-JP']
    assert.equal(failedDialog.message, japanese.switchFailed)
    assert.equal(failedDialog.detail, japanese.failedDetail(japanese.reasons.data_location_unavailable))
    assert.equal(readRecord(appData).lastResult.code, 'data_location_unavailable')
    assert.equal(readRecord(appData).dataDir, undefined)
    if (mode === 'adopt') assert.equal(readFileSync(join(blockedTarget, 'accounts.json'), 'utf8'), '[]')
    assert.ok(existsSync(join(original, 'accounts.json')))
  }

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
  write(join(recoverAppData, 'MonkeyAI Smoke', 'prefs.json'), JSON.stringify({ locale: 'de-DE' }))
  write(recordFile(recoverAppData), JSON.stringify({ version: 1, dataDir: missing, dataId: 'gone' }))
  const recovered = await run(recoverAppData, 'recover')
  assert.equal(recovered.code, 0, recovered.stderr)
  assert.equal(recovered.events[0].kind, 'recover')
  assert.equal(recovered.events[0].userData, paths(recoverAppData).recoveryDir, '恢复界面用位置记录旁边的私有目录启动')
  const dialogs = recovered.events.filter((event) => event.event === 'dialog')
  assert.equal(dialogs.length, 2)
  assert.ok(dialogs[0].message.includes(missing))
  assert.ok(dialogs[1].detail.includes(join(recoverAppData, 'MonkeyAI Smoke')))
  assert.ok(dialogs[1].detail.includes('Die Daten aus dem ursprünglichen Ordner werden dort nicht angezeigt.'))
  assert.equal(dialogs[1].detail.includes('Einstellungen → Speicher'), process.platform === 'win32')
  assert.ok(recovered.events.some((event) => event.event === 'relaunch'))
  assert.equal(existsSync(missing), false, '不可用的位置不会被建成空目录')
  assert.deepEqual(readRecord(recoverAppData), { version: 1 })
  // 恢复界面自己的日志下次正常启动就删了：用户的决定记进接下来要用的数据目录
  assert.match(readFileSync(join(recoverAppData, 'MonkeyAI Smoke', 'logs', 'data-migration.log'), 'utf8'), /data location unavailable \(missing\).*switched to the default location/)

  // --- 重试：同一路径换了一块盘，或位置记录已损坏。操作与日志都得采用最新检查结果 ---
  const german = migrationCopy['de-DE']
  for (const scenario of ['swap-drive', 'swap-quit', 'invalid-on-retry']) {
    const appData = join(directory, scenario, 'appData')
    const missing = join(appData, '..', 'USB')
    const defaultDir = join(appData, 'MonkeyAI Smoke')
    write(join(defaultDir, 'prefs.json'), '{"locale":"de-DE"}')
    write(recordFile(appData), JSON.stringify({ version: 1, dataDir: missing, dataId: 'original' }))
    const retried = await run(appData, scenario)
    assert.equal(retried.code, 0, retried.stderr)
    const messages = [german.missing(missing), scenario === 'invalid-on-retry' ? german.invalid : german.mismatch(missing)]
    if (scenario !== 'swap-quit') messages.push(german.useDefaultMessage)
    assert.deepEqual(retried.events.filter(event => event.event === 'dialog').map(event => event.message), messages)
    if (scenario !== 'invalid-on-retry') {
      assert.equal(readRecord(appData).dataDir, scenario === 'swap-quit' ? missing : undefined)
      assert.equal(retried.events.some(event => event.event === 'relaunch'), scenario !== 'swap-quit')
      assert.deepEqual(readRecord(appData).cleanup, [{ dir: join(appData, 'old-data'), for: missing }])
      assert.equal(JSON.parse(readFileSync(join(missing, 'prefs.json'), 'utf8')).locale, 'ja-JP')
    } else {
      assert.equal(readFileSync(recordFile(appData) + '.bak', 'utf8'), 'damaged record')
      assert.deepEqual(readRecord(appData), { version: 1 })
    }
  }

  const recoveryFailure = join(directory, 'recovery-write-failed', 'appData')
  write(join(recoveryFailure, 'MonkeyAI Smoke', 'prefs.json'), '{"locale":"fr-FR"}')
  const originalRecord = { version: 1, dataDir: join(recoveryFailure, '..', 'absent'), dataId: 'original' }
  write(recordFile(recoveryFailure), JSON.stringify(originalRecord))
  const writeFailed = await run(recoveryFailure, 'recovery-write-failed')
  assert.equal(writeFailed.code, 1, writeFailed.stderr)
  const failureNotice = writeFailed.events.find(event => event.event === 'fatal')
  assert.equal(failureNotice.title, 'Impossible de rétablir l’accès au dossier de données')
  assert.ok(failureNotice.detail.includes(recordFile(recoveryFailure)))
  assert.equal(writeFailed.events.some(event => event.event === 'relaunch'), false)
  assert.deepEqual(JSON.parse(readFileSync(recordFile(recoveryFailure) + '.original', 'utf8')), originalRecord)
  assert.equal(existsSync(originalRecord.dataDir), false)

  // --- 真实日志初始化因同名文件而失败。十语偏好在 Electron ready 之前已经可读 ---
  const fatalAppData = join(directory, 'startup-failed', 'appData')
  const profile = join(directory, 'startup-failed', 'override')
  write(join(profile, 'logs'), 'preserve')
  mkdirSync(fatalAppData, { recursive: true })
  for (const [locale, copy] of Object.entries(migrationCopy)) {
    write(join(profile, 'prefs.json'), JSON.stringify({ locale }))
    const failure = await run(fatalAppData, 'logging-failed', profile)
    assert.equal(failure.code, 1, failure.stderr)
    const [fatal] = failure.events
    assert.equal(fatal.ready, false)
    assert.equal(fatal.title, copy.startupFailed)
    assert.ok(fatal.detail.startsWith(copy.fileBlocksFolder + '\n' + copy.openAgain + '\n\n'))
    assert.ok(fatal.detail.includes(join(profile, 'logs')))
    if (locale === 'ar') assert.match(fatal.detail, /\u2068[^\n]+\u2069$/u)
  }
  assert.equal(readFileSync(join(profile, 'logs'), 'utf8'), 'preserve')
  write(recordFile(fatalAppData), '{invalid')
  write(paths(fatalAppData).recoveryDir, 'not a directory')
  const systemLanguage = await run(fatalAppData, 'system-language')
  assert.equal(systemLanguage.code, 1, systemLanguage.stderr)
  assert.equal(systemLanguage.events[0].ready, false)
  assert.equal(systemLanguage.events[0].title, migrationCopy['zh-TW'].startupFailed)
  assert.ok(systemLanguage.events[0].detail.includes(paths(fatalAppData).recoveryDir))

  // 普通 POSIX 账号可以直接制造可读取、不可写入的数据目录。
  if (process.getuid && process.getuid() !== 0) {
    const root = join(directory, 'readonly')
    const appData = join(root, 'appData')
    const candidate = join(root, 'readonly-data')
    seed(candidate)
    mkdirSync(join(root, 'system-temp'))
    write(join(appData, 'MonkeyAI Smoke', 'prefs.json'), JSON.stringify({ locale: 'de-DE' }))
    const original = { version: 1, dataDir: join(root, 'missing'), dataId: 'gone' }
    write(recordFile(appData), JSON.stringify(original))
    chmodSync(candidate, 0o555)
    try {
      const refused = await run(appData, 'readonly')
      assert.equal(refused.code, 0, refused.stderr)
      const dialogs = refused.events.filter(event => event.event === 'dialog')
      assert.equal(dialogs.length, 3)
      assert.match(dialogs[1].message, /^MonkeyAI kann in diesen Ordner nicht schreiben\./)
      assert.deepEqual(readRecord(appData), original)
      assert.equal(existsSync(original.dataDir), false)
      assert.ok(existsSync(join(candidate, 'accounts.json')))
    } finally {
      chmodSync(candidate, 0o755)
    }
  }

  console.log('Data location verified in Electron: ' + JSON.stringify({ migrated: { page: page.page }, fresh: readdirSync(freshTarget).sort(), cancelled: cancelRecord.lastResult.code, recovered: { dialogs: dialogs.map((entry) => entry.buttons.length) }, startupFailureLanguages: Object.keys(migrationCopy).length, manualRestartLocale: manualRestart.events.find(event => event.event === 'profile').locale }))
} finally {
  rmSync(directory, { recursive: true, force: true })
}

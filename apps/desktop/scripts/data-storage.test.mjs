/**
 * [INPUT]: 依赖 data-storage 源码、真实的位置记录与迁移文件操作，以及 Electron、账号与重启入口的替身。
 * [OUTPUT]: 验证数据存储位置 IPC 的选择、确认与锁定（含不能选的保留位置、Windows 以外不能更改、更新正在安装时不能更改，含确认途中开始安装），迁移排定的状态，
 *           记录损坏时不覆盖，启动后的标识补写与残留标识清理、旧数据删除前的确认与范围、失败残留收拾。
 * [POS]: 正常模式下数据存储位置宿主的测试；迁移窗口与恢复对话框由 data-location-smoke.mjs 在真实 Electron 里覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ErrorCode, errorCode } from '@monkeyai/protocol'
import * as location from '../src/main/data-location.ts'
import * as transfer from '../src/main/data-transfer.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)((id) => (id in dependencies ? dependencies[id] : createRequire(path)(id)), module.exports, module)
  return module.exports
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
/** 启动后的清理在后台跑：给全量并行测试预留调度时间，超时必须明确失败。 */
async function waitFor(predicate) {
  for (const started = Date.now(); !predicate(); ) {
    assert.ok(Date.now() - started <= 10_000, '后台清理未在等待期限内完成')
    await settle()
  }
}

function fixture(t, { source = 'default', custom = false, keysReadable = true, picked = null, removeOldData = transfer.removeOldData, freeSpace = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-data-storage-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const appData = join(root, 'AppData')
  const defaultDir = join(appData, 'MonkeyAI')
  const paths = location.locationPaths({ platform: process.platform, localAppData: join(root, 'LocalAppData'), appData, name: 'MonkeyAI' })
  // Windows 上位置记录在 %LOCALAPPDATA%\MonkeyAI 下，和 appData 不是同一个目录；测试会直接写它
  mkdirSync(dirname(paths.file), { recursive: true })
  const userData = custom ? join(root, 'D', 'MonkeyAI') : defaultDir
  mkdirSync(userData, { recursive: true })
  mkdirSync(defaultDir, { recursive: true })
  writeFileSync(join(userData, 'accounts.json'), '{"accounts":[]}')
  writeFileSync(join(userData, 'Local State'), '{}')
  mkdirSync(join(userData, 'profiles', 'u1'), { recursive: true })
  writeFileSync(join(userData, 'profiles', 'u1', 'auth.json'), 'x'.repeat(4096))
  const electronPaths = { userData, temp: join(root, 'temp'), exe: join(root, 'Programs', 'MonkeyAI', 'MonkeyAI.exe') }
  mkdirSync(electronPaths.temp, { recursive: true })
  const calls = []
  const handlers = new Map()
  const webContents = { mainFrame: {} }
  const window = { webContents }
  const event = { sender: webContents, senderFrame: webContents.mainFrame }
  const state = { picked, keysReadable }
  const electron = {
    app: { getPath: (name) => electronPaths[name], getName: () => 'MonkeyAI', quit: () => calls.push('quit') },
    dialog: { showOpenDialog: async () => (state.picked ? { canceled: false, filePaths: [state.picked] } : { canceled: true, filePaths: [] }) },
    ipcMain: { handle: (name, handler) => handlers.set(name, (...args) => handler(event, ...args)) },
    BrowserWindow: { fromWebContents: (contents) => (contents === webContents ? window : null) },
  }
  const logs = []
  const storage = loadModule(join(desktop, 'data-storage.ts'), {
    electron,
    './accounts': { dataKeysReadable: () => state.keysReadable },
    // 剩余空间按测试需要给定；不给时读真实磁盘
    './data-location': freeSpace ? { ...location, freeSpace } : location,
    './data-migration': { relaunchApp: () => calls.push('relaunch') },
    './data-transfer': { ...transfer, removeOldData },
    './ipc': loadModule(join(desktop, 'ipc.ts'), { electron }),
    './logging': { writeLog: (level, _scope, message) => logs.push(`${level} ${message}`) },
    './updater': { skipInstallOnQuit: () => calls.push('skip-install') },
  })
  const invoke = async (name, ...args) => handlers.get(name)(...args)
  const failure = async (promise) => {
    try {
      await promise
      return null
    } catch (error) {
      return errorCode(error)
    }
  }
  const record = () => location.readLocationRecord(paths.file).record
  // 设置里只有 Windows 能更改位置；其余规则与平台无关，在哪个平台上跑测试都按 Windows 的入口来
  return { root, defaultDir, userData, file: paths.file, recoveryDir: paths.recoveryDir, calls, logs, state, storage, invoke, failure, record, setup: (options = {}) => storage.setupDataStorage({ source, defaultDir, locationFile: paths.file, recoveryDir: paths.recoveryDir, cleanupDelayMs: 0, platform: 'win32', ...options }) }
}

test('startup marks the default folder and reports the current location', async (t) => {
  const f = fixture(t)
  mkdirSync(join(f.recoveryDir, 'Cache'), { recursive: true })
  f.setup()
  assert.ok(location.readMarker(f.userData), 'old data without a marker gets one')
  const status = await f.invoke('data-location:get')
  assert.deepEqual(status, { dir: f.userData, defaultDir: f.defaultDir, source: 'default', cleanup: null, lastResult: null })
  assert.ok((await f.invoke('data-location:usage')).bytes >= 4096)
  await waitFor(() => !existsSync(f.recoveryDir))
  assert.equal(existsSync(f.recoveryDir), false, 'the recovery shell from an earlier start is removed')
})

test('a custom folder whose marker cannot be read right now is not given a new identity', async (t) => {
  const f = fixture(t, { custom: true })
  f.setup({ source: 'custom' })
  assert.equal(location.readMarker(f.userData), null, '启动时核对过标识；这里读不到只会是暂时的，补写新标识反而会让下次启动认不出来')
})

test('choosing a folder plans a copy and confirming schedules the migration and restarts', async (t) => {
  const f = fixture(t)
  const drive = join(f.root, 'D')
  mkdirSync(drive)
  f.state.picked = drive
  f.setup()
  const plan = await f.invoke('data-location:pick')
  assert.equal(plan.target, join(drive, 'MonkeyAI'))
  assert.equal(plan.mode, 'copy')
  assert.ok(plan.bytes >= 4096)
  assert.equal(existsSync(plan.target), false, 'planning has no side effects')

  await f.invoke('data-location:apply', plan.token, true, false)
  await settle()
  assert.deepEqual(f.calls, ['skip-install', 'relaunch', 'quit'], '已下载的更新不在这次退出时安装，免得安装器结束迁移窗口')
  assert.ok(existsSync(plan.target))
  const { pending } = f.record()
  assert.equal(pending.from, f.userData)
  assert.equal(pending.to, plan.target)
  assert.equal(pending.mode, 'copy')
  assert.equal(pending.createdTarget, true)
  assert.equal(pending.deleteSource, true)
  assert.equal(pending.pid, process.pid, '迁移窗口等这个进程退干净再读源目录')
  assert.equal(await f.failure(f.invoke('data-location:apply', plan.token, true, false)), ErrorCode.dataLocationExpired, 'a plan is used once')
})

test('an update being installed blocks choosing and confirming a new location; scheduling a move is visible to the updater', async (t) => {
  const f = fixture(t)
  const drive = join(f.root, 'D')
  mkdirSync(drive)
  f.state.picked = drive
  let installing = false
  f.setup({ updateInstalling: () => installing })
  assert.equal(f.storage.migrationScheduled(), false)
  const plan = await f.invoke('data-location:pick')
  // 安装器即将启动：它会结束重启后的迁移窗口
  installing = true
  assert.equal(await f.failure(f.invoke('data-location:pick')), ErrorCode.updateInProgress)
  assert.equal(await f.failure(f.invoke('data-location:apply', plan.token, true, false)), ErrorCode.updateInProgress)
  assert.equal(f.record()?.pending, undefined, '被拒绝时不写待执行的迁移')
  assert.deepEqual(f.calls, [])
  installing = false
  await f.invoke('data-location:apply', plan.token, true, false)
  assert.equal(f.storage.migrationScheduled(), true, '被拒的确认没有用掉这次选择；排定之后更新器不再安装')
  await settle()
  assert.deepEqual(f.calls, ['skip-install', 'relaunch', 'quit'])
})

test('an update that starts installing while the new folder is being prepared still blocks the move', async (t) => {
  const f = fixture(t)
  const drive = join(f.root, 'D')
  mkdirSync(drive)
  f.state.picked = drive
  let checks = 0
  let installingAfter = Infinity
  f.setup({ updateInstalling: () => ++checks > installingAfter })
  const plan = await f.invoke('data-location:pick')
  // 确认开始时还没在安装；新建目标、设置权限的这段时间里开始安装
  installingAfter = checks + 1
  assert.equal(await f.failure(f.invoke('data-location:apply', plan.token, true, false)), ErrorCode.updateInProgress)
  assert.equal(checks, installingAfter + 1, '设置完权限、置位之前又查了一次')
  assert.equal(f.storage.migrationScheduled(), false)
  assert.equal(f.record()?.pending, undefined)
  assert.equal(existsSync(plan.target), false, '这次新建的目标文件夹收掉')
  assert.deepEqual(f.calls, [])
})

test('the folder that holds the location record cannot become the data folder', async (t) => {
  const f = fixture(t)
  // Windows 的布局：记录在 %LOCALAPPDATA%\MonkeyAI\ 里，选 %LOCALAPPDATA% 时目标正好是这个文件夹
  const local = join(f.root, 'Local')
  mkdirSync(local)
  f.state.picked = local
  f.setup({ locationFile: join(local, 'MonkeyAI', 'data-location.json'), recoveryDir: join(local, 'MonkeyAI', 'recovery') })
  assert.equal(await f.failure(f.invoke('data-location:pick')), ErrorCode.dataLocationReserved)
  assert.deepEqual(readdirSync(local), [])
})

test('an incomplete mark left in the data folder in use is removed on start', async (t) => {
  // 迁移已经切过来、只差删掉这个标识时断电：留着它，以后迁走时这里的旧数据就删不掉了
  const f = fixture(t, { custom: true })
  const marker = location.writeMarker(f.userData)
  writeFileSync(join(f.userData, location.INCOMPLETE_FILE), 'p1')
  location.writeLocationRecord(f.file, { version: 1, dataDir: f.userData, dataId: marker.dataId })
  f.setup({ source: 'custom' })
  assert.equal(existsSync(join(f.userData, location.INCOMPLETE_FILE)), false)
  assert.equal(location.looksLikeData(f.userData), true)
})

test('a stale or unknown plan is rejected and the target is checked again on confirm', async (t) => {
  const f = fixture(t)
  const drive = join(f.root, 'D')
  mkdirSync(drive)
  f.state.picked = drive
  f.setup()
  assert.equal(await f.failure(f.invoke('data-location:apply', 'unknown', true, false)), ErrorCode.dataLocationExpired)
  const plan = await f.invoke('data-location:pick')
  mkdirSync(plan.target)
  writeFileSync(join(plan.target, 'someone-else.txt'), 'x')
  assert.equal(await f.failure(f.invoke('data-location:apply', plan.token, true, false)), ErrorCode.dataLocationNotEmpty)
  assert.deepEqual(f.calls, [])
  assert.equal(f.record(), null)
})

test('an unreadable location record is never overwritten by a new move', async (t) => {
  const f = fixture(t)
  const drive = join(f.root, 'D')
  mkdirSync(drive)
  f.state.picked = drive
  f.setup()
  const plan = await f.invoke('data-location:pick')
  writeFileSync(f.file, '{"version":1,"dataDir":"relative"}')
  assert.equal(await f.failure(f.invoke('data-location:apply', plan.token, false, false)), ErrorCode.dataLocationRecord)
  assert.equal(readFileSync(f.file, 'utf8'), '{"version":1,"dataDir":"relative"}')
  assert.deepEqual(f.calls, [])
})

test('starting fresh schedules a switch to an empty folder and never deletes the current data', async (t) => {
  const f = fixture(t)
  const drive = join(f.root, 'D')
  mkdirSync(drive)
  f.state.picked = drive
  f.setup()
  const plan = await f.invoke('data-location:pick')
  assert.equal(plan.mode, 'copy')
  assert.equal(plan.copyFits, true)
  await f.invoke('data-location:apply', plan.token, true, true)
  await settle()
  assert.deepEqual(f.calls, ['skip-install', 'relaunch', 'quit'])
  const { pending } = f.record()
  assert.equal(pending.mode, 'fresh')
  assert.equal(pending.to, plan.target)
  assert.equal(pending.createdTarget, true)
  assert.equal(pending.deleteSource, false, '重新开始时原位置是那份数据唯一的去处')
  assert.ok(existsSync(plan.target))
})

test('a drive too small for the current data still allows starting fresh there', async (t) => {
  // 只比一份新数据需要的 512 MiB 多一点：放不下现有数据
  const f = fixture(t, { freeSpace: () => 512 * 1024 * 1024 + 1 })
  const drive = join(f.root, 'D')
  mkdirSync(drive)
  f.state.picked = drive
  f.setup()
  const plan = await f.invoke('data-location:pick')
  assert.equal(plan.copyFits, false)
  assert.equal(await f.failure(f.invoke('data-location:apply', plan.token, false, false)), ErrorCode.dataLocationNoSpace)
  const again = await f.invoke('data-location:pick')
  await f.invoke('data-location:apply', again.token, false, true)
  assert.equal(f.record().pending.mode, 'fresh')

  // 连一份新数据都放不下：选的时候就拒绝
  const tiny = fixture(t, { freeSpace: () => 100 * 1024 * 1024, picked: drive })
  tiny.setup()
  assert.equal(await tiny.failure(tiny.invoke('data-location:pick')), ErrorCode.dataLocationNoSpace)
})

test('starting fresh is only possible in an empty folder', async (t) => {
  const f = fixture(t)
  const existing = join(f.root, 'E', 'MonkeyAI')
  mkdirSync(existing, { recursive: true })
  location.writeMarker(existing)
  f.state.picked = join(f.root, 'E')
  f.setup()
  const plan = await f.invoke('data-location:pick')
  assert.equal(plan.mode, 'adopt')
  assert.equal(await f.failure(f.invoke('data-location:apply', plan.token, false, true)), ErrorCode.invalidRequest)
  assert.equal(f.record(), null)
})

test('choosing existing data adopts it without deleting the current data', async (t) => {
  const f = fixture(t)
  const existing = join(f.root, 'E', 'MonkeyAI')
  mkdirSync(existing, { recursive: true })
  location.writeMarker(existing)
  f.state.picked = join(f.root, 'E')
  f.setup()
  const plan = await f.invoke('data-location:pick')
  assert.equal(plan.mode, 'adopt')
  assert.equal(plan.bytes, 0)
  await f.invoke('data-location:apply', plan.token, true, false)
  assert.equal(f.record().pending.mode, 'adopt')
  assert.equal(f.record().pending.deleteSource, false)
})

test('a location fixed by MONKEYAI_USER_DATA cannot be changed from settings', async (t) => {
  const f = fixture(t, { source: 'env', picked: tmpdir() })
  f.setup()
  assert.equal((await f.invoke('data-location:get')).source, 'env')
  assert.equal(await f.failure(f.invoke('data-location:pick')), ErrorCode.dataLocationLocked)
  assert.equal(await f.failure(f.invoke('data-location:apply', 'any-token', false, false)), ErrorCode.dataLocationLocked)
  assert.equal(location.readMarker(f.userData), null, 'test folders are left untouched')
})

for (const platform of ['darwin', 'linux']) {
  test(`on ${platform} the location cannot be changed from settings`, async (t) => {
    const f = fixture(t)
    f.state.picked = join(f.root, 'D')
    mkdirSync(f.state.picked)
    f.setup({ platform })
    assert.equal((await f.invoke('data-location:get')).dir, f.userData)
    assert.equal(await f.failure(f.invoke('data-location:pick')), ErrorCode.invalidRequest, '不弹选择框')
    assert.equal(await f.failure(f.invoke('data-location:apply', 'any-token', false, false)), ErrorCode.invalidRequest)
    assert.equal(f.record(), null, '不写待迁移任务')
    assert.deepEqual(f.calls, [])
  })
}

test('old data is removed only after the data keys open at the new location', async (t) => {
  const f = fixture(t, { custom: true, keysReadable: false })
  location.writeMarker(f.userData)
  location.writeMarker(f.defaultDir)
  writeFileSync(join(f.defaultDir, 'accounts.json'), '{}')
  location.writeLocationRecord(f.file, { version: 1, dataDir: f.userData, dataId: location.readMarker(f.userData).dataId, cleanup: [{ dir: f.defaultDir, for: f.userData }] })
  f.setup({ source: 'custom' })
  await waitFor(() => f.record().cleanup?.[0]?.error !== undefined)
  assert.ok(existsSync(join(f.defaultDir, 'accounts.json')), 'kept while the keys cannot be confirmed')
  const status = await f.invoke('data-location:get')
  assert.equal(status.cleanup.state, 'failed')
  assert.equal(status.cleanup.error, ErrorCode.credentialsLocked)

  const again = fixture(t, { custom: true, keysReadable: true })
  location.writeMarker(again.userData)
  location.writeMarker(again.defaultDir)
  writeFileSync(join(again.defaultDir, 'accounts.json'), '{}')
  location.writeLocationRecord(again.file, { version: 1, dataDir: again.userData, cleanup: [{ dir: again.defaultDir, for: again.userData }] })
  again.setup({ source: 'custom' })
  await waitFor(() => again.record().cleanup === undefined)
  assert.equal(existsSync(again.defaultDir), false, '旧的默认文件夹整个删掉；位置记录在它外面')
  assert.equal(again.record().dataDir, again.userData)
  assert.equal((await again.invoke('data-location:get')).cleanup, null)
})

test('old data registered for another destination is kept and the registration dropped', async (t) => {
  // 迁到 E 时登记了删 D；E 不可用后从恢复界面改用了当前位置：此时删 D 可能删掉唯一一份数据
  const f = fixture(t, { custom: true })
  location.writeMarker(f.userData)
  const old = join(f.root, 'Old', 'MonkeyAI')
  mkdirSync(old, { recursive: true })
  location.writeMarker(old)
  location.writeLocationRecord(f.file, { version: 1, dataDir: f.userData, cleanup: [{ dir: old, for: join(f.root, 'E', 'MonkeyAI') }, { dir: f.userData, for: f.userData }] })
  f.setup({ source: 'custom' })
  await waitFor(() => f.record().cleanup === undefined)
  assert.ok(existsSync(old))
  assert.ok(existsSync(join(f.userData, 'accounts.json')))
})

test('confirming a move cancels the scheduled deletion of old data', async (t) => {
  const removed = []
  const f = fixture(t, { custom: true, removeOldData: async (task) => { removed.push(task.dir) } })
  location.writeMarker(f.userData)
  const drive = join(f.root, 'E')
  mkdirSync(drive)
  f.state.picked = drive
  location.writeLocationRecord(f.file, { version: 1, dataDir: f.userData, cleanup: [{ dir: f.defaultDir, for: f.userData }] })
  f.setup({ source: 'custom', cleanupDelayMs: 200 })
  const plan = await f.invoke('data-location:pick')
  await f.invoke('data-location:apply', plan.token, false, false)
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.deepEqual(removed, [], '退出期间不开始删除，免得删到马上要切过去的目录')
  assert.deepEqual(f.record().cleanup, [{ dir: f.defaultDir, for: f.userData }])
  assert.ok(f.record().pending)
})

test('moving to an old location while its data is being deleted is refused', async (t) => {
  let release
  const deleting = new Promise((resolve) => { release = resolve })
  const f = fixture(t, { custom: true, removeOldData: () => deleting })
  location.writeMarker(f.userData)
  location.writeMarker(f.defaultDir)
  writeFileSync(join(f.defaultDir, 'accounts.json'), '{}')
  location.writeLocationRecord(f.file, { version: 1, dataDir: f.userData, cleanup: [{ dir: f.defaultDir, for: f.userData }] })
  f.setup({ source: 'custom' })
  await settle()
  assert.equal((await f.invoke('data-location:get')).cleanup.state, 'running')
  // 在选择框里选回默认位置：那里的旧数据还在、正被删除
  f.state.picked = f.defaultDir
  const plan = await f.invoke('data-location:pick')
  assert.equal(plan.mode, 'adopt')
  const refused = await f.failure(f.invoke('data-location:apply', plan.token, false, false))
  // 先让后台删除收尾再断言，免得它在临时目录删掉之后还往里写记录
  release()
  await waitFor(() => f.record().cleanup === undefined)
  assert.equal(refused, ErrorCode.dataLocationBusy)
  assert.deepEqual(f.calls, [])
})

test('the leftovers of a failed migration are removed once on the next start', async (t) => {
  const f = fixture(t)
  const created = join(f.root, 'D', 'MonkeyAI')
  const existing = join(f.root, 'E', 'MonkeyAI')
  mkdirSync(join(created, '.migration', 'shell', 'Cache'), { recursive: true })
  mkdirSync(join(existing, '.migration', 'shell'), { recursive: true })
  location.writeLocationRecord(f.file, { version: 1, discard: [{ dir: created, created: true }, { dir: existing, created: false }], lastResult: { ok: false, code: ErrorCode.dataLocationCancelled, from: f.userData, to: created, finishedAt: new Date().toISOString() } })
  f.setup()
  await waitFor(() => f.record().discard === undefined)
  assert.equal(existsSync(created), false, 'a folder created by that migration goes away once empty')
  assert.deepEqual(readdirSync(existing), [], 'a folder that existed before keeps existing')
  assert.equal((await f.invoke('data-location:get')).lastResult.code, ErrorCode.dataLocationCancelled, 'the failure stays visible')

  // 只收一次：之后用户在同一路径建的文件夹，下次启动不会再被删
  mkdirSync(created)
  f.setup()
  await settle()
  assert.ok(existsSync(created))
})

test('a half copy whose rollback did not finish is cleared on the next start, leaving files that are not its own', async (t) => {
  const f = fixture(t)
  // 挪到一半：accounts.json 已挪到根下、记在未完成标识里，其余还在暂存目录
  const halfCopy = (dir, extra = []) => {
    mkdirSync(join(dir, '.migration', 'shell'), { recursive: true })
    mkdirSync(join(dir, '.migration', 'copy', 'profiles', 'u1'), { recursive: true })
    writeFileSync(join(dir, '.migration', 'copy', 'Local State'), '{}')
    location.writeIncomplete(dir, { id: 'p1', promoted: ['accounts.json'] })
    writeFileSync(join(dir, 'accounts.json'), '{}')
    for (const name of extra) writeFileSync(join(dir, name), 'mine')
  }
  const clean = join(f.root, 'D', 'MonkeyAI')
  const shared = join(f.root, 'E', 'MonkeyAI')
  halfCopy(clean)
  // 用户的文件，和名字跟数据目录里一样、但没记在标识里的条目
  halfCopy(shared, ['notes.txt', 'Local State'])
  location.writeLocationRecord(f.file, { version: 1, discard: [{ dir: clean, created: true }, { dir: shared, created: true }] })
  f.setup()
  await waitFor(() => f.record().discard === undefined)
  assert.equal(existsSync(clean), false, '清空后连那次建的目录一起收掉')
  assert.deepEqual(readdirSync(shared).sort(), [location.INCOMPLETE_FILE, 'Local State', 'notes.txt'].sort(), '用户的东西不动；还剩不归迁移所有的东西时未完成标识也留着')
  assert.equal(readFileSync(join(shared, 'Local State'), 'utf8'), 'mine')
  assert.equal(location.looksLikeData(shared), false)
})

test('startup cleanups never remove the data folder in use or anything containing it', async (t) => {
  // 从恢复界面指到了恢复用临时目录里的一份数据（现在会被拒绝；这里直接写记录模拟旧版本留下的状态）：正常启动后不能把它删掉
  const f = fixture(t, { custom: true })
  location.writeMarker(f.userData)
  const recoveryDir = join(f.userData, '..')
  location.writeLocationRecord(f.file, { version: 1, dataDir: f.userData, discard: [{ dir: recoveryDir, created: true }] })
  f.setup({ source: 'custom', recoveryDir })
  await waitFor(() => f.record().discard === undefined)
  await settle()
  assert.ok(existsSync(join(f.userData, 'accounts.json')), '当前数据还在')
  assert.ok(existsSync(join(f.userData, 'profiles', 'u1', 'auth.json')))
  assert.ok(f.logs.some((line) => line.includes('inside the recovery folder')))
})

test('an incomplete mark is kept when the copy it marks was never finished', async (t) => {
  // 没有数据目录标识（复制、挪到位都做完才写）：不能凭启动在上面就把它认成完整数据，也不给它补标识
  const f = fixture(t)
  writeFileSync(join(f.userData, location.INCOMPLETE_FILE), JSON.stringify({ id: 'p1', promoted: ['accounts.json'] }))
  f.setup()
  assert.ok(existsSync(join(f.userData, location.INCOMPLETE_FILE)))
  assert.equal(location.readMarker(f.userData), null)
  assert.equal(location.looksLikeData(f.userData), false)
})

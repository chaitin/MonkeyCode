/**
 * [INPUT]: 依赖 data-location 与 data-transfer 的源码和临时目录。
 * [OUTPUT]: 验证启动解析、目标与已有数据的校验、内容归属、统计、复制核对、经暂存目录迁移的结果与回滚、半截副本清理，以及旧数据删除的安全检查与删除中标识。
 * [POS]: 自定义数据存储位置的纯逻辑测试；不启动 Electron。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ErrorCode, errorCode } from '@monkeyai/protocol'
import {
  canonicalPath,
  checkExistingData,
  chooseTarget,
  DELETING_FILE,
  INCOMPLETE_FILE,
  insidePath,
  locationPaths,
  looksLikeData,
  MARKER_FILE,
  measureDataDir,
  migrationShellDir,
  readLocationRecord,
  readMarker,
  reservedLocations,
  resolveStartup,
  samePath,
  skippedInTransfer,
  stagingDir,
  writeIncomplete,
  writeLocationRecord,
  writeMarker,
} from '../src/main/data-location.ts'
import { clearPartialCopy, copyDataDir, performMigration, removeOldData, removeTree } from '../src/main/data-transfer.ts'

const posixUser = process.platform !== 'win32' && process.getuid?.() !== 0
// macOS 上用不可变标志模拟 Windows 上被占用、删不掉的文件；chmod 拦不住属主，removeTree 会先把权限加回来
const lockable = process.platform === 'darwin'
const lock = (path) => execFileSync('chflags', ['uchg', path])
const unlock = (path) => execFileSync('chflags', ['nouchg', path])

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-data-location-'))
  t.after(() => {
    // 测试里可能留下只读目录：先放开权限再删
    if (process.platform !== 'win32') for (const dir of readonlyDirs.splice(0)) if (existsSync(dir)) chmodSync(dir, 0o755)
    rmSync(root, { recursive: true, force: true })
  })
  const appData = join(root, 'AppData')
  const defaultDir = join(appData, 'MonkeyAI')
  mkdirSync(defaultDir, { recursive: true })
  const paths = locationPaths({ platform: process.platform, localAppData: join(root, 'LocalAppData'), appData, name: 'MonkeyAI' })
  // Windows 上位置记录在 %LOCALAPPDATA%\MonkeyAI 下，与上面建好的 AppData 不是同一个目录；
  // 测试直接写这个文件，所以要把它的父目录建出来（产品代码自己会 mkdir，测试不会）。
  mkdirSync(dirname(paths.file), { recursive: true })
  return { root, defaultDir, ...paths, startup: { defaultDir, ...paths }, migration: { defaultDir, locationFile: paths.file } }
}
const readonlyDirs = []

function write(path, content = 'x') {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
}

/** 一份像样的数据目录：账号、会话、内嵌浏览器分区，再加上应该被跳过的缓存与锁 */
function seedData(dir) {
  write(join(dir, 'accounts.json'), '{"accounts":[]}')
  write(join(dir, 'Local State'), '{"os_crypt":{}}')
  write(join(dir, 'prefs.json'), '{"locale":"zh-CN"}')
  write(join(dir, 'profiles', 'u1', 'auth.json'), '{"loggedIn":true}')
  write(join(dir, 'profiles', 'u1', 'workspaces', 'chat-1', 'report.md'), '# report\n'.repeat(100))
  write(join(dir, 'Partitions', 'u1', 'Cookies'), 'cookies')
  write(join(dir, 'Partitions', 'u1', 'Cache', 'data_0'), 'cache'.repeat(1000))
  write(join(dir, 'Cache', 'data_1'), 'cache'.repeat(1000))
  write(join(dir, 'Crashpad', 'settings.dat'), 'crash')
  write(join(dir, 'SingletonLock'), 'lock')
  writeMarker(dir)
}

const pendingCopy = (from, to, extra = {}) => ({ id: 'p1', from, to, mode: 'copy', createdTarget: true, deleteSource: false, createdAt: new Date().toISOString(), ...extra })

/** 上次迁移没复制完：复制的内容还在暂存目录里，根下只有未完成标识；promoted 是已经挪到根下、记在标识里的条目 */
function halfCopy(to, staged = {}, promoted = []) {
  writeIncomplete(to, { id: 'earlier', promoted })
  for (const [path, content] of Object.entries(staged)) write(join(stagingDir(to), path), content)
  for (const name of promoted) write(join(to, name), '{}')
}

test('the location record lives outside every data folder', (t) => {
  const { defaultDir, file, recoveryDir } = sandbox(t)
  assert.equal(insidePath(defaultDir, file), false, '删掉旧数据文件夹不会带走位置记录')
  assert.equal(insidePath(defaultDir, recoveryDir), false)

  // Windows：%LOCALAPPDATA% 下应用自己的文件夹，不随漫游配置文件同步，也不平铺在 %LOCALAPPDATA% 根下
  const local = join('C:', 'Users', 'u', 'AppData', 'Local')
  const roaming = join('C:', 'Users', 'u', 'AppData', 'Roaming')
  assert.deepEqual(locationPaths({ platform: 'win32', localAppData: local, appData: roaming, name: 'MonkeyAI' }), {
    file: join(local, 'MonkeyAI', 'data-location.json'),
    recoveryDir: join(local, 'MonkeyAI', 'recovery'),
  })
  assert.deepEqual(locationPaths({ platform: 'win32', localAppData: local, appData: roaming, name: 'MonkeyAI Dev' }).file, join(local, 'MonkeyAI Dev', 'data-location.json'))
  // 其他平台应用数据目录下的同名目录就是默认数据目录：放在它旁边
  assert.deepEqual(locationPaths({ platform: 'darwin', appData: '/Users/u/Library/Application Support', name: 'MonkeyAI' }), {
    file: join('/Users/u/Library/Application Support', 'MonkeyAI.location.json'),
    recoveryDir: join('/Users/u/Library/Application Support', 'MonkeyAI.recovery'),
  })
  assert.equal(locationPaths({ platform: 'win32', appData: roaming, name: 'MonkeyAI' }).file, join(roaming, 'MonkeyAI.location.json'), '缺少 LOCALAPPDATA 时退回应用数据目录旁边')
})

test('startup uses the env override, then the default location when no record exists', (t) => {
  const { defaultDir, startup } = sandbox(t)
  assert.deepEqual(resolveStartup({ ...startup, env: '/tmp/isolated' }), { kind: 'env', userData: '/tmp/isolated' })
  assert.deepEqual(resolveStartup(startup), { kind: 'normal', userData: defaultDir, source: 'default', record: null })
})

test('startup follows a custom location only when its marker matches', (t) => {
  const { root, file, recoveryDir, startup } = sandbox(t)
  const dataDir = join(root, 'D', 'MonkeyAI')
  mkdirSync(dataDir, { recursive: true })
  const marker = writeMarker(dataDir)
  writeLocationRecord(file, { version: 1, dataDir, dataId: marker.dataId })
  const normal = resolveStartup(startup)
  assert.equal(normal.kind, 'normal')
  assert.equal(normal.userData, dataDir)
  assert.equal(normal.source, 'custom')

  writeMarker(dataDir, 'someone-else')
  const mismatch = resolveStartup(startup)
  assert.equal(mismatch.kind, 'recover')
  assert.equal(mismatch.reason, 'mismatch')
  assert.equal(mismatch.userData, recoveryDir, 'recovery runs from a private folder next to the location record')
})

test('a missing custom location is never recreated as an empty data folder', (t) => {
  const { root, file, startup } = sandbox(t)
  const dataDir = join(root, 'USB', 'MonkeyAI')
  writeLocationRecord(file, { version: 1, dataDir, dataId: 'abc' })
  const result = resolveStartup(startup)
  assert.equal(result.kind, 'recover')
  assert.equal(result.reason, 'missing')
  assert.equal(result.dataDir, dataDir)
  assert.equal(existsSync(dataDir), false)
  assert.ok(existsSync(result.userData))
})

test('startup never runs on a half-deleted folder: a custom one goes to recovery, the default one is set aside', async (t) => {
  const { root, defaultDir, file, startup } = sandbox(t)
  const custom = join(root, 'D', 'MonkeyAI')
  seedData(custom)
  write(join(custom, DELETING_FILE), join(root, 'E', 'MonkeyAI'))
  writeLocationRecord(file, { version: 1, dataDir: custom, dataId: readMarker(custom).dataId })
  const recovered = resolveStartup(startup)
  assert.equal(recovered.kind, 'recover', '标识还在也不能用')
  assert.equal(recovered.reason, 'deleting')
  assert.equal(recovered.dataDir, custom)

  // 迁到 D 时选了删除默认位置，删到一半失败；之后 D 不可用，在恢复界面改用了默认位置
  seedData(defaultDir)
  write(join(defaultDir, DELETING_FILE), custom)
  writeLocationRecord(file, { version: 1, cleanup: [{ dir: defaultDir, for: custom }] })
  const fresh = resolveStartup(startup)
  assert.equal(fresh.kind, 'normal')
  assert.equal(fresh.userData, defaultDir)
  assert.equal(existsSync(defaultDir), false, 'Chromium 在 ready 时建一份新的')
  const { record } = readLocationRecord(file)
  assert.deepEqual(fresh.record, record)
  assert.equal(record.cleanup.length, 1, '原来那条登记换成挪开后的目录')
  const [task] = record.cleanup
  assert.equal(task.for, defaultDir)
  assert.ok(task.dir.startsWith(`${defaultDir}.deleting-`))
  assert.equal(readFileSync(join(task.dir, DELETING_FILE), 'utf8'), custom)
  // 新的默认位置正常启动后接着删
  mkdirSync(defaultDir)
  await removeOldData(task, { currentDir: defaultDir }, 1)
  assert.equal(existsSync(task.dir), false)
})

test('a half-deleted default folder that cannot be set aside is never started on', { skip: !posixUser }, (t) => {
  const { root, defaultDir } = sandbox(t)
  // 位置记录写得进去、默认位置所在目录改不了名（相当于里面的文件正被别的程序占用）
  const startup = { defaultDir, file: join(root, 'Local', 'data-location.json'), recoveryDir: join(root, 'Local', 'recovery') }
  seedData(defaultDir)
  // 账号索引和 Local State 已经删掉，剩下的加密凭据解不开
  rmSync(join(defaultDir, 'accounts.json'))
  rmSync(join(defaultDir, 'Local State'))
  write(join(defaultDir, DELETING_FILE), '/elsewhere')
  chmodSync(join(defaultDir, '..'), 0o555)
  let blocked
  try {
    blocked = resolveStartup(startup)
  } finally {
    chmodSync(join(defaultDir, '..'), 0o755)
  }
  assert.equal(blocked.kind, 'recover', '不在已知残缺的数据上启动')
  assert.equal(blocked.reason, 'deleting')
  assert.equal(blocked.dataDir, defaultDir)
  assert.ok(existsSync(join(defaultDir, DELETING_FILE)), '删除中标识留着')
  assert.ok(existsSync(join(defaultDir, 'profiles')))

  // 占用解除后在恢复界面重试：挪开成功，从一份新数据开始
  const retried = resolveStartup(startup)
  assert.equal(retried.kind, 'normal')
  assert.equal(retried.userData, defaultDir)
  assert.equal(existsSync(defaultDir), false)
  assert.ok(retried.record.cleanup.some((task) => task.dir.startsWith(`${defaultDir}.deleting-`) && existsSync(join(task.dir, DELETING_FILE))))
})

test('an unfinished copy at the default location is set aside instead of being started on', async (t) => {
  const { defaultDir, file, startup } = sandbox(t)
  // 迁回默认位置失败、回滚也没删干净：账号索引已经挪到根下，Local State 还没有；之后原位置不可用，在恢复界面改用了默认位置
  halfCopy(defaultDir, { 'Local State': '{}' }, ['accounts.json', 'profiles'])
  writeLocationRecord(file, { version: 1, discard: [{ dir: defaultDir, created: false }] })
  const result = resolveStartup(startup)
  assert.equal(result.kind, 'normal')
  assert.equal(existsSync(defaultDir), false, '从一份新数据开始，不在半截副本上启动')
  const [task] = readLocationRecord(file).record.cleanup
  assert.equal(task.for, defaultDir)
  assert.ok(existsSync(join(task.dir, DELETING_FILE)), '挪开的半截副本标为删除中，之后接着删')
  mkdirSync(defaultDir)
  await removeOldData(task, { currentDir: defaultDir }, 1)
  assert.equal(existsSync(task.dir), false)

  // 已经复制完整、只差删掉未完成标识的那份（数据目录标识在）：照常启动
  const other = sandbox(t)
  seedData(other.defaultDir)
  write(join(other.defaultDir, INCOMPLETE_FILE), JSON.stringify({ id: 'done', promoted: [] }))
  writeLocationRecord(other.file, { version: 1, dataId: readMarker(other.defaultDir).dataId })
  assert.equal(resolveStartup(other.startup).kind, 'normal')
  assert.ok(existsSync(join(other.defaultDir, 'accounts.json')))
})

test('choosing a data folder in recovery applies the same boundaries as settings', (t) => {
  const { root, recoveryDir } = sandbox(t)
  const reserved = reservedLocations({ exe: join(root, 'Programs', 'MonkeyAI', 'MonkeyAI.exe'), temp: join(root, 'Temp'), platform: 'win32', locationFile: join(root, 'Local', 'data-location.json'), recoveryDir })
  const code = (dir) => { try { checkExistingData(dir, reserved); return null } catch (error) { return errorCode(error) } }
  // 恢复用的临时目录里的数据：下次正常启动连它一起删掉
  const insideRecovery = join(recoveryDir, 'restored-data')
  seedData(insideRecovery)
  assert.equal(code(insideRecovery), ErrorCode.dataLocationReserved)
  const insideInstall = join(root, 'Programs', 'MonkeyAI', 'data')
  seedData(insideInstall)
  assert.equal(code(insideInstall), ErrorCode.dataLocationReserved)
  const plain = join(root, 'Documents')
  write(join(plain, 'thesis.docx'))
  assert.equal(code(plain), ErrorCode.dataLocationNotData)
  const deleting = join(root, 'Old', 'MonkeyAI')
  seedData(deleting)
  write(join(deleting, DELETING_FILE), '/elsewhere')
  assert.equal(code(deleting), ErrorCode.dataLocationBusy)
  const good = join(root, 'D', 'MonkeyAI')
  seedData(good)
  assert.equal(code(good), null)
})

test('existing data that cannot be written is refused before switching to it', { skip: !posixUser }, (t) => {
  const { root, defaultDir, recoveryDir } = sandbox(t)
  const old = join(root, 'D', 'MonkeyAI')
  seedData(old)
  chmodSync(old, 0o555)
  readonlyDirs.push(old)
  const context = { currentDir: defaultDir, defaultDir, folderName: 'MonkeyAI', reserved: [] }
  assert.throws(() => chooseTarget(old, context), (error) => errorCode(error) === ErrorCode.dataLocationNotWritable, '切过去之后应用就用不了')
  assert.throws(() => checkExistingData(old, [recoveryDir]), (error) => errorCode(error) === ErrorCode.dataLocationNotWritable)
})

test('an unreadable location record stops startup instead of guessing', (t) => {
  const { file, startup } = sandbox(t)
  writeFileSync(file, '{"version":1,"dataDir":"relative/path"}')
  assert.equal(resolveStartup(startup).reason, 'invalid')
  writeFileSync(file, '{not json')
  assert.equal(resolveStartup(startup).reason, 'invalid')
})

test('malformed cleanup and leftover entries are dropped instead of invalidating the record', (t) => {
  const { file } = sandbox(t)
  writeFileSync(file, JSON.stringify({ version: 1, dataDir: '/data/MonkeyAI', cleanup: [{ dir: '/old', keep: [] }, { dir: '/older', for: '/data/MonkeyAI' }], discard: [{ dir: 'relative' }] }))
  const { record, invalid } = readLocationRecord(file)
  assert.equal(invalid, false)
  assert.equal(record.dataDir, '/data/MonkeyAI')
  assert.deepEqual(record.cleanup, [{ dir: '/older', for: '/data/MonkeyAI' }], '缺少目的地的待删项丢掉：宁可留着旧数据')
  assert.equal(record.discard, undefined)
})

test('a pending migration starts migration mode from a shell directory inside the target', (t) => {
  const { root, defaultDir, file, startup } = sandbox(t)
  const to = join(root, 'D', 'MonkeyAI')
  mkdirSync(to, { recursive: true })
  const pending = pendingCopy(defaultDir, to, { pid: 4242 })
  writeLocationRecord(file, { version: 1, pending })
  const result = resolveStartup(startup)
  assert.equal(result.kind, 'migrate')
  assert.equal(result.userData, migrationShellDir(to))
  assert.ok(existsSync(result.userData))
  assert.deepEqual(result.pending, pending)
})

test('a pending migration whose target vanished is dropped and the old location is kept', (t) => {
  const { root, defaultDir, file, startup } = sandbox(t)
  const to = join(root, 'USB', 'MonkeyAI')
  writeLocationRecord(file, { version: 1, pending: pendingCopy(defaultDir, to) })
  const result = resolveStartup(startup)
  assert.equal(result.kind, 'normal')
  assert.equal(result.userData, defaultDir)
  const { record } = readLocationRecord(file)
  assert.equal(record.pending, undefined)
  assert.equal(record.lastResult.code, ErrorCode.dataLocationUnavailable)
})

test('a target that exists but cannot be written is given up instead of blocking every start', { skip: !posixUser }, (t) => {
  const { root, defaultDir, file, startup } = sandbox(t)
  const to = join(root, 'ReadOnly', 'MonkeyAI')
  mkdirSync(to, { recursive: true })
  writeLocationRecord(file, { version: 1, pending: pendingCopy(defaultDir, to) })
  chmodSync(to, 0o555)
  let result
  try {
    result = resolveStartup(startup)
  } finally {
    chmodSync(to, 0o755)
  }
  assert.equal(result.kind, 'normal')
  assert.equal(readLocationRecord(file).record.lastResult.code, ErrorCode.dataLocationUnavailable)
})

test('choosing a folder creates a named subfolder, adopts existing data and rejects unsafe targets', (t) => {
  const { root, defaultDir } = sandbox(t)
  const context = { currentDir: defaultDir, defaultDir, folderName: 'MonkeyAI', reserved: [join(root, 'Programs')] }
  const drive = join(root, 'D')
  mkdirSync(drive, { recursive: true })
  assert.deepEqual(chooseTarget(drive, context), { target: join(drive, 'MonkeyAI'), mode: 'copy' })

  const existing = join(root, 'E', 'MonkeyAI')
  mkdirSync(existing, { recursive: true })
  writeMarker(existing)
  assert.deepEqual(chooseTarget(join(root, 'E'), context), { target: existing, mode: 'adopt' })
  assert.deepEqual(chooseTarget(existing, context), { target: existing, mode: 'adopt' })

  const code = (fn) => { try { fn(); return null } catch (error) { return errorCode(error) } }
  assert.equal(code(() => chooseTarget(defaultDir, context)), ErrorCode.dataLocationUnchanged)
  mkdirSync(join(defaultDir, 'inner'), { recursive: true })
  assert.equal(code(() => chooseTarget(join(defaultDir, 'inner'), context)), ErrorCode.dataLocationNested)
  mkdirSync(join(defaultDir, '..cache'), { recursive: true })
  assert.equal(code(() => chooseTarget(join(defaultDir, '..cache'), context)), ErrorCode.dataLocationNested, '名字以 .. 开头的子目录也算嵌套')
  mkdirSync(join(root, 'Programs', 'MonkeyAI-app'), { recursive: true })
  assert.equal(code(() => chooseTarget(join(root, 'Programs', 'MonkeyAI-app'), context)), ErrorCode.dataLocationReserved)
  write(join(root, 'F', 'MonkeyAI', 'notes.txt'))
  assert.equal(code(() => chooseTarget(join(root, 'F'), context)), ErrorCode.dataLocationNotEmpty)
  assert.equal(code(() => chooseTarget('relative', context)), ErrorCode.invalidPath)
})

test('an alias of the current folder is still recognised as nested', { skip: process.platform === 'win32' }, (t) => {
  const { root, defaultDir } = sandbox(t)
  const alias = join(root, 'alias')
  symlinkSync(defaultDir, alias)
  mkdirSync(join(defaultDir, 'profiles'), { recursive: true })
  const context = { currentDir: defaultDir, defaultDir, folderName: 'MonkeyAI', reserved: [] }
  assert.throws(() => chooseTarget(join(alias, 'profiles'), context), (error) => errorCode(error) === ErrorCode.dataLocationNested)
  assert.equal(samePath(alias, defaultDir), true)
  assert.equal(canonicalPath(join(alias, 'not-yet', 'MonkeyAI')), join(canonicalPath(defaultDir), 'not-yet', 'MonkeyAI'))
})

test('the location record and the recovery folder can never end up inside a data folder', (t) => {
  const { root, defaultDir } = sandbox(t)
  // Windows 的布局：位置记录在 %LOCALAPPDATA%\MonkeyAI\ 里；第一次迁移时它还不存在
  const local = join(root, 'Local')
  mkdirSync(local, { recursive: true })
  const windowsPaths = locationPaths({ platform: 'win32', localAppData: local, appData: join(root, 'Roaming'), name: 'MonkeyAI' })
  const context = { currentDir: defaultDir, defaultDir, folderName: 'MonkeyAI', reserved: [windowsPaths.file, windowsPaths.recoveryDir] }
  assert.throws(() => chooseTarget(local, context), (error) => errorCode(error) === ErrorCode.dataLocationReserved, '选 %LOCALAPPDATA% 时目标正好是位置记录所在的文件夹')
  // 恢复用的临时目录每次正常启动都会删掉
  mkdirSync(windowsPaths.recoveryDir, { recursive: true })
  assert.throws(() => chooseTarget(windowsPaths.recoveryDir, context), (error) => errorCode(error) === ErrorCode.dataLocationReserved)

  // 其他平台的记录在默认数据目录旁边：迁回默认位置不受影响
  const otherPaths = locationPaths({ platform: 'linux', appData: join(defaultDir, '..'), name: 'MonkeyAI' })
  const current = join(root, 'D', 'MonkeyAI')
  mkdirSync(current, { recursive: true })
  assert.deepEqual(chooseTarget(defaultDir, { currentDir: current, defaultDir, folderName: 'MonkeyAI', reserved: [otherPaths.file, otherPaths.recoveryDir] }), { target: defaultDir, mode: 'copy' })
})

test('an empty folder the user already named MonkeyAI is used as it is', (t) => {
  const { root, defaultDir } = sandbox(t)
  seedData(defaultDir)
  const context = { currentDir: defaultDir, defaultDir, folderName: 'MonkeyAI', reserved: [] }
  const prepared = join(root, 'D', 'MonkeyAI')
  write(join(prepared, 'desktop.ini'))
  assert.deepEqual(chooseTarget(prepared, context), { target: prepared, mode: 'copy' }, '不变成 MonkeyAI\\MonkeyAI')
  const lower = join(root, 'E', 'monkeyai')
  mkdirSync(lower, { recursive: true })
  assert.deepEqual(chooseTarget(lower, context), { target: lower, mode: 'copy' })
  const partial = join(root, 'G', 'MonkeyAI')
  halfCopy(partial, { 'accounts.json': '{}' })
  assert.deepEqual(chooseTarget(partial, context), { target: partial, mode: 'copy' }, '之前没复制完的副本接着用')
  // 同名但放着用户自己的东西：照旧在里面建子目录
  const used = join(root, 'F', 'MonkeyAI')
  write(join(used, 'notes.txt'))
  assert.deepEqual(chooseTarget(used, context), { target: join(used, 'MonkeyAI'), mode: 'copy' })
})

test('checking whether a new folder can be written leaves nothing behind', { skip: !posixUser }, (t) => {
  const { root, defaultDir } = sandbox(t)
  const context = { currentDir: defaultDir, defaultDir, folderName: 'MonkeyAI', reserved: [] }
  const drive = join(root, 'D')
  mkdirSync(drive)
  assert.deepEqual(chooseTarget(drive, context), { target: join(drive, 'MonkeyAI'), mode: 'copy' })
  assert.deepEqual(readdirSync(drive), [], '试写用的临时文件夹删掉了，目标也没有提前建出来')
  chmodSync(drive, 0o555)
  try {
    assert.throws(() => chooseTarget(drive, context), (error) => errorCode(error) === ErrorCode.dataLocationNotWritable)
  } finally {
    chmodSync(drive, 0o755)
  }
})

test('system clutter and a half-finished copy do not block reusing a folder, but other files do', (t) => {
  const { root, defaultDir } = sandbox(t)
  seedData(defaultDir)
  const context = { currentDir: defaultDir, defaultDir, folderName: 'MonkeyAI', reserved: [] }
  const tidy = join(root, 'G', 'MonkeyAI')
  write(join(tidy, '.DS_Store'))
  write(join(tidy, 'Thumbs.db'))
  assert.deepEqual(chooseTarget(join(root, 'G'), context), { target: tidy, mode: 'copy' })

  // 迁移中断留下的半截副本：账号索引和 Local State 已经挪到根下、记在未完成标识里，其余还在暂存目录
  const partial = join(root, 'H', 'MonkeyAI')
  halfCopy(partial, { 'profiles/u1/auth.json': '{}' }, ['accounts.json', 'Local State'])
  assert.equal(looksLikeData(partial), false)
  assert.deepEqual(chooseTarget(join(root, 'H'), context), { target: partial, mode: 'copy' })
  // 半截副本旁边夹着用户自己的文件：不能清掉重来
  write(join(partial, 'notes.txt'), 'mine')
  assert.throws(() => chooseTarget(join(root, 'H'), context), (error) => errorCode(error) === ErrorCode.dataLocationNotEmpty)
  // 名字和数据目录里一样、但没记在标识里的，同样是用户的
  rmSync(join(partial, 'notes.txt'))
  write(join(partial, 'profiles', 'u1', 'notes.txt'), 'mine')
  assert.throws(() => chooseTarget(join(root, 'H'), context), (error) => errorCode(error) === ErrorCode.dataLocationNotEmpty)
})

test('moving back to the default location targets it directly', (t) => {
  const { root, defaultDir } = sandbox(t)
  const current = join(root, 'D', 'MonkeyAI')
  mkdirSync(current, { recursive: true })
  const context = { currentDir: current, defaultDir, folderName: 'MonkeyAI', reserved: [] }
  assert.deepEqual(chooseTarget(defaultDir, context), { target: defaultDir, mode: 'copy' })
  seedData(defaultDir)
  assert.deepEqual(chooseTarget(defaultDir, context), { target: defaultDir, mode: 'adopt' })
})

test('transfer skips regenerable caches, locks and the markers', () => {
  assert.equal(skippedInTransfer(['Cache']), true)
  assert.equal(skippedInTransfer(['Partitions', 'u1', 'Code Cache']), true)
  assert.equal(skippedInTransfer(['Partitions', 'u1', 'Cookies']), false)
  assert.equal(skippedInTransfer(['profiles', 'u1', 'Cache']), false, 'only Chromium cache locations are skipped')
  assert.equal(skippedInTransfer([MARKER_FILE]), true)
  assert.equal(skippedInTransfer([INCOMPLETE_FILE]), true)
  assert.equal(skippedInTransfer(['Crashpad']), true)
  assert.equal(skippedInTransfer(['Local State']), false)
})

test('usage counts everything and separates what would be copied', async (t) => {
  const { root } = sandbox(t)
  const dir = join(root, 'data')
  seedData(dir)
  const usage = await measureDataDir(dir)
  const copied = ['accounts.json', 'Local State', 'prefs.json', 'profiles/u1/auth.json', 'profiles/u1/workspaces/chat-1/report.md', 'Partitions/u1/Cookies']
  assert.equal(usage.copyFiles, copied.length)
  assert.equal(usage.copyBytes, copied.reduce((sum, path) => sum + statSync(join(dir, path)).size, 0))
  assert.equal(usage.files, copied.length + 5, 'two caches, the crash folder, the lock and the marker are counted but not copied')
})

test('copying keeps contents, rebases links into the copied tree and verifies the result', { skip: process.platform === 'win32' }, async (t) => {
  const { root } = sandbox(t)
  const source = join(root, 'source')
  const target = join(root, 'target')
  seedData(source)
  const store = join(source, 'profiles', 'u1', 'workspaces', 'chat-1', 'node_modules', '.pnpm', 'pkg')
  write(join(store, 'index.js'), 'module.exports = 1')
  symlinkSync(store, join(source, 'profiles', 'u1', 'workspaces', 'chat-1', 'node_modules', 'pkg'))
  symlinkSync('../report.md', join(source, 'profiles', 'u1', 'workspaces', 'chat-1', 'node_modules', 'readme'))
  symlinkSync('/etc/hosts', join(source, 'profiles', 'u1', 'hosts'))
  mkdirSync(target)
  const progress = []
  const report = await copyDataDir(source, target, { onProgress: (value) => progress.push(value) })
  assert.deepEqual(report.skippedLinks, [])
  assert.equal(readFileSync(join(target, 'profiles', 'u1', 'workspaces', 'chat-1', 'report.md'), 'utf8'), '# report\n'.repeat(100))
  assert.equal(readFileSync(join(target, 'Partitions', 'u1', 'Cookies'), 'utf8'), 'cookies')
  for (const skipped of ['Cache', 'Crashpad', 'SingletonLock', MARKER_FILE, join('Partitions', 'u1', 'Cache')]) assert.equal(existsSync(join(target, skipped)), false, skipped)
  const nodeModules = join(target, 'profiles', 'u1', 'workspaces', 'chat-1', 'node_modules')
  assert.equal(readlinkSync(join(nodeModules, 'pkg')), join(nodeModules, '.pnpm', 'pkg'), 'absolute links into the tree follow the copy')
  assert.equal(readlinkSync(join(nodeModules, 'readme')), '../report.md', 'relative links stay relative')
  assert.equal(readlinkSync(join(target, 'profiles', 'u1', 'hosts')), '/etc/hosts', 'links outside the tree are kept')
  assert.ok(lstatSync(join(nodeModules, 'pkg')).isSymbolicLink())
  assert.equal(progress.at(-1).phase, 'verify')
})

test('read-only folders are copied with their contents and removed again', { skip: !posixUser }, async (t) => {
  const { root } = sandbox(t)
  const source = join(root, 'source')
  const target = join(root, 'target')
  seedData(source)
  // Go 的模块缓存就是这样：目录 0555，文件 0444
  const cache = join(source, 'profiles', 'u1', 'workspaces', 'chat-1', 'gomodcache', 'pkg@v1.0.0')
  write(join(cache, 'go.mod'), 'module pkg\n')
  chmodSync(join(cache, 'go.mod'), 0o444)
  chmodSync(cache, 0o555)
  readonlyDirs.push(cache)
  mkdirSync(target)
  await copyDataDir(source, target, { retryDelayMs: 1 })
  const copied = join(target, 'profiles', 'u1', 'workspaces', 'chat-1', 'gomodcache', 'pkg@v1.0.0')
  readonlyDirs.push(copied)
  assert.equal(readFileSync(join(copied, 'go.mod'), 'utf8'), 'module pkg\n')
  assert.equal(statSync(copied).mode & 0o777, 0o555, 'the original permissions come back after the copy')
  await removeTree(target, 1)
  assert.equal(existsSync(target), false)
  await removeTree(source, 1)
  assert.equal(existsSync(source), false)
})

test('copying stops when cancelled', async (t) => {
  const { root } = sandbox(t)
  const source = join(root, 'source')
  const target = join(root, 'target')
  seedData(source)
  mkdirSync(target)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(copyDataDir(source, target, { signal: controller.signal }), (error) => errorCode(error) === ErrorCode.dataLocationCancelled)
})

test('a successful copy switches the location and schedules the old data for removal once there', async (t) => {
  const { root, defaultDir, file, migration } = sandbox(t)
  seedData(defaultDir)
  const to = join(root, 'D', 'MonkeyAI')
  mkdirSync(join(to, '.migration', 'shell'), { recursive: true })
  const pending = pendingCopy(defaultDir, to, { deleteSource: true })
  const outcome = await performMigration(pending, { version: 1, pending }, migration, { retryDelayMs: 1 })
  assert.equal(outcome.error, undefined)
  const { record } = readLocationRecord(file)
  assert.equal(record.dataDir, to)
  assert.equal(record.dataId, readMarker(to).dataId)
  assert.notEqual(record.dataId, readMarker(defaultDir).dataId, 'the copy gets its own identity')
  assert.deepEqual(record.cleanup, [{ dir: defaultDir, for: to }])
  assert.equal(record.pending, undefined)
  assert.equal(record.lastResult.ok, true)
  assert.equal(existsSync(join(to, INCOMPLETE_FILE)), false)
  assert.equal(looksLikeData(to), true)
})

test('a failed copy keeps the old location, removes what was copied and remembers the leftovers', { skip: !posixUser }, async (t) => {
  const { root, defaultDir, file, migration } = sandbox(t)
  const from = join(root, 'D', 'MonkeyAI')
  seedData(from)
  const to = join(root, 'E', 'MonkeyAI')
  mkdirSync(join(to, '.migration', 'shell'), { recursive: true })
  // 上次迁移中途崩溃留下的半截副本（挪到一半）：先被清掉
  halfCopy(to, { 'profiles/u1/auth.json': '{}' }, ['accounts.json'])
  const before = { version: 1, dataDir: from, dataId: readMarker(from).dataId, discard: [{ dir: join(root, 'X'), created: true }] }
  const pending = pendingCopy(from, to)
  // 一个读不了的子目录让复制在中途失败
  chmodSync(join(from, 'profiles'), 0o000)
  const outcome = await performMigration(pending, { ...before, pending }, migration, { retryDelayMs: 1 })
  chmodSync(join(from, 'profiles'), 0o755)
  assert.equal(errorCode(outcome.error), ErrorCode.dataLocationCopyFailed)
  const { record } = readLocationRecord(file)
  assert.equal(record.dataDir, from)
  assert.equal(record.dataId, before.dataId)
  assert.equal(record.pending, undefined)
  assert.equal(record.lastResult.ok, false)
  assert.deepEqual(record.discard, [{ dir: join(root, 'X'), created: true }, { dir: to, created: true }], '其他目标的残留照旧留着')
  assert.deepEqual(readdirSync(to), ['.migration'])
  assert.deepEqual(readdirSync(join(to, '.migration')), ['shell'], '暂存目录整个收掉，迁移窗口的临时目录留给下次启动')
  assert.equal(existsSync(defaultDir), true)
})

test('links into the copied tree point at the final location once the copy is moved into place', { skip: process.platform === 'win32' }, async (t) => {
  const { root, defaultDir, migration } = sandbox(t)
  seedData(defaultDir)
  const modules = join(defaultDir, 'profiles', 'u1', 'workspaces', 'chat-1', 'node_modules')
  write(join(modules, '.pnpm', 'pkg', 'index.js'), 'module.exports = 1')
  symlinkSync(join(modules, '.pnpm', 'pkg'), join(modules, 'pkg'))
  const to = join(root, 'D', 'MonkeyAI')
  mkdirSync(to, { recursive: true })
  const outcome = await performMigration(pendingCopy(defaultDir, to), { version: 1 }, migration, { retryDelayMs: 1 })
  assert.equal(outcome.error, undefined)
  const copied = join(to, 'profiles', 'u1', 'workspaces', 'chat-1', 'node_modules')
  assert.equal(readlinkSync(join(copied, 'pkg')), join(copied, '.pnpm', 'pkg'), '不指向暂存目录')
  assert.equal(readFileSync(join(copied, 'pkg', 'index.js'), 'utf8'), 'module.exports = 1')
})

test('files put inside an interrupted copy are never deleted', async (t) => {
  const { root, migration } = sandbox(t)
  const from = join(root, 'D', 'MonkeyAI')
  seedData(from)
  // 中断后用户在目标的 profiles/u1/ 下放了自己的文件：复制的内容只在暂存目录里，根下的 profiles 不归迁移所有
  const to = join(root, 'E', 'MonkeyAI')
  halfCopy(to, { 'profiles/u1/auth.json': '{}' })
  write(join(to, 'profiles', 'u1', 'my-notes.txt'), 'mine')
  const outcome = await performMigration(pendingCopy(from, to), { version: 1, dataDir: from }, migration, { retryDelayMs: 1 })
  assert.equal(errorCode(outcome.error), ErrorCode.dataLocationNotEmpty)
  assert.equal(readFileSync(join(to, 'profiles', 'u1', 'my-notes.txt'), 'utf8'), 'mine')
  assert.ok(existsSync(join(stagingDir(to), 'profiles', 'u1', 'auth.json')), '校验没过时一个文件都不动')
})

test('a folder the user creates in the target while copying is never overwritten', async (t) => {
  const { root, migration } = sandbox(t)
  const from = join(root, 'D', 'MonkeyAI')
  seedData(from)
  const to = join(root, 'E', 'MonkeyAI')
  mkdirSync(to, { recursive: true })
  let added = false
  const outcome = await performMigration(pendingCopy(from, to), { version: 1, dataDir: from }, migration, {
    retryDelayMs: 1,
    // 复制进行中，用户在目标根下建了一个和数据目录里同名的文件夹
    onProgress: (progress) => {
      if (added || progress.phase !== 'copy') return
      added = true
      write(join(to, 'profiles', 'mine.txt'), 'mine')
    },
  })
  assert.equal(errorCode(outcome.error), ErrorCode.dataLocationNotEmpty)
  assert.deepEqual(readdirSync(join(to, 'profiles')), ['mine.txt'])
  assert.equal(existsSync(stagingDir(to)), false, '复制的内容都在暂存目录里，整个收掉')
  assert.equal(looksLikeData(to), false)
})

test('files put into the target after confirming stop the copy and are never deleted', async (t) => {
  const { root, file, migration } = sandbox(t)
  const from = join(root, 'D', 'MonkeyAI')
  seedData(from)
  const to = join(root, 'E', 'MonkeyAI')
  mkdirSync(join(to, '.migration', 'shell'), { recursive: true })
  // 确认之后、重启进入迁移之前，用户往目标里放了自己的文件，有的还和数据目录里的同名
  write(join(to, 'notes.txt'), 'mine')
  write(join(to, 'accounts.json'), 'mine too')
  const pending = pendingCopy(from, to)
  const outcome = await performMigration(pending, { version: 1, dataDir: from, dataId: readMarker(from).dataId, pending }, migration, { retryDelayMs: 1 })
  assert.equal(errorCode(outcome.error), ErrorCode.dataLocationNotEmpty)
  assert.equal(outcome.rollbackError, undefined)
  assert.deepEqual(readdirSync(to).sort(), ['.migration', 'accounts.json', 'notes.txt'])
  assert.equal(readFileSync(join(to, 'accounts.json'), 'utf8'), 'mine too')
  const { record } = readLocationRecord(file)
  assert.equal(record.dataDir, from)
  assert.deepEqual(record.discard, [{ dir: to, created: true }], '下次启动只收迁移窗口的临时目录')

  // 半截副本旁边多了用户的文件：同样一个都不动
  const partial = join(root, 'F', 'MonkeyAI')
  write(join(partial, INCOMPLETE_FILE), 'earlier')
  write(join(partial, 'accounts.json'), '{}')
  write(join(partial, 'notes.txt'), 'mine')
  const refused = await performMigration(pendingCopy(from, partial), { version: 1, dataDir: from }, migration, { retryDelayMs: 1 })
  assert.equal(errorCode(refused.error), ErrorCode.dataLocationNotEmpty)
  assert.deepEqual(readdirSync(partial).sort(), [INCOMPLETE_FILE, 'accounts.json', 'notes.txt'])
})

test('a target that became a link after confirming is refused without touching where it points', { skip: process.platform === 'win32' }, async (t) => {
  const { root, migration } = sandbox(t)
  const from = join(root, 'D', 'MonkeyAI')
  seedData(from)
  const documents = join(root, 'Documents')
  write(join(documents, 'thesis.docx'))
  const to = join(root, 'E', 'MonkeyAI')
  mkdirSync(join(root, 'E'))
  symlinkSync(documents, to)
  const outcome = await performMigration(pendingCopy(from, to), { version: 1, dataDir: from }, migration, { retryDelayMs: 1 })
  assert.equal(errorCode(outcome.error), ErrorCode.dataLocationNotEmpty)
  assert.deepEqual(readdirSync(documents), ['thesis.docx'])
})

test('a rollback that cannot finish leaves the half copy marked unfinished, and the next attempt clears it', { skip: !lockable }, async (t) => {
  const { root, file, migration } = sandbox(t)
  const from = join(root, 'D', 'MonkeyAI')
  seedData(from)
  // 上次迁移挪到一半留下的半截副本，根下已经挪过来的一个文件被占用删不掉：这次清理和回滚都会失败
  const to = join(root, 'E', 'MonkeyAI')
  halfCopy(to, { 'profiles/u1/auth.json': '{}' }, ['accounts.json', 'Local State', 'prefs.json'])
  lock(join(to, 'prefs.json'))
  let outcome
  try {
    outcome = await performMigration(pendingCopy(from, to), { version: 1, dataDir: from }, migration, { retryDelayMs: 1 })
    assert.ok(outcome.error)
    assert.ok(outcome.rollbackError)
    assert.equal(readLocationRecord(file).record.lastResult.code, ErrorCode.dataLocationCopyFailed)
    assert.equal(readLocationRecord(file).record.dataDir, from)
    assert.ok(existsSync(join(to, INCOMPLETE_FILE)), '未完成标识最后删，清理半途失败时它还在')
    assert.equal(looksLikeData(to), false)
    const context = { currentDir: from, defaultDir: join(root, 'AppData', 'MonkeyAI'), folderName: 'MonkeyAI', reserved: [] }
    assert.deepEqual(chooseTarget(join(root, 'E'), context), { target: to, mode: 'copy' }, '不会被当成已有数据直接使用')
    assert.deepEqual(readLocationRecord(file).record.discard, [{ dir: to, created: true }], '下次启动按标识里记下的范围接着清')
  } finally {
    unlock(join(to, 'prefs.json'))
  }
  await clearPartialCopy(to, 1)
  assert.deepEqual(readdirSync(to), ['.migration'])
  assert.deepEqual(readdirSync(join(to, '.migration')), [])
})

test('clearing a half copy removes only the staging folder and what it recorded, and keeps its mark while anything else is left', async (t) => {
  const { root } = sandbox(t)
  const to = join(root, 'E', 'MonkeyAI')
  // 挪到一半：accounts.json 已挪到根下、记在标识里，profiles 还在暂存目录
  halfCopy(to, { 'profiles/u1/auth.json': '{}' }, ['accounts.json'])
  // 用户放的文件，以及名字和数据目录里一样、但没记在标识里的条目
  write(join(to, 'notes.txt'), 'mine')
  write(join(to, 'Local State'), 'mine too')
  await clearPartialCopy(to, 1)
  assert.deepEqual(readdirSync(to).sort(), ['.migration', INCOMPLETE_FILE, 'Local State', 'notes.txt'].sort())
  assert.equal(readFileSync(join(to, 'Local State'), 'utf8'), 'mine too')
  assert.equal(existsSync(stagingDir(to)), false)
  assert.equal(looksLikeData(to), false, '还剩不归迁移所有的东西：未完成标识留着')

  // 用户的东西拿走以后再清：标识最后删
  rmSync(join(to, 'notes.txt'))
  rmSync(join(to, 'Local State'))
  await clearPartialCopy(to, 1)
  assert.deepEqual(readdirSync(to), ['.migration'])
})

test('names recorded in the unfinished mark cannot point outside the target', async (t) => {
  const { root } = sandbox(t)
  const to = join(root, 'E', 'MonkeyAI')
  const outside = join(root, 'E', 'precious')
  write(join(outside, 'thesis.docx'))
  write(join(to, INCOMPLETE_FILE), JSON.stringify({ id: 'x', promoted: ['../precious', '..', '.migration', 'a/b'] }))
  await clearPartialCopy(to, 1)
  assert.ok(existsSync(join(outside, 'thesis.docx')))
})

test('a verified copy whose location record cannot be written is copied again on the next start', { skip: !posixUser }, async (t) => {
  const { root, file, migration } = sandbox(t)
  const from = join(root, 'D', 'MonkeyAI')
  seedData(from)
  const to = join(root, 'E', 'MonkeyAI')
  mkdirSync(to, { recursive: true })
  const pending = pendingCopy(from, to)
  const requested = { version: 1, dataDir: from, dataId: readMarker(from).dataId, pending }
  writeLocationRecord(file, requested)
  // 迁移结束时位置记录所在目录写不进去（相当于系统盘又满了）
  chmodSync(join(file, '..'), 0o555)
  let outcome
  try {
    outcome = await performMigration(pending, requested, migration, { retryDelayMs: 1 })
  } finally {
    chmodSync(join(file, '..'), 0o755)
  }
  assert.ok(outcome.recordError, 'the caller must not relaunch into the same migration again')
  assert.equal(outcome.record.dataDir, to)
  assert.equal(readFileSync(join(to, 'accounts.json'), 'utf8'), '{"accounts":[]}', '核对过的副本不删')
  assert.ok(existsSync(join(to, INCOMPLETE_FILE)), '记录没切过来之前，副本一直带着未完成标识')
  assert.equal(looksLikeData(to), false)
  assert.deepEqual(readLocationRecord(file).record, requested)

  // 腾出空间后再打开：记录里的待迁移任务还在，副本清掉重新复制，这次切过去
  const again = await performMigration(pending, readLocationRecord(file).record, migration, { retryDelayMs: 1 })
  assert.equal(again.error, undefined)
  const { record } = readLocationRecord(file)
  assert.equal(record.dataDir, to)
  assert.equal(record.dataId, readMarker(to).dataId)
  assert.equal(existsSync(join(to, INCOMPLETE_FILE)), false)
  assert.equal(looksLikeData(to), true)
})

test('earlier deletions move along with a copied move, but not with switching to other data', async (t) => {
  const { root, file, migration } = sandbox(t)
  const a = join(root, 'A', 'MonkeyAI')
  const b = join(root, 'B', 'MonkeyAI')
  const c = join(root, 'C', 'MonkeyAI')
  seedData(b)
  mkdirSync(c, { recursive: true })
  // A 迁到 B 时选了删除 A，删除还没轮到；另一条是从恢复界面换走之前登记的，跟 B 无关
  const unrelated = { dir: join(root, 'X', 'MonkeyAI'), for: join(root, 'USB', 'MonkeyAI') }
  const before = { version: 1, dataDir: b, dataId: readMarker(b).dataId, cleanup: [{ dir: a, for: b, error: 'EBUSY' }, unrelated] }
  const pending = { ...pendingCopy(b, c, { deleteSource: true }), id: 'p2' }
  const outcome = await performMigration(pending, { ...before, pending }, migration, { retryDelayMs: 1 })
  assert.equal(outcome.error, undefined)
  assert.deepEqual(readLocationRecord(file).record.cleanup, [{ dir: a, for: c }, unrelated, { dir: b, for: c }], 'A 的数据随 B 一起核对着到了 C，在 C 上照样删')

  // 直接使用已有数据：目标和 B 无关，A 的删除保持原样（在新位置上不执行）
  const d = join(root, 'D', 'MonkeyAI')
  seedData(d)
  const adopt = { id: 'p3', from: b, to: d, mode: 'adopt', createdTarget: false, deleteSource: false, createdAt: new Date().toISOString() }
  await performMigration(adopt, { ...before, pending: adopt }, migration)
  assert.deepEqual(readLocationRecord(file).record.cleanup, before.cleanup)
})

test('the copy waits for the instance that requested it to quit, and gives up when it never does', async (t) => {
  const { root, defaultDir, migration } = sandbox(t)
  seedData(defaultDir)
  const to = join(root, 'D', 'MonkeyAI')
  mkdirSync(to, { recursive: true })
  let checks = 0
  const phases = []
  const outcome = await performMigration(pendingCopy(defaultDir, to, { pid: 4242 }), { version: 1 }, migration, { retryDelayMs: 1, isAlive: () => ++checks < 3, onProgress: (progress) => phases.push(progress.phase) })
  assert.equal(outcome.error, undefined)
  assert.equal(checks, 3)
  assert.equal(phases[0], 'wait')

  const stuck = join(root, 'E', 'MonkeyAI')
  mkdirSync(stuck, { recursive: true })
  const refused = await performMigration(pendingCopy(defaultDir, stuck, { pid: 4242 }), { version: 1 }, migration, { retryDelayMs: 1, waitTimeoutMs: 50, isAlive: () => true })
  assert.equal(errorCode(refused.error), ErrorCode.dataLocationInUse)
  assert.deepEqual(readdirSync(stuck), [], '源目录还在被写时一个文件也不复制')

  // 发起得很久以前（重启没成功，过后才打开）：那个实例早已退出，进程号可能已被别的程序复用，不再等
  const late = join(root, 'F', 'MonkeyAI')
  mkdirSync(late, { recursive: true })
  const old = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  let asked = false
  const resumed = await performMigration(pendingCopy(defaultDir, late, { pid: 4242, createdAt: old }), { version: 1 }, migration, { retryDelayMs: 1, waitTimeoutMs: 50, isAlive: () => (asked = true) })
  assert.equal(resumed.error, undefined)
  assert.equal(asked, false)
})

test('moving back to the default location keeps the custom folder for removal after the move', async (t) => {
  const { root, defaultDir, file, migration } = sandbox(t)
  const from = join(root, 'D', 'MonkeyAI')
  seedData(from)
  rmSync(defaultDir, { recursive: true })
  mkdirSync(defaultDir)
  writeLocationRecord(file, { version: 1, dataDir: from, dataId: readMarker(from).dataId })
  const pending = { ...pendingCopy(from, defaultDir, { deleteSource: true }), createdTarget: false }
  const outcome = await performMigration(pending, { ...readLocationRecord(file).record, pending }, migration, { retryDelayMs: 1 })
  assert.equal(outcome.error, undefined)
  const { record } = readLocationRecord(file)
  assert.equal(record.dataDir, undefined)
  assert.deepEqual(record.cleanup, [{ dir: from, for: defaultDir }])
  assert.ok(existsSync(join(defaultDir, 'accounts.json')))
})

test('adopting existing data switches without copying and never schedules it for removal', async (t) => {
  const { root, defaultDir, file, migration } = sandbox(t)
  seedData(defaultDir)
  const to = join(root, 'E', 'MonkeyAI')
  seedData(to)
  const pending = { id: 'p3', from: defaultDir, to, mode: 'adopt', createdTarget: false, deleteSource: false, createdAt: new Date().toISOString() }
  const outcome = await performMigration(pending, { version: 1, cleanup: [{ dir: to, for: defaultDir }], pending }, migration)
  assert.equal(outcome.error, undefined)
  const { record } = readLocationRecord(file)
  assert.equal(record.dataDir, to)
  assert.equal(record.cleanup, undefined)
})

test('starting fresh switches to an empty folder without reading or deleting the current data', async (t) => {
  const { root, file, migration, startup } = sandbox(t)
  const from = join(root, 'D', 'MonkeyAI')
  seedData(from)
  const to = join(root, 'E', 'MonkeyAI')
  mkdirSync(to, { recursive: true })
  // 删除原位置的登记即使混进来也不执行；更早的待删登记也不跟过来（新位置上没有源目录的数据）
  const earlier = { dir: join(root, 'A', 'MonkeyAI'), for: from }
  const pending = { ...pendingCopy(from, to, { deleteSource: true, pid: 4242 }), mode: 'fresh' }
  const before = { version: 1, dataDir: from, dataId: readMarker(from).dataId, cleanup: [earlier], pending }
  writeLocationRecord(file, before)
  assert.equal(resolveStartup(startup).kind, 'migrate', '待执行的“重新开始”同样在迁移窗口里完成')
  let asked = false
  const outcome = await performMigration(pending, before, migration, { retryDelayMs: 1, isAlive: () => (asked = true) })
  assert.equal(outcome.error, undefined)
  assert.equal(asked, false, '不读源目录，不用等发起的实例退出')
  const { record } = readLocationRecord(file)
  assert.equal(record.dataDir, to)
  assert.equal(record.dataId, readMarker(to).dataId)
  assert.deepEqual(record.cleanup, [earlier])
  assert.deepEqual(readdirSync(to).sort(), ['.migration', MARKER_FILE].sort(), '新位置只有数据目录标识，从空白开始')
  assert.ok(existsSync(join(from, 'profiles', 'u1', 'auth.json')), '当前数据原样保留')
})

test('starting fresh in a folder holding a half-finished copy clears it first', async (t) => {
  const { root, migration } = sandbox(t)
  const from = join(root, 'D', 'MonkeyAI')
  seedData(from)
  const to = join(root, 'E', 'MonkeyAI')
  // 上次迁移没复制完的内容（已经挪到根下的、还在暂存目录的）不能带进新数据
  halfCopy(to, { 'profiles/u1/auth.json': '{}' }, ['accounts.json'])
  const pending = { ...pendingCopy(from, to), mode: 'fresh' }
  const outcome = await performMigration(pending, { version: 1, dataDir: from, pending }, migration, { retryDelayMs: 1 })
  assert.equal(outcome.error, undefined)
  assert.deepEqual(readdirSync(to).sort(), ['.migration', MARKER_FILE].sort())
  assert.equal(existsSync(stagingDir(to)), false)
  assert.equal(looksLikeData(to), true)
})

test('old data removal refuses unsafe paths and deletes the whole old folder', async (t) => {
  const { root, defaultDir } = sandbox(t)
  const current = join(root, 'D', 'MonkeyAI')
  seedData(current)
  seedData(defaultDir)
  const context = { currentDir: current }
  await assert.rejects(removeOldData({ dir: current, for: current }, context), /current data directory/)
  await assert.rejects(removeOldData({ dir: join(current, 'profiles'), for: current }, context), /current data directory/)
  const unrelated = join(root, 'Documents')
  write(join(unrelated, 'thesis.docx'))
  await assert.rejects(removeOldData({ dir: unrelated, for: current }, context), /not MonkeyAI data/)
  assert.ok(existsSync(join(unrelated, 'thesis.docx')))

  await removeOldData({ dir: defaultDir, for: current }, context, 1)
  assert.equal(existsSync(defaultDir), false, '位置记录不在里面，整个旧文件夹都可以删')
  await removeOldData({ dir: defaultDir, for: current }, context, 1)
})

test('a folder left half-deleted is not data any more, cannot be moved to and its deletion resumes', async (t) => {
  const { root, defaultDir, migration } = sandbox(t)
  const current = join(root, 'D', 'MonkeyAI')
  seedData(current)
  const old = join(root, 'E', 'MonkeyAI')
  seedData(old)
  write(join(old, DELETING_FILE), current)
  assert.equal(looksLikeData(old), false, '标识、账号索引和 Local State 都还在也不算')
  const context = { currentDir: current, defaultDir, folderName: 'MonkeyAI', reserved: [] }
  for (const picked of [old, join(root, 'E')]) assert.throws(() => chooseTarget(picked, context), (error) => errorCode(error) === ErrorCode.dataLocationBusy, picked)

  // 确认时还好好的，重启进入迁移前开始删了：直接使用和复制都拒绝，一个文件都不动
  const adopt = { id: 'p4', from: current, to: old, mode: 'adopt', createdTarget: false, deleteSource: false, createdAt: new Date().toISOString() }
  assert.equal(errorCode((await performMigration(adopt, { version: 1, dataDir: current }, migration)).error), ErrorCode.dataLocationNotData)
  const copy = pendingCopy(current, old, { createdTarget: false })
  assert.equal(errorCode((await performMigration(copy, { version: 1, dataDir: current }, migration, { retryDelayMs: 1 })).error), ErrorCode.dataLocationBusy)
  assert.ok(existsSync(join(old, 'profiles', 'u1', 'auth.json')))

  // 认数据的文件已经删掉了也接着删
  rmSync(join(old, MARKER_FILE))
  rmSync(join(old, 'accounts.json'))
  await removeOldData({ dir: old, for: current }, { currentDir: current }, 1)
  assert.equal(existsSync(old), false)
})

test('old data that fails to delete halfway is never switched back to, and the next start finishes it', { skip: !lockable }, async (t) => {
  const { root, defaultDir } = sandbox(t)
  const current = join(root, 'D', 'MonkeyAI')
  seedData(current)
  seedData(defaultDir)
  const locked = join(defaultDir, 'profiles', 'u1', 'workspaces', 'chat-1', 'report.md')
  lock(locked)
  try {
    await assert.rejects(removeOldData({ dir: defaultDir, for: current }, { currentDir: current }, 1))
  } finally {
    unlock(locked)
  }
  assert.equal(readFileSync(join(defaultDir, DELETING_FILE), 'utf8'), current, '删除中标识最先写、最后删')
  assert.equal(looksLikeData(defaultDir), false)
  const context = { currentDir: current, defaultDir, folderName: 'MonkeyAI', reserved: [] }
  assert.throws(() => chooseTarget(defaultDir, context), (error) => errorCode(error) === ErrorCode.dataLocationBusy)
  await removeOldData({ dir: defaultDir, for: current }, { currentDir: current }, 1)
  assert.equal(existsSync(defaultDir), false)
})

/**
 * [INPUT]: 依赖 update-temp 源码与临时目录里的真实文件。
 * [OUTPUT]: 验证目录命名不撞安装目录前缀、按产品区分，按真实卷与真实路径选位置，空间不足才不切换（查不到时照常切换），
 *           交给安装器的环境与原值，启动时只还原指向安装器临时目录的变量，收拾只删 NSIS 命名且足够旧的条目。
 * [POS]: Windows 更新安装器临时目录策略的单元回归；接到 updater 的整体行为由 updater.test.mjs 与 runtime-supervisor.test.mjs 覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chooseInstallerTemp, installerTempDir, installerTempName, prepareInstallerTemp, restoreInheritedTemp, RESTORE_TEMP, RESTORE_TMP, sweepInstallerTemp, systemTempDir, SWEEP_MIN_AGE_MS } from '../src/main/update-temp.ts'

const GiB = 1024 ** 3
const MiB = 1024 ** 2
/** 按盘符给卷号，模拟 statSync().dev；links 把目录联接映射到真实位置 */
function disks(links = {}) {
  const realpath = path => {
    for (const [link, target] of Object.entries(links)) if (path.toLowerCase().startsWith(link.toLowerCase())) return target + path.slice(link.length)
    return path
  }
  return { realpath, volume: path => /^[a-z]:/i.test(realpath(path)) ? realpath(path)[0].toUpperCase().charCodeAt(0) : null }
}
const base = { product: 'MonkeyAI', systemTemp: 'C:\\Users\\Full\\AppData\\Local\\Temp', installerSize: 212 * MiB, freeSpace: () => 50 * GiB, ...disks() }

test('目录名按产品区分，不以产品名开头，放在安装目录旁边', () => {
  assert.equal(installerTempName('MonkeyAI'), '_MonkeyAI-update-temp')
  assert.equal(installerTempName('MonkeyAI Legacy'), '_MonkeyAI Legacy-update-temp')
  assert.equal(installerTempDir('D:\\Users\\Full\\AppData\\Local\\Programs\\MonkeyAI', 'MonkeyAI'), 'D:\\Users\\Full\\AppData\\Local\\Programs\\_MonkeyAI-update-temp')
  assert.equal(installerTempDir('D:\\Apps\\MonkeyAI\\', 'MonkeyAI'), 'D:\\Apps\\_MonkeyAI-update-temp')
  assert.equal(installerTempDir('D:\\MonkeyAI', 'MonkeyAI Legacy'), 'D:\\_MonkeyAI Legacy-update-temp')
})

test('与 GetTempPath 一样先看 TMP 再看 TEMP', () => {
  assert.equal(systemTempDir({ TMP: 'C:\\tmp', TEMP: 'C:\\temp' }), 'C:\\tmp')
  assert.equal(systemTempDir({ TEMP: 'C:\\temp' }), 'C:\\temp')
  assert.equal(systemTempDir({}), tmpdir())
})

test('默认布局下临时目录的路径不以安装目录开头，上游按前缀查杀进程时不会结束从这里运行的旧版卸载程序', () => {
  for (const [installDir, product] of [['D:\\Programs\\MonkeyAI', 'MonkeyAI'], ['D:\\Programs\\MonkeyAI Legacy', 'MonkeyAI Legacy'], ['D:\\Users\\Full\\AppData\\Local\\Programs\\MonkeyAI', 'MonkeyAI']]) {
    const choice = chooseInstallerTemp({ ...base, installDir, product })
    assert.equal(choice.reason, 'cross-volume', installDir)
    assert.ok(!(choice.dir + '\\').toLowerCase().startsWith(installDir.toLowerCase()), `${choice.dir} 不能以 ${installDir} 开头`)
  }
  // 两个产品装在同一个父目录：各用各的目录，也互不构成前缀
  const modern = chooseInstallerTemp({ ...base, installDir: 'D:\\Apps\\MonkeyAI' }).dir
  const legacy = chooseInstallerTemp({ ...base, installDir: 'D:\\Apps\\MonkeyAI Legacy', product: 'MonkeyAI Legacy' }).dir
  assert.notEqual(modern, legacy)
  assert.ok(!(legacy + '\\').toLowerCase().startsWith('d:\\apps\\monkeyai\\'))
})

test('安装目录名恰好是临时目录名的前缀、或装在盘符根上时不切换', () => {
  assert.deepEqual(chooseInstallerTemp({ ...base, installDir: 'D:\\Apps\\_Monkey' }), { dir: null, reason: 'name-conflict' })
  assert.deepEqual(chooseInstallerTemp({ ...base, installDir: 'D:\\Apps\\_M' }), { dir: null, reason: 'name-conflict' })
  assert.deepEqual(chooseInstallerTemp({ ...base, installDir: 'D:\\' }), { dir: null, reason: 'name-conflict' })
})

test('按真实卷判断，并放到安装目录真实位置的旁边', () => {
  // 盘符相同、实际经目录联接落在 D 盘：仍是跨卷
  const junctioned = disks({ 'C:\\Users\\Full\\AppData\\Local\\Programs': 'D:\\Programs' })
  const choice = chooseInstallerTemp({ ...base, ...junctioned, installDir: 'C:\\Users\\Full\\AppData\\Local\\Programs\\MonkeyAI' })
  assert.deepEqual(choice, { dir: 'D:\\Programs\\_MonkeyAI-update-temp', reason: 'cross-volume', free: 50 * GiB })
  // 盘符不同、实际在同一个卷上：不切换
  const same = disks({ 'C:\\Temp': 'D:\\Temp' })
  assert.deepEqual(chooseInstallerTemp({ ...base, ...same, installDir: 'D:\\Programs\\MonkeyAI', systemTemp: 'C:\\Temp' }), { dir: null, reason: 'same-volume' })
  assert.deepEqual(chooseInstallerTemp({ ...base, installDir: 'd:\\Programs\\MonkeyAI', systemTemp: 'D:\\Temp' }), { dir: null, reason: 'same-volume' })
  assert.deepEqual(chooseInstallerTemp({ ...base, installDir: '\\\\server\\share\\MonkeyAI' }), { dir: null, reason: 'unknown-volume' })
  // 真实路径解不开就按原路径
  assert.equal(chooseInstallerTemp({ ...base, realpath: () => { throw new Error('EPERM') }, installDir: 'D:\\Programs\\MonkeyAI' }).dir, 'D:\\Programs\\_MonkeyAI-update-temp')
})

test('空间不足才不切换；查不到剩余空间（兼容版的 Node 16 没有 statfs）时照常切换', () => {
  const input = { ...base, installDir: 'D:\\Programs\\MonkeyAI' }
  // 安装包的四倍加 256 MiB：212 MiB 的包要 1104 MiB
  assert.deepEqual(chooseInstallerTemp({ ...input, freeSpace: () => 1103 * MiB }), { dir: null, reason: 'no-space' })
  assert.equal(chooseInstallerTemp({ ...input, freeSpace: () => 1104 * MiB }).reason, 'cross-volume')
  assert.deepEqual(chooseInstallerTemp({ ...input, freeSpace: () => null }), { dir: 'D:\\Programs\\_MonkeyAI-update-temp', reason: 'cross-volume', free: null })
  let asked = 0
  chooseInstallerTemp({ ...input, systemTemp: 'D:\\Temp', freeSpace: () => { asked++; return 0 } })
  assert.equal(asked, 0, '同卷时不查剩余空间')
})

test('交给安装器的环境带着原值，不改调用方的环境；建出的目录落在别的卷上时不切换', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-update-temp-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, '_MonkeyAI-update-temp')
  const env = { TEMP: 'C:\\Temp' }
  const same = { installDir: 'D:\\Programs\\MonkeyAI', volume: () => 4 }
  const prepared = prepareInstallerTemp({ dir, reason: 'cross-volume', free: null }, same, env)
  assert.equal(existsSync(dir), true)
  assert.deepEqual(prepared, { reason: 'cross-volume', env: { TMP: dir, TEMP: dir, [RESTORE_TMP]: 'C:\\Temp', [RESTORE_TEMP]: 'C:\\Temp' } })
  assert.deepEqual(env, { TEMP: 'C:\\Temp' }, '只算环境，不改调用方')
  assert.deepEqual(prepareInstallerTemp({ dir: null, reason: 'same-volume' }, same, env), { env: null, reason: 'same-volume' })
  const mounted = join(root, 'mounted')
  assert.deepEqual(prepareInstallerTemp({ dir: mounted, reason: 'cross-volume', free: null }, { installDir: 'D:\\Programs\\MonkeyAI', volume: path => path === mounted ? 7 : 4 }, env), { env: null, reason: 'volume-mismatch' })
  assert.equal(existsSync(mounted), false, '没用上的目录收掉')
})

test('启动时只把指向安装器临时目录的 TMP、TEMP 还原，并去掉原值变量', () => {
  const inherited = { TMP: 'D:\\Programs\\_MonkeyAI-update-temp', TEMP: 'D:\\Programs\\_MonkeyAI-update-temp\\', [RESTORE_TMP]: 'C:\\Users\\Full\\AppData\\Local\\Temp', [RESTORE_TEMP]: 'C:\\Temp' }
  assert.equal(restoreInheritedTemp(inherited), true)
  assert.deepEqual(inherited, { TMP: 'C:\\Users\\Full\\AppData\\Local\\Temp', TEMP: 'C:\\Temp' })
  // 新安装器已经还原过：只去掉原值变量
  const restored = { TMP: 'C:\\Temp', TEMP: 'C:\\Temp', [RESTORE_TMP]: 'C:\\Temp', [RESTORE_TEMP]: 'C:\\Temp' }
  assert.equal(restoreInheritedTemp(restored), false)
  assert.deepEqual(restored, { TMP: 'C:\\Temp', TEMP: 'C:\\Temp' })
  // 没有原值、原值本身也是安装器临时目录：不动
  const unknown = { TMP: 'D:\\Programs\\_MonkeyAI-update-temp', [RESTORE_TMP]: 'D:\\x\\_MonkeyAI-update-temp' }
  assert.equal(restoreInheritedTemp(unknown), false)
  assert.deepEqual(unknown, { TMP: 'D:\\Programs\\_MonkeyAI-update-temp' })
  const plain = { TMP: 'C:\\Temp' }
  assert.equal(restoreInheritedTemp(plain), false)
  assert.deepEqual(plain, { TMP: 'C:\\Temp' })
})

test('收拾只删 NSIS 命名且足够旧的条目，空了再删目录', async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-update-temp-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, '_MonkeyAI-update-temp')
  const now = Date.now()
  const age = (path, ms) => utimesSync(path, (now - ms) / 1000, (now - ms) / 1000)
  mkdirSync(join(dir, 'nsA1B2.tmp', 'old-install', 'resources'), { recursive: true })
  writeFileSync(join(dir, 'nsA1B2.tmp', 'old-install', 'MonkeyAI.exe'), 'old')
  age(join(dir, 'nsA1B2.tmp'), SWEEP_MIN_AGE_MS + 1000)
  mkdirSync(join(dir, '~nsu3.tmp'))
  age(join(dir, '~nsu3.tmp'), SWEEP_MIN_AGE_MS + 1000)
  // 正在运行的安装器的目录：刚刚还在变
  mkdirSync(join(dir, 'nsC3D4.tmp'))
  writeFileSync(join(dir, 'keep.txt'), 'not ours')
  await sweepInstallerTemp(dir, { now })
  assert.deepEqual(readdirSync(dir).sort(), ['keep.txt', 'nsC3D4.tmp'], '别人的东西和新近的条目留着，目录也留着')
  rmSync(join(dir, 'keep.txt'))
  await sweepInstallerTemp(dir, { now: now + SWEEP_MIN_AGE_MS + 1000 })
  assert.equal(existsSync(dir), false)
  await sweepInstallerTemp(join(root, 'missing'))
})

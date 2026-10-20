/**
 * [INPUT]: 依赖 installer-payload-defines 脚本、@electron/asar 打出的真实 asar、带版本资源的真实 Windows 二进制与临时目录。
 * [OUTPUT]: 等待真实 ASAR 写流完成，再验证版本拆分与上限、应用目录的推断、从本次构建的 exe 读出完整版本、带预发布后缀时的回退、哈希写入、
 *           残留旧目录与缺目录或缺 exe 时失败、多架构跳过哈希，以及命令行（含经软链调用）的输出与退出码，拼错的参数名直接失败。
 * [POS]: windows-installer.nsh 编译期依赖的单元回归；NSIS 里的引用由 windows-installer-smoke.mjs 编译覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { finished } from 'node:stream/promises'
import { peFileVersion } from '../../../scripts/pe-file.mjs'
import { asarPackageVersion, parseVersion, payloadDefines, resolveAppDir } from './installer-payload-defines.mjs'

const require = createRequire(import.meta.url)
const asar = require('@electron/asar')
const script = fileURLToPath(new URL('./installer-payload-defines.mjs', import.meta.url))
// 带版本资源的真实 Windows 可执行文件，替身本次构建的 exe
const exeFixture = join(dirname(require.resolve('node-pty/package.json')), 'prebuilds/win32-x64/conpty/OpenConsole.exe')
const fixtureVersion = peFileVersion(readFileSync(exeFixture))

async function appDir(t, version) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-payload-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, 'source')
  mkdirSync(source)
  writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'probe', version }))
  writeFileSync(join(source, 'index.js'), 'module.exports = 1\n')
  const dir = join(root, 'out', 'win-unpacked')
  mkdirSync(join(dir, 'resources'), { recursive: true })
  // asar 3.x 返回写流时只排入了最后一批写入，读取前还需等待写流完成。
  await finished(await asar.createPackage(source, join(dir, 'resources', 'app.asar')))
  copyFileSync(exeFixture, join(dir, 'Probe.exe'))
  return { root, dir, archive: join(root, 'out', `probe-${version}-x64.nsis.7z`) }
}

test('版本号拆成三段并标出预发布后缀，超出 16 位或格式不对时失败', () => {
  assert.deepEqual(parseVersion('26.1016.8'), { major: 26, minor: 1016, patch: 8, prerelease: false })
  assert.deepEqual(parseVersion('1.2.3-beta.1'), { major: 1, minor: 2, patch: 3, prerelease: true })
  assert.deepEqual(parseVersion('1.2.3+build.5'), { major: 1, minor: 2, patch: 3, prerelease: true })
  assert.throws(() => parseVersion('70000.1.1'), /16 bits/)
  assert.throws(() => parseVersion('26.1016'), /major\.minor\.patch/)
})

test('应用目录：显式指定优先，单架构由 7z 包所在的输出目录推出，多架构不对应单一目录', () => {
  assert.deepEqual(resolveAppDir({ x64: '/dist/a-x64.nsis.7z' }, { MONKEYAI_INSTALLER_APP_DIR: '/payload' }), { dir: '/payload', source: 'MONKEYAI_INSTALLER_APP_DIR' })
  assert.deepEqual(resolveAppDir({ 'app-dir': '/dist/win-unpacked' }, {}), { dir: '/dist/win-unpacked', source: 'APP_BUILD_DIR' })
  assert.equal(resolveAppDir({ x64: '/dist/a-x64.nsis.7z' }, {}).dir, join('/dist', 'win-unpacked'))
  assert.equal(resolveAppDir({ arm64: '/dist/a-arm64.nsis.7z' }, {}).dir, join('/dist', 'win-arm64-unpacked'))
  assert.equal(resolveAppDir({ ia32: '/dist/a-ia32.nsis.7z' }, {}).dir, join('/dist', 'win-ia32-unpacked'))
  assert.deepEqual(resolveAppDir({ x64: '/dist/a.7z', arm64: '/dist/b.7z' }, {}), { dir: null, source: 'multiple architectures' })
  assert.deepEqual(resolveAppDir({}, {}), { dir: null, source: 'no architecture' })
})

test('期望的 exe 版本从本次构建的 exe 读出、比较全部四段；带预发布后缀的版本也能核对', async t => {
  for (const version of ['26.1017.2', '26.1017.2-beta.1']) {
    const { dir, archive } = await appDir(t, version)
    const file = join(dir, 'resources', 'app.asar')
    assert.equal(asarPackageVersion(file), version)
    const hash = createHash('sha256').update(readFileSync(file)).digest('hex').toUpperCase()
    const { text } = payloadDefines({ version, x64: archive, exe: 'Probe.exe' }, {})
    assert.match(text, new RegExp(`^!define MONKEYAI_EXPECTED_VERSION "${fixtureVersion.parts.join('\\.')}"$`, 'm'))
    assert.match(text, new RegExp(`^!define MONKEYAI_EXPECTED_VERSION_MS ${fixtureVersion.ms | 0}$`, 'm'))
    assert.match(text, new RegExp(`^!define MONKEYAI_EXPECTED_VERSION_LS ${fixtureVersion.ls | 0}$`, 'm'))
    assert.match(text, /^!define MONKEYAI_EXPECTED_VERSION_LS_MASK -1$/m)
    assert.match(text, new RegExp(`^!define MONKEYAI_ASAR_SHA256 "${hash}"$`, 'm'))
    assert.doesNotMatch(text, /PAYLOAD_UNKNOWN|SKIP_EXE_VERSION/)
    // asar 里的版本与安装包不同：输出目录是残留的旧构建
    assert.throws(() => payloadDefines({ version: '26.1017.3', x64: archive, exe: 'Probe.exe' }, {}), /stale app directory/)
  }
})

test('没有应用目录时按版本号推前三段并屏蔽构建号；带预发布后缀时跳过版本比较', () => {
  const plain = payloadDefines({ version: '26.1017.2', x64: '/a.7z', arm64: '/b.7z' }, {}).text
  assert.match(plain, /^!define MONKEYAI_EXPECTED_VERSION "26\.1017\.2"$/m)
  assert.match(plain, new RegExp(`^!define MONKEYAI_EXPECTED_VERSION_MS ${26 * 65536 + 1017}$`, 'm'))
  assert.match(plain, new RegExp(`^!define MONKEYAI_EXPECTED_VERSION_LS ${2 * 65536}$`, 'm'))
  assert.match(plain, /^!define MONKEYAI_EXPECTED_VERSION_LS_MASK -65536$/m)
  assert.match(plain, /^!define MONKEYAI_PAYLOAD_UNKNOWN$/m)
  const beta = payloadDefines({ version: '26.1017.2-beta.1' }, {}).text
  assert.match(beta, /^!define MONKEYAI_SKIP_EXE_VERSION$/m)
  assert.doesNotMatch(beta, /EXPECTED_VERSION_MS/)
})

test('单架构却找不到应用目录、exe 或 exe 文件名时失败；不是 asar 的替身照样算哈希', async t => {
  assert.throws(() => payloadDefines({ version: '1.0.0', x64: '/missing/out/a.nsis.7z', exe: 'Probe.exe' }, {}), /app\.asar not found/)
  const { dir } = await appDir(t, '1.0.0')
  assert.throws(() => payloadDefines({ version: '1.0.0', exe: 'Missing.exe' }, { MONKEYAI_INSTALLER_APP_DIR: dir }), /executable not found/)
  assert.throws(() => payloadDefines({ version: '1.0.0' }, { MONKEYAI_INSTALLER_APP_DIR: dir }), /--exe is required/)
  writeFileSync(join(dir, 'NoVersion.exe'), readFileSync(join(dirname(exeFixture), '..', 'pty.node')))
  assert.throws(() => payloadDefines({ version: '1.0.0', exe: 'NoVersion.exe' }, { MONKEYAI_INSTALLER_APP_DIR: dir }), /no version resource/)
  writeFileSync(join(dir, 'resources', 'app.asar'), 'smoke payload')
  assert.equal(asarPackageVersion(join(dir, 'resources', 'app.asar')), null)
  assert.match(payloadDefines({ version: '1.0.0', exe: 'Probe.exe' }, { MONKEYAI_INSTALLER_APP_DIR: dir }).text, /MONKEYAI_ASAR_SHA256 "[0-9A-F]{64}"/)
})

test('命令行写出定义文件，经软链调用也照常执行；参数或版本不对时以非零退出，让 NSIS 的 !system 中止编译', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-payload-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const out = join(root, 'defines.nsh')
  const env = { ...process.env, MONKEYAI_INSTALLER_APP_DIR: '' }
  execFileSync(process.execPath, [script, '--version=1.2.3', `--out=${out}`], { env, stdio: 'pipe' })
  assert.match(readFileSync(out, 'utf8'), /^!define MONKEYAI_PAYLOAD_UNKNOWN$/m)
  // 构建目录经软链或目录联接时 argv[1] 与模块的真实路径不同，不能静默什么都不做
  const linked = join(root, 'linked-scripts')
  symlinkSync(dirname(script), linked, 'junction')
  const viaLink = join(root, 'via-link.nsh')
  execFileSync(process.execPath, [join(linked, 'installer-payload-defines.mjs'), '--version=1.2.3', `--out=${viaLink}`], { env, stdio: 'pipe' })
  assert.match(readFileSync(viaLink, 'utf8'), /^!define MONKEYAI_EXPECTED_VERSION "1\.2\.3"$/m)
  assert.notEqual(spawnSync(process.execPath, [script, '--version=bad', `--out=${out}`], { env }).status, 0)
  assert.notEqual(spawnSync(process.execPath, [script, '--version=1.2.3'], { env }).status, 0)
  assert.notEqual(spawnSync(process.execPath, [script, 'stray', `--out=${out}`], { env }).status, 0)
  // 拼错的参数名不能被忽略：否则应用目录推不出来，悄悄变成不核对哈希的安装器
  const typo = spawnSync(process.execPath, [script, '--version=1.2.3', `--out=${out}`, '--x86=C:\\out\\app.7z'], { env, encoding: 'utf8' })
  assert.notEqual(typo.status, 0)
  assert.match(typo.stderr, /x86/)
})

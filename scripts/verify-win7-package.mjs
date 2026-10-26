/**
 * [INPUT]: 依赖安装目录、发布者、Root/Openat 补丁锁与构建记录、CSS 分类及 Electron 22 启动探针。
 * [OUTPUT]: 核对宿主、Go/Office/WinPTY、更新隔离；最终校验另验证 app.asar 启动与包内依赖。
 * [POS]: Win7 组装和最终交付门禁；最终启动失败阻止整理更新目录，不把构建机结果记成 Win7 验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { electronLock } from './electron-win7.mjs'
import { inspectPe, peUnsignedPayload } from './pe-file.mjs'
import { inspectWin7Native, inspectRuntimeWinpty, nativeLock } from './native-win7.mjs'
import { toolchainLock, inspectWin7Go } from './win7-toolchain.mjs'
import { resolveEngineSource } from './engine-source.mjs'
import { inspectWin7Imports } from './win7-imports.mjs'
import { inspectWin7Ripgrep, ripgrepOutput } from './ripgrep-win7.mjs'
import { digest as rustDigest, inspectRustBinary, inspectRustBuildHost, officeLock, treeHash } from './rust-win7.mjs'
import { analyzeStylesheets } from './win7-css.mjs'
import { resourcesProblems, WIN7_BUILD_FILES, RUNTIME_LICENSE_FILE } from './package-manifest.mjs'
import { appContentsProblems } from './package-contents.mjs'
import { powerShellProvenance, verifyPowerShellPayload } from './powershell-win7.mjs'
import { inspectSignature } from './win-sign.mjs'
import { verifyStartup } from '../apps/desktop-win7/scripts/startup-smoke.mjs'
import { archivePath } from './asar-path.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const desktop = join(root, 'apps/desktop-win7')
const require = createRequire(join(desktop, 'package.json'))
const asar = require('@electron/asar')
const { load } = require('js-yaml')
const digest = data => createHash('sha256').update(data).digest('hex')
const json = file => JSON.parse(readFileSync(file, 'utf8'))
const equal = (actual, expected, label) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Win7 package verification failed: ${label}`)
}

function regular(file) {
  if (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink()) throw new Error(`Expected a regular package file: ${file}`)
  return readFileSync(file)
}

function files(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    if (entry.isSymbolicLink()) throw new Error(`Unexpected package symlink: ${join(directory, entry.name)}`)
    return entry.isDirectory() ? files(join(directory, entry.name), prefix + entry.name + '/') : [prefix + entry.name]
  })
}

function win7Pe(data, label) {
  const pe = inspectPe(data)
  if (pe.machine !== 0x8664 || [pe.osVersion, pe.subsystemVersion].some(([major, minor]) => major > 6 || major === 6 && minor > 1)) throw new Error(`Invalid Win7 x64 PE target: ${label}`)
  return pe
}

/** 校验实际组装文件，涵盖 ASAR 和原生解包目录。 */
export async function verifyWin7Package(appOutDir, { afterPack = false, directoryOnly = false, publishers } = {}) {
  const resources = join(appOutDir, 'resources')
  const archive = join(resources, 'app.asar')
  asar.uncache(archive)
  const pkg = json(join(desktop, 'package.json'))
  const packed = JSON.parse(asar.extractFile(archive, 'package.json'))
  for (const key of ['name', 'productName', 'version', 'main']) equal(packed[key], pkg[key], key)
  equal(pkg.version, json(join(root, 'apps/desktop/package.json')).version, 'shared product version')
  for (const [name, version] of Object.entries(pkg.dependencies)) {
    equal(packed.dependencies[name], version, `declared ${name}`)
    equal(JSON.parse(asar.extractFile(archive, archivePath(`node_modules/${name}/package.json`))).version, version, `installed ${name}`)
  }
  const sourceFiles = files(join(desktop, 'out'))
  const archiveFiles = asar.listPackage(archive).map(file => file.replace(/^[/\\]/, '').replaceAll('\\', '/'))
  const outFiles = archiveFiles.filter(file => file.startsWith('out/') && 'size' in asar.statFile(archive, archivePath(file))).map(file => file.slice(4)).sort()
  equal(outFiles, [...sourceFiles].sort(), 'host/runtime file inventory')
  for (const file of ['main/index.js', 'main/application.js', 'preload/index.js']) if (!outFiles.includes(file)) throw new Error('Missing compatibility bootstrap: ' + file)
  if (outFiles.some(file => /design-provider/.test(file))) throw new Error('Unexpected disabled design provider')
  for (const file of sourceFiles) equal(digest(asar.extractFile(archive, archivePath(`out/${file}`))), digest(regular(join(desktop, 'out', file))), `compiled ${file}`)
  const nativeDirectory = join(resources, 'app.asar.unpacked/node_modules/node-pty/prebuilds/win32-x64')
  const native = inspectWin7Native(nativeDirectory, { allowSigned: true })
  const packedNative = archiveFiles.filter(file => /node_modules\/node-pty\/.+\.(node|exe|dll)$/.test(file))
  equal(packedNative.sort(), Object.keys(nativeLock.files).map(name => `node_modules/node-pty/prebuilds/win32-x64/${name}`).sort(), 'only the locked WinPTY backend is packaged')
  for (const file of packedNative) if (!asar.statFile(archive, archivePath(file)).unpacked) throw new Error(`Native library is not unpacked: ${file}`)
  regular(join(resources, 'app.asar.unpacked/node_modules/node-pty/lib/windowsPtyAgent.js'))

  const sourceWeb = join(root, 'apps/web/dist-win7'), packagedWeb = join(resources, 'web')
  const webFiles = files(sourceWeb)
  equal(files(packagedWeb), webFiles, 'legacy web file inventory')
  const webHashes = {}
  for (const file of webFiles) {
    webHashes[file] = digest(regular(join(packagedWeb, file)))
    equal(webHashes[file], digest(regular(join(sourceWeb, file))), `legacy web ${file}`)
    if (file.endsWith('.css')) {
      const scan = analyzeStylesheets([{ file, css: readFileSync(join(packagedWeb, file), 'utf8') }])
      if (scan.summary.total || scan.errors.length) throw new Error(`Unsupported Chromium 108 CSS in ${file}`)
    }
  }
  if (!webFiles.includes('index.html') || webFiles.some(file => file.includes('win7-ui'))) throw new Error('Invalid production UI inventory')

  const engineRecord = json(join(resources, 'build/engine-build.json'))
  const source = resolveEngineSource(root, { source: process.env.MONKEYAI_OHMYAGENT_SRC, revision: process.env.MONKEYAI_OHMYAGENT_REV })
  equal(engineRecord.revision, source.revision, 'engine revision')
  equal(engineRecord.flavor, 'win7', 'engine flavor')
  equal(engineRecord.toolchain.rootPatchSha256, toolchainLock.rootPatch.sha256, 'rooted deletion patch')
  equal(engineRecord.toolchain.openatPatchSha256, toolchainLock.openatPatch.sha256, 'Openat compatibility patch')
  equal(engineRecord.toolchain.patchedFiles, { ...toolchainLock.rootPatch.outputs, ...toolchainLock.openatPatch.outputs }, 'patched Go files')
  equal(engineRecord.toolchain.archiveSha256, toolchainLock.assets[engineRecord.toolchain.host]?.sha256, 'Go SDK archive')
  equal(engineRecord.toolchain.target, toolchainLock.target, 'Go compilation target')
  const engine = regular(join(resources, 'bin/ohmyagent.exe'))
  const sourceEngine = regular(join(desktop, 'resources/bin/win-x64/ohmyagent.exe'))
  equal(digest(sourceEngine), engineRecord.sha256, 'source engine digest')
  equal(digest(peUnsignedPayload(engine)), digest(peUnsignedPayload(sourceEngine)), 'packaged engine payload')
  equal(engineRecord.powershell, powerShellProvenance(source.directory), 'PowerShell compatibility source')
  verifyPowerShellPayload(engine)
  inspectWin7Go(engine, 'ohmyagent.exe')
  const expectedRipgrep = inspectWin7Ripgrep(process.env.MONKEYAI_WIN7_RIPGREP_DIR || ripgrepOutput)
  if (!engineRecord.ripgrep) throw new Error('Missing embedded ripgrep compatibility record')
  for (const key of ['version', 'sourceSha256', 'cargoLockSha256', 'recipeSha256', 'rust', 'compiler', 'msvc', 'win32Winnt', 'target', 'features', 'crtStatic', 'sha256']) equal(engineRecord.ripgrep[key], expectedRipgrep.record[key], `embedded ripgrep ${key}`)
  const { embeddedOffset, compressedBytes, compressedSha256 } = engineRecord.ripgrep
  const compressed = engine.subarray(embeddedOffset, embeddedOffset + compressedBytes)
  equal(digest(compressed), compressedSha256, 'embedded ripgrep archive')
  const embeddedRipgrep = gunzipSync(compressed, { maxOutputLength: 32 * 1024 * 1024 })
  equal(digest(embeddedRipgrep), expectedRipgrep.record.sha256, 'embedded ripgrep payload')
  inspectWin7Imports(embeddedRipgrep, 'embedded ripgrep')

  const executable = join(appOutDir, 'MonkeyAI Legacy.exe')
  const electron = regular(executable), pe = win7Pe(electron, 'Electron')
  const code = pe.sections.filter(section => section.executable).map(section => ({ name: section.name, sha256: digest(electron.subarray(section.raw, section.raw + section.size)) }))
  equal(code, electronLock.executableSections, 'official Electron executable code')
  for (const [file, expected] of Object.entries(electronLock.files)) equal(digest(regular(join(appOutDir, file))), expected, `official Electron ${file}`)

  let updates = { configured: false }
  const updateFile = join(resources, 'app-update.yml')
  if ((!afterPack && !directoryOnly) || existsSync(updateFile)) {
    const config = load(readFileSync(updateFile, 'utf8'))
    const url = new URL(config.url)
    if (config.provider !== 'generic' || !url.pathname.endsWith('/win7/x64/')) throw new Error('Win7 updater must use its own /win7/x64/ feed')
    if (!config.updaterCacheDirName?.includes('desktop-win7')) throw new Error('Win7 updater cache is not isolated')
    const configured = url.hostname !== 'updates.monkeyai.example.com'
    const publishers = typeof config.publisherName === 'string' ? [config.publisherName] : config.publisherName
    if (configured) {
      const { validatePublishers } = await import('../apps/desktop-win7/src/adapters/publisher-dn.mts')
      validatePublishers(publishers)
    }
    updates = { configured, url: url.href }
  }
  // RunAsNode fuse 已关闭，不能用 ELECTRON_RUN_AS_NODE 探测发行主程序。
  // 版本由官方执行节摘要保证；实际启动与登录由目标机验收完成。
  const runtime = { verified: false, reason: 'Run installed application on Windows 7; build-host checks do not prove target compatibility' }
  const runtimeRecord = json(join(resources, 'build/runtime-build.json'))
  const runtimeData = regular(join(resources, 'bin/monkeyai-runtime.exe'))
  equal(runtimeRecord.version, pkg.version, 'runtime version')
  equal(runtimeRecord.toolchain.version, toolchainLock.version, 'runtime Go version')
  equal(runtimeRecord.toolchain.rootPatchSha256, toolchainLock.rootPatch.sha256, 'runtime root patch')
  equal(runtimeRecord.toolchain.openatPatchSha256, toolchainLock.openatPatch.sha256, 'runtime Openat patch')
  equal(runtimeRecord.toolchain.patchedFiles, { ...toolchainLock.rootPatch.outputs, ...toolchainLock.openatPatch.outputs }, 'runtime patched Go files')
  equal(runtimeRecord.toolchain.archiveSha256, toolchainLock.assets[runtimeRecord.toolchain.host]?.sha256, 'runtime Go archive')
  equal(runtimeRecord.toolchain.target, toolchainLock.target, 'runtime target')
  equal(digest(peUnsignedPayload(runtimeData)), runtimeRecord.payloadSha256, 'runtime payload')
  equal(digest(regular(join(desktop, 'resources/bin/win-x64/monkeyai-runtime.exe'))), runtimeRecord.sha256, 'source runtime')
  inspectWin7Go(runtimeData, 'monkeyai-runtime')
  equal(runtimeRecord.buildTags, ['monkeyai_win7'], 'runtime terminal build target')
  equal(runtimeRecord.licenses?.file, RUNTIME_LICENSE_FILE, 'runtime license name')
  equal(digest(regular(join(resources, 'bin', RUNTIME_LICENSE_FILE))), runtimeRecord.licenses.sha256, 'runtime licenses')
  equal(runtimeRecord.terminal?.backend, 'winpty', 'runtime terminal backend')
  equal(runtimeRecord.terminal?.source?.integrity, nativeLock.integrity, 'runtime WinPTY source')
  equal(runtimeRecord.terminal?.source?.licenseSha256, nativeLock.licenseSha256, 'runtime WinPTY license')
  const runtimeWinpty = inspectRuntimeWinpty(join(resources, 'bin/winpty'), { allowSigned: true })
  const sourceRuntimeWinpty = inspectRuntimeWinpty(join(desktop, 'resources/bin/win-x64/winpty'))
  equal(sourceRuntimeWinpty, runtimeRecord.terminal.files, 'runtime WinPTY build inputs')
  const office = json(join(resources, 'build/office-build.json'))
  const officeData = regular(join(resources, 'bin/office-preview-server.exe'))
  equal(office.channel, officeLock.channel, 'office nightly')
  equal(office.target, officeLock.target, 'office tier 3 target')
  equal(office.sourceSha256, treeHash(join(root, 'vendor/docserver')), 'office source')
  equal(office.cargoLockSha256, rustDigest(regular(join(root, 'vendor/docserver/office-preview-server/Cargo.lock'))), 'office Cargo.lock')
  inspectRustBuildHost(office.msvc)
  equal(office.crtStatic, true, 'office static CRT')
  equal(office.buildStd, officeLock.buildStd, 'office rebuilt standard library')
  equal(inspectRustBinary(officeData, 'office-preview-server').payloadSha256, office.payloadSha256, 'office payload')
  const nativeRecord = json(join(resources, 'build/native-build.json'))
  equal(nativeRecord.integrity, nativeLock.integrity, 'native package source')
  const issues = [...resourcesProblems(resources, 'win', 'win7'), ...appContentsProblems(resources)]
  if (issues.length) throw new Error(issues.join('\n'))
  equal(files(join(resources, 'build')), [...WIN7_BUILD_FILES].sort(), 'build record inventory')
  for (const file of WIN7_BUILD_FILES) equal(digest(regular(join(resources, 'build', file))), digest(regular(join(desktop, 'resources/build', file))), `build record ${file}`)
  if (publishers) {
    const { publisherMatches } = await import('../apps/desktop-win7/src/adapters/publisher-dn.mts')
    const signedFiles = [executable, ...['ohmyagent.exe', 'monkeyai-runtime.exe', 'office-preview-server.exe', 'winpty/winpty-agent.exe'].map(file => join(resources, 'bin', file)), ...(directoryOnly ? [] : [join(dirname(appOutDir), `MonkeyAI-${pkg.version}-win7-x64.exe`)])]
    for (const file of signedFiles) {
      const signature = inspectSignature(file)
      if (!signature.signed || !publisherMatches(publishers, signature.subject)) throw new Error(`Publisher mismatch: ${file}`)
    }
  }
  const report = { schema: 1, flavor: 'win7', version: pkg.version, buildHost: process.platform, win7Acceptance: 'pending', electron: { version: electronLock.version, archiveSha256: electronLock.sha256, executableCode: code }, runtime, runtimeBuild: runtimeRecord, runtimeWinpty, office, appAsarSha256: digest(regular(archive)), webFiles: webHashes, engine: { revision: source.revision, sha256: digest(engine), rootPatchSha256: toolchainLock.rootPatch.sha256, openatPatchSha256: toolchainLock.openatPatch.sha256, ripgrep: engineRecord.ripgrep, powershell: engineRecord.powershell }, native, updates }
  if (!afterPack) {
    report.startup = await verifyStartup({ appDirectory: appOutDir, reportFile: join(dirname(appOutDir), 'win7-startup-verification.json') })
    equal(report.startup.appAsarSha256, report.appAsarSha256, 'startup verified the same archive')
    equal(digest(regular(archive)), report.appAsarSha256, 'archive unchanged during startup verification')
  }
  const reportFile = join(dirname(appOutDir), afterPack ? 'win7-assembly-verification.json' : 'win7-package-verification.json')
  mkdirSync(dirname(reportFile), { recursive: true })
  writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n')
  console.log(`Win7 package verified (${afterPack ? 'assembly' : 'final'}): Electron ${electronLock.version}, legacy UI, Go runtime / Office payloads, local engine and WinPTY. Win7 acceptance pending.`)
  return report
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await verifyWin7Package(resolve(process.argv.slice(2).find(arg => arg !== '--dir') ?? join(desktop, 'dist/win-unpacked')), { directoryOnly: process.argv.includes('--dir') })
}

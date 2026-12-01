/**
 * [INPUT]: 依赖真实 electron-builder/NSIS、正式安装扩展和原生探针；隔离 PowerShell 模块路径，原子文件握手协调界面观察。
 * [OUTPUT]: 编译安装器；Windows 验证首次安装、可见完成状态、升级、失败提示及日志状态，
 *           以及阶段日志、同卷时不换临时目录、换过临时目录的升级（旧版卸载程序继承到它、装完还原并删掉目录）、
 *           挪过去的路径太长时不换、exe 与本次构建不符时重解后仍拒绝、旧版卸载失败即中止并弹出带退出码的错误框、
 *           卸载程序不见了照常升级；首次安装的目录带显式可继承的 S-1-15-2-2 读取与执行、目录里的 exe 继承到它。
 * [POS]: Windows 安装流程烟测；应用标识和名称均唯一，只安装临时替身，不调用签名。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, readdirSync, writeFileSync, renameSync, existsSync, rmSync, realpathSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { windowsPowerShellEnvironment } from './powershell-environment.mjs'

const require = createRequire(import.meta.url)
const builderRequire = createRequire(require.resolve('electron-builder'))
const { build, Platform, Arch } = require('electron-builder')
const { getMakeNsisPath, getNsisPluginsPath } = builderRequire('app-builder-lib/out/toolsets/windows.js')
const { nsisTemplatesDir } = builderRequire('app-builder-lib/out/targets/nsis/nsisUtil.js')
const { NsisScriptGenerator } = builderRequire('app-builder-lib/out/targets/nsis/nsisScriptGenerator.js')
const { load } = require('js-yaml')
const exec = promisify(execFile)
const desktop = fileURLToPath(new URL('..', import.meta.url))
const config = load(readFileSync(join(desktop, 'electron-builder.yml'), 'utf8'))
assert.equal(config.nsis.include, 'scripts/windows-installer.nsh')
assert.equal(config.nsis.oneClick, false)
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-installer-smoke-'))
const project = join(directory, 'apps', 'desktop')
const web = join(directory, 'apps', 'web', 'dist')
const payload = join(directory, 'payload')
// 名称故意不含 productName：可见更新不能触发上游目录页的“追加应用名”规则。
const installDir = join(directory, '安装目录 with spaces', 'custom-location')
const packageName = `monkeyai-installer-smoke-${randomUUID()}`
const productName = 'MonkeyAI Installer Smoke ' + randomUUID().slice(0, 8)
const executableName = productName + '.exe'
const cache = process.platform === 'win32' ? join(process.env.LOCALAPPDATA, packageName + '-updater') : null
const logPath = cache && join(cache, 'install.log')
const launchProbe = join(installDir, 'launch-probe.txt')

async function waitForFile(file, timeout = 10_000) {
  const deadline = Date.now() + timeout
  while (!existsSync(file) || !readFileSync(file, 'utf8').endsWith('\n')) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${file}`)
    await delay(100)
  }
}

let compiler

/** 应用替身：带文件版本（安装器按它核对装上的 exe），可选退出码（替身失败的旧版卸载程序） */
async function compileProbe(output, defines = []) {
  await exec(compiler.path, ['-V2', '-INPUTCHARSET', 'UTF8', `-DPROBE_OUTPUT=${output}`, ...defines, join(desktop, 'scripts/fixtures/installer-launch-probe.nsi')], { env: { ...process.env, ...compiler.env }, timeout: 30_000 })
}

function preparePayload(version, missingStyle = false) {
  const html = `<!doctype html>\n<script type="module" crossorigin src="/assets/index-${version}.js"></script>\n<link rel="stylesheet" crossorigin href="/assets/index-${version}.css">\n`
  mkdirSync(web, { recursive: true })
  writeFileSync(join(web, 'index.html'), html)
  rmSync(join(payload, 'resources'), { recursive: true, force: true })
  mkdirSync(join(payload, 'resources', 'web', 'assets'), { recursive: true })
  writeFileSync(join(payload, 'resources', 'app.asar'), 'non-executable smoke payload')
  writeFileSync(join(payload, 'resources', 'web', 'index.html'), html)
  writeFileSync(join(payload, 'resources', 'web', 'assets', `index-${version}.js`), 'smoke script')
  if (!missingStyle) writeFileSync(join(payload, 'resources', 'web', 'assets', `index-${version}.css`), 'smoke style')
  writeFileSync(join(project, 'package.json'), JSON.stringify({ name: packageName, version, description: 'Isolated NSIS regression fixture', author: 'MonkeyAI', main: 'index.js' }))
}

/**
 * expectedProbeVersion：编译期脚本读另一份应用目录（exe 版本不同、app.asar 相同），安装包里装的却是 payload，
 * 模拟「装上的 exe 不是本次构建的那个」。
 * forceTempRedirect：本机只有一个卷，用只给烟测的编译开关让安装器在同一个卷上也换临时目录（windows-update-temp.nsh）
 */
async function buildInstaller(version, { extension = true, missingStyle = false, perMachine = false, probeVersion = version, expectedProbeVersion, forceTempRedirect = false } = {}) {
  preparePayload(version, missingStyle)
  await compileProbe(join(payload, executableName), [`-DPROBE_VERSION=${probeVersion}.0`])
  let appDir = payload
  if (expectedProbeVersion) {
    appDir = join(directory, `expected-${version}`)
    mkdirSync(join(appDir, 'resources'), { recursive: true })
    copyFileSync(join(payload, 'resources', 'app.asar'), join(appDir, 'resources', 'app.asar'))
    await compileProbe(join(appDir, executableName), [`-DPROBE_VERSION=${expectedProbeVersion}.0`])
  }
  const nsis = { ...config.nsis, createDesktopShortcut: false, createStartMenuShortcut: false, perMachine }
  if (forceTempRedirect) {
    const wrapper = join(directory, `force-temp-redirect-${version}.nsh`)
    writeFileSync(wrapper, `!define MONKEYAI_UPDATE_TEMP_FORCE_REDIRECT\n!include "${join(desktop, config.nsis.include)}"\n`)
    nsis.include = wrapper
  } else if (extension) nsis.include = join(desktop, config.nsis.include)
  else {
    // 「旧版」替身不带扩展脚本：shortcutName / uninstallDisplayName 引用的产品名 LangString 定义在扩展里，一并去掉
    delete nsis.include
    delete nsis.shortcutName
    delete nsis.uninstallDisplayName
  }
  const output = join(directory, 'installers', version)
  // 只在这次构建期间指定：之后编译的状态探针没有 exe 文件名，不能带着它
  process.env.MONKEYAI_INSTALLER_APP_DIR = appDir
  try {
    await build({
      projectDir: project,
      prepackaged: payload,
      targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
      publish: 'never',
      config: {
        appId: 'com.chaitin.' + packageName,
        productName,
        electronVersion: require('electron/package.json').version,
        directories: { output },
        artifactName: `installer-${version}.exe`,
        win: { signExecutable: false, verifyUpdateCodeSignature: false },
        nsis,
        publish: null,
      },
    })
  } finally {
    delete process.env.MONKEYAI_INSTALLER_APP_DIR
  }
  const installer = join(output, `installer-${version}.exe`)
  assert.ok(existsSync(installer))
  return installer
}

async function runInstaller(installer, args, expectedCode = 0, interaction, env = process.env) {
  // 先等 PowerShell 编译完探针，再启动安装器，避免错过短暂的完成状态。
  const processFile = interaction && join(directory, `installer-observer-${randomUUID()}.pid`)
  const observeDialog = interaction
    ? exec(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', join(desktop, 'scripts/fixtures/installer-ui-probe.ps1'),
        '-InstallerProcessFile', processFile, '-InstallerExecutable', installer, '-Mode', interaction.mode,
        ...(interaction.expectedText ? ['-ExpectedText', interaction.expectedText] : []),
      ], { env: windowsPowerShellEnvironment(), windowsHide: true, timeout: 50_000 })
    : Promise.resolve()
  let child
  let timer
  try {
    if (interaction) {
      await Promise.race([
        waitForFile(processFile + '.ready'),
        observeDialog.then(() => { throw new Error('Installer UI observer exited before the installer started.') }),
      ])
    }
    // NSIS 的 /D= 和 _?= 必须原样位于命令行末尾，不能套 Node 自动添加的引号。
    child = spawn(installer, args, { argv0: `"${installer}"`, windowsVerbatimArguments: true, windowsHide: false, stdio: 'ignore', env })
    let timedOut = false
    timer = setTimeout(() => { timedOut = true; child.kill() }, 60_000)
    const running = new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', (code, signal) => {
        if (timedOut || signal) reject(new Error(`Installer did not finish: ${installer}`))
        else resolve(code)
      })
    })
    if (interaction && child.pid) {
      // 写完并关闭句柄后再公布文件，避免 PowerShell 读到半份 PID 或触发 Windows 共享冲突。
      writeFileSync(processFile + '.tmp', String(child.pid) + '\n')
      renameSync(processFile + '.tmp', processFile)
    }
    const [code] = await Promise.all([running, observeDialog])
    assert.equal(code, expectedCode, `installer exit status: ${installer}`)
  } catch (error) {
    child?.kill()
    observeDialog.child?.kill()
    throw error
  } finally {
    clearTimeout(timer)
    if (interaction) {
      rmSync(processFile, { force: true })
      rmSync(processFile + '.tmp', { force: true })
      rmSync(processFile + '.ready', { force: true })
      rmSync(processFile + '.ready.tmp', { force: true })
    }
  }
}

function installLog() {
  return readFileSync(logPath).toString('utf16le')
}

const READ_AND_EXECUTE = 0x200a9

/** 路径上 S-1-15-2-2（所有受限制的应用程序包）的允许条目；按 SID 读，不依赖系统语言里的账户名 */
async function sandboxRules(path) {
  const script = "$ErrorActionPreference = 'Stop'; (Get-Acl -LiteralPath $env:MONKEYAI_ACL_PATH).GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | Where-Object { $_.IdentityReference.Value -eq 'S-1-15-2-2' -and $_.AccessControlType -eq 'Allow' } | ForEach-Object { '{0}|{1}|{2}' -f [int]$_.FileSystemRights, $_.InheritanceFlags, $_.IsInherited }"
  const { stdout } = await exec(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], { env: windowsPowerShellEnvironment({ ...process.env, MONKEYAI_ACL_PATH: path }), windowsHide: true, timeout: 30_000 })
  return stdout.split(/\r?\n/).filter(Boolean).map(line => {
    const [rights, inheritance, inherited] = line.split('|')
    return { readAndExecute: (Number(rights) & READ_AND_EXECUTE) === READ_AND_EXECUTE, inheritance, inherited: inherited === 'True' }
  })
}

/** 各阶段都在日志里，且按给出的顺序 */
function assertStages(log, stages) {
  assert.deepEqual(stages.filter(stage => !log.includes(stage)), [], log)
  const positions = stages.map(stage => log.indexOf(stage))
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b), `阶段日志的顺序：${stages.join(' → ')}`)
}

async function uninstallFixture() {
  // 只查本例临时目录；目录回归失败时，也能清掉实际装到其他子目录的唯一测试应用。
  const relative = readdirSync(directory, { recursive: true }).find(file => basename(file) === `Uninstall ${productName}.exe`)
  if (!relative) return
  const source = join(directory, relative)
  const cleanup = join(directory, 'cleanup.exe')
  copyFileSync(source, cleanup)
  // 只运行一次卸载器，注册表记录删除后不再重复卸载；_?= 防止另起自删除进程。
  await runInstaller(cleanup, ['/S', '--updated', '/currentuser', `_?=${dirname(source)}`])
}

// 失败时打印能定位退出码来源的日志：安装器退出码本身不带原因，只有 install.log 的
// verification-failed / install-failed 与探针轨迹能说明是哪条失败路径。
function reportArtifacts(directory_, cacheDirectory) {
  const files = new Set([cacheDirectory && join(cacheDirectory, 'install.log'), join(directory_, 'state-probe.log'), join(directory_, 'probe-init.log')].filter(Boolean))
  for (const file of files) {
    if (!existsSync(file)) continue
    console.error(`---- ${file} ----`)
    console.error(readFileSync(file).toString('utf16le'))
  }
}

let keepArtifacts = false
try {
  mkdirSync(project, { recursive: true })
  mkdirSync(payload, { recursive: true })
  compiler = await getMakeNsisPath()
  // 预打包的替身没有 <输出目录>/win-unpacked：buildInstaller 用 MONKEYAI_INSTALLER_APP_DIR 告诉编译期脚本读哪份 exe 和 app.asar
  const oldInstaller = await buildInstaller('1.0.0', { extension: false })
  const newInstaller = await buildInstaller('1.0.1')
  const brokenInstaller = await buildInstaller('1.0.2', { missingStyle: true })
  // 全用户模式的编译覆盖用于防止引用仅在 per-user 模板里存在的变量。
  await buildInstaller('1.0.3', { perMachine: true })
  // 装上的 exe 与编译期记下的不符：模拟旧 exe 没被换掉
  const mismatchedInstaller = await buildInstaller('1.0.4', { probeVersion: '9.9.9', expectedProbeVersion: '1.0.4' })
  // 同一个卷上也换临时目录的安装器：核对旧版卸载程序继承到的目录、装完的还原，以及路径太长时不换
  const redirectInstaller = await buildInstaller('1.0.5', { forceTempRedirect: true })
  const failingUninstaller = join(directory, 'failing-uninstaller.exe')
  await compileProbe(failingUninstaller, ['-DPROBE_EXIT=2'])
  const recordingUninstaller = join(directory, 'recording-uninstaller.exe')
  await compileProbe(recordingUninstaller)
  const stateProbe = join(directory, 'state-probe.exe')
  const flags = new NsisScriptGenerator()
  flags.flags(['updated', 'force-run'])
  const flagsPath = join(directory, 'flags.nsh')
  writeFileSync(flagsPath, flags.build())
  await exec(compiler.path, [
    '-V2', '-INPUTCHARSET', 'UTF8', `-DPROBE_OUTPUT=${stateProbe}`, `-DPROJECT_DIR=${project}`,
    `-DINSTALLER_INCLUDE=${join(desktop, config.nsis.include)}`, `-DFLAGS_INCLUDE=${flagsPath}`,
    `-DNSIS_TEMPLATE_DIR=${nsisTemplatesDir}`, `-DNSIS_PLUGIN_DIR=${await getNsisPluginsPath()}`,
    `-DPROBE_CACHE_NAME=${packageName}-updater`, join(desktop, 'scripts/fixtures/installer-state-probe.nsi'),
  ], { env: { ...process.env, ...compiler.env }, timeout: 30_000 })

  if (process.platform === 'win32') {
    await runInstaller(stateProbe, [])
    const stateLog = readFileSync(join(directory, 'state-probe.log')).toString('utf16le')
    assert.match(stateLog, /error-state-preserved/)
    assert.match(stateLog, /clear-state-preserved/)
    await runInstaller(stateProbe, ['--updated', '--force-run', '--elevation-probe=1'])

    const freshParent = join(directory, '首次安装 with spaces')
    const freshInstall = join(freshParent, productName)
    await runInstaller(newInstaller, [`/D=${freshParent}`], 0, { mode: 'wizard' })
    const freshProbe = join(freshInstall, 'launch-probe.txt')
    await waitForFile(freshProbe)
    assert.equal(readFileSync(freshProbe, 'utf8'), '\r\n', '首次安装保留完成页，按默认选项启动一次且不带升级标志')
    assert.match(installLog(), /begin requested-progress=0/)
    assert.doesNotMatch(installLog(), /progress-visible|update-complete|launch-result=/)
    // 中文、空格目录上有显式、可继承的沙箱读取与执行，目录里已解压的 exe 继承到它
    assert.match(installLog(), /sandbox-acl result=0/)
    const directoryRules = await sandboxRules(freshInstall)
    assert.ok(directoryRules.some(rule => rule.readAndExecute && !rule.inherited && rule.inheritance === 'ContainerInherit, ObjectInherit'), JSON.stringify(directoryRules))
    const exeRules = await sandboxRules(join(freshInstall, executableName))
    assert.ok(exeRules.some(rule => rule.readAndExecute && rule.inherited), JSON.stringify(exeRules))
    await uninstallFixture()

    // /D 必须最后，NSIS 会将余下的命令行作为完整目录，包括空格和中文。
    await runInstaller(oldInstaller, ['/S', `/D=${installDir}`])
    assert.ok(existsSync(join(installDir, `Uninstall ${productName}.exe`)))
    assert.equal(existsSync(launchProbe), false)

    await runInstaller(newInstaller, ['--updated', '/S', '--force-run'], 0, { mode: 'update' })
    await waitForFile(launchProbe)
    assert.deepEqual(readFileSync(launchProbe, 'utf8').trim().split(/\r?\n/), ['--updated'], '主动更新必须自动启动且只启动一次')
    const active = installLog()
    assert.match(active, /begin requested-progress=1 scope=CurrentUser/)
    assert.match(active, /progress-visible marquee=1/)
    assert.match(active, /payload-verified/)
    // 各阶段按顺序进日志：临时目录（安装器按 GetTempPath 的顺序先看 TMP；同卷不换，卷查询本身要成功）、
    // 关闭旧版本、卸载旧版本、复制、核对版本与 app.asar
    const sameVolume = statSync(process.env.TMP || process.env.TEMP || tmpdir()).dev === statSync(installDir).dev
    assertStages(active, [
      ...(sameVolume ? ['update-temp skipped reason=same-volume'] : ['update-temp redirected']),
      'closing-old-version', 'old-version-closed', 'uninstall-old-version scope=SHELL_CONTEXT result=ok',
      ...(sameVolume ? [] : ['update-temp restored']),
      'files-installed', 'identity-verified version=1.0.1.0 asar=ok', 'sandbox-acl result=0', 'payload-verified',
    ])
    if (sameVolume) assert.doesNotMatch(active, /update-temp restored/)
    assert.match(active, /update-complete/)
    assert.equal((active.match(/launch-result=(ok|fallback)/g) ?? []).length, 1)
    assert.ok(active.indexOf('payload-verified') < active.indexOf('update-complete'))
    assert.ok(active.indexOf('update-complete') < active.indexOf('launch-result='))
    const completedAt = Number(active.match(/\+(\d+)ms \[[^\]]+\] update-complete/)[1])
    const launchedAt = Number(active.match(/\+(\d+)ms \[[^\]]+\] launch-result=/)[1])
    assert.ok(launchedAt - completedAt >= 1000, '完成提示至少停留一秒，再启动应用')
    assert.ok(active.includes(installDir), '必须保留原安装目录')

    await runInstaller(newInstaller, ['--updated', '/S'])
    const passive = installLog()
    assert.match(passive, /begin requested-progress=0/)
    assert.match(passive, /payload-verified/)
    assert.doesNotMatch(passive, /progress-visible|update-complete|launch-result=/)
    assert.equal(existsSync(launchProbe), false, '后台更新不得重新打开应用')

    // 破损产物的失败语义由退出码 2 与 install.log 的 verification-failed 覆盖，不再校验弹窗。
    // 因此这里不传 --force-run：可见更新会弹出原生错误框并等待点击、把安装器挂住，
    // 而静默更新下 MessageBox 的 /SD IDOK 直接返回，流程能自己走完。
    await runInstaller(brokenInstaller, ['--updated', '/S'], 2)
    const failed = installLog()
    assert.match(failed, /begin requested-progress=0/)
    assert.match(failed, /verification-failed.*index-1\.0\.2\.css/)
    assert.doesNotMatch(failed, /payload-verified|update-complete|launch-result=/)
    assert.equal(existsSync(launchProbe), false)

    // exe 版本与本次构建不符：重解一次仍不符，报错退出、不启动
    await runInstaller(mismatchedInstaller, ['--updated', '/S'], 2)
    const mismatched = installLog()
    assert.match(mismatched, /identity-mismatch kind=exe-version 9\.9\.9\.0 repair=extract/)
    assert.match(mismatched, /repair-failed kind=exe-version 9\.9\.9\.0/)
    assert.match(mismatched, /identity-failed kind=exe-version 9\.9\.9\.0/)
    assert.doesNotMatch(mismatched, /payload-verified|update-complete|launch-result=/)
    assert.equal(existsSync(launchProbe), false)

    // 旧版卸载程序返回失败：不再覆盖安装目录，直接报错退出。和上游一样静默安装也弹出错误框、带退出码，点掉它安装器才退出。
    // 真卸载程序先留一份，收尾时放回去
    const uninstaller = join(installDir, `Uninstall ${productName}.exe`)
    const realUninstaller = join(directory, 'real-uninstaller.exe')
    copyFileSync(uninstaller, realUninstaller)
    copyFileSync(failingUninstaller, uninstaller)
    try {
      await runInstaller(newInstaller, ['--updated', '/S'], 2, { mode: 'error', expectedText: 'exit code: 2' })
    } finally {
      copyFileSync(realUninstaller, uninstaller)
    }
    const blocked = installLog()
    assert.match(blocked, /uninstall-old-version scope=SHELL_CONTEXT result=exit=2/)
    assert.doesNotMatch(blocked, /files-installed|payload-verified|launch-result=/)

    // 卸载程序不见了（被杀毒软件隔离、被删）：照上游继续覆盖，装完核对通过就算成功，不能让这个目录再也更新不了
    rmSync(uninstaller)
    await runInstaller(newInstaller, ['--updated', '/S'])
    const orphaned = installLog()
    assert.match(orphaned, /uninstall-old-version scope=SHELL_CONTEXT result=launch-failed/)
    assert.match(orphaned, /identity-verified version=1\.0\.1\.0 asar=ok/)
    assert.match(orphaned, /payload-verified/)
    assert.ok(existsSync(uninstaller), '新安装写回了卸载程序，收尾时还能卸载')

    // 换过临时目录的更新：目录在安装目录真实位置的旁边。先用记下临时目录的替身当旧版卸载程序，证明它继承到的就是这个目录
    const redirectDir = join(realpathSync.native(dirname(installDir)), `_${productName}-update-temp`)
    copyFileSync(recordingUninstaller, uninstaller)
    rmSync(join(installDir, 'uninstaller-temp.txt'), { force: true })
    try {
      await runInstaller(redirectInstaller, ['--updated', '/S'])
    } catch (error) {
      copyFileSync(realUninstaller, uninstaller)
      throw error
    }
    const inherited = readFileSync(join(installDir, 'uninstaller-temp.txt'), 'utf16le').trim().replace(/\\+$/, '')
    assert.equal(inherited.toLowerCase(), redirectDir.toLowerCase(), '旧版卸载程序的临时目录换到了安装目录旁边')
    assertStages(installLog(), [`update-temp redirected dir=${redirectDir}`, 'uninstall-old-version scope=SHELL_CONTEXT result=ok', 'update-temp restored kept=0', 'files-installed', 'identity-verified version=1.0.5.0 asar=ok', 'payload-verified'])
    assert.equal(existsSync(redirectDir), false, '还原后删掉空的临时目录')

    // 真的旧版卸载程序在换过的目录里挪文件、退出时删掉它的插件目录，装完照常核对
    await runInstaller(redirectInstaller, ['--updated', '/S'])
    assertStages(installLog(), [`update-temp redirected dir=${redirectDir}`, 'uninstall-old-version scope=SHELL_CONTEXT result=ok', 'update-temp restored kept=0', 'identity-verified version=1.0.5.0 asar=ok', 'payload-verified'])
    assert.equal(existsSync(redirectDir), false)

    // 挪过去的路径会超过 MAX_PATH（目录 + \nsXXXX.tmp\old-install + 相对路径 > 259）：不换，沿用系统临时目录，更新照常装上
    const guard = join(installDir, 'deep-path-guard')
    mkdirSync(guard, { recursive: true })
    writeFileSync(join(guard, 'x'.repeat(Math.max(13, 259 + 5 - redirectDir.length - 23 - '\\deep-path-guard\\'.length))), '')
    await runInstaller(redirectInstaller, ['--updated', '/S'])
    const guarded = installLog()
    assert.match(guarded, /update-temp skipped reason=path-too-long length=\d+/)
    assert.doesNotMatch(guarded, /update-temp redirected|update-temp restored/)
    assert.match(guarded, /uninstall-old-version scope=SHELL_CONTEXT result=ok/)
    assert.match(guarded, /identity-verified version=1\.0\.5\.0 asar=ok/)
    assert.equal(existsSync(guard), false, '旧版卸载程序经系统临时目录挪走了深层文件')
    assert.equal(existsSync(redirectDir), false)
    console.log('Windows installer smoke passed: scopes, logging, stage log order, same-volume temp, first install, visible completion, background upgrades, preserved path, single launch, payload verification failure, version mismatch after repair, failed old uninstaller with its dialog, missing old uninstaller, redirected uninstaller temp, and the path length guard.')
  } else {
    console.log('NSIS compilation passed for original, visible-update, failed-payload, per-machine, version-mismatch, and forced temp redirect installers. Native execution requires Windows.')
  }
} catch (error) {
  keepArtifacts = true
  // 先把证据打出来，再决定留不留目录：以前这里删掉目录后，失败原因就只剩一个退出码。
  reportArtifacts(directory, cache)
  throw error
} finally {
  if (process.platform === 'win32') await uninstallFixture()
  if (keepArtifacts) {
    console.error(`[installer-smoke] 失败现场已保留，可直接查看：\n  临时目录 ${directory}\n  安装缓存 ${cache ?? '(非 Windows，无缓存)'}`)
  } else {
    if (cache) rmSync(cache, { recursive: true, force: true })
    rmSync(directory, { recursive: true, force: true })
  }
}

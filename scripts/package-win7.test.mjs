/**
 * [INPUT]: 依赖真实 flavor 规则、清单、构建命令与临时双宿主目录。
 * [OUTPUT]: 验证 Windows 发布者复用、目标隔离、MSVC 路径转义与源码测试的 CI 前置条件。
 * [POS]: Win7 发行边界回归；不把伪造工具链当作成功构建。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { artifactNamePrefixes, artifactNameTemplate, parsePackageArgs, resolveUpdateFeed, updateFeedUrl, validateReleaseEnvironment, desktopDirectory } from './package-config.mjs'
import { cleanBuildInputs, packageCommands, verifyWin7BuildInputs, windowsPublisherName, windowsSigningPlan } from './package.mjs'
import { binFiles, goPrograms, resourcesProblems, WIN7_BIN_FILTER, WIN7_BUILD_FILES } from './package-manifest.mjs'
import { expectedFuses, EXPECTED_FUSES } from './package-fuses.mjs'
import { writeDesktopVersions } from './version.mjs'
import { verifyRelease } from './verify-release.mjs'
import { nativeMsvc, rustEnvironment, officeLock } from './rust-win7.mjs'
import { targetGoToolchain } from './toolchains.mjs'
const load = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const yaml = load('js-yaml')
const root = fileURLToPath(new URL('../', import.meta.url))
const target = parsePackageArgs(['--win7'])

// 只覆盖「路径含空格」：真实的 VS 装在 "C:\Program Files\Microsoft Visual Studio\..."，
// 不含 &。cmd 对 & 会做二次解析（call 里再解析一次），引号也挡不住，测试守不住这条边界。
test('MSVC 激活保留含空格的路径，批处理失败不能继续', { skip: process.platform !== 'win32' }, t => {
  const project = mkdtempSync(join(tmpdir(), 'msvc activation '))
  t.after(() => rmSync(project, { recursive: true, force: true }))
  const installation = join(project, 'Visual Studio Build Tools')
  const tools = join(installation, 'Common7', 'Tools')
  mkdirSync(tools, { recursive: true })
  const developer = join(tools, 'VsDevCmd.bat')
  const environment = join(project, 'github-env')
  const script = readFileSync(join(root, 'scripts/activate-msvc.ps1'), 'utf8')
  // 从 DevShell 分支之后开始：夹具里没有那个 DLL，脚本会走临时 .bat 的回退路径
  const activation = script.slice(script.indexOf('$devShell ='))
  assert.ok(activation.startsWith('$devShell ='))
  assert.ok(activation.includes('Enter-VsDevShell'), '优先走 DevShell 模块')
  assert.ok(activation.includes('call VsDevCmd.bat -arch=x64 -host_arch=x64'), '回退路径按裸名调用')
  const probe = join(project, 'activate.ps1')
  for (const mode of ['Legacy', 'Standard']) {
    writeFileSync(probe, `$ErrorActionPreference = 'Stop'\n$PSNativeCommandArgumentPassing = '${mode}'\n$installation = '${installation.replaceAll("'", "''")}'\n${activation}`)
    writeFileSync(environment, '')
    writeFileSync(developer, [
      '@echo off',
      'if not "%~1"=="-arch=x64" exit /b 21',
      'if not "%~2"=="-host_arch=x64" exit /b 22',
      'set "VSCMD_ARG_TGT_ARCH=x64"',
      'set "VCToolsVersion=fixture-msvc"',
      'set "WindowsSDKVersion=fixture-sdk"',
      'set "INCLUDE=C:\\SDK Path\\include;C:\\Other SDK\\include"',
      'set "MONKEYAI_PRIVATE=not-exported"',
      'exit /b 0',
      '',
    ].join('\r\n'))
    const options = { env: { ...process.env, GITHUB_ENV: environment }, encoding: 'utf8', timeout: 30_000 }
    const output = execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', probe], options)
    assert.match(output, /MSVC fixture-msvc; SDK fixture-sdk/)
    const exported = readFileSync(environment, 'utf8')
    assert.match(exported, /^VSCMD_ARG_TGT_ARCH=x64$/m)
    assert.match(exported, /^INCLUDE=C:\\SDK Path\\include;C:\\Other SDK\\include$/m)
    assert.ok(!exported.includes('MONKEYAI_PRIVATE'))
    writeFileSync(developer, '@echo off\r\nexit /b 37\r\n')
    writeFileSync(environment, '')
    assert.throws(() => execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', probe], { ...options, stdio: 'pipe' }), error => {
      assert.match(error.stderr, /VsDevCmd failed with exit code 37/)
      return true
    })
    assert.equal(readFileSync(environment, 'utf8'), '')
  }
})

test('子模块源码测试与无子模块的 quality 检查分开，完整检查仍执行源码回归', () => {
  const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const workflow = yaml.load(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'))
  for (const file of ['powershell-win7.test.mjs', 'win7-imports.test.mjs']) {
    assert.ok(!scripts['test:package'].includes(file))
    assert.ok(scripts['test:win7-source'].includes(file))
  }
  assert.ok(scripts.check.includes('pnpm test:win7-source'))
  assert.ok(workflow.jobs.quality.steps.some(step => step.run === 'pnpm test:package'))
  assert.ok(!workflow.jobs.quality.steps.some(step => step.run?.includes('test:win7-source')))
  const integration = workflow.jobs.integration.steps
  assert.ok(integration.some(step => step.uses?.startsWith('actions/checkout@') && step.with?.submodules === 'recursive'))
  assert.ok(integration.some(step => step.run === 'pnpm test:win7-source'))
})

test('Win7 原生命令各占一个 CI 步骤，视觉回归失败不能被后续命令覆盖', () => {
  for (const [file, job] of [['ci.yml', 'win7'], ['desktop.yml', 'build']]) {
    const steps = yaml.load(readFileSync(join(root, '.github/workflows', file), 'utf8')).jobs[job].steps
    for (const command of ['pnpm test:win7-host', 'pnpm --filter @monkeyai/web build', ...['compat', 'platform', 'startup', 'css', 'layout'].map(name => `pnpm --filter @monkeyai/desktop-win7 smoke:${name}`), 'node scripts/prepare-win7-acceptance.mjs']) {
      const step = steps.find(step => step.run === command)
      assert.ok(step, `${file} 缺少独立步骤：${command}`)
      assert.equal(step['continue-on-error'], undefined)
      if (file === 'desktop.yml') assert.equal(step.if, "matrix.flavor == 'win7'")
    }
    assert.ok(steps.some(step => step.run?.startsWith('./.cache/win7-acceptance/win7-acceptance.ps1 ') && !step.run.includes('\n')))
    assert.ok(!steps.some(step => step.run?.includes('scripts/prepare-win7-rust.mjs')))
  }
})

test('Win7 只接受 x64 NSIS，默认现代目标与路径不变', () => {
  assert.equal(target.os, 'win'); assert.equal(target.arch, 'x64'); assert.equal(target.flavor, 'win7')
  for (const args of [['--win7','--arm64'],['--win7','--mac'],['--win7','--win-target','portable']]) assert.throws(() => parsePackageArgs(args))
  const modern = parsePackageArgs(['--win','--x64'])
  assert.equal(modern.flavor, undefined)
  assert.equal(desktopDirectory('/repo', modern), join('/repo','apps/desktop'))
  assert.equal(desktopDirectory('/repo', target), join('/repo','apps/desktop-win7'))
  assert.equal(artifactNamePrefixes('MonkeyAI Legacy', '26.1015.1', target)[0], 'MonkeyAI-26.1015.1-win7-x64.')
})

test('共用更新根地址，预检和 builder 仍隔离现代与 Win7 更新目录', () => {
  const env = { MONKEYAI_UPDATE_BASE_URL: 'https://updates.test/releases/', WIN_SIGN_SERVER: 'https://sign.test', WIN_SIGN_TOKEN: 'fixture' }
  for (const [current, platform] of [[target, 'win7'], [{ os: 'win', arch: 'x64' }, 'win']]) {
    const expected = `https://updates.test/releases/${platform}/x64/`
    const feed = validateReleaseEnvironment(env, current)
    assert.equal(feed, expected)
    assert.equal(resolveUpdateFeed(env.MONKEYAI_UPDATE_BASE_URL, current), expected)
    assert.equal(updateFeedUrl(env.MONKEYAI_UPDATE_BASE_URL, current), expected)
    assert.ok(packageCommands('/repo', current, feed).at(-1).args.includes(`--config.publish.url=${expected}`))
    assert.throws(() => validateReleaseEnvironment({ ...env, MONKEYAI_UPDATE_BASE_URL: '' }, current), /MONKEYAI_UPDATE_BASE_URL/)
  }
})

test('Win7 签名复用现代 publisherName，仅用已有签名服务配置即可生成 builder 参数', t => {
  const project = mkdtempSync(join(tmpdir(), 'win7-shared-publisher-'))
  t.after(() => rmSync(project, { recursive: true, force: true }))
  mkdirSync(join(project, 'apps/desktop'), { recursive: true })
  const config = join(project, 'apps/desktop/electron-builder.yml')
  const env = { WIN_SIGN_SERVER: 'https://sign.example.test', WIN_SIGN_TOKEN: 'fixture', MONKEYAI_UPDATE_BASE_URL: 'https://updates.example.test' }
  for (const name of ['共享发布者', 'CN=Publisher, O=Org']) {
    writeFileSync(config, yaml.dump({ win: { signtoolOptions: { publisherName: name } } }))
    const publisherName = windowsPublisherName(project)
    assert.equal(publisherName, name)
    const plan = windowsSigningPlan(target, { release: false, env, publisherName })
    assert.equal(plan.sign, true)
    const feed = validateReleaseEnvironment(env, target)
    assert.equal(feed, 'https://updates.example.test/win7/x64/')
    const args = packageCommands(project, target, feed, undefined, plan.publisherName).at(-1).args
    assert.ok(args.includes(`--config.win.signtoolOptions.publisherName=${name}`))
  }
  assert.throws(() => windowsSigningPlan(target, { release: false, env, publisherName: undefined }), /publisherName/)
})

test('Win7 未签名命名保持独立平台，并与清单和 builder 参数一致', () => {
  const unsigned = { ...target, unsigned: true }
  assert.equal(artifactNameTemplate(unsigned), 'MonkeyAI-${version}-win7-${arch}-unsigned.${ext}')
  assert.equal(artifactNamePrefixes('MonkeyAI Legacy', '26.1016.8', unsigned)[0], 'MonkeyAI-26.1016.8-win7-x64-unsigned.')
  assert.equal(artifactNamePrefixes('MonkeyAI Legacy', '26.1016.8', target)[0], 'MonkeyAI-26.1016.8-win7-x64.')
  const installer = packageCommands('/repo', unsigned).at(-1)
  assert.ok(installer.args.includes('--config.artifactName=MonkeyAI-${version}-win7-${arch}-unsigned.${ext}'))
})

test('Win7 构建及 bin 白名单不包含关闭的能力，配置与唯一清单一致', () => {
  const commands = packageCommands('/repo',target)
  assert.deepEqual(commands.filter(command => command.label.startsWith('编译 agent') || command.label === '编译 runtime').map(command => command.args), [[join('/repo', 'scripts/go-win7.mjs')]])
  assert.ok(commands.some(command => command.args.includes('build:win7')))
  assert.ok(!commands.some(command => /browser-native-host|dpapi|browser-extension/.test(JSON.stringify(command))))
  assert.deepEqual(goPrograms('win','win7'),['ohmyagent','monkeyai-runtime'])
  assert.deepEqual(binFiles('win','win7'),[...WIN7_BIN_FILTER].sort())
  const config=yaml.load(readFileSync(new URL('../apps/desktop-win7/electron-builder.yml',import.meta.url),'utf8'))
  assert.deepEqual(config.extraResources.find(entry => entry.to==='bin').filter,WIN7_BIN_FILTER)
  assert.deepEqual(config.extraResources.find(entry => entry.to==='build').filter,WIN7_BUILD_FILES)
  assert.equal(expectedFuses(target).GrantFileProtocolExtraPrivileges,undefined)
  assert.deepEqual(expectedFuses(),EXPECTED_FUSES)
  assert.equal(targetGoToolchain(root,target),'go1.27.1')
})

test('清理 Win7 输入只影响独立目录，现代二进制与 dist 保留', t => {
  const project=mkdtempSync(join(tmpdir(),'win7-clean-'));t.after(()=>rmSync(project,{recursive:true,force:true}))
  for (const file of ['apps/desktop/resources/bin/win-x64/keep','apps/web/dist/keep','apps/desktop/out/keep','apps/desktop-win7/resources/bin/win-x64/drop','apps/web/dist-win7/drop']) {
    const path=join(project,file);mkdirSync(join(path,'..'),{recursive:true});writeFileSync(path,'sentinel')
  }
  cleanBuildInputs(project,target)
  assert.ok(existsSync(join(project,'apps/desktop/resources/bin/win-x64/keep')))
  assert.ok(existsSync(join(project,'apps/web/dist/keep')))
  assert.ok(existsSync(join(project,'apps/desktop/out/keep')))
  assert.ok(!existsSync(join(project,'apps/web/dist-win7/drop')))
  const resources=join(project,'resources');mkdirSync(join(resources,'bin'),{recursive:true})
  for (const name of binFiles('win','win7')) { const file = join(resources,'bin',name); mkdirSync(join(file,'..'),{recursive:true}); writeFileSync(file,'fixture') }
  mkdirSync(join(resources,'browser-extension'))
  assert.match(resourcesProblems(resources,'win','win7').join('\n'),/browser-extension/)
})

test('重复准备资源会移除已删除的字体和图标，保留原生输出；缓存包含完整资源', t => {
  const project = mkdtempSync(join(tmpdir(), 'win7-resources-'))
  t.after(() => rmSync(project, { recursive: true, force: true }))
  const source = join(project, 'apps/desktop/resources'), host = join(project, 'apps/desktop-win7')
  for (const path of [join(source, 'fonts'), join(source, 'tray'), join(host, 'scripts'), join(host, 'build'), join(host, 'resources/bin')]) mkdirSync(path, { recursive: true })
  writeFileSync(join(source, 'icon.png'), 'icon')
  writeFileSync(join(source, 'tray/current.png'), 'current')
  writeFileSync(join(source, 'tray/removed.png'), 'old')
  writeFileSync(join(source, 'fonts/removed.ttf'), 'old font')
  writeFileSync(join(host, 'resources/bin/keep'), 'native output')
  for (const file of ['scripts/prepare-resources.mjs', 'build/powershell-probe.ps1']) copyFileSync(join(root, 'apps/desktop-win7', file), join(host, file))
  const run = () => execFileSync(process.execPath, [join(host, 'scripts/prepare-resources.mjs')])
  run()
  rmSync(join(source, 'fonts'), { recursive: true })
  rmSync(join(source, 'tray/removed.png'))
  run()
  assert.ok(!existsSync(join(host, 'resources/fonts/removed.ttf')))
  assert.ok(!existsSync(join(host, 'resources/tray/removed.png')))
  assert.equal(readFileSync(join(host, 'resources/tray/current.png'), 'utf8'), 'current')
  assert.equal(readFileSync(join(host, 'resources/bin/keep'), 'utf8'), 'native output')
  assert.ok(existsSync(join(host, 'resources/installer/powershell-probe.nsh')))
  const task = JSON.parse(readFileSync(join(root, 'turbo.json'), 'utf8')).tasks['@monkeyai/desktop-win7#build']
  assert.ok(task.inputs.includes('$TURBO_ROOT$/apps/desktop/resources/fonts/**'))
  for (const output of ['resources/fonts/**', 'resources/installer/**']) assert.ok(task.outputs.includes(output))
})

test('一次版本变更同步两个宿主，发行拒绝版本不一致', t => {
  const project=mkdtempSync(join(tmpdir(),'win7-version-'));t.after(()=>rmSync(project,{recursive:true,force:true}))
  for (const name of ['desktop','desktop-win7']) {mkdirSync(join(project,'apps',name),{recursive:true});writeFileSync(join(project,'apps',name,'package.json'),JSON.stringify({version:'26.1015.1',name}))}
  mkdirSync(join(project,'release-notes'));writeFileSync(join(project,'release-notes/26.1015.2.md'),'更新')
  writeDesktopVersions(project,'26.1015.2')
  assert.equal(verifyRelease(project,'v26.1015.2'),'26.1015.2')
  writeFileSync(join(project,'apps/desktop-win7/package.json'),JSON.stringify({version:'26.1015.1'}))
  assert.throws(()=>verifyRelease(project,'v26.1015.2'),/desktop-win7/)
})

test('Rust 原生构建固定 CRT/API 参数，并拒绝非 Windows 或未激活的 MSVC', () => {
  assert.throws(()=>nativeMsvc({},'darwin'),/Windows x64 MSVC/)
  assert.throws(()=>nativeMsvc({},'win32'),/developer environment/)
  const env=rustEnvironment(officeLock.channel,'source','target',{RUSTFLAGS:'bad',CL:'/MD',CFLAGS_x86_64_pc_windows_msvc:'bad'})
  assert.equal(env.RUSTFLAGS,undefined);assert.equal(env.CL,undefined);assert.equal(env.CFLAGS_x86_64_pc_windows_msvc,undefined)
  assert.match(env.CFLAGS,/_WIN32_WINNT=0x0601/)
  assert.match(env.CARGO_ENCODED_RUSTFLAGS,/target-feature=\+crt-static/)
  assert.equal(env.RUSTUP_TOOLCHAIN,officeLock.channel)
})

test('Mac 可从源码交叉构建；仅显式指定的 Rust 输入必须预先存在', t => {
  const project=mkdtempSync(join(tmpdir(),'win7-host-input-'));t.after(()=>rmSync(project,{recursive:true,force:true}))
  assert.doesNotThrow(()=>verifyWin7BuildInputs(project,{os:'win',arch:'x64'},{platform:'darwin',env:{}}))
  assert.doesNotThrow(()=>verifyWin7BuildInputs(project,target,{platform:'win32',env:{}}))
  assert.deepEqual(verifyWin7BuildInputs(project,target,{platform:'darwin',env:{}}),{})
  assert.throws(()=>verifyWin7BuildInputs(project,target,{platform:'darwin',env:{MONKEYAI_WIN7_RIPGREP_DIR:join(project,'missing')}}),/MONKEYAI_WIN7_RIPGREP_DIR/)
  const stale = join(project,'.cache/ripgrep-win7/output')
  mkdirSync(stale,{recursive:true});writeFileSync(join(stale,'ripgrep-build.json'),'{}')
  assert.deepEqual(verifyWin7BuildInputs(project,target,{platform:'darwin',env:{}}),{})
  assert.throws(()=>verifyWin7BuildInputs(project,target,{platform:'darwin',env:{MONKEYAI_WIN7_RIPGREP_DIR:stale}}))
})

test('预编译输入不能放在随后清空的输出目录，失败不删除输入', t => {
  const project=mkdtempSync(join(tmpdir(),'win7-protect-input-'));t.after(()=>rmSync(project,{recursive:true,force:true}))
  const input=join(project,'apps/desktop-win7/resources/bin/win-x64')
  mkdirSync(input,{recursive:true});writeFileSync(join(input,'keep'),'sentinel')
  for (const platform of ['darwin','win32']) assert.throws(()=>verifyWin7BuildInputs(project,target,{platform,env:{MONKEYAI_WIN7_RIPGREP_DIR:input}}),/不能位于将被清理/)
  assert.equal(readFileSync(join(input,'keep'),'utf8'),'sentinel')
})

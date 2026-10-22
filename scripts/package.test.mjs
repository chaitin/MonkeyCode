/**
 * [INPUT]: 依赖打包输入规则、产物与 ICNS 验证函数、临时文件系统。
 * [OUTPUT]: 验证默认严格签名、未签名禁用自动签名与凭据、图标和资源完整性。
 * [POS]: 打包脚本测试入口；使用隔离产物检查发行约束。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { finished } from 'node:stream/promises'
import { delimiter, dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { BUILD_INPUTS, MINIMUM_FREE_BYTES, binaryDirectory, cleanBuildInputs, freeDiskBytes, installerEnvironment, parsePackageArgs, packageCommands, packageEnvironment, resolveUpdateFeed, verifyBinDirectory, verifyBuildInfo, verifyDiskSpace, verifyGoToolchains, verifyMacNotarization, verifyMacSigning, verifyOfficePreviewPayload, verifyPptxPayload, verifyResources, verifyRuntimePayload, verifyWebPayload, verifyWindowsSignatures, webPayloadDir,
webPayloadProblems,
windowsPublisherName,
windowsSignedFiles, verifyRuntimeWinptyPayload,
windowsSigningPlan,
writePackageChecksums } from './package.mjs'
import { parseDn } from './win-sign.mjs'
import { SIGNING_ENVIRONMENT, artifactNamePrefixes, artifactNameTemplate, buildEnvironment } from './package-config.mjs'
import { binFiles, RUNTIME_LICENSE_FILE } from './package-manifest.mjs'
import { collectBuildInfo, writeBuildInfo } from './build-info.mjs'
import { pinnedGoToolchain } from './toolchains.mjs'
import { LINUX_GLIBC, cargoInvocation, crossPreflightProblems, officePreviewBinaryPath, officePreviewFontPath, onPath, stageOfficePreviewFont, toolDirectories, toolEnvironment } from './office-preview-server.mjs'
import { runtimeBinaryPath } from './runtime-go.mjs'
import { macIconProblems, verifyMacIcon } from './package-icons.mjs'
import { binaryMatchesTarget, nativeModulePatterns, nativeModuleProblems, prebuildFilePatterns, prepareNative } from './package-native.mjs'

const mac = { platform: 'darwin', arch: 'arm64' }

test('未签名模式剥离全部凭据，禁用签名校验且保留安装包与更新源', async () => {
  const source = { PATH: 'fixture-path', MONKEYAI_UPDATE_BASE_URL: 'https://updates.example.test', CSC_LINK: 'certificate', WIN_CSC_LINK: 'certificate', CSC_NAME: 'identity', APPLE_ID: 'partial', APPLE_API_KEY_P8: 'invalid', WIN_SIGN_TOKEN: 'partial' }
  const original = { ...source }
  for (const os of ['mac', 'win', 'linux']) {
    const target = parsePackageArgs(['--' + os, '--x64', '--unsigned'], mac)
    assert.equal(target.unsigned, true)
    assert.equal(target.dir, false)
    assert.equal(target.noUpdate, false)
    const env = installerEnvironment(target, source)
    assert.deepEqual(env, { PATH: source.PATH, MONKEYAI_UPDATE_BASE_URL: source.MONKEYAI_UPDATE_BASE_URL, CSC_IDENTITY_AUTO_DISCOVERY: 'false' })
    assert.deepEqual(windowsSigningPlan(target, { release: true, env: source }), { sign: false })
    verifyMacSigning('/missing', target, () => assert.fail('不得校验签名'))
    assert.equal(verifyMacNotarization('/missing', target, source, () => assert.fail('不得校验公证')), false)
    verifyWindowsSignatures('/missing', target, { sign: false }, { inspect: () => assert.fail('不得校验签名') })
    const args = packageCommands('/project', target, resolveUpdateFeed(source.MONKEYAI_UPDATE_BASE_URL, target)).at(-1).args
    assert.ok(args.includes('--config.forceCodeSigning=false'))
    assert.ok(args.some(arg => arg.startsWith('--config.publish.url=')))
  }
  assert.deepEqual(source, original)
})

test('真实 electron-builder 解析未签名覆盖并阻止 macOS 与 Windows 签名入口', async t => {
  const desktopRequire = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
  const builderRequire = createRequire(desktopRequire.resolve('electron-builder'))
  const { configureBuildCommand, createYargs, normalizeOptions } = desktopRequire('electron-builder/out/builder.js')
  const { MacPackager } = builderRequire('app-builder-lib/out/macPackager.js')
  const { WinPackager } = builderRequire('app-builder-lib/out/winPackager.js')
  t.mock.method(builderRequire('app-builder-lib/out/codeSign/macCodeSign.js'), 'isSignAllowed', () => true)
  for (const os of ['mac', 'win']) {
    const args = packageCommands('/project', { os, arch: 'x64', unsigned: true }).at(-1).args.slice(1)
    const { config } = normalizeOptions(configureBuildCommand(createYargs()).parse(args))
    // 使用真实 schema 校验及 CLI boolean 规范化，防止字符串 false 被当成真值。
    await builderRequire('app-builder-lib/out/util/config/config.js').validateConfiguration(config, { isEnabled: false })
    assert.equal(config.forceCodeSigning, false)
    // 未签名产物在文件名里带 -unsigned，避免和正式签名包混淆；占位符由 electron-builder 展开。
    assert.equal(config.artifactName, '${productName}-${version}-${os}-${arch}-unsigned.${ext}')
    if (os === 'mac') {
      assert.equal(config.mac.identity, null)
      assert.equal(config.mac.notarize, false)
      assert.equal(config.dmg.sign, false)
      let skipped = false
      assert.equal(await MacPackager.prototype.sign.call({ helper: { handleNullIdentity: () => { skipped = true; return false } } }, '/missing', config.mac, 1), false)
      assert.equal(skipped, true)
    } else {
      assert.equal(config.win.signExecutable, false)
      const context = { platformSpecificBuildOptions: config.win, shouldSignFile: WinPackager.prototype.shouldSignFile }
      assert.equal(WinPackager.prototype.createTransformerForExtraFiles.call(context, {}), null)
      for (const file of ['MonkeyAI.exe', 'resources/bin/ohmyagent.exe', 'installer.exe', 'uninstaller.exe', 'elevate.exe']) assert.equal(await WinPackager.prototype.signIf.call(context, file), false)
    }
  }
})

test('missing CI certificate secrets stay absent while configured signing inputs and empty passwords are preserved', () => {
  const input = { CSC_LINK: '  ', WIN_CSC_LINK: '', CSC_INSTALLER_LINK: '', CSC_KEY_PASSWORD: '', CSC_IDENTITY_AUTO_DISCOVERY: 'false', MONKEYAI_UPDATE_BASE_URL: 'https://updates.example.com/desktop' }
  assert.deepEqual(packageEnvironment(input), { WIN_CSC_LINK: '', CSC_KEY_PASSWORD: '', CSC_IDENTITY_AUTO_DISCOVERY: 'false', MONKEYAI_UPDATE_BASE_URL: input.MONKEYAI_UPDATE_BASE_URL })
  assert.equal(input.CSC_LINK, '  ', 'preparing child processes must not mutate the caller environment')
  for (const value of ['/certificates/signing.p12', 'https://certificates.example.com/signing.p12', 'data:application/x-pkcs12;base64,Zml4dHVyZQ==']) {
    const configured = { ...input, CSC_LINK: value, WIN_CSC_LINK: value, CSC_INSTALLER_LINK: value, CSC_KEY_PASSWORD: ' password ' }
    assert.deepEqual(packageEnvironment(configured), configured)
  }
  const windowsDisabled = { CSC_LINK: '/certificates/signing.p12', WIN_CSC_LINK: '' }
  assert.deepEqual(packageEnvironment(windowsDisabled), windowsDisabled, 'empty WIN_CSC_LINK explicitly disables the shared certificate on Windows')
})

test('package defaults to the host and applies Linux aliases and explicit architecture to the whole build', () => {
  assert.deepEqual(parsePackageArgs([], mac), { os: 'mac', arch: 'arm64', dir: false, noUpdate: false, help: false })
  for (const flag of ['-l', '--linux']) {
    const target = parsePackageArgs([flag, '--x64'], mac)
    assert.deepEqual(target, { os: 'linux', arch: 'x64', dir: false, noUpdate: false, help: false })
    const commands = packageCommands('/project', target)
    assert.deepEqual(commands[0].args.slice(-4), ['--os', 'linux', '--arch', 'x64'])
    assert.ok(commands.at(-1).args.includes('--linux'))
    assert.ok(commands.at(-1).args.includes('--x64'))
    assert.deepEqual(commands.at(-1).args.slice(-2), ['--publish', 'never'])
    assert.equal(commands.filter(command => command.args.includes('--run')).length, 4)
    assert.deepEqual(commands.find(command => command.label === '编译浏览器连接').args.slice(-4), ['--os', 'linux', '--arch', 'x64'])
    // Go 运行时随安装包编译，目标与引擎一致，放在引擎旁边的目录里
    const runtime = commands.find(command => command.label === '编译 runtime')
    assert.deepEqual(runtime.args.slice(-4), ['--os', 'linux', '--arch', 'x64'])
    assert.ok(runtime.args[0].endsWith('runtime-go.mjs'))
    // 期望路径用 join 拼：这组测试也在 Windows 的 tag 流水线上跑，分隔符不能写死
    assert.equal(runtimeBinaryPath('/project', target), join('/project', 'apps/desktop/resources/bin/linux-x64/monkeyai-runtime'))
    // Rust 预览服务同样随安装包编译，目标与引擎一致
    const preview = commands.find(command => command.label === '编译 office 预览服务')
    assert.deepEqual(preview.args.slice(-4), ['--os', 'linux', '--arch', 'x64'])
    assert.ok(preview.args[0].endsWith('office-preview-server.mjs'))
    assert.equal(officePreviewBinaryPath('/project', target), join('/project', 'apps/desktop/resources/bin/linux-x64/office-preview-server'))
  }
  assert.equal(runtimeBinaryPath('/project', { os: 'win', arch: 'x64' }), join('/project', 'apps/desktop/resources/bin/win-x64/monkeyai-runtime.exe'))
  assert.equal(officePreviewBinaryPath('/project', { os: 'win', arch: 'x64' }), join('/project', 'apps/desktop/resources/bin/win-x64/office-preview-server.exe'))
  assert.equal(parsePackageArgs(['-w', '--x64'], mac).os, 'win')
  assert.equal(parsePackageArgs(['-m', '--arm64'], mac).os, 'mac')
  assert.ok(packageCommands('/project', parsePackageArgs(['-l', '--dir'], mac)).at(-1).args.includes('--dir'))
})

test('ambiguous targets and unsupported options fail before any build begins', () => {
  for (const args of [['-l', '-m'], ['--x64', '--arm64'], ['--ia32'], ['--linux', 'appimage'], ['--publish', 'always']]) assert.throws(() => parsePackageArgs(args, mac))
})

test('a distributable build refuses to start without an update root, and saying so out loud keeps local testing working', () => {
  const target = { os: 'linux', arch: 'x64' }
  // 未配置的 CI 仓库变量传进来就是空串，和完全没设一样，都不能当作配置过
  for (const base of [undefined, '', '   ']) {
    assert.throws(() => resolveUpdateFeed(base, target), /MONKEYAI_UPDATE_BASE_URL/)
    assert.equal(resolveUpdateFeed(base, { ...target, dir: true }), undefined)
    assert.equal(resolveUpdateFeed(base, { ...target, noUpdate: true }), undefined)
  }
  assert.equal(resolveUpdateFeed(' https://updates.example.test/releases ', target), 'https://updates.example.test/releases/linux/x64/')
  assert.deepEqual(parsePackageArgs(['-l', '--x64', '--no-update'], mac), { os: 'linux', arch: 'x64', dir: false, noUpdate: true, help: false })
  // 地址本身写错了，--no-update 不该把它放过去
  assert.throws(() => resolveUpdateFeed('http://updates.example.test', { ...target, noUpdate: true }), /HTTPS/)
})

test('macOS installers require a distribution signature while directory-only and other-platform builds retain their existing flow', () => {
  for (const arch of ['arm64', 'x64']) {
    const args = packageCommands('/project', { os: 'mac', arch, dir: false }).at(-1).args
    assert.ok(args.includes('--config.forceCodeSigning=true'))
    assert.ok(args.includes('--config.mac.type=distribution'))
  }
  for (const target of [{ os: 'mac', arch: 'arm64', dir: true }, { os: 'win', arch: 'x64', dir: false }, { os: 'linux', arch: 'x64', dir: false }]) {
    assert.equal(packageCommands('/project', target).at(-1).args.some(arg => arg.includes('forceCodeSigning')), false)
    verifyMacSigning('/missing-project', target, () => { throw new Error('codesign should not run') })
  }
})

test('windows packaging can override the installer shape, and other platforms reject the flag', () => {
  const win = parsePackageArgs(['-w', '--x64', '--win-target', 'zip'], mac)
  assert.deepEqual(win, { os: 'win', arch: 'x64', dir: false, noUpdate: false, help: false, winTarget: 'zip' })
  const args = packageCommands('/project', win).at(-1).args
  assert.ok(args.includes('--config.win.target=zip'))
  assert.ok(args.includes('--win'))
  // 默认不加覆盖，仍由 electron-builder.yml 的 nsis 决定
  assert.equal(packageCommands('/project', { os: 'win', arch: 'x64', dir: false }).at(-1).args.some(arg => arg.includes('--config.win.target')), false)
  // 逗号分隔可多个，去空白
  assert.equal(parsePackageArgs(['-w', '--x64', '--win-target', 'nsis, zip'], mac).winTarget, 'nsis,zip')
  // 非 Windows 目标、未知形态直接拒绝
  assert.throws(() => parsePackageArgs(['-l', '--x64', '--win-target', 'zip'], mac), /只对 Windows/)
  assert.throws(() => parsePackageArgs(['-w', '--x64', '--win-target', 'dmg'], mac), /只支持/)
})

test('macOS signature verification checks the publisher and app identity, and rejects invalid release output', t => {
  const root = temporary(t)
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ productName: 'MonkeyAI' }))
  const calls = []
  for (const arch of ['arm64', 'x64']) {
    verifyMacSigning(root, { os: 'mac', arch }, (command, args) => { calls.push({ command, args }) })
  }
  assert.equal(calls[0].command, 'codesign')
  assert.deepEqual(calls[0].args.slice(0, 4), ['--verify', '--deep', '--strict', '-R'])
  assert.match(calls[0].args[4], /identifier "com\.chaitin\.monkeyai"/)
  assert.match(calls[0].args[4], /certificate leaf\[subject\.OU\] = "8Z56KX83T3"/)
  assert.match(calls[0].args[4], /certificate leaf\[field\.1\.2\.840\.113635\.100\.6\.1\.13\] exists/)
  assert.equal(calls[0].args.at(-1), join(root, 'apps/desktop/dist/mac-arm64/MonkeyAI.app'))
  assert.equal(calls[1].args.at(-1), join(root, 'apps/desktop/dist/mac/MonkeyAI.app'))
  const rejected = Object.assign(new Error('codesign rejected the app'), { stderr: 'code failed to satisfy specified code requirement(s)' })
  assert.throws(() => verifyMacSigning(root, { os: 'mac', arch: 'arm64' }, () => { throw rejected }), error => error.cause === rejected && /Developer ID/.test(error.message))
})

const INDEX = '<!doctype html><html><head>\n<script type="module" crossorigin src="/assets/index-1s6xy5CH.js"></script>\n<link rel="stylesheet" crossorigin href="/assets/index-B1Yps9ve.css">\n</head><body><div id="root"></div></body></html>'

// ---------- macOS 小尺寸图标回归 ----------
// 只构造容器与帧类型；像素解码使用真实打包产物及 macOS iconutil 验证。
function icns(entries) {
  const chunks = entries.map(([type, content]) => {
    const data = Buffer.from(content)
    const header = Buffer.alloc(8)
    header.write(type)
    header.writeUInt32BE(8 + data.length, 4)
    return Buffer.concat([header, data])
  })
  const header = Buffer.alloc(8)
  header.write('icns')
  header.writeUInt32BE(8 + chunks.reduce((size, chunk) => size + chunk.length, 0), 4)
  return Buffer.concat([header, ...chunks])
}

const PNG = Buffer.from('89504e470d0a1a0a', 'hex')
const RETINA_ICONS = [['ic11', PNG], ['ic12', PNG]]
const COMPATIBLE_ICONS = [['ic04', 'ARGB'], ['ic05', 'ARGB'], ...RETINA_ICONS]

test('macOS icons reject the 26.15.3 PNG regression even when Retina or compatible frames exist', () => {
  const broken = [['icp4', PNG], ['icp5', PNG], ['icp6', PNG], ...RETINA_ICONS]
  const problems = macIconProblems(icns(broken))
  for (const type of ['icp4', 'icp5', 'icp6']) assert.ok(problems.some(problem => problem.includes(type)))
  assert.ok(problems.includes('缺少兼容的 16px 图标'))
  assert.ok(problems.includes('缺少兼容的 32px 图标'))
  assert.ok(macIconProblems(icns([...COMPATIBLE_ICONS, ...broken])).length > 0)
})

test('macOS icons accept ARGB and RGB with masks, but require ordinary and Retina frames', () => {
  assert.deepEqual(macIconProblems(icns(COMPATIBLE_ICONS)), [])
  const legacy = [['is32', 'rgb'], ['s8mk', 'alpha'], ['il32', 'rgb'], ['l8mk', 'alpha'], ...RETINA_ICONS]
  assert.deepEqual(macIconProblems(icns(legacy)), [])
  for (const entries of [COMPATIBLE_ICONS, legacy]) {
    for (const [type] of entries) {
      assert.ok(macIconProblems(icns(entries.filter(entry => entry[0] !== type))).length > 0, `缺少 ${type} 应阻止打包`)
    }
  }
})

test('truncated and invalid ICNS lengths fail without hanging the package verifier', () => {
  const valid = icns(COMPATIBLE_ICONS)
  const truncatedBlock = Buffer.from(valid.subarray(0, -1))
  truncatedBlock.writeUInt32BE(truncatedBlock.length, 4)
  const shortHeader = Buffer.from('icns0000ic04')
  shortHeader.writeUInt32BE(shortHeader.length, 4)
  for (const data of [Buffer.alloc(0), Buffer.from('not-icns'), valid.subarray(0, -1), truncatedBlock, shortHeader]) {
    assert.ok(macIconProblems(data).length > 0)
  }
  for (const length of [0, 8, valid.length]) {
    const invalid = Buffer.from(valid)
    invalid.writeUInt32BE(length, 12)
    assert.ok(macIconProblems(invalid).length > 0)
  }
})

test('macOS package verification checks both architectures, custom output, and skips other platforms', t => {
  const root = temporary(t)
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ productName: 'MonkeyAI' }))
  for (const arch of ['arm64', 'x64']) {
    const target = { os: 'mac', arch }
    const output = join(root, 'artifacts')
    assert.throws(() => verifyMacIcon(root, target, output), /缺少 macOS 应用图标/)
    const icon = join(dirname(webPayloadDir(output, target)), 'icon.icns')
    mkdirSync(dirname(icon), { recursive: true })
    writeFileSync(icon, icns([['icp4', PNG], ['icp5', PNG], ...RETINA_ICONS]))
    assert.throws(() => verifyMacIcon(root, target, output), /不兼容 Finder/)
    writeFileSync(icon, icns(COMPATIBLE_ICONS))
    verifyMacIcon(root, target, output)
  }
  for (const os of ['linux', 'win']) verifyMacIcon('/missing-project', { os, arch: 'x64' })
})

test('the packaged frontend is located next to the app on every platform and matches the configured extra resource', () => {
  assert.equal(webPayloadDir('/out', { os: 'mac', arch: 'arm64' }), join('/out', 'mac-arm64/MonkeyAI.app/Contents/Resources/web'))
  assert.equal(webPayloadDir('/out', { os: 'mac', arch: 'x64' }), join('/out', 'mac/MonkeyAI.app/Contents/Resources/web'))
  assert.equal(webPayloadDir('/out', { os: 'win', arch: 'x64' }), join('/out', 'win-unpacked/resources/web'))
  assert.equal(webPayloadDir('/out', { os: 'win', arch: 'arm64' }), join('/out', 'win-arm64-unpacked/resources/web'))
  assert.equal(webPayloadDir('/out', { os: 'linux', arch: 'x64' }), join('/out', 'linux-unpacked/resources/web'))
  assert.equal(webPayloadDir('/out', { os: 'linux', arch: 'arm64' }), join('/out', 'linux-arm64-unpacked/resources/web'))
  const { load } = createRequire(new URL('../apps/desktop/package.json', import.meta.url))('js-yaml')
  const yml = readFileSync(new URL('../apps/desktop/electron-builder.yml', import.meta.url), 'utf8')
  for (const newline of ['\n', '\r\n']) {
    const config = load(yml.replace(/\r?\n/g, newline))
    assert.ok(config.extraResources.some(resource => resource.from === '../web/dist' && resource.to === 'web'), 'extraResources 改了目标目录，webPayloadDir 要同步')
  }
})

test('a frontend left incomplete by a concurrent build fails packaging instead of shipping a white screen', t => {
  const root = temporary(t)
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ productName: 'MonkeyAI' }))
  const target = { os: 'mac', arch: 'arm64' }
  const web = webPayloadDir(join(root, 'apps/desktop/dist'), target)
  // 并行打包翻车时的实际产物：vite build 刚清空 dist 并拷完 public/，index.html 和 assets/ 都还没写出来
  mkdirSync(join(web, 'licenses'), { recursive: true })
  writeFileSync(join(web, 'licenses/misans-font-license.pdf'), 'license')
  assert.deepEqual(webPayloadProblems(web), [`缺少 ${join(web, 'index.html')}`])
  assert.throws(() => verifyWebPayload(root, target), /白屏/)

  // index.html 到位但 assets/ 只拷了一半，同样打不开
  writeFileSync(join(web, 'index.html'), INDEX)
  mkdirSync(join(web, 'assets'), { recursive: true })
  writeFileSync(join(web, 'assets/index-B1Yps9ve.css'), 'body{}')
  assert.deepEqual(webPayloadProblems(web), ['index.html 引用的 /assets/index-1s6xy5CH.js 不在产物里'])
  assert.throws(() => verifyWebPayload(root, target), /白屏/)

  writeFileSync(join(web, 'assets/index-1s6xy5CH.js'), 'export {}')
  assert.deepEqual(webPayloadProblems(web), [])
  verifyWebPayload(root, target)
})

test('PPTX exporter resources are required in every packaged platform layout', t => {
  for (const target of [{ os: 'mac', arch: 'arm64' }, { os: 'win', arch: 'x64' }, { os: 'linux', arch: 'x64' }]) {
    const root = temporary(t)
    mkdirSync(join(root, 'apps/desktop'), { recursive: true })
    writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ productName: 'MonkeyAI' }))
    const resources = join(webPayloadDir(join(root, 'apps/desktop/dist'), target), '..')
    assert.throws(() => verifyPptxPayload(root, target), /缺少 PPTX 导出资源/)
    for (const file of [
      'web/pptx-export/dom-to-pptx.bundle.js',
      'design-expert/skills/ppt-designer/assets/dom-to-pptx.bundle.js.gz',
      'design-expert/skills/ppt-designer/scripts/editable_export_core.mjs',
      'design-expert/skills/ppt-designer/scripts/native_chart.mjs',
    ]) {
      const path = join(resources, file)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, 'fixture')
    }
    verifyPptxPayload(root, target)
  }
})

test('a package without the Go runtime for its target is rejected', t => {
  const root = temporary(t)
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ productName: 'MonkeyAI' }))
  for (const target of [{ os: 'mac', arch: 'arm64' }, { os: 'win', arch: 'x64' }, { os: 'linux', arch: 'x64' }]) {
    const bin = join(dirname(webPayloadDir(join(root, 'apps/desktop/dist'), target)), 'bin')
    mkdirSync(bin, { recursive: true })
    assert.throws(() => verifyRuntimePayload(root, target), /运行时二进制/)
    const executable = join(bin, target.os === 'win' ? 'monkeyai-runtime.exe' : 'monkeyai-runtime')
    // 别的平台或架构的二进制同样不行
    writeFileSync(executable, binary(target.os, target.arch === 'x64' ? 'arm64' : 'x64'))
    assert.throws(() => verifyRuntimePayload(root, target), /运行时二进制/)
    writeFileSync(executable, binary(target.os, target.arch))
    assert.throws(() => verifyRuntimePayload(root, target), /runtime 许可/)
    const source = binaryDirectory(root, target)
    mkdirSync(source, { recursive: true })
    writeFileSync(join(source, RUNTIME_LICENSE_FILE), 'license contents')
    writeFileSync(join(bin, RUNTIME_LICENSE_FILE), 'wrong license')
    assert.throws(() => verifyRuntimePayload(root, target), /runtime 许可/)
    writeFileSync(join(bin, RUNTIME_LICENSE_FILE), 'license contents')
    verifyRuntimePayload(root, target)
  }
})

test('a package without the office preview server for its target is rejected', t => {
  const root = temporary(t)
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ productName: 'MonkeyAI' }))
  for (const target of [{ os: 'mac', arch: 'arm64' }, { os: 'win', arch: 'x64' }, { os: 'linux', arch: 'x64' }]) {
    const bin = join(dirname(webPayloadDir(join(root, 'apps/desktop/dist'), target)), 'bin')
    mkdirSync(bin, { recursive: true })
    assert.throws(() => verifyOfficePreviewPayload(root, target), /office 预览服务二进制/)
    const executable = join(bin, target.os === 'win' ? 'office-preview-server.exe' : 'office-preview-server')
    // 别的平台或架构的二进制同样不行
    writeFileSync(executable, binary(target.os, target.arch === 'x64' ? 'arm64' : 'x64'))
    assert.throws(() => verifyOfficePreviewPayload(root, target), /office 预览服务二进制/)
    writeFileSync(executable, binary(target.os, target.arch))
    verifyOfficePreviewPayload(root, target)
  }
})

test('windows targets cross-compile with cargo-xwin off windows, linux targets with cargo-zigbuild off linux, and natives build directly', () => {
  const linux = { os: 'linux', arch: 'x64' }
  const windows = { os: 'win', arch: 'x64' }
  const mac = { os: 'mac', arch: 'arm64' }
  assert.deepEqual(cargoInvocation(windows, linux), {
    triple: 'x86_64-pc-windows-msvc',
    cross: true,
    viaXwin: true,
    viaZig: false,
    args: ['xwin', 'build', '--release', '--target', 'x86_64-pc-windows-msvc'],
  })
  // Windows 主机原生 MSVC：不装 xwin，也不需要 --target
  assert.deepEqual(cargoInvocation(windows, windows), {
    triple: 'x86_64-pc-windows-msvc',
    cross: false,
    viaXwin: false,
    viaZig: false,
    args: ['build', '--release'],
  })
  assert.deepEqual(cargoInvocation(linux, linux).args, ['build', '--release'])
  // Linux 主机上的另一种架构仍走普通 --target
  assert.deepEqual(cargoInvocation({ os: 'linux', arch: 'arm64' }, linux).args, ['build', '--release', '--target', 'aarch64-unknown-linux-gnu'])
  // Mac 上交叉到 Linux：zig 当链接器，glibc 下限写进目标三元组
  assert.deepEqual(cargoInvocation(linux, mac), {
    triple: 'x86_64-unknown-linux-gnu',
    cross: true,
    viaXwin: false,
    viaZig: true,
    args: ['zigbuild', '--release', '--target', `x86_64-unknown-linux-gnu.${LINUX_GLIBC}`],
  })
  // Mac 上的另一种 Mac 架构：苹果 SDK 两种都能链接，直接 --target
  assert.deepEqual(cargoInvocation({ os: 'mac', arch: 'x64' }, mac).args, ['build', '--release', '--target', 'x86_64-apple-darwin'])
  assert.throws(() => cargoInvocation({ os: 'solaris', arch: 'x64' }, linux), /unsupported target/)
})

test('cross-compilation preflight names the missing rustup target, linker and cargo plugin for the pinned toolchain', () => {
  const mac = { os: 'mac', arch: 'arm64' }
  const channel = '1.89.0'
  // rustup 的 target 装在 stable 上对固定版本不可见：按固定版本查
  const queries = []
  const probe = (installed, plugins = []) => (command, args) => {
    queries.push([command, ...args])
    if (command === 'rustup') return installed.join('\n') + '\n'
    if (command === 'cargo' && plugins.includes(args[0])) return `cargo-${args[0]} 0.1\n`
    throw new Error('not installed')
  }
  const found = tools => tool => tools.includes(tool)
  assert.deepEqual(crossPreflightProblems(cargoInvocation(mac, mac), channel, { probe: probe([]), found: found([]) }), [], '本机目标不需要任何前置')
  assert.deepEqual(crossPreflightProblems(cargoInvocation({ os: 'mac', arch: 'x64' }, mac), channel, { probe: probe(['aarch64-apple-darwin']), found: found([]) }), [`Rust ${channel} 没有安装目标 x86_64-apple-darwin：rustup target add x86_64-apple-darwin --toolchain ${channel}`])
  assert.deepEqual(queries.at(-1), ['rustup', 'target', 'list', '--installed', '--toolchain', channel])
  assert.deepEqual(crossPreflightProblems(cargoInvocation({ os: 'win', arch: 'x64' }, mac), channel, { probe: probe(['aarch64-apple-darwin'], ['xwin']), found: found(['clang-cl', 'llvm-lib']) }), [
    `Rust ${channel} 没有安装目标 x86_64-pc-windows-msvc：rustup target add x86_64-pc-windows-msvc --toolchain ${channel}`,
    '交叉编译 Windows 需要 LLVM 工具 lld-link：brew install llvm lld',
  ])
  assert.deepEqual(crossPreflightProblems(cargoInvocation({ os: 'linux', arch: 'x64' }, mac), channel, { probe: probe(['x86_64-unknown-linux-gnu']), found: found([]) }), [
    '交叉编译 Linux 需要 cargo-zigbuild：cargo install cargo-zigbuild',
    '交叉编译 Linux 需要 zig 作为链接器：brew install zig',
  ])
  assert.deepEqual(crossPreflightProblems(cargoInvocation({ os: 'linux', arch: 'x64' }, mac), channel, { probe: probe(['x86_64-unknown-linux-gnu'], ['zigbuild']), found: found(['zig']) }), [])
  assert.deepEqual(crossPreflightProblems(cargoInvocation({ os: 'win', arch: 'x64' }, mac), channel, { probe: probe(['x86_64-pc-windows-msvc'], ['xwin']), found: found(['clang-cl', 'lld-link', 'llvm-lib']) }), [])
  // 没有 rustup（例如系统包装的 cargo）时跳过 target 检查，交给 cargo 自己报错
  assert.deepEqual(crossPreflightProblems(cargoInvocation({ os: 'mac', arch: 'x64' }, mac), channel, { probe: () => { throw new Error('ENOENT') }, found: found([]) }), [])
  assert.equal(onPath('definitely-not-a-tool-' + process.pid, process.env), false)
  assert.equal(onPath('node', { PATH: dirname(process.execPath) }), true)
})

test('Homebrew keg-only LLVM tool directories are discovered newest-first and prepended to PATH once', () => {
  const tree = { '/opt/homebrew/opt': ['llvm', 'lld@22', 'llvm@22', 'z3', 'lld', 'llvm@19'], '/usr/local/opt': ['llvm@23'] }
  const bins = new Set(['/opt/homebrew/opt/llvm/bin', '/opt/homebrew/opt/lld@22/bin', '/opt/homebrew/opt/llvm@22/bin', '/opt/homebrew/opt/llvm@19/bin', '/usr/local/opt/llvm@23/bin'].map(path => join(path)))
  const options = { list: root => { if (!tree[root]) throw new Error('ENOENT'); return tree[root] }, exists: path => bins.has(path) }
  assert.deepEqual(toolDirectories(options), ['/opt/homebrew/opt/lld@22/bin', '/opt/homebrew/opt/llvm@22/bin', '/opt/homebrew/opt/llvm@19/bin', '/opt/homebrew/opt/llvm/bin', '/usr/local/opt/llvm@23/bin'].map(path => join(path)))
  assert.deepEqual(toolDirectories({ ...options, roots: ['/nowhere'] }), [])
  const env = toolEnvironment({ PATH: ['/usr/bin', '/opt/homebrew/opt/llvm/bin'].map(path => join(path)).join(delimiter), HOME: '/Users/x' }, toolDirectories(options))
  assert.equal(env.HOME, '/Users/x')
  assert.deepEqual(env.PATH.split(delimiter), ['/opt/homebrew/opt/lld@22/bin', '/opt/homebrew/opt/llvm@22/bin', '/opt/homebrew/opt/llvm@19/bin', '/usr/local/opt/llvm@23/bin', '/usr/bin', '/opt/homebrew/opt/llvm/bin'].map(path => join(path)), '已在 PATH 里的目录不重复，新目录排在最前面')
  assert.deepEqual(toolEnvironment({ PATH: '/usr/bin' }, []), { PATH: '/usr/bin' })
})

test('the font substitution map ships next to the office preview server binary', t => {
  const root = temporary(t)
  const yaml = 'font_subtitution:\n  simsun.ttc: [宋体]\n'
  const project = join(root, 'monkeyai-desktop')
  mkdirSync(join(project, 'vendor/docserver'), { recursive: true })
  writeFileSync(join(project, 'vendor/docserver/font_subtitution.yaml'), yaml)
  for (const target of [{ os: 'linux', arch: 'x64' }, { os: 'win', arch: 'arm64' }]) {
    const dest = stageOfficePreviewFont(project, target)
    assert.equal(dest, officePreviewFontPath(project, target))
    assert.equal(dest, join(project, 'apps/desktop/resources/bin', `${target.os}-${target.arch}`, 'font_subtitution.yaml'))
    assert.equal(readFileSync(dest, 'utf8'), yaml)
  }
})

test('an index without any script or stylesheet is rejected, and other targets are checked independently', t => {
  const web = temporary(t)
  writeFileSync(join(web, 'index.html'), '<!doctype html><html><body><div id="root"></div></body></html>')
  assert.deepEqual(webPayloadProblems(web), [`${join(web, 'index.html')} 没有引用任何脚本或样式`])
  // 相对路径和外链不是本地产物，不参与核对
  writeFileSync(join(web, 'index.html'), '<script src="https://cdn.example.com/a.js"></script><link href="./b.css">')
  assert.deepEqual(webPayloadProblems(web), [`${join(web, 'index.html')} 没有引用任何脚本或样式`])
  assert.deepEqual(webPayloadProblems(join(web, 'missing')), [`缺少 ${join(web, 'missing/index.html')}`])
})

function binary(os, arch) {
  const data = Buffer.alloc(256)
  if (os === 'linux') { data.write('7f454c460201', 0, 'hex'); data.writeUInt16LE(arch === 'x64' ? 62 : 183, 18) }
  if (os === 'mac') { data.writeUInt32LE(0xfeedfacf, 0); data.writeUInt32LE(arch === 'x64' ? 0x01000007 : 0x0100000c, 4) }
  if (os === 'win') { data.write('MZ'); data.writeUInt32LE(128, 60); data.write('50450000', 128, 'hex'); data.writeUInt16LE(arch === 'x64' ? 0x8664 : 0xaa64, 132) }
  return data
}

function temporary(t) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-package-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  return root
}

test('binary checks reject other operating systems, wrong architectures, missing and truncated files', t => {
  const file = join(temporary(t), 'native')
  for (const os of ['linux', 'mac', 'win']) for (const arch of ['x64', 'arm64']) {
    writeFileSync(file, binary(os, arch))
    for (const otherOS of ['linux', 'mac', 'win']) for (const otherArch of ['x64', 'arm64']) assert.equal(binaryMatchesTarget(file, { os: otherOS, arch: otherArch }), os === otherOS && arch === otherArch)
  }
  writeFileSync(file, Buffer.from('not a binary'))
  assert.equal(binaryMatchesTarget(file, { os: 'linux', arch: 'x64' }), false)
  assert.equal(binaryMatchesTarget(file + '.missing', { os: 'linux', arch: 'x64' }), false)
})

function fixture(t) {
  const root = temporary(t)
  const modules = join(root, 'apps/desktop/node_modules')
  const pty = join(modules, 'node-pty')
  for (const path of [join(pty, 'src/unix'), join(pty, 'lib'), join(modules, 'node-addon-api'), join(modules, 'electron')]) mkdirSync(path, { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), '{}')
  writeFileSync(join(pty, 'package.json'), JSON.stringify({ name: 'node-pty', version: '1.1.0', main: 'lib/index.js' }))
  writeFileSync(join(pty, 'binding.gyp'), '{}')
  writeFileSync(join(pty, 'src/unix/pty.cc'), 'source')
  writeFileSync(join(pty, 'lib/index.js'), 'module.exports = {}')
  writeFileSync(join(modules, 'node-addon-api/package.json'), JSON.stringify({ name: 'node-addon-api', version: '7.1.1' }))
  writeFileSync(join(modules, 'electron/package.json'), JSON.stringify({ name: 'electron', version: '44.1.1' }))
  const destination = join(pty, 'prebuilds/linux-x64/pty.node')
  const writeNative = (os = 'linux', arch = 'x64') => { mkdirSync(join(pty, 'prebuilds/linux-x64'), { recursive: true }); writeFileSync(destination, binary(os, arch)) }
  const options = { root, os: 'linux', arch: 'x64', run: () => { throw new Error('Docker should not be needed') } }
  return { root, pty, destination, writeNative, options }
}

test('a verified native module survives dependency reinstallation through the persistent cache', t => {
  const f = fixture(t)
  f.writeNative()
  prepareNative(f.options)
  const expected = readFileSync(f.destination)
  rmSync(join(f.pty, 'prebuilds'), { recursive: true })
  prepareNative(f.options)
  assert.deepEqual(readFileSync(f.destination), expected)
})

test('a matching Release build is copied into the target prebuild without modifying the host build', t => {
  const f = fixture(t)
  const release = join(f.pty, 'build/Release')
  mkdirSync(release, { recursive: true })
  const expected = binary('linux', 'x64')
  writeFileSync(join(release, 'pty.node'), expected)
  prepareNative(f.options)
  assert.deepEqual(readFileSync(f.destination), expected)
  assert.deepEqual(readFileSync(join(release, 'pty.node')), expected)
})

test('a damaged cache is rejected even if its executable header still matches', t => {
  const f = fixture(t)
  f.writeNative()
  prepareNative(f.options)
  const cache = join(f.root, '.cache/package-native/linux-x64')
  const file = join(cache, readdirSync(cache)[0], 'pty.node')
  const damaged = readFileSync(file)
  damaged[100] = 1
  writeFileSync(file, damaged)
  rmSync(join(f.pty, 'prebuilds'), { recursive: true })
  assert.throws(() => prepareNative(f.options), /需要 Docker/)
  assert.equal(existsSync(f.destination), false)
})

test('a native source change invalidates both the cache and the previously prepared module', t => {
  const f = fixture(t)
  f.writeNative()
  prepareNative(f.options)
  writeFileSync(join(f.pty, 'src/unix/pty.cc'), 'updated source')
  assert.throws(() => prepareNative(f.options), /需要 Docker/)
  assert.equal(existsSync(f.destination), true, 'failed rebuilds leave the previous file untouched, but stop packaging')
})

test('a wrong-platform prebuild triggers the requested Linux Docker build and cleans its temporary sources', t => {
  const f = fixture(t)
  f.writeNative('mac', 'x64')
  let work
  const calls = []
  const run = (command, args) => {
    calls.push({ command, args })
    assert.equal(command, 'docker')
    if (args[0] === 'info') return 'linux'
    assert.equal(args[args.indexOf('--platform') + 1], 'linux/amd64')
    assert.deepEqual(args.slice(-3), ['node', '/work/build.cjs', 'x64'])
    work = args[args.indexOf('--mount') + 1].slice('type=bind,source='.length).replace(/,target=\/work$/, '')
    assert.ok(existsSync(join(work, 'node-pty/node_modules/node-addon-api/package.json')))
    mkdirSync(join(work, 'node-pty/build/Release'), { recursive: true })
    writeFileSync(join(work, 'node-pty/build/Release/pty.node'), binary('linux', 'x64'))
  }
  prepareNative({ ...f.options, run })
  assert.equal(calls.length, 2)
  assert.equal(binaryMatchesTarget(f.destination, { os: 'linux', arch: 'x64' }), true)
  assert.equal(existsSync(work), false)
  rmSync(join(f.pty, 'prebuilds'), { recursive: true })
  prepareNative(f.options)
  assert.equal(binaryMatchesTarget(f.destination, { os: 'linux', arch: 'x64' }), true)
})

test('failed Docker builds do not leave a valid cache or replace the installed prebuild', t => {
  const f = fixture(t)
  let work
  const run = (_, args) => {
    if (args[0] === 'info') return 'linux'
    work = args[args.indexOf('--mount') + 1].slice('type=bind,source='.length).replace(/,target=\/work$/, '')
    throw new Error('compiler failed')
  }
  assert.throws(() => prepareNative({ ...f.options, run }), /compiler failed/)
  assert.equal(existsSync(f.destination), false)
  assert.equal(existsSync(work), false)
})

test('electron-builder keeps only the target platform prebuilds of node-pty and the yml matches the script', () => {
  const { load } = createRequire(new URL('../apps/desktop/package.json', import.meta.url))('js-yaml')
  const yml = readFileSync(new URL('../apps/desktop/electron-builder.yml', import.meta.url), 'utf8')
  assert.deepEqual(prebuildFilePatterns('mac'), ['!node_modules/node-pty/prebuilds/{win32,linux}-*/**/*', '!node_modules/node-pty/prebuilds/darwin-!(${arch})/**/*'])
  assert.deepEqual(prebuildFilePatterns('win'), ['!node_modules/node-pty/prebuilds/{darwin,linux}-*/**/*', '!node_modules/node-pty/prebuilds/win32-!(${arch})/**/*'])
  assert.deepEqual(prebuildFilePatterns('linux'), ['!node_modules/node-pty/prebuilds/{darwin,win32}-*/**/*', '!node_modules/node-pty/prebuilds/linux-!(${arch})/**/*'])
  for (const newline of ['\n', '\r\n']) for (const os of ['mac', 'win', 'linux']) {
    // 每个平台段落里都要有这两条排除；electron-builder 对 node_modules 只认排除项，所以不能写成先排除再包含
    const config = load(yml.replace(/\r?\n/g, newline))
    for (const pattern of prebuildFilePatterns(os)) assert.ok(config[os].files.includes(pattern), `${os} 的 files 缺少 ${pattern}`)
  }
  assert.throws(() => prebuildFilePatterns('bsd'), /未知平台/)
})

test('electron-builder keeps only the target platform sharp / vectorizer binaries and the yml matches the script', () => {
  const { load } = createRequire(new URL('../apps/desktop/package.json', import.meta.url))('js-yaml')
  const yml = readFileSync(new URL('../apps/desktop/electron-builder.yml', import.meta.url), 'utf8')
  assert.deepEqual(nativeModulePatterns('mac'), ['!node_modules/@img/sharp-!(darwin-${arch}|libvips-darwin-${arch})/**/*', '!node_modules/@neplex/vectorizer-!(darwin-${arch})/**/*'])
  assert.deepEqual(nativeModulePatterns('win'), ['!node_modules/@img/sharp-!(win32-${arch})/**/*', '!node_modules/@neplex/vectorizer-!(win32-${arch}-msvc)/**/*'])
  assert.deepEqual(nativeModulePatterns('linux'), ['!node_modules/@img/sharp-!(linux-${arch}|libvips-linux-${arch})/**/*', '!node_modules/@neplex/vectorizer-!(linux-${arch}-gnu)/**/*'])
  for (const newline of ['\n', '\r\n']) for (const os of ['mac', 'win', 'linux']) {
    const config = load(yml.replace(/\r?\n/g, newline))
    for (const pattern of nativeModulePatterns(os)) assert.ok(config[os].files.includes(pattern), `${os} 的 files 缺少 ${pattern}`)
  }
  assert.throws(() => nativeModulePatterns('bsd'), /未知平台/)
})

test('packaged sharp / vectorizer must be the target platform binaries and nothing else', () => {
  const work = mkdtempSync(join(tmpdir(), 'monkeyai-native-modules-'))
  const put = (file, data) => { mkdirSync(join(work, file, '..'), { recursive: true }); writeFileSync(join(work, file), data) }
  try {
    assert.deepEqual(nativeModuleProblems(work, { os: 'win', arch: 'x64' }), ['缺少 @img/sharp-win32-x64 的原生模块', '缺少 @neplex/vectorizer-win32-x64-msvc 的原生模块'])
    // 本次事故：在 macOS 上打的 Windows 包只带了 darwin-arm64 的模块
    put('@img/sharp-darwin-arm64/lib/sharp-darwin-arm64-0.35.4.node', binary('mac', 'arm64'))
    put('@neplex/vectorizer-darwin-arm64/vectorizer.darwin-arm64.node', binary('mac', 'arm64'))
    put('@img/colour/index.cjs', '')
    const problems = nativeModuleProblems(work, { os: 'win', arch: 'x64' })
    assert.ok(problems.includes('混入其它平台的原生模块：@img/sharp-darwin-arm64'), problems.join('\n'))
    assert.ok(problems.includes('混入其它平台的原生模块：@neplex/vectorizer-darwin-arm64'), problems.join('\n'))
    assert.deepEqual(nativeModuleProblems(work, { os: 'mac', arch: 'arm64' }), ['缺少 @img/sharp-libvips-darwin-arm64 的 libvips'])
    put('@img/sharp-libvips-darwin-arm64/lib/libvips-cpp.8.18.6.dylib', binary('mac', 'arm64'))
    assert.deepEqual(nativeModuleProblems(work, { os: 'mac', arch: 'arm64' }), [])
    rmSync(join(work, '@img/sharp-darwin-arm64'), { recursive: true })
    rmSync(join(work, '@img/sharp-libvips-darwin-arm64'), { recursive: true })
    rmSync(join(work, '@neplex/vectorizer-darwin-arm64'), { recursive: true })
    put('@img/sharp-win32-x64/lib/sharp-win32-x64-0.35.4.node', binary('win', 'x64'))
    put('@neplex/vectorizer-win32-x64-msvc/vectorizer.win32-x64-msvc.node', binary('linux', 'x64'))
    assert.deepEqual(nativeModuleProblems(work, { os: 'win', arch: 'x64' }), [`@neplex/vectorizer-win32-x64-msvc 的原生模块 不是 win-x64 的二进制：${join(work, '@neplex/vectorizer-win32-x64-msvc/vectorizer.win32-x64-msvc.node')}`])
    put('@neplex/vectorizer-win32-x64-msvc/vectorizer.win32-x64-msvc.node', binary('win', 'x64'))
    assert.deepEqual(nativeModuleProblems(work, { os: 'win', arch: 'x64' }), [])
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

// ---------- 发行流水线封闭性：构建输入、清单、工具链、构建信息、凭据隔离 ----------

test('build subprocesses never see signing or notarization credentials; only electron-builder gets the full environment', () => {
  const environment = { PATH: '/bin', CSC_LINK: '/cert.p12', CSC_KEY_PASSWORD: 'secret', CSC_IDENTITY_AUTO_DISCOVERY: 'true', WIN_CSC_LINK: '/win.p12', APPLE_API_KEY: '/tmp/AuthKey.p8', APPLE_API_KEY_ID: 'ABC', APPLE_ID: 'a@b', WIN_SIGN_SERVER: 'https://sign.example.test', WIN_SIGN_TOKEN: 'secret-token', MONKEYAI_UPDATE_BASE_URL: 'https://updates.example.test', GOTOOLCHAIN: 'go1.26.9' }
  assert.deepEqual(buildEnvironment(environment), { PATH: '/bin', MONKEYAI_UPDATE_BASE_URL: 'https://updates.example.test', GOTOOLCHAIN: 'go1.26.9' })
  assert.deepEqual(packageEnvironment(environment), environment)
  for (const key of ['CSC_LINK', 'WIN_CSC_KEY_PASSWORD', 'APPLE_TEAM_ID', 'WIN_SIGN_TOKEN', 'WIN_SIGN_SERVER']) assert.ok(SIGNING_ENVIRONMENT.test(key), key)
  for (const key of ['PATH', 'MONKEYAI_RELEASE_NOTES', 'CARGO_HOME']) assert.equal(SIGNING_ENVIRONMENT.test(key), false, key)
})

test('electron-builder never sees the macOS certificate as a Windows certificate: Windows targets get an empty WIN_CSC_LINK', () => {
  const environment = { PATH: '/bin', CSC_LINK: '/mac.p12', CSC_KEY_PASSWORD: 'secret', WIN_SIGN_SERVER: 'https://sign.example.test', WIN_SIGN_TOKEN: 'token' }
  assert.deepEqual(installerEnvironment({ os: 'win', arch: 'x64' }, environment), { ...environment, WIN_CSC_LINK: '' })
  assert.deepEqual(installerEnvironment({ os: 'win', arch: 'x64' }, { ...environment, WIN_CSC_LINK: '/win.pfx' }), { ...environment, WIN_CSC_LINK: '' }, '证书文件不再是 Windows 的签名路径')
  assert.deepEqual(installerEnvironment({ os: 'mac', arch: 'arm64' }, environment), environment)
  const { CSC_LINK: _unused, ...withoutCertificate } = environment
  assert.deepEqual(installerEnvironment({ os: 'linux', arch: 'x64' }, { ...environment, CSC_LINK: '' }), withoutCertificate, '空的 CSC_LINK 照旧去掉')
})

test('packaging starts from empty build inputs so leftovers from other branches or renamed files cannot ride along', t => {
  const root = temporary(t)
  const target = { os: 'mac', arch: 'arm64' }
  const stale = join(binaryDirectory(root, target), 'office-preview-server-from-another-branch')
  const untouched = join(root, 'apps/desktop/resources/bin/win-x64/ohmyagent.exe')
  for (const file of [stale, untouched, ...BUILD_INPUTS.map(path => join(root, path, 'old.js'))]) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, 'stale')
  }
  const cleaned = cleanBuildInputs(root, target)
  assert.deepEqual(cleaned, [join(root, 'apps/desktop/resources/bin/mac-arm64'), ...BUILD_INPUTS.map(path => join(root, path))])
  for (const directory of cleaned) assert.equal(existsSync(directory), false, `${directory} 必须被清空`)
  assert.ok(existsSync(untouched), '其它目标平台的目录不动')
})

test('the bin directory must contain exactly the manifest before electron-builder runs', t => {
  const root = temporary(t)
  for (const target of [{ os: 'mac', arch: 'arm64' }, { os: 'win', arch: 'x64' }, { os: 'linux', arch: 'x64' }]) {
    const bin = binaryDirectory(root, target)
    mkdirSync(bin, { recursive: true })
    assert.throws(() => verifyBinDirectory(root, target), /bin 缺少 /)
    for (const name of binFiles(target.os)) { mkdirSync(dirname(join(bin, name)), { recursive: true }); writeFileSync(join(bin, name), 'fixture') }
    verifyBinDirectory(root, target)
    writeFileSync(join(bin, 'monkeyai-browser-host-dev'), 'dev helper')
    assert.throws(() => verifyBinDirectory(root, target), /混入清单之外的文件：monkeyai-browser-host-dev/)
  }
})

test('Go programs in the package must come from the pinned toolchain', t => {
  const root = temporary(t)
  const target = { os: 'linux', arch: 'x64' }
  const pinned = pinnedGoToolchain(fileURLToPath(new URL('..', import.meta.url)))
  mkdirSync(join(root, 'apps/runtime'), { recursive: true })
  writeFileSync(join(root, 'apps/runtime/go.mod'), `module fixture\n\ngo 1.24.0\n\ntoolchain ${pinned}\n`)
  const stale = new Set([join(binaryDirectory(root, target), 'ohmyagent')])
  const run = (command, args) => `${args[1]}: ${stale.has(args[1]) ? 'go1.26.5' : pinned}\n`
  assert.throws(() => verifyGoToolchains(root, target, run), error => /ohmyagent 由 go1\.26\.5 编译/.test(error.message) && !/monkeyai-runtime 由/.test(error.message))
  stale.clear()
  verifyGoToolchains(root, target, run)
  // Windows 的包里多一个 DPAPI 解密程序，它同样要由固定的工具链编出来
  const win = { os: 'win', arch: 'x64' }
  stale.add(join(binaryDirectory(root, win), 'monkeyai-dpapi.exe'))
  assert.throws(() => verifyGoToolchains(root, win, run), /monkeyai-dpapi\.exe 由 go1\.26\.5 编译/)
  stale.clear()
  verifyGoToolchains(root, win, run)
})

test('the packaged Resources are checked against the manifest and the build info is read back from app.asar', async t => {
  const root = temporary(t)
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ productName: 'MonkeyAI' }))
  mkdirSync(join(root, 'apps/runtime'), { recursive: true })
  writeFileSync(join(root, 'apps/runtime/go.mod'), 'module fixture\n\ngo 1.24.0\n\ntoolchain go1.26.9\n')
  mkdirSync(join(root, 'vendor/docserver/office-preview-server'), { recursive: true })
  writeFileSync(join(root, 'vendor/docserver/office-preview-server/rust-toolchain.toml'), '[toolchain]\nchannel = "1.89.0"\n')
  const project = fileURLToPath(new URL('..', import.meta.url))
  const target = { os: 'win', arch: 'x64' }
  const output = join(root, 'dist')
  const resources = dirname(webPayloadDir(output, target))
  mkdirSync(join(resources, 'bin'), { recursive: true })
  assert.throws(() => verifyResources(root, target, output), /bin 缺少 /)
  for (const name of binFiles('win')) { mkdirSync(dirname(join(resources, 'bin', name)), { recursive: true }); writeFileSync(join(resources, 'bin', name), 'fixture') }
  for (const name of ['web', 'browser-extension', 'design-expert', 'tray', 'app.asar.unpacked']) mkdirSync(join(resources, name), { recursive: true })
  for (const name of ['app-update.yml', 'icon.png', 'elevate.exe']) writeFileSync(join(resources, name), '')
  // 构建信息随 out/ 进 asar，用真实的 asar 打包核对读回
  const git = (_project, args) => (args[0] === 'rev-parse' ? 'c'.repeat(40) : args[0] === 'tag' ? 'v26.910.4' : '')
  const info = collectBuildInfo({ project, target, version: '26.910.4', release: true, env: {}, git })
  writeBuildInfo(root, info)
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ productName: 'MonkeyAI' }))
  const { createPackageWithOptions } = createRequire(new URL('../apps/desktop/package.json', import.meta.url))('@electron/asar')
  const stream = await createPackageWithOptions(join(root, 'apps/desktop'), join(resources, 'app.asar'), {})
  await finished(stream)
  assert.equal(stream.closed, true)
  verifyResources(root, target, output)
  verifyBuildInfo(root, target, info, output)
  assert.throws(() => verifyBuildInfo(root, target, { ...info, commit: 'd'.repeat(40) }, output), /构建信息与本次构建不符/)
  writeFileSync(join(resources, 'stray.yaml'), '')
  assert.throws(() => verifyResources(root, target, output), /Resources 混入清单之外的条目：stray\.yaml/)
})

test('macOS notarization is verified with stapler and spctl only when credentials are configured', t => {
  const root = temporary(t)
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ productName: 'MonkeyAI' }))
  const target = { os: 'mac', arch: 'arm64' }
  const calls = []
  const ok = (command, args) => { calls.push([command, ...args]); return command === 'xcrun' ? { status: 0, stdout: 'Processing: app\nThe validate action worked!\n', stderr: '' } : { status: 0, stdout: '', stderr: 'app: accepted\nsource=Notarized Developer ID\norigin=Developer ID Application: Example (TEAM)\n' } }
  assert.equal(verifyMacNotarization(root, target, {}, () => assert.fail('没有公证凭据时不应调用任何命令')), false)
  assert.equal(verifyMacNotarization(root, { ...target, dir: true }, { APPLE_API_KEY: '/tmp/key.p8' }, () => assert.fail('--dir 不核对公证')), false)
  assert.equal(verifyMacNotarization(root, { os: 'linux', arch: 'x64' }, { APPLE_ID: 'a@b' }, () => assert.fail('其它平台没有公证')), false)
  assert.equal(verifyMacNotarization(root, target, { APPLE_API_KEY: '/tmp/key.p8' }, ok), true)
  const app = join(root, 'apps/desktop/dist/mac-arm64/MonkeyAI.app')
  assert.deepEqual(calls, [['xcrun', 'stapler', 'validate', app], ['spctl', '--assess', '--type', 'execute', '--verbose=2', app]])
  const unnotarized = (command, args) => (command === 'xcrun' ? ok(command, args) : { status: 3, stdout: '', stderr: 'app: rejected\nsource=Unnotarized Developer ID\n' })
  assert.throws(() => verifyMacNotarization(root, target, { APPLE_ID: 'a@b' }, unnotarized), /没有通过公证核对（spctl --assess）[\s\S]*Unnotarized/)
  const unstapled = () => ({ status: 65, stdout: '', stderr: 'app does not have a ticket stapled to it.' })
  assert.throws(() => verifyMacNotarization(root, target, { APPLE_API_KEY: '/tmp/key.p8' }, unstapled), /没有通过公证核对（xcrun stapler）/)
})

test('packaging refuses to start on a nearly full disk instead of failing halfway through fpm or ar', t => {
  const root = temporary(t)
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  assert.equal(MINIMUM_FREE_BYTES, 4 * 1024 ** 3)
  assert.throws(() => verifyDiskSpace(root, MINIMUM_FREE_BYTES, () => 2.9 * 1024 ** 3), /磁盘可用空间只剩 2\.9 GiB，打包至少需要 4\.0 GiB/)
  assert.equal(verifyDiskSpace(root, MINIMUM_FREE_BYTES, () => 12 * 1024 ** 3), 12 * 1024 ** 3)
  // 真实的 statfs 读到的是当前卷的可用空间，必须是正数
  assert.ok(freeDiskBytes(root) > 0)
})

// ---------- Windows 签名：钩子注册、签名计划、产物清单与签名核对 ----------

test('electron-builder hands every Windows executable to the signing-platform hook exactly once; no afterPack re-signs the bundled programs', () => {
  const { load } = createRequire(new URL('../apps/desktop/package.json', import.meta.url))('js-yaml')
  const config = load(readFileSync(new URL('../apps/desktop/electron-builder.yml', import.meta.url), 'utf8'))
  assert.equal(config.win.signtoolOptions.sign, 'scripts/win-sign.cjs')
  assert.deepEqual(config.win.signtoolOptions.signingHashAlgorithms, ['sha256'], '平台一次签完，钩子对每个文件只调一次')
  assert.equal(config.win.verifyUpdateCodeSignature, true)
  // electron-builder 复制 extraResources 时已经签 Resources/bin 的 exe；afterPack 再签一遍会把已签名文件再送平台，平台会卡住
  assert.equal(config.afterPack, undefined)
  assert.ok(!existsSync(new URL('../apps/desktop/scripts/after-pack.cjs', import.meta.url)))
  assert.ok(existsSync(new URL('../apps/desktop/scripts/win-sign.cjs', import.meta.url)))
  // Win7 也必须指向自己包内的文件：electron-builder 26 只接受 workspace root 内的钩子模块，
  // 而 pnpm workspace 根在上两级，`../desktop/...` 会被判越界（resolved 为 undefined 时 root 退化成 projectDir）。
  const win7 = load(readFileSync(new URL('../apps/desktop-win7/electron-builder.yml', import.meta.url), 'utf8'))
  assert.equal(win7.win.signtoolOptions.sign, 'scripts/win-sign.cjs')
  assert.ok(existsSync(new URL('../apps/desktop-win7/scripts/win-sign.cjs', import.meta.url)))
  assert.equal(
    createRequire(new URL('../apps/desktop-win7/package.json', import.meta.url))('./scripts/win-sign.cjs'),
    createRequire(new URL('../apps/desktop/package.json', import.meta.url))('./scripts/win-sign.cjs'),
    'Win7 的钩子只是转发，实现必须与桌面端同一份',
  )
  const name = windowsPublisherName(join(dirname(fileURLToPath(import.meta.url)), '..'))
  assert.ok(name === undefined || (typeof name === 'string' && name.length > 0))
})

test('a Windows release refuses to start without the signing platform or publisherName; local builds may stay unsigned', t => {
  const root = temporary(t)
  const env = { WIN_SIGN_SERVER: 'https://sign.example.test', WIN_SIGN_TOKEN: 'secret' }
  const win = { os: 'win', arch: 'x64' }
  assert.deepEqual(windowsSigningPlan({ os: 'mac', arch: 'arm64' }, { release: true, env: {}, publisherName: undefined }), { sign: false })
  assert.throws(() => windowsSigningPlan(win, { release: true, env: {}, publisherName: 'Chaitin' }), /必须签名/)
  assert.throws(() => windowsSigningPlan(win, { release: true, env, publisherName: undefined }), /publisherName/)
  assert.throws(() => windowsSigningPlan(win, { release: false, env: { WIN_SIGN_SERVER: 'https://sign.example.test' }, publisherName: undefined }), /同时配置/)
  assert.deepEqual(windowsSigningPlan(win, { release: false, env: {}, publisherName: undefined }), { sign: false, platform: null, publisherName: undefined, release: false })
  const plan = windowsSigningPlan(win, { release: true, env, publisherName: 'Chaitin' })
  assert.equal(plan.sign, true)
  assert.equal(plan.platform.server, 'https://sign.example.test')
  assert.equal(plan.publisherName, 'Chaitin')
  assert.equal(plan.release, true)
  // publisherName 从 electron-builder.yml 读，只接受一个字符串
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  writeFileSync(join(root, 'apps/desktop/electron-builder.yml'), 'win:\n  signtoolOptions:\n    sign: scripts/win-sign.cjs\n')
  assert.equal(windowsPublisherName(root), undefined)
  writeFileSync(join(root, 'apps/desktop/electron-builder.yml'), 'win:\n  signtoolOptions:\n    publisherName: " Chaitin Tech "\n')
  assert.equal(windowsPublisherName(root), 'Chaitin Tech')
  writeFileSync(join(root, 'apps/desktop/electron-builder.yml'), 'win:\n  signtoolOptions:\n    publisherName: [a, b]\n')
  assert.throws(() => windowsPublisherName(root), /字符串/)
})

test('after packaging every Windows executable is read back: signed, timestamped, by the configured publisher, and app-update.yml carries the same name', t => {
  const root = temporary(t)
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ version: '26.1012.1' }))
  const target = { os: 'win', arch: 'x64' }
  const output = join(root, 'apps/desktop/dist')
  const files = windowsSignedFiles(root, target, output)
  assert.equal(files[0], join(output, 'win-unpacked/MonkeyAI.exe'))
  assert.deepEqual(files.slice(1, -1).sort(), ['monkeyai-browser-host.exe', 'monkeyai-dpapi.exe', 'monkeyai-runtime.exe', 'office-preview-server.exe', 'ohmyagent.exe', 'winpty/winpty-agent.exe'].map(name => join(output, 'win-unpacked/resources/bin', name)), '五个随包程序和 WinPTY agent 一个不少，字体映射、DLL 和许可不在内')
  assert.equal(files.at(-1), join(output, 'MonkeyAI-26.1012.1-win-x64.exe'))
  assert.equal(windowsSignedFiles(root, { ...target, dir: true }, output).length, 7, '--dir 没有安装包')
  assert.ok(windowsSignedFiles(root, { os: 'win', arch: 'arm64' }, output)[0].includes('win-arm64-unpacked'))
  const resources = join(output, 'win-unpacked/resources')
  mkdirSync(join(resources, 'bin'), { recursive: true })
  for (const file of files) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, 'MZ') }
  writeFileSync(join(resources, 'app-update.yml'), 'provider: generic\nurl: https://updates.example.test/win/x64/\npublisherName: Chaitin\n')
  const chaitin = { signed: true, subject: 'CN=Chaitin, O=Chaitin, C=CN', dn: parseDn('CN=Chaitin, O=Chaitin, C=CN'), timestamped: true }
  const inspect = () => chaitin
  const env = {}
  // 不签的构建什么也不核对；签了的每个文件都读回
  verifyWindowsSignatures(root, target, { sign: false }, { output, inspect: () => { throw new Error('should not inspect') }, env })
  verifyWindowsSignatures(root, target, { sign: true, publisherName: 'Chaitin', release: true }, { output, inspect, env })
  // 没填 publisherName 的试装包：核对通过，并把该填的 CN 打出来
  const printed = []
  const log = console.log
  console.log = line => printed.push(line)
  try { verifyWindowsSignatures(root, target, { sign: true, release: false }, { output, inspect, env }) } finally { console.log = log }
  assert.ok(printed.some(line => line.includes('签名者 CN=Chaitin, O=Chaitin, C=CN')), printed.join('\n'))
  assert.ok(printed.some(line => line.includes('publisherName 填成「Chaitin」')), printed.join('\n'))
  assert.throws(() => verifyWindowsSignatures(root, target, { sign: true, publisherName: 'Chaitin' }, { output, inspect: file => (file.endsWith('ohmyagent.exe') ? { signed: false } : chaitin), env }), /没有签名：.*ohmyagent\.exe/)
  assert.throws(() => verifyWindowsSignatures(root, target, { sign: true, publisherName: 'Someone Else' }, { output, inspect, env }), /不一致/)
  // 没有时间戳：本地构建只提醒，发行包失败，除非明确放行
  const untimestamped = () => ({ ...chaitin, timestamped: false })
  const warned = []
  const warn = console.warn
  console.warn = line => warned.push(line)
  try {
    verifyWindowsSignatures(root, target, { sign: true, publisherName: 'Chaitin', release: false }, { output, inspect: untimestamped, env })
    assert.equal(warned.length, files.length)
    assert.throws(() => verifyWindowsSignatures(root, target, { sign: true, publisherName: 'Chaitin', release: true }, { output, inspect: untimestamped, env }), /时间戳/)
    verifyWindowsSignatures(root, target, { sign: true, publisherName: 'Chaitin', release: true }, { output, inspect: untimestamped, env: { WIN_SIGN_ALLOW_UNTIMESTAMPED: '1' } })
  } finally { console.warn = warn }
  // app-update.yml 没带或带错发布者名
  writeFileSync(join(resources, 'app-update.yml'), 'provider: generic\nurl: https://updates.example.test/win/x64/\n')
  assert.throws(() => verifyWindowsSignatures(root, target, { sign: true, publisherName: 'Chaitin' }, { output, inspect, env }), /app-update\.yml 的 publisherName/)
  writeFileSync(join(resources, 'app-update.yml'), 'publisherName:\n  - Old Name\n  - Chaitin\n')
  verifyWindowsSignatures(root, target, { sign: true, publisherName: 'Chaitin' }, { output, inspect, env })
  rmSync(files.at(-1))
  assert.throws(() => verifyWindowsSignatures(root, target, { sign: true, publisherName: 'Chaitin' }, { output, inspect, env }), /缺少文件/)
})

test('未签名产物的文件名带 -unsigned，校验清单按同一规则收集', t => {
  const root = temporary(t)
  const out = join(root, 'apps/desktop/dist')
  mkdirSync(out, { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ productName: 'MonkeyAI', version: '26.1016.2' }))
  const unsigned = { os: 'mac', arch: 'arm64', unsigned: true }
  writeFileSync(join(out, 'MonkeyAI-26.1016.2-mac-arm64-unsigned.dmg'), 'dmg')
  writeFileSync(join(out, 'MonkeyAI-26.1016.2-mac-arm64-unsigned.zip'), 'zip')
  writePackageChecksums(root, unsigned)
  const sums = readFileSync(join(out, 'SHA256SUMS-mac-arm64.txt'), 'utf8')
  assert.match(sums, /MonkeyAI-26\.1016\.2-mac-arm64-unsigned\.dmg/)
  assert.match(sums, /MonkeyAI-26\.1016\.2-mac-arm64-unsigned\.zip/)

  // 签名目标不会把未签名产物算进清单，反之亦然：名字本身就是区分依据
  rmSync(join(out, 'SHA256SUMS-mac-arm64.txt'))
  assert.throws(() => writePackageChecksums(root, { os: 'mac', arch: 'arm64' }), /未找到 mac-arm64 安装包/)
})

test('electron-builder.yml 的默认产物名与签名模板一致，未签名时代码追加 -unsigned', () => {
  const { load } = createRequire(new URL('../apps/desktop/package.json', import.meta.url))('js-yaml')
  const yml = load(readFileSync(new URL('../apps/desktop/electron-builder.yml', import.meta.url), 'utf8'))
  assert.equal(yml.artifactName, artifactNameTemplate({ os: 'mac', arch: 'arm64' }), 'yml 的默认名要与代码里的签名模板一致，否则两处会漂移')
  assert.equal(artifactNameTemplate({ os: 'mac', arch: 'arm64', unsigned: true }), '${productName}-${version}-${os}-${arch}-unsigned.${ext}')
  // 只有未签名才覆盖 yml，签名沿用 yml 里的默认名
  const args = target => packageCommands('/project', target).at(-1).args
  assert.ok(args({ os: 'mac', arch: 'arm64', unsigned: true }).includes('--config.artifactName=${productName}-${version}-${os}-${arch}-unsigned.${ext}'))
  assert.ok(!args({ os: 'mac', arch: 'arm64' }).some(arg => arg.startsWith('--config.artifactName=')))
  assert.deepEqual(artifactNamePrefixes('MonkeyAI', '26.1016.2', { os: 'mac', arch: 'arm64', unsigned: true }), ['MonkeyAI-26.1016.2-mac-arm64-unsigned.', 'MonkeyAI-26.1016.2-mac-aarch64-unsigned.'])
  assert.deepEqual(artifactNamePrefixes('MonkeyAI', '26.1016.2', { os: 'win', arch: 'x64' }), ['MonkeyAI-26.1016.2-win-x64.', 'MonkeyAI-26.1016.2-win-x86_64.', 'MonkeyAI-26.1016.2-win-amd64.'])
})

test('the Windows package ships the runtime WinPTY resources and checks both copies against the lock', t => {
  const root = temporary(t)
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ productName: 'MonkeyAI' }))
  const target = { os: 'win', arch: 'x64' }
  const output = join(root, 'apps/desktop/dist')
  const packed = join(dirname(webPayloadDir(output, target)), 'bin/winpty')
  const source = join(binaryDirectory(root, target), 'winpty')
  const calls = []
  const inspect = (directory, options) => { calls.push([directory, options]) }
  // 构建输入和产物缺一个都不行
  assert.throws(() => verifyRuntimeWinptyPayload(root, target, output, { inspect }), /WinPTY 资源目录/)
  mkdirSync(source, { recursive: true })
  assert.throws(() => verifyRuntimeWinptyPayload(root, target, output, { inspect }), /WinPTY 资源目录/)
  mkdirSync(packed, { recursive: true })
  verifyRuntimeWinptyPayload(root, target, output, { inspect })
  // 构建输入按原始摘要核对，产物里的 DLL 和 agent 可能已签名，按未签名载荷核对
  assert.deepEqual(calls, [[source, undefined], [packed, { allowSigned: true }]])
  assert.throws(() => verifyRuntimeWinptyPayload(root, target, output, { inspect: () => { throw new Error('Win7 native checksum mismatch: winpty.dll') } }), /checksum mismatch/)
})

test('NSIS 扩展脚本与它引用的同级文件必须先存在，缺少时列出目录内容', async t => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync: read } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { verifyInstallerIncludes } = await import('./package.mjs')
  const project = mkdtempSync(join(tmpdir(), 'monkeyai-nsis-include-'))
  t.after(() => rmSync(project, { recursive: true, force: true }))
  const desktop = join(project, 'apps/desktop')
  mkdirSync(join(desktop, 'scripts'), { recursive: true })
  writeFileSync(join(desktop, 'electron-builder.yml'), 'nsis:\n  include: scripts/windows-installer.nsh\n')

  const target = { os: 'win', arch: 'x64' }
  assert.throws(() => verifyInstallerIncludes(project, target), /找不到 NSIS 扩展脚本/)

  writeFileSync(join(desktop, 'scripts/windows-installer.nsh'), '!include "${__FILEDIR__}/windows-branding.nsh"\n')
  assert.throws(() => verifyInstallerIncludes(project, target), /windows-branding\.nsh[\s\S]*scripts 下现有|windows-branding\.nsh/)

  writeFileSync(join(desktop, 'scripts/windows-branding.nsh'), '!define X "y"\n')
  assert.doesNotThrow(() => verifyInstallerIncludes(project, target))

  // macOS / linux 目标不读 NSIS 配置
  assert.doesNotThrow(() => verifyInstallerIncludes(project, { os: 'linux', arch: 'x64' }))
  assert.equal(read(join(desktop, 'scripts/windows-branding.nsh'), 'utf8').startsWith('!define'), true)
})

test('Win7 的 NSIS 扩展脚本用反斜杠引用同级与上级文件，Linux 上也能核对', async t => {
  const { readFileSync: read } = await import('node:fs')
  const source = read('apps/desktop-win7/build/installer.nsh', 'utf8')
  // Windows 上的 makensis 不接受 `${__FILEDIR__}/x`（混用正斜杠时 !include 解析不到），
  // Linux 上的预检要能把反斜杠归一化成当前平台分隔符。
  for (const name of ['powershell-probe.nsh', 'windows-branding.nsh', 'windows-update-temp.nsh']) {
    assert.ok(source.includes(name), `installer.nsh 必须引用 ${name}`)
  }
  assert.doesNotMatch(source, /\$\{__FILEDIR__\}\//, '不能混用正斜杠')
})

/**
 * [INPUT]: 依赖打包输入规则、产物与 ICNS 验证函数、临时文件系统。
 * [OUTPUT]: 验证打包命令、签名要求、Finder 图标及各平台资源完整性。
 * [POS]: 打包脚本测试入口；使用隔离产物检查发行约束。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parsePackageArgs, packageCommands, packageEnvironment, resolveUpdateFeed, verifyMacSigning, verifyOfficePreviewPayload, verifyPptxPayload, verifyRuntimePayload, verifyWebPayload, webPayloadDir, webPayloadProblems } from './package.mjs'
import { cargoInvocation, officePreviewBinaryPath, officePreviewFontPath, stageOfficePreviewFont } from './office-preview-server.mjs'
import { runtimeBinaryPath } from './runtime-go.mjs'
import { macIconProblems, verifyMacIcon } from './package-icons.mjs'
import { binaryMatchesTarget, nativeModulePatterns, nativeModuleProblems, prebuildFilePatterns, prepareNative } from './package-native.mjs'

const mac = { platform: 'darwin', arch: 'arm64' }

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
    assert.equal(runtimeBinaryPath('/project', target), '/project/apps/desktop/resources/bin/linux-x64/monkeyai-runtime')
    // Rust 预览服务同样随安装包编译，目标与引擎一致
    const preview = commands.find(command => command.label === '编译 office 预览服务')
    assert.deepEqual(preview.args.slice(-4), ['--os', 'linux', '--arch', 'x64'])
    assert.ok(preview.args[0].endsWith('office-preview-server.mjs'))
    assert.equal(officePreviewBinaryPath('/project', target), '/project/apps/desktop/resources/bin/linux-x64/office-preview-server')
  }
  assert.equal(runtimeBinaryPath('/project', { os: 'win', arch: 'x64' }), '/project/apps/desktop/resources/bin/win-x64/monkeyai-runtime.exe')
  assert.equal(officePreviewBinaryPath('/project', { os: 'win', arch: 'x64' }), '/project/apps/desktop/resources/bin/win-x64/office-preview-server.exe')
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
  assert.equal(webPayloadDir('/out', { os: 'mac', arch: 'arm64' }), '/out/mac-arm64/MonkeyAI.app/Contents/Resources/web')
  assert.equal(webPayloadDir('/out', { os: 'mac', arch: 'x64' }), '/out/mac/MonkeyAI.app/Contents/Resources/web')
  assert.equal(webPayloadDir('/out', { os: 'win', arch: 'x64' }), '/out/win-unpacked/resources/web')
  assert.equal(webPayloadDir('/out', { os: 'win', arch: 'arm64' }), '/out/win-arm64-unpacked/resources/web')
  assert.equal(webPayloadDir('/out', { os: 'linux', arch: 'x64' }), '/out/linux-unpacked/resources/web')
  assert.equal(webPayloadDir('/out', { os: 'linux', arch: 'arm64' }), '/out/linux-arm64-unpacked/resources/web')
  const yml = readFileSync(new URL('../apps/desktop/electron-builder.yml', import.meta.url), 'utf8')
  assert.match(yml, /- from: \.\.\/web\/dist\n {4}to: web\n/, 'extraResources 改了目标目录，webPayloadDir 要同步')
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

test('windows targets cross-compile with cargo-xwin off windows and build natively on windows', () => {
  const linux = { os: 'linux', arch: 'x64' }
  const windows = { os: 'win', arch: 'x64' }
  assert.deepEqual(cargoInvocation(windows, linux), {
    triple: 'x86_64-pc-windows-msvc',
    cross: true,
    viaXwin: true,
    args: ['xwin', 'build', '--release', '--target', 'x86_64-pc-windows-msvc'],
  })
  // Windows 主机原生 MSVC：不装 xwin，也不需要 --target
  assert.deepEqual(cargoInvocation(windows, windows), {
    triple: 'x86_64-pc-windows-msvc',
    cross: false,
    viaXwin: false,
    args: ['build', '--release'],
  })
  assert.deepEqual(cargoInvocation(linux, linux).args, ['build', '--release'])
  // 非 Windows 的跨目标仍走普通 --target
  assert.deepEqual(cargoInvocation({ os: 'linux', arch: 'arm64' }, linux).args, ['build', '--release', '--target', 'aarch64-unknown-linux-gnu'])
  assert.throws(() => cargoInvocation({ os: 'solaris', arch: 'x64' }, linux), /unsupported target/)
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
  t.after(() => rmSync(root, { recursive: true, force: true }))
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
  const yml = readFileSync(new URL('../apps/desktop/electron-builder.yml', import.meta.url), 'utf8')
  assert.deepEqual(prebuildFilePatterns('mac'), ['!node_modules/node-pty/prebuilds/{win32,linux}-*/**/*', '!node_modules/node-pty/prebuilds/darwin-!(${arch})/**/*'])
  assert.deepEqual(prebuildFilePatterns('win'), ['!node_modules/node-pty/prebuilds/{darwin,linux}-*/**/*', '!node_modules/node-pty/prebuilds/win32-!(${arch})/**/*'])
  assert.deepEqual(prebuildFilePatterns('linux'), ['!node_modules/node-pty/prebuilds/{darwin,win32}-*/**/*', '!node_modules/node-pty/prebuilds/linux-!(${arch})/**/*'])
  for (const os of ['mac', 'win', 'linux']) {
    // 每个平台段落里都要有这两条排除；electron-builder 对 node_modules 只认排除项，所以不能写成先排除再包含
    const section = yml.slice(yml.indexOf(`\n${os}:\n`))
    for (const pattern of prebuildFilePatterns(os)) assert.ok(section.includes(`- '${pattern}'`), `${os} 的 files 缺少 ${pattern}`)
  }
  assert.throws(() => prebuildFilePatterns('bsd'), /未知平台/)
})

test('electron-builder keeps only the target platform sharp / vectorizer binaries and the yml matches the script', () => {
  const yml = readFileSync(new URL('../apps/desktop/electron-builder.yml', import.meta.url), 'utf8')
  assert.deepEqual(nativeModulePatterns('mac'), ['!node_modules/@img/sharp-!(darwin-${arch}|libvips-darwin-${arch})/**/*', '!node_modules/@neplex/vectorizer-!(darwin-${arch})/**/*'])
  assert.deepEqual(nativeModulePatterns('win'), ['!node_modules/@img/sharp-!(win32-${arch})/**/*', '!node_modules/@neplex/vectorizer-!(win32-${arch}-msvc)/**/*'])
  assert.deepEqual(nativeModulePatterns('linux'), ['!node_modules/@img/sharp-!(linux-${arch}|libvips-linux-${arch})/**/*', '!node_modules/@neplex/vectorizer-!(linux-${arch}-gnu)/**/*'])
  for (const os of ['mac', 'win', 'linux']) {
    const section = yml.slice(yml.indexOf(`\n${os}:\n`))
    for (const pattern of nativeModulePatterns(os)) assert.ok(section.includes(`- '${pattern}'`), `${os} 的 files 缺少 ${pattern}`)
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

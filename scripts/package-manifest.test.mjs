/**
 * [INPUT]: 依赖产物清单、electron-builder 配置与真实的 FileMatcher。
 * [OUTPUT]: 验证 bin 过滤器与清单一致、过滤器只放行清单文件、Resources 与 bin 的核验结果，macOS 站点权限用途资源，以及鸿蒙 HAP 对 netdns 的收录。
 * [POS]: 产物清单回归；新增二进制漏改 YAML 或清单、目录里混进残留文件都在这里失败。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP_LOCALES } from '../packages/protocol/src/desktop-locale.ts'
import { BIN_FILTER, BIN_PROGRAMS, GO_PROGRAMS, RUST_PROGRAMS, WINDOWS_PROGRAMS, LINUX_PROGRAMS, OHOS_LIBS, ohosLibsProblems, binDirectoryProblems, binFiles, goPrograms, programFile, resourceEntryAllowed, resourcesProblems } from './package-manifest.mjs'

const load = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const { load: yaml } = load('js-yaml')
const builder = createRequire(load.resolve('electron-builder'))
const { doMergeConfigs } = builder('app-builder-lib/out/util/config/config.js')
const { getFileMatchers } = builder('app-builder-lib/out/fileMatcher.js')
const configuration = () => yaml(readFileSync(new URL('../apps/desktop/electron-builder.yml', import.meta.url), 'utf8'))
const targets = [{ os: 'mac', arch: 'arm64' }, { os: 'win', arch: 'x64' }, { os: 'linux', arch: 'x64' }]

function temporary(t) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-package-manifest-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('鸿蒙 HAP 必须包含 netdns.node，并继续拒绝额外的库', t => {
  const root = temporary(t)
  for (const file of OHOS_LIBS) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), '')
  }
  const dns = join(root, 'netdns.node')
  writeFileSync(dns, '')
  assert.deepEqual(ohosLibsProblems(root), [])
  rmSync(dns)
  writeFileSync(join(root, 'unexpected.node'), '')
  assert.deepEqual(ohosLibsProblems(root), ['libs 缺少 netdns.node', 'libs 混入清单之外的文件：unexpected.node'])
})

/** 用真实配置建 extraResources 的匹配器；返回 to 以 name 结尾的那个 */
function matcherFor(root, target, name) {
  const desktop = join(root, 'apps/desktop')
  const macro = value => value.replaceAll('${arch}', target.arch).replaceAll('${os}', target.os)
  const matchers = getFileMatchers(doMergeConfigs([configuration()]), 'extraResources', join(root, 'Resources'), { macroExpander: macro, defaultSrc: desktop, customBuildOptions: {}, globalOutDir: join(desktop, 'dist') })
  const matcher = matchers.find(candidate => candidate.to.endsWith(name))
  assert.ok(matcher, `extraResources 缺少 ${name}`)
  return matcher
}

function touch(file) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, 'fixture')
  return statSync(file)
}

test('macOS 权限用途按系统语言装包，英语在没有 en.lproj 的包中仍可被系统选中', () => {
  const desktop = fileURLToPath(new URL('../apps/desktop/', import.meta.url))
  const config = doMergeConfigs([configuration()])
  const base = config.mac.extendInfo
  assert.equal(base.CFBundleDevelopmentRegion, 'en')
  assert.ok(base.CFBundleLocalizations.includes('en'))
  const fields = ['NSCameraUsageDescription', 'NSMicrophoneUsageDescription']
  for (const key of fields) assert.match(base[key], /website in the built-in browser/)
  const dest = join(desktop, 'Resources')
  const matchers = getFileMatchers(config, 'extraResources', dest, {
    macroExpander: value => value, defaultSrc: desktop, customBuildOptions: config.mac, globalOutDir: join(desktop, 'dist'),
  })
  const root = join(desktop, 'resources/mac')
  const localizations = matchers.find(item => item.from === root)
  assert.equal(localizations?.to, dest)
  const filter = localizations.createFilter()
  const directory = { 'zh-CN': 'zh_CN', 'zh-TW': 'zh_TW' }
  for (const { value } of DESKTOP_LOCALES.filter(item => item.value !== 'en-US')) {
    const name = directory[value] ?? value.split('-')[0]
    const file = join(root, name + '.lproj', 'InfoPlist.strings')
    assert.ok(filter(file, statSync(file)), value)
    const strings = readFileSync(file, 'utf8')
    for (const key of fields) assert.ok(new RegExp('^"' + key + '" = "[^"]+";$', 'm').test(strings), value + ' ' + key)
    if (value.startsWith('zh-')) assert.match(strings, /"CFBundleDisplayName" = "百智办公"/)
  }
  assert.equal(filter(join(root, 'guidelines.md'), statSync(join(root, 'guidelines.md'))), false)
  assert.ok(matchers.some(item => item.from === join(root, 'es.lproj/InfoPlist.strings') && item.to === join(dest, 'es_419.lproj/InfoPlist.strings')))
})

test('the bin filter in electron-builder.yml is exactly the manifest, and the manifest names every shipped program', () => {
  const bin = configuration().extraResources.find(entry => entry.to === 'bin')
  assert.deepEqual(bin.filter, BIN_FILTER, 'bin 过滤器必须与 scripts/package-manifest.mjs 的 BIN_FILTER 一致')
  assert.deepEqual(BIN_PROGRAMS, [...GO_PROGRAMS, ...WINDOWS_PROGRAMS, ...RUST_PROGRAMS, ...LINUX_PROGRAMS])
  // Windows 目标的 bin 还带 runtime 的 WinPTY 子目录；mac/linux 没有
  assert.deepEqual(binFiles('win'), ['font_subtitution.yaml', 'monkeyai-browser-host.exe', 'monkeyai-dpapi.exe', 'monkeyai-runtime-LICENSES.txt', 'monkeyai-runtime.exe', 'office-preview-server.exe', 'ohmyagent.exe', 'winpty/LICENSE', 'winpty/winpty-agent.exe', 'winpty/winpty.dll'])
  // DPAPI 只在 Windows 存在：mac/linux 的包里没有 monkeyai-dpapi，核对工具链时也不看它
  assert.deepEqual(binFiles('mac'), ['font_subtitution.yaml', 'monkeyai-browser-host', 'monkeyai-runtime', 'monkeyai-runtime-LICENSES.txt', 'office-preview-server', 'ohmyagent'])
  assert.deepEqual(binFiles('linux'), [...binFiles('mac'), 'monkeyai-node', 'monkeyai-node-LICENSE'].sort())
  assert.deepEqual(goPrograms('win'), [...GO_PROGRAMS, ...WINDOWS_PROGRAMS])
  assert.deepEqual(goPrograms('linux'), GO_PROGRAMS)
  assert.deepEqual(goPrograms('mac'), GO_PROGRAMS)
  assert.equal(programFile('ohmyagent', 'win'), 'ohmyagent.exe')
  assert.equal(programFile('ohmyagent', 'linux'), 'ohmyagent')
  assert.equal(programFile('monkeyai-dpapi', 'win'), 'monkeyai-dpapi.exe')
})

test('the real extraResources filter copies only manifest files out of the bin directory', t => {
  const root = temporary(t)
  for (const target of targets) {
    const matcher = matcherFor(root, target, 'bin')
    const from = join(root, 'apps/desktop/resources/bin', `${target.os}-${target.arch}`)
    assert.equal(matcher.from, from)
    const filter = matcher.createFilter()
    for (const name of binFiles(target.os)) assert.ok(filter(join(from, name), touch(join(from, name))), `${target.os}: ${name} 必须进包`)
    // 这次事故里混进去的是别的分支编的二进制；开发版连接程序、笔记、系统文件同样不能进
    for (const name of ['monkeyai-browser-host-dev', 'monkeyai-browser-host-dev.exe', 'office-preview-server-old', 'notes.txt', '.DS_Store']) {
      assert.equal(filter(join(from, name), touch(join(from, name))), false, `${target.os}: ${name} 不能进包`)
    }
    if (target.os === 'win') {
      assert.ok(filter(join(from, 'winpty'), statSync(join(from, 'winpty'))), 'builder traverses the runtime WinPTY directory')
      const extra = join(from, 'winpty/pty.node')
      assert.equal(filter(extra, touch(extra)), false, '旧的 N-API 绑定不进包')
      assert.match(binDirectoryProblems(from, 'win').join('\n'), /winpty\/pty.node/)
    }
  }
})

test('Win7 includes the runtime WinPTY subdirectory with no extra native bindings', t => {
  const root = temporary(t), desktop = join(root, 'apps/desktop-win7')
  const config = yaml(readFileSync(new URL('../apps/desktop-win7/electron-builder.yml', import.meta.url), 'utf8'))
  const matcher = getFileMatchers(doMergeConfigs([config]), 'extraResources', join(root, 'Resources'), { macroExpander: value => value, defaultSrc: desktop, customBuildOptions: {}, globalOutDir: join(desktop, 'dist') }).find(item => item.to.endsWith('bin'))
  const from = join(desktop, 'resources/bin/win-x64'), filter = matcher.createFilter()
  for (const name of binFiles('win', 'win7')) assert.ok(filter(join(from, name), touch(join(from, name))), name)
  assert.ok(filter(join(from, 'winpty'), statSync(join(from, 'winpty'))), 'builder traverses the terminal resources directory')
  assert.deepEqual(binDirectoryProblems(from, 'win', 'win7'), [])
  const extra = join(from, 'winpty/pty.node')
  assert.equal(filter(extra, touch(extra)), false)
  assert.match(binDirectoryProblems(from, 'win', 'win7').join('\n'), /winpty\/pty.node/)
})

test('design-expert ships its skills but not tests, Python caches or placeholders, and fonts ship only font files', t => {
  const root = temporary(t)
  const target = targets[0]
  const expert = matcherFor(root, target, 'design-expert')
  const from = join(root, 'packages/design-expert')
  const filter = expert.createFilter()
  for (const name of ['prompt.md', 'skills/ppt-designer/scripts/native_chart.mjs', 'skills/ppt-designer/assets/dom-to-pptx.bundle.js.gz', 'skills/ppt-designer/scripts/patch_pptx.py']) {
    assert.ok(filter(join(from, name), touch(join(from, name))), `${name} 必须进包`)
  }
  for (const name of ['skills/ppt-designer/scripts/check_story.test.mjs', 'skills/ppt-designer/scripts/patch_pptx.test.py', 'skills/ppt-designer/scripts/__pycache__/patch_pptx.cpython-312.pyc', 'skills/.DS_Store', 'resources/.gitkeep']) {
    assert.equal(filter(join(from, name), touch(join(from, name))), false, `${name} 不能进包`)
  }
  const fonts = matcherFor(root, target, 'fonts')
  const fontsFrom = join(root, 'apps/desktop/resources/fonts')
  const fontFilter = fonts.createFilter()
  for (const name of ['NotoSansSC.ttf', 'Serif.otf', 'Collection.ttc']) assert.ok(fontFilter(join(fontsFrom, name), touch(join(fontsFrom, name))), `${name} 必须进包`)
  assert.equal(fontFilter(join(fontsFrom, '.gitkeep'), touch(join(fontsFrom, '.gitkeep'))), false)
})

test('Resources and bin are checked against the manifest on every platform', t => {
  const root = temporary(t)
  const extras = { mac: ['icon.icns', 'LICENSE.electron.txt', 'LICENSES.chromium.html'], win: ['elevate.exe'], linux: ['apparmor-profile', 'package-type'] }
  for (const os of ['mac', 'win', 'linux']) {
    const resources = join(root, os)
    mkdirSync(join(resources, 'bin'), { recursive: true })
    for (const name of ['app.asar', 'app-update.yml', 'icon.png', ...extras[os]]) writeFileSync(join(resources, name), '')
    for (const name of ['app.asar.unpacked', 'web', 'browser-extension', 'design-expert', 'tray', 'fonts']) mkdirSync(join(resources, name))
    if (os === 'mac') mkdirSync(join(resources, 'zh_CN.lproj'))
    for (const name of binFiles(os)) touch(join(resources, 'bin', name))
    assert.deepEqual(resourcesProblems(resources, os), [], `${os} 的标准布局必须通过`)
    // 别的分支留下的二进制、不该出现的顶层文件、缺少的程序都要指出来
    writeFileSync(join(resources, 'bin', 'office-preview-server-old'), '')
    // Windows 专有的 DPAPI 解密程序混进别的平台的包同样是残留
    if (os !== 'win') writeFileSync(join(resources, 'bin', programFile('monkeyai-dpapi', os)), '')
    writeFileSync(join(resources, 'stray.yaml'), '')
    rmSync(join(resources, 'bin', binFiles(os)[0]))
    const problems = resourcesProblems(resources, os)
    assert.ok(problems.includes('Resources 混入清单之外的条目：stray.yaml'), problems.join('\n'))
    assert.ok(problems.includes('bin 混入清单之外的文件：office-preview-server-old'), problems.join('\n'))
    if (os !== 'win') assert.ok(problems.includes(`bin 混入清单之外的文件：${programFile('monkeyai-dpapi', os)}`), problems.join('\n'))
    assert.ok(problems.includes(`bin 缺少 ${binFiles(os)[0]}`), problems.join('\n'))
  }
  assert.equal(resourceEntryAllowed('en.lproj', 'mac'), true)
  const legacy = join(root, 'win7')
  for (const name of binFiles('win', 'win7')) touch(join(legacy, 'bin', name))
  writeFileSync(join(legacy, 'oem-manifest.json'), '{}')
  assert.deepEqual(resourcesProblems(legacy, 'win', 'win7'), [])
  writeFileSync(join(legacy, 'stray.json'), '{}')
  assert.deepEqual(resourcesProblems(legacy, 'win', 'win7'), ['Resources 混入清单之外的条目：stray.json'])
  assert.equal(resourceEntryAllowed('en.lproj', 'win'), false)
  assert.equal(resourceEntryAllowed('elevate.exe', 'mac'), false)
  assert.throws(() => resourceEntryAllowed('x', 'bsd'), /未知平台/)
  assert.deepEqual(resourcesProblems(join(root, 'missing'), 'mac'), [`缺少 Resources 目录：${join(root, 'missing')}`])
  assert.deepEqual(binDirectoryProblems(join(root, 'missing'), 'mac'), [`缺少 bin 目录：${join(root, 'missing')}`])
})

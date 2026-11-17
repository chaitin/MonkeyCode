/**
 * [INPUT]: 依赖真实打包配置、electron-builder 过滤器与完成写入的临时 ASAR 产物。
 * [OUTPUT]: 验证发布白名单、原生依赖筛选、多余文件拦截及 Linux Node 的真实 ASAR 解包。
 * [POS]: 包体污染回归；模拟本机开发缓存，防止干净 CI 掩盖文件范围错误。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { finished } from 'node:stream/promises'
import { dirname, join } from 'node:path'
import { appContentsProblems, nodeWorkerFilesProblems } from './package-contents.mjs'
import { verifyAppContents, webPayloadDir } from './package.mjs'

const load = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const { createPackageWithOptions } = load('@electron/asar')
const { load: yaml } = load('js-yaml')
const builder = createRequire(load.resolve('electron-builder'))
const { doMergeConfigs, validateConfiguration } = builder('app-builder-lib/out/util/config/config.js')
const { getMainFileMatchers, getNodeModuleFileMatcher, getFileMatchers } = builder('app-builder-lib/out/fileMatcher.js')
const { AsarPackager } = builder('app-builder-lib/out/asar/asarUtil.js')
const targets = ['mac', 'win', 'linux'].flatMap(os => ['arm64', 'x64'].map(arch => ({ os, arch })))

function temporary(t) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-package-contents-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  return root
}

function write(root, name, value = 'fixture') {
  const file = join(root, name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, value)
  return file
}

async function archive(source, resources) {
  mkdirSync(resources, { recursive: true })
  // 等待 close，避免 Windows 清理时仍有 ASAR 写入句柄。
  const output = await createPackageWithOptions(source, join(resources, 'app.asar'), { unpack: '**/*.node' })
  await finished(output)
  assert.equal(output.closed, true)
}

test('normalized platform filters reject local build debris while retaining the app and target native modules', t => {
  const root = temporary(t)
  const file = write(root, 'package.json', '{}')
  const fileStat = statSync(file)
  for (const target of targets) {
    // 直接检查 YAML 会漏掉回归：builder 先把顶层 files 规范化为 FileSet，平台字符串仍独立生成匹配器。
    const config = doMergeConfigs([yaml(readFileSync(new URL('../apps/desktop/electron-builder.yml', import.meta.url), 'utf8'))])
    const macro = value => value.replaceAll('${arch}', target.arch).replaceAll('${os}', target.os)
    const info = { config, projectDir: root, buildResourcesDir: 'resources', debugLogger: { isEnabled: false } }
    const matchers = getMainFileMatchers(root, join(root, 'payload'), macro, config[target.os], { info }, join(root, 'dist'), false)
    const filters = matchers.map(matcher => matcher.createFilter())
    const included = name => filters.some(filter => filter(join(root, name), fileStat))
    for (const name of ['package.json', 'out/main/index.js', 'out/main/chunks/design-provider.js', 'out/preload/index.js']) {
      assert.ok(included(name), `${target.os}-${target.arch} must include ${name}`)
    }
    for (const name of ['.cache/dev-electron/old/MonkeyAI Dev.app/Contents/MacOS/Electron', '.turbo/task.json', 'src/main/index.ts', 'scripts/dev.mjs', 'test/fixture.json', 'dist/previous.zip', 'resources/bin/mac-arm64/ohmyagent', 'tsconfig.json', 'guidelines.md']) {
      assert.equal(included(name), false, `${target.os}-${target.arch} must exclude ${name}`)
    }
    const native = getNodeModuleFileMatcher(root, join(root, 'payload'), macro, config[target.os], info).createFilter()
    const kept = name => native(join(root, name), fileStat)
    assert.ok(kept('node_modules/sharp/lib/index.js'))
    for (const candidate of targets) {
      const platform = { mac: 'darwin', win: 'win32', linux: 'linux' }[candidate.os]
      const id = `${platform}-${candidate.arch}`
      const wanted = candidate.os === target.os && candidate.arch === target.arch
      assert.equal(kept(`node_modules/@img/sharp-${id}/lib/sharp.node`), wanted, `${target.os}-${target.arch}: sharp ${id}`)
      const suffix = { mac: '', win: '-msvc', linux: '-gnu' }[candidate.os]
      assert.equal(kept(`node_modules/@neplex/vectorizer-${id}${suffix}/vectorizer.node`), wanted, `${target.os}-${target.arch}: vectorizer ${id}`)
      if (candidate.os !== 'win') assert.equal(kept(`node_modules/@img/sharp-libvips-${id}/lib/libvips.so`), wanted)
    }
  }
})

test('ASAR checks accept published dependency sources and unpacked native modules', async t => {
  const root = temporary(t)
  const source = join(root, 'source')
  const resources = join(root, 'resources')
  write(source, 'package.json', '{}')
  write(source, 'out/main/index.js')
  write(source, 'node_modules/example/src/index.js')
  write(source, 'node_modules/example/scripts/runtime.js')
  write(source, 'node_modules/example/addon.node')
  await archive(source, resources)
  assert.deepEqual(appContentsProblems(resources), [])
})

test('Linux ASAR rules make worker files readable by Node while keeping main inside the archive', async t => {
  const root = temporary(t), source = join(root, 'source'), resources = join(root, 'resources')
  const config = doMergeConfigs([yaml(readFileSync(new URL('../apps/desktop/electron-builder.yml', import.meta.url), 'utf8'))])
  await validateConfiguration(config, { isEnabled: false })
  const files = ['package.json', 'out/main/index.js', 'out/main/native-worker-test.js', 'out/main/index-design.js', 'out/main/chunks/font.woff2', 'node_modules/sharp/dist/index.cjs', 'node_modules/detect-libc/package.json'].map(name => write(source, name))
  mkdirSync(resources)
  const matchers = getFileMatchers(config, 'asarUnpack', resources, { macroExpander: value => value, defaultSrc: source, customBuildOptions: config.linux, globalOutDir: join(root, 'dist') })
  const filters = matchers.map(matcher => matcher.createFilter())
  const packager = new AsarPackager({ info: { getWorkspaceRoot: async () => root } }, {
    resourcePath: resources, defaultDestination: source, options: { smartUnpack: false },
    unpackPattern: (file, stat) => filters.some(filter => filter(file, stat)),
  })
  await packager.pack([{ src: source, destination: source, files, metadata: new Map(files.map(file => [file, statSync(file)])) }])
  assert.deepEqual(appContentsProblems(resources), [])
  assert.deepEqual(nodeWorkerFilesProblems(resources), [])
  const unpacked = join(resources, 'app.asar.unpacked')
  assert.throws(() => readFileSync(join(unpacked, 'out/main/index.js')), /ENOENT/)
  assert.equal(readFileSync(join(unpacked, 'out/main/index-design.js'), 'utf8'), 'fixture')
  rmSync(join(unpacked, 'node_modules/detect-libc/package.json'))
  assert.match(nodeWorkerFilesProblems(resources).join('\n'), /detect-libc/)
  write(unpacked, 'out/main/stray.js')
  assert.match(appContentsProblems(resources).join('\n'), /未登记.*stray/)
})

test('ASAR checks reject bundled dev applications, source trees and hidden nested caches', async t => {
  const root = temporary(t)
  const source = join(root, 'source')
  const resources = join(root, 'resources')
  write(source, 'package.json', '{}')
  write(source, 'out/main/index.js')
  for (const name of ['.cache/dev-electron/old/MonkeyAI Dev.app/Contents/MacOS/Electron', '.turbo/task.json', 'src/main/index.ts', 'scripts/dev.mjs', 'dist/previous.zip', 'out/.cache/entry.js']) write(source, name)
  await archive(source, resources)
  const problems = appContentsProblems(resources)
  for (const name of ['.cache', '.turbo', 'src', 'scripts', 'dist', 'out/.cache']) {
    assert.ok(problems.some(problem => problem.includes(name)), `must reject ${name}`)
  }
  write(resources, 'app.asar.unpacked/.cache/dev-electron/Electron')
  assert.ok(appContentsProblems(resources).some(problem => problem.includes('app.asar.unpacked')))
})

test('missing, unreadable or incomplete ASAR output fails validation', async t => {
  const root = temporary(t)
  assert.match(appContentsProblems(root).join('\n'), /缺少.*app\.asar/)
  write(root, 'app.asar', 'invalid')
  assert.match(appContentsProblems(root).join('\n'), /无法读取/)
  const source = join(root, 'source')
  write(source, 'unexpected.txt')
  const resources = join(root, 'incomplete')
  await archive(source, resources)
  const problems = appContentsProblems(resources)
  for (const name of ['package.json', 'out']) assert.ok(problems.some(problem => problem.includes(`缺少应用入口：${name}`)))
})

test('packaging enforces the contents check for every target layout', async t => {
  const root = temporary(t)
  const output = join(root, 'output')
  const source = join(root, 'source')
  write(root, 'apps/desktop/package.json', JSON.stringify({ productName: 'Example App' }))
  write(source, 'package.json', '{}')
  write(source, 'out/main/index.js')
  for (const target of targets) {
    assert.throws(() => verifyAppContents(root, target, output), /应用文件范围不正确/)
    const resources = dirname(webPayloadDir(output, target, 'Example App'))
    await archive(source, resources)
    verifyAppContents(root, target, output)
    write(resources, 'app.asar.unpacked/.cache/old.bin')
    assert.throws(() => verifyAppContents(root, target, output), /开发缓存不能随安装包分发/)
  }
})

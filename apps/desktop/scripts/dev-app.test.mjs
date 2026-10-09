/**
 * [INPUT]: 依赖开发包准备函数、临时 Electron 目录与系统命令替身。
 * [OUTPUT]: 验证开发包隔离、冷启动、失败重试和并发缓存发布。
 * [POS]: macOS 开发启动回归；普通测试不注册系统协议或改写依赖包。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { prepareDevApp } from './dev-app.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai dev app-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const desktopDir = join(root, 'desktop')
  const electronPath = join(root, 'Electron.app/Contents/MacOS/Electron')
  const sourcePlist = join(root, 'Electron.app/Contents/Info.plist')
  mkdirSync(dirname(electronPath), { recursive: true })
  mkdirSync(desktopDir)
  writeFileSync(electronPath, 'fixture binary')
  writeFileSync(sourcePlist, JSON.stringify({ CFBundleExecutable: 'Electron', CFBundleIdentifier: 'com.github.Electron', CFBundleVersion: '44.1.1' }))
  writeFileSync(join(desktopDir, 'package.json'), JSON.stringify({ name: '@monkeyai/desktop', productName: 'MonkeyAI', version: '1.0.0' }))
  const commands = []
  const run = (command, args, options) => {
    commands.push({ command, args })
    if (command.endsWith('/plutil')) {
      if (args[1] === 'json') return readFileSync(args.at(-1), 'utf8')
      writeFileSync(args[3], options.input)
    }
    return ''
  }
  return { desktopDir, electronPath, sourcePlist, commands, run, prepare: (overrides = {}) => prepareDevApp({ desktopDir, electronPath, platform: 'darwin', webURL: 'http://localhost:5180', run, ...overrides }) }
}

test('开发包保留开发模式、账号名称和工程入口，只声明独立开发协议', t => {
  const f = fixture(t)
  const original = readFileSync(f.sourcePlist, 'utf8')
  const executable = f.prepare()
  assert.notEqual(executable, f.electronPath)
  assert.equal(readFileSync(f.sourcePlist, 'utf8'), original, '不能修改共享 Electron 分发包')
  const contents = join(dirname(executable), '..')
  const plist = JSON.parse(readFileSync(join(contents, 'Info.plist'), 'utf8'))
  assert.equal(plist.CFBundleExecutable, 'Electron', '文件名决定 app.isPackaged，必须继续为 false')
  assert.equal(plist.CFBundleIdentifier, 'com.chaitin.monkeyai.dev')
  assert.deepEqual(plist.CFBundleURLTypes[0].CFBundleURLSchemes, ['monkeyai-dev'])
  const application = join(contents, 'Resources/app')
  assert.equal(JSON.parse(readFileSync(join(application, 'package.json'), 'utf8')).productName, 'MonkeyAI', '开发账号的数据目录名称保持稳定')
  for (const currentURL of [undefined, 'http://localhost:5181']) {
    const env = currentURL ? { MONKEYAI_WEB_URL: currentURL } : {}
    const paths = [], loaded = []
    runInNewContext(readFileSync(join(application, 'index.cjs'), 'utf8'), {
      process: { env },
      require: path => path === 'electron' ? { app: { setAppPath: value => paths.push(value) } } : loaded.push(path),
    })
    assert.deepEqual(paths, [f.desktopDir])
    assert.deepEqual(loaded, [f.desktopDir], '系统冷启动必须打开工程，不能显示 Electron 默认欢迎页')
    assert.equal(env.MONKEYAI_WEB_URL, currentURL ?? 'http://localhost:5180')
  }
})

test('重复启动复用缓存；版本更新生成新包，不替换运行中的旧包', t => {
  const f = fixture(t)
  const first = f.prepare()
  const signatures = () => f.commands.filter(c => c.command.endsWith('/codesign')).length
  assert.equal(signatures(), 1)
  assert.equal(f.prepare(), first)
  assert.equal(signatures(), 1)
  writeFileSync(join(f.desktopDir, 'package.json'), JSON.stringify({ name: '@monkeyai/desktop', productName: 'MonkeyAI', version: '1.0.1' }))
  const second = f.prepare()
  assert.notEqual(second, first)
  assert.equal(readFileSync(first, 'utf8'), 'fixture binary')
  assert.equal(signatures(), 2)
})

test('其它平台沿用 Electron 可执行文件，不调用 macOS 工具', () => {
  for (const platform of ['win32', 'linux']) {
    const executable = prepareDevApp({ desktopDir: '/missing', electronPath: '/bin/electron', platform, run: () => { throw new Error('unexpected macOS tool') } })
    assert.equal(executable, '/bin/electron')
  }
})

test('签名失败不发布半成品，下次启动可以重试', t => {
  const f = fixture(t)
  assert.throws(() => f.prepare({ run: (command, args, options) => {
    if (command.endsWith('/codesign')) throw new Error('signature failed')
    return f.run(command, args, options)
  } }), /signature failed/)
  const cacheRoot = join(f.desktopDir, '.cache/dev-electron')
  assert.deepEqual(readdirSync(cacheRoot), [], '失败构建不能留下可见缓存或临时目录')
  const executable = f.prepare()
  assert.equal(readFileSync(executable, 'utf8'), 'fixture binary')
  assert.equal(readdirSync(cacheRoot).length, 1)
})

test('同时准备同一版本时各自写入，先完成的缓存不会被后来者替换', t => {
  const f = fixture(t)
  let winner
  const executable = f.prepare({ run: (command, args, options) => {
    if (command.endsWith('/codesign')) {
      const ownMarker = join(args.at(-1), 'writer')
      writeFileSync(ownMarker, 'first')
      // 第一份包仍在签名时，另一个启动请求完成准备并开始使用它的包。
      winner = f.prepare({ run: (nextCommand, nextArgs, nextOptions) => {
        if (nextCommand.endsWith('/codesign')) writeFileSync(join(nextArgs.at(-1), 'writer'), 'second')
        return f.run(nextCommand, nextArgs, nextOptions)
      } })
      assert.equal(readFileSync(ownMarker, 'utf8'), 'first', '并发构建不能删除或改写对方的工作目录')
    }
    return f.run(command, args, options)
  } })
  assert.equal(executable, winner)
  assert.equal(readFileSync(join(executable, '../../../writer'), 'utf8'), 'second', '已发布的包不能被后来者替换')
  assert.equal(readdirSync(join(f.desktopDir, '.cache/dev-electron')).length, 1)
})

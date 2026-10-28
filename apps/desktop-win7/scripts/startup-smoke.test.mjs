/**
 * [INPUT]: 依赖实包启动器、真实 ASAR、Node 模块解析和仅替换 Electron 原生接口的子进程。
 * [OUTPUT]: 验证归档副本、环境隔离、模块边界、回环更新通道与退出预算；超时、信号和非零退出必须失败。
 * [POS]: 无 GUI 的启动边界回归；真实 Electron 22 登录页由打包后的同一启动器验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { finished } from 'node:stream/promises'
import { copyPackagedResources, createStartupUpdateServer, startupEnvironment, verifyStartup, waitForCleanQuit } from './startup-smoke.mjs'

const require = createRequire(import.meta.url)
const asar = require('@electron/asar')
const pkg = { name: '@monkeyai/desktop-win7', productName: 'MonkeyAI Legacy', version: '26.1021.3', main: './out/main/index.js' }
const write = (file, content) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content) }
const temporary = t => {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai win7 实包-'))
  t.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }))
  return directory
}

test('回环更新替身返回当前版本，兼容宿主通道且不提供安装包', async t => {
  const server = createStartupUpdateServer(pkg.version)
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  const base = `http://127.0.0.1:${server.address().port}`
  const { parseUpdateInfo } = require('electron-updater/out/providers/Provider')
  for (const path of ['/latest.yml', '/latest-mac.yml?noCache=fixture', '/latest-linux.yml', '/latest-linux-arm64.yml']) {
    const response = await fetch(base + path)
    assert.equal(response.status, 200)
    const info = parseUpdateInfo(await response.text(), path, new URL(base + path))
    assert.equal(info.version, pkg.version, '同版本不能触发下载或安装')
    assert.equal(info.files.length, 1)
    assert.equal((await fetch(new URL(info.files[0].url, base))).status, 404, '替身只提供元数据')
  }
  assert.equal((await fetch(base + '/latest-mac.yml', { method: 'POST' })).status, 404)
})

test('退出等待允许应用收尾，成功后清理强杀计时器', async () => {
  let finish
  const exited = new Promise(resolve => { finish = resolve })
  const child = { exitCode: null, signalCode: null, kill: () => assert.fail('不应强杀正常退出的应用') }
  const pending = waitForCleanQuit(child, exited, 100)
  // 保留替身的字段初值，让残留的强杀计时器一定暴露为失败。
  setTimeout(() => finish({ code: 0, signal: null }), 20)
  const result = await pending
  assert.equal(result.code, 0)
  assert.equal(result.signal, null)
  assert.equal(result.timedOut, false)
  await new Promise(resolve => setTimeout(resolve, 110))
})

test('退出超时强杀后仍判失败，并保留退出信号', async () => {
  let finish
  const exited = new Promise(resolve => { finish = resolve })
  const child = { exitCode: null, signalCode: null, kill: signal => { child.signalCode = signal; finish({ code: null, signal }); return true } }
  await assert.rejects(waitForCleanQuit(child, exited, 20), error => {
    assert.match(error.message, /did not quit within 20ms.*SIGKILL/)
    assert.deepEqual({ ...error.shutdown, durationMs: 0 }, { code: null, signal: 'SIGKILL', timedOut: true, durationMs: 0 })
    return true
  })
})

test('应用非零退出和崩溃信号不能被记为正常退出', async () => {
  for (const outcome of [{ code: 1, signal: null }, { code: null, signal: 'SIGSEGV' }]) {
    const child = { exitCode: outcome.code, signalCode: outcome.signal, kill: () => assert.fail('已退出的应用不再发送信号') }
    await assert.rejects(waitForCleanQuit(child, Promise.resolve(outcome)), error => {
      assert.match(error.message, /quit abnormally/)
      assert.equal(error.shutdown.code, outcome.code)
      assert.equal(error.shutdown.signal, outcome.signal)
      assert.equal(error.shutdown.timedOut, false)
      return true
    })
  }
})

test('探针移除大小写混用的 Node 搜索路径、加载钩子及宿主覆盖值', () => {
  const env = startupEnvironment('/fixture/profile', {
    PATH: '/bin', node_path: '/workspace/node_modules', Node_Options: '--require /workspace/preload.js',
    Electron_Run_As_Node: '1', electron_no_asar: '1', localappdata: '/user',
    MONKEYAI_WEB_URL: 'https://example.test', MONKEYAI_USER_DATA: '/user/modern', MONKEYAI_WIN7_USER_DATA: '/user/legacy',
  })
  assert.equal(env.PATH, '/bin')
  for (const key of ['node_path', 'Node_Options', 'Electron_Run_As_Node', 'electron_no_asar', 'localappdata', 'MONKEYAI_WEB_URL']) assert.equal(env[key], undefined)
  assert.equal(env.MONKEYAI_WIN7_USER_DATA, '/fixture/profile')
  assert.equal(env.LOCALAPPDATA, join('/fixture/profile', 'localAppData'))
})

test('资源副本保留真实 ASAR 字节、解包原生资源和 Web 文件', async t => {
  const root = temporary(t), source = join(root, 'source'), app = join(root, 'package'), copy = join(root, 'probe')
  write(join(source, 'package.json'), JSON.stringify(pkg))
  write(join(source, 'out/main/index.js'), 'module.exports = 1')
  mkdirSync(join(app, 'resources'), { recursive: true })
  const archive = join(app, 'resources/app.asar')
  await finished(await asar.createPackage(source, archive))
  write(join(app, 'resources/app.asar.unpacked/node_modules/example/addon.node'), 'native fixture')
  write(join(app, 'resources/web/index.html'), '<p>packaged</p>')
  const original = readFileSync(archive)
  const snapshot = copyPackagedResources(app, copy)
  assert.deepEqual(snapshot.pkg, pkg)
  assert.deepEqual(readFileSync(snapshot.archive), original)
  assert.equal(readFileSync(join(snapshot.resources, 'app.asar.unpacked/node_modules/example/addon.node'), 'utf8'), 'native fixture')
  assert.equal(readFileSync(join(snapshot.resources, 'web/index.html'), 'utf8'), '<p>packaged</p>')
  writeFileSync(join(app, 'resources/web/index.html'), 'changed after copying')
  assert.equal(readFileSync(join(snapshot.resources, 'web/index.html'), 'utf8'), '<p>packaged</p>')
  assert.deepEqual(readFileSync(archive), original, '验证不改写原安装归档')
})

function bootstrap(t, main) {
  const root = temporary(t), resources = join(root, 'resources'), archive = join(resources, 'app.asar'), profile = join(root, 'profile')
  const entry = join(root, 'harness/bootstrap.cjs'), config = join(root, 'probe.json')
  mkdirSync(dirname(entry), { recursive: true })
  copyFileSync(new URL('./package-bootstrap.cjs', import.meta.url), entry)
  write(join(archive, 'package.json'), JSON.stringify(pkg))
  write(join(archive, 'out/main/index.js'), main)
  write(config, JSON.stringify({ archive, profile }))
  // 只替换原生外壳；依赖查找、文件访问和子进程退出都使用真实 Node 行为。
  write(join(root, 'harness/node_modules/electron/index.js'), `
    const state = globalThis.__fixture = { paths: {} };
    const app = { setName(value) { state.name = value }, setAppPath(value) { state.archive = value },
      setPath(key, value) { state.paths[key] = value }, exit(code) { process.exit(code) } };
    state.app = app; module.exports = { app, dialog: {} };
  `)
  return { root, resources, archive, profile, write: (file, text) => write(join(root, file), text),
    run: () => spawnSync(process.execPath, [entry, config], { cwd: root, env: startupEnvironment(profile), encoding: 'utf8', timeout: 5000 }),
  }
}

test('包内模块和 Node 内置模块可加载，使用包内身份与临时 profile', t => {
  const f = bootstrap(t, `const assert = require('node:assert/strict'); assert.equal(require('included'), 42);
    const state = globalThis.__fixture;
    console.log(JSON.stringify({ name: state.name, version: state.app.getVersion(), packaged: state.app.isPackaged,
      archive: state.archive, profile: state.paths.userData, modules: globalThis.__packagedStartup.modules.size }));`)
  f.write('resources/app.asar/node_modules/included/index.js', "module.exports = require('./child')")
  f.write('resources/app.asar/node_modules/included/child.js', 'module.exports = 42')
  const result = f.run()
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), { name: pkg.productName, version: pkg.version, packaged: true, archive: f.archive, profile: f.profile, modules: 3 })
})

test('漏装的间接依赖不能从安装目录的祖先 node_modules 补齐', t => {
  const f = bootstrap(t, "require('included'); console.log('unexpected success')")
  f.write('resources/app.asar/node_modules/included/index.js', "module.exports = require('omitted')")
  f.write('node_modules/omitted/index.js', 'module.exports = 42')
  const result = f.run()
  assert.equal(result.status, 1)
  assert.match(result.stderr, /PACKAGED_MODULE_OUTSIDE: omitted/)
  assert.doesNotMatch(result.stdout, /unexpected success/)
})

test('缺失依赖直接失败，包外绝对路径和相同路径前缀也不能绕过', t => {
  const missing = bootstrap(t, "require('omitted')")
  assert.match(missing.run().stderr, /Cannot find module 'omitted'/)
  const outside = bootstrap(t, 'module.exports = 0')
  const external = join(outside.root, 'resources-other/module.js')
  write(external, 'module.exports = 42')
  write(join(outside.archive, 'out/main/index.js'), `require(${JSON.stringify(external)})`)
  const result = outside.run()
  assert.equal(result.status, 1)
  assert.match(result.stderr, /PACKAGED_MODULE_OUTSIDE/)
})

test('最终资源缺失时失败，并覆盖上次成功报告', async t => {
  const root = temporary(t), reportFile = join(root, 'verification.json')
  write(reportFile, JSON.stringify({ ok: true }))
  await assert.rejects(verifyStartup({ appDirectory: join(root, 'missing'), reportFile }), /ENOENT/)
  assert.equal(JSON.parse(readFileSync(reportFile, 'utf8')).ok, false)
})

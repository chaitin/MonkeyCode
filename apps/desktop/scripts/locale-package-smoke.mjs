/**
 * [INPUT]: 读取候选包的 Resources 目录；--legacy 使用 Electron 22 及其协议适配。
 * [OUTPUT]: 在隔离偏好目录检查登录页十语、重启恢复、工作台同步和计划的执行设备归属。
 * [POS]: 安装包离线资源的冒烟入口。账号、系统协议和浏览器注册均与用户环境隔离。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { electronBinary, electronEnvironment, electronSmokeArguments } from './electron-environment.mjs'

const { values } = parseArgs({ options: { resources: { type: 'string' }, legacy: { type: 'boolean' } } })
assert.ok(values.resources, '请用 --resources 指定已开放十语的候选包资源目录')
const resources = resolve(values.resources)
for (const path of ['web/index.html', 'app.asar']) assert.ok(existsSync(join(resources, path)), path)
const { build } = createRequire(new URL('../../browser-extension/package.json', import.meta.url))('esbuild')
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-locale-package-'))
try {
  const entry = join(directory, 'main.cjs')
  const setup = values.legacy
    ? ["import '../desktop-win7/src/compat/install'", "import { registerProtocol } from '../desktop-win7/src/adapters/protocol'",
      "import { fetch } from '../desktop-win7/src/adapters/fetch'", "const serve = (scheme, handler) => registerProtocol(protocol, scheme, handler)"]
    : ["const serve = (scheme, handler) => protocol.handle(scheme, handler)", "const fetch = url => net.fetch(url)"]
  const binary = values.legacy ? createRequire(new URL('../../desktop-win7/package.json', import.meta.url))('electron') : electronBinary()
  await build({
    stdin: { contents: [...setup, "import { app, net, protocol } from 'electron'",
      "import { verifyLocalePackage } from './scripts/fixtures/locale-package'",
      "verifyLocalePackage(serve, fetch).catch(error => { console.error(error); app.exit(1) })"].join('\n'),
      resolveDir: fileURLToPath(new URL('../', import.meta.url)) },
    outfile: entry, platform: 'node', format: 'cjs', target: values.legacy ? 'node16.17' : 'node22', bundle: true, external: ['electron'],
  })
  for (const phase of ['switch', 'restart', 'workspaces']) {
    execFileSync(binary, [...electronSmokeArguments(entry), resources, phase], {
      env: electronEnvironment(), stdio: 'inherit', timeout: 90_000,
    })
    assert.equal(readFileSync(join(directory, phase + '.ok'), 'utf8'), 'ar')
  }
} finally {
  rmSync(directory, { recursive: true, force: true })
}

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { electronBinary, electronEnvironment, electronSmokeArguments } from './electron-environment.mjs'

test('Electron child processes receive no run-as-node variable, including empty values and Windows casing variants', () => {
  for (const value of ['', '0', '1']) {
    const source = { ...process.env, ELECTRON_RUN_AS_NODE: value, electron_run_as_node: value, Electron_Run_As_Node: value, MONKEYAI_SMOKE_ENV_TEST: 'preserved' }
    const original = { ...source }
    const output = execFileSync(process.execPath, ['-e', `console.log(JSON.stringify({
      flags: Object.keys(process.env).filter(key => key.toUpperCase() === 'ELECTRON_RUN_AS_NODE'),
      fixture: process.env.MONKEYAI_SMOKE_ENV_TEST
    }))`], { env: electronEnvironment(source), encoding: 'utf8' })
    assert.deepEqual(JSON.parse(output), { flags: [], fixture: 'preserved' })
    assert.deepEqual(source, original)
  }
})

test('测试 Electron 参数默认保留 sandbox，仅精确的显式开关启用 no-sandbox', () => {
  const entry = '/tmp/smoke fixture/main.cjs'
  for (const value of [undefined, '', '0', 'true', '1']) {
    const source = value === undefined ? {} : { MONKEYAI_TEST_NO_SANDBOX: value }
    const original = { ...source }
    const args = electronSmokeArguments(entry, source)
    const expected = value === '1' ? ['--no-sandbox', entry] : [entry]
    // 经真实子进程验证参数顺序与含空格的入口保持完整。
    const output = execFileSync(process.execPath, ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', '--', ...args], { encoding: 'utf8' })
    assert.deepEqual(JSON.parse(output), expected)
    assert.deepEqual(source, original)
  }
})

test('ELECTRON_OVERRIDE_DIST_PATH 下按平台拼可执行文件，缺失时明确报错而不是给出裸 electron', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { dirname, join } = await import('node:path')
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-electron-binary-'))
  try {
    for (const [platform, relative] of [
      ['darwin', 'Electron.app/Contents/MacOS/Electron'],
      ['win32', 'electron.exe'],
      ['linux', 'electron'],
    ]) {
      const executable = join(root, relative)
      mkdirSync(dirname(executable), { recursive: true })
      writeFileSync(executable, '')
      assert.equal(
        electronBinary({ environment: { ELECTRON_OVERRIDE_DIST_PATH: root }, platform }),
        executable,
      )
      assert.throws(
        () => electronBinary({ environment: { ELECTRON_OVERRIDE_DIST_PATH: join(root, 'missing') }, platform }),
        /ELECTRON_OVERRIDE_DIST_PATH 下没有/,
      )
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('未设置 ELECTRON_OVERRIDE_DIST_PATH 时返回 electron 包导出的路径，不依赖真实二进制', () => {
  const require = createRequire(import.meta.url)
  const id = require.resolve('electron')
  const original = require.cache[id]
  const executable = '/fixture Electron/electron'
  // 真实入口可能自动下载二进制；这里只验证回退契约，不能触发安装或网络访问。
  require.cache[id] = { id, filename: id, loaded: true, exports: executable }
  try {
    for (const environment of [{}, { ELECTRON_OVERRIDE_DIST_PATH: '' }, { ELECTRON_OVERRIDE_DIST_PATH: '   ' }]) {
      assert.equal(electronBinary({ environment }), executable)
    }
  } finally {
    if (original) require.cache[id] = original
    else delete require.cache[id]
  }
})

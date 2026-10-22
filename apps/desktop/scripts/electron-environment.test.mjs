import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { electronEnvironment, electronSmokeArguments } from './electron-environment.mjs'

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
  const { electronBinary } = await import('./electron-environment.mjs')
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-electron-binary-'))
  try {
    mkdirSync(join(root, 'Electron.app/Contents/MacOS'), { recursive: true })
    writeFileSync(join(root, 'Electron.app/Contents/MacOS/Electron'), '')
    assert.equal(
      electronBinary({ environment: { ELECTRON_OVERRIDE_DIST_PATH: root }, platform: 'darwin' }),
      join(root, 'Electron.app/Contents/MacOS/Electron'),
    )
    // 没有 override 时回落到 electron 包提供的路径
    assert.equal(typeof electronBinary({ environment: {}, platform: 'linux' }), 'string')
    // override 目录缺可执行文件时报错，不能退化成 <override>/electron
    assert.throws(
      () => electronBinary({ environment: { ELECTRON_OVERRIDE_DIST_PATH: join(root, 'missing') }, platform: 'darwin' }),
      /ELECTRON_OVERRIDE_DIST_PATH 下没有/,
    )
  } finally { rmSync(root, { recursive: true, force: true }) }
})

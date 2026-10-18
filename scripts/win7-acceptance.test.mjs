/**
 * [INPUT]: 依赖实际原生验收调度器、隔离工具包和可控的进程退出结果。
 * [OUTPUT]: 验证失败、跳过、空输出、超时或缺少套件不能生成验收通过结果。
 * [POS]: 目标机验收报告的真实性门禁；不冒充 Windows 原生测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const childProcess = require('node:child_process')
const files = ['pty.test.exe', 'vt.test.exe', 'lifecycle.test.exe']
function fixture(t, run, selected = files) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'monkeyai-acceptance-report-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'terminal'))
  const report = join(root, 'report'); mkdirSync(report)
  writeFileSync(join(root, 'terminal/build.json'), JSON.stringify({ tests: selected.map(file => ({ file, sha256: 'test-digest' })), toolchain: { version: 'test-only' } }))
  copyFileSync(new URL('./fixtures/win7-terminal-native.cjs', import.meta.url), join(root, 'runner.cjs'))
  t.mock.method(childProcess, 'spawnSync', run)
  const { runTerminalNative } = require(join(root, 'runner.cjs'))
  return { run: () => runTerminalNative(report), report: () => JSON.parse(readFileSync(join(report, 'terminal-native.json'), 'utf8')), root }
}

test('all three native suites must execute and pass before the report says allPassed', t => {
  const calls = []
  const f = fixture(t, (file, args, options) => {
    calls.push({ file, args, options })
    return { status: 0, stdout: '=== RUN   TestNative\n--- PASS: TestNative (0.01s)\nPASS\n', stderr: '' }
  })
  assert.equal(f.run().allPassed, true)
  assert.equal(f.report().tests.length, 3)
  assert.deepEqual(calls.map(value => value.file), files.map(file => join(f.root, 'terminal', file)))
  for (const call of calls) {
    assert.equal(call.options.env.MONKEYAI_TEST_WINPTY_REQUIRED, '1')
    assert.equal(call.options.env.MONKEYAI_TEST_WINPTY_DIR, join(f.root, 'terminal/winpty'))
  }
})

for (const [name, output] of [
  ['native failure', { status: 1, stdout: 'FAIL\n', stderr: 'native call failed' }],
  ['native exception', { status: -1073741819, stdout: '', stderr: 'exception' }],
  ['skipped test', { status: 0, stdout: '--- SKIP: TestNative\nPASS\n', stderr: '' }],
  ['empty output', { status: 0, stdout: '', stderr: '' }],
  ['timeout', { status: null, stdout: '', stderr: '', error: new Error('ETIMEDOUT') }],
]) {
  test(name + ' must retain a failed report', t => {
    const f = fixture(t, () => output)
    assert.throws(f.run, /failed or skipped/)
    assert.equal(f.report().allPassed, false)
    assert.equal(f.report().tests[0].passed, false)
    assert.equal(f.report().tests.length, 1)
  })
}

test('a kit that omits the native suite cannot pass without running it', t => {
  const f = fixture(t, () => assert.fail('incomplete kit must not execute'), ['vt.test.exe'])
  assert.throws(f.run, /all native terminal suites/)
})

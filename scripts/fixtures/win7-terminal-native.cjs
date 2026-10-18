/**
 * [INPUT]: 依赖固定 Go 工具链生成的 PTY/VT/生命周期测试与锁定 WinPTY 资源。
 * [OUTPUT]: 执行原生故障回归并保存各套件日志、退出状态和目标系统信息。
 * [POS]: Win7 验收工具包的 Go 终端门禁，不把编译成功当作目标运行通过。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
const { spawnSync } = require('node:child_process')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { release } = require('node:os')
const assert = require('node:assert/strict')

function runTerminalNative(directory) {
  const root = join(__dirname, 'terminal')
  const record = JSON.parse(readFileSync(join(root, 'build.json'), 'utf8'))
  assert.deepEqual(record.tests.map(test => test.file), ['pty.test.exe', 'vt.test.exe', 'lifecycle.test.exe'], 'all native terminal suites must be present')
  const results = []
  for (const test of record.tests) {
    const started = Date.now()
    const run = spawnSync(join(root, test.file), ['-test.v', '-test.timeout=90s'], {
      env: { ...process.env, MONKEYAI_TEST_WINPTY_DIR: join(root, 'winpty'), MONKEYAI_TEST_WINPTY_REQUIRED: '1' },
      windowsHide: true, encoding: 'utf8', timeout: 100_000, maxBuffer: 4 * 1024 * 1024,
    })
    const log = String(run.stdout || '') + String(run.stderr || '')
    writeFileSync(join(directory, test.file + '.log'), log)
    const passed = run.status === 0 && !run.error && /^PASS\r?$/m.test(log) && !/--- SKIP:/.test(log)
    results.push({ file: test.file, sha256: test.sha256, exitCode: run.status, signal: run.signal, elapsedMs: Date.now() - started, passed, ...(run.error ? { error: String(run.error) } : {}) })
    writeFileSync(join(directory, 'terminal-native.json'), JSON.stringify({ schema: 1, osVersion: release(), architecture: process.arch, backend: 'winpty', toolchain: record.toolchain, tests: results, allPassed: results.length === record.tests.length && results.every(value => value.passed) }, null, 2) + '\n')
    if (!passed) throw new Error('Native terminal tests failed or skipped: ' + test.file)
  }
  return { backend: 'winpty', allPassed: true, tests: results }
}

module.exports = { runTerminalNative }

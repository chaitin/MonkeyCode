/**
 * [INPUT]: 依赖桌面会话探测模块、临时 GITHUB_OUTPUT 文件与真实子进程。
 * [OUTPUT]: 验证有无 GUI 登录会话的判定、非 macOS 放行、查询失败不静默跳过、--require 的退出码，以及两种提示的文案。
 * [POS]: 桌面冒烟放行的回归；无 GUI 时冒烟要明确失败但不阻断 job，有 GUI 时失败必须暴露。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { consoleOwner, desktopSessionAvailable, runDesktopSession } from './desktop-session.mjs'

const script = fileURLToPath(new URL('./desktop-session.mjs', import.meta.url))
const owner = value => () => value
const capture = () => {
  const output = join(mkdtempSync(join(tmpdir(), 'monkeyai-desktop-session-')), 'output')
  const lines = []
  return { output, lines, log: line => lines.push(line) }
}

test('macOS 上没有 GUI 登录会话时判定为不可用，其余平台放行', () => {
  assert.equal(desktopSessionAvailable({ platform: 'darwin', run: owner('chaitin') }), true, '有人登录 GUI')
  assert.equal(desktopSessionAvailable({ platform: 'darwin', run: owner('root') }), false, '无人登录 GUI')
  // Linux 由 xvfb 提供显示，Windows 由桌面会话提供，都不受这个判定影响
  assert.equal(desktopSessionAvailable({ platform: 'linux' }), true)
  assert.equal(desktopSessionAvailable({ platform: 'win32' }), true)
})

test('查询控制台属主失败时按有 GUI 处理，不静默跳过验证', () => {
  const failing = () => { throw new Error('stat: command not found') }
  assert.equal(consoleOwner(failing), null)
  assert.equal(desktopSessionAvailable({ platform: 'darwin', run: failing }), true, '查不出来时让真实的 Electron 错误照常暴露')
})

test('探测只写 output 不表态，--require 才以 false 表示冒烟必须失败', () => {
  const probe = capture()
  assert.equal(runDesktopSession({ platform: 'darwin', run: owner('root'), output: probe.output, log: probe.log }), false)
  assert.equal(readFileSync(probe.output, 'utf8'), 'available=false\n')
  assert.equal(probe.lines.length, 1)
  assert.match(probe.lines[0], /^::warning::.*continue-on-error/)

  const required = capture()
  assert.equal(runDesktopSession({ require: true, platform: 'darwin', run: owner('root'), output: required.output, log: required.log }), false)
  assert.equal(readFileSync(required.output, 'utf8'), 'available=false\n')
  assert.equal(required.lines.length, 1)
  assert.match(required.lines[0], /^::error::.*无法运行/)

  const ok = capture()
  assert.equal(runDesktopSession({ require: true, platform: 'darwin', run: owner('chaitin'), output: ok.output, log: ok.log }), true)
  assert.equal(readFileSync(ok.output, 'utf8'), 'available=true\n')
  assert.deepEqual(ok.lines, ['检测到 GUI 会话：Electron 冒烟照常执行'])
})

test('命令入口的退出码只在 --require 时表态', () => {
  // 断言不能假设宿主平台：macOS 无人登录 GUI 时 available 就是 false，这正是要覆盖的一侧。
  const run = args => {
    const directory = mkdtempSync(join(tmpdir(), 'monkeyai-desktop-session-'))
    const output = join(directory, 'output')
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: output } })
    return { ...result, available: readFileSync(output, 'utf8').trim() === 'available=true' }
  }

  const probe = run([])
  assert.equal(probe.status, 0, '探测步骤永远成功，结论只经 output 传递')
  assert.match(probe.stdout, probe.available ? /检测到 GUI 会话：Electron 冒烟照常执行/ : /^::warning::.*continue-on-error/)

  const required = run(['--require'])
  assert.equal(required.available, probe.available, '两次调用对同一台机器结论一致')
  assert.equal(required.status, probe.available ? 0 : 1, '--require 只在无 GUI 时以退出码 1 表态')
  assert.match(required.stdout, probe.available ? /检测到 GUI 会话：Electron 冒烟照常执行/ : /^::error::.*无法运行/)
})

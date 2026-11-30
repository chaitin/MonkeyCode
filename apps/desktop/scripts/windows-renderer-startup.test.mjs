/**
 * [INPUT]: 使用标准宿主的首屏恢复源码、实际重载时间窗与 Electron 生命周期替身。
 * [OUTPUT]: 回放 Windows 首屏断点、跨进程重启、首次绘制、偏好失败及原生报错。
 * [POS]: 桌面启动回归。用独立启动参数模拟重启，不依赖客户设备。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import ts from 'typescript'
import { RELOAD_STABLE_MS } from '../src/main/renderer-recovery.ts'

const source = readFileSync(new URL('../src/main/windows-renderer-startup.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})
const breakpoint = -2147483645

function launch({ args = [], prefs = {}, version = '1', relaunchFailure, failWrite = false } = {}) {
  const actions = []
  const app = {
    commandLine: { hasSwitch: name => args.includes('--' + name) },
    disableHardwareAcceleration: () => actions.push('software'),
    getVersion: () => version,
    relaunch: ({ args }) => {
      if (relaunchFailure === 'throw') throw new Error('relaunch failed')
      if (relaunchFailure === 'return-false') return false
      actions.push(args)
    },
    quit: () => actions.push('quit'),
  }
  const modules = {
    electron: { app, dialog: { showErrorBox: (_title, message) => actions.push(message) } },
    './renderer-recovery': { RELOAD_STABLE_MS },
    './locale': { resolveDeviceLocale: () => 'zh-CN', productName: () => '百智办公' },
    './logging': { writeLog() {}, currentLogFile: () => 'test/main.log' },
    './prefs': {
      readPrefs: () => prefs,
      writePrefsPatch: patch => {
        if (failWrite) throw new Error('read-only')
        Object.assign(prefs, patch)
      },
    },
  }
  const exports = {}
  new Function('require', 'exports', 'process', outputText)(id => modules[id], exports, { argv: ['MonkeyAI.exe', ...args] })
  return { startup: exports.prepareWindowsRendererStartup(), actions }
}

test('首屏断点仅重启一次，保留原参数和沙箱；同版只记住成功绘制的降级', () => {
  const args = ['--user-data-dir=C:\\My Data', 'monkeyai://open']
  const prefs = {}
  const first = launch({ args, prefs })
  assert.equal(first.startup.handleCrash('crashed', breakpoint, 384), 'reset')
  assert.equal(first.startup.handleCrash('crashed', breakpoint, 463), 'handled')
  assert.equal(first.startup.handleCrash('crashed', breakpoint, 524), 'handled')
  const retryArgs = ['--monkeyai-software-rendering', ...args]
  assert.deepEqual(first.actions, [retryArgs, 'quit'])
  const retry = launch({ args: retryArgs, prefs })
  assert.deepEqual(retry.actions, ['software'])
  assert.deepEqual(prefs, {})
  retry.startup.painted()
  assert.deepEqual(prefs, { softwareRenderingVersion: '1' })
  assert.equal(retry.startup.handleCrash('crashed', breakpoint, 1000), undefined)
  assert.deepEqual(launch({ prefs }).actions, ['software'])
  assert.deepEqual(launch({ prefs, version: '2' }).actions, [])
})

test('间隔过长、退出原因变化、其他退出码和首次绘制均中断首屏断点序列', () => {
  const { startup, actions } = launch()
  let now = 0
  for (const [reason, code, gap, expected] of [
    ['crashed', breakpoint, 0, 'reset'], ['crashed', breakpoint, RELOAD_STABLE_MS + 1, 'reset'],
    ['killed', breakpoint, 1], ['crashed', breakpoint, 1, 'reset'],
    ['crashed', 1, 1], ['crashed', breakpoint, 1, 'reset'], ['clean-exit', 0, 1], ['crashed', breakpoint, 1, 'reset'],
  ]) {
    now += gap
    assert.equal(startup.handleCrash(reason, code, now), expected)
  }
  startup.painted()
  assert.equal(startup.handleCrash('crashed', breakpoint, now + 1), undefined)
  assert.deepEqual(actions, [])
})

test('软件渲染仍崩溃则提示退出，重复事件与迟到的绘制不会再次重启或写偏好', () => {
  const prefs = {}
  const { startup, actions } = launch({ args: ['--monkeyai-software-rendering'], prefs })
  assert.equal(startup.handleCrash('clean-exit', 0, 0), undefined)
  assert.equal(startup.handleCrash('crashed', breakpoint, 1), 'handled')
  startup.painted()
  assert.equal(startup.handleCrash('crashed', breakpoint, 2), 'handled')
  assert.deepEqual(prefs, {})
  assert.equal(actions.length, 3)
  assert.match(actions[1], /0x80000003\ntest\/main\.log/)
  assert.equal(actions[2], 'quit')
})

test('安排重启失败也能显示原生错误，偏好不可写也能使用本次软件渲染', () => {
  for (const relaunchFailure of ['throw', 'return-false']) {
    const first = launch({ relaunchFailure })
    first.startup.handleCrash('crashed', breakpoint, 0)
    assert.equal(first.startup.handleCrash('crashed', breakpoint, 1), 'handled')
    assert.match(first.actions[0], /0x80000003/)
    assert.equal(first.actions[1], 'quit')
  }
  const retry = launch({ args: ['--monkeyai-software-rendering'], failWrite: true })
  retry.startup.painted()
  assert.equal(retry.startup.handleCrash('crashed', breakpoint, 1000), undefined)
  assert.deepEqual(retry.actions, ['software'])
})

test('已记住的软件模式失效时清除标记，用户下次手动启动可重新尝试硬件加速', () => {
  const prefs = { softwareRenderingVersion: '1' }
  const { startup, actions } = launch({ prefs })
  assert.equal(startup.handleCrash('oom', 1, 900), undefined)
  assert.equal(startup.handleCrash('crashed', breakpoint, 1000), 'reset')
  assert.deepEqual(actions, ['software'])
  assert.equal(startup.handleCrash('crashed', breakpoint, 1100), 'handled')
  assert.equal(actions[0], 'software')
  assert.equal(actions.at(-1), 'quit')
  assert.deepEqual(launch({ prefs }).actions, [])
})

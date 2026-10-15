/**
 * [INPUT]: 依赖平台信息、macOS 控制台属主查询、命令行开关与 GITHUB_OUTPUT。
 * [OUTPUT]: 提供 desktopSessionAvailable 与命令入口：无 GUI 会话时写 available=false，--require 时以退出码 1 明确失败。
 * [POS]: 桌面冒烟的前置探测；Electron 需要 WindowServer，自托管 macOS 机器无人登录 GUI 时会连不上而崩溃，这不是代码问题。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { isMain } from './is-main.mjs'

/**
 * macOS 上查询控制台属主：有人登录 GUI 时是那个用户，没人登录时是 root。
 * 查不出来时返回 null，交给调用方按「有 GUI」处理，避免静默跳过验证。
 */
export function consoleOwner(run = () => execFileSync('stat', ['-f%Su', '/dev/console'], { encoding: 'utf8' }).trim()) {
  try {
    return run()
  } catch {
    return null
  }
}

/**
 * 当前机器能否运行需要 GUI 的 Electron 冒烟。
 * 只有 macOS 依赖真实登录会话：Linux 由 xvfb 提供虚拟显示，Windows 由桌面会话提供。
 * 判定只看会话是否存在，不看冒烟输出，因此不会掩盖真正的失败。
 */
export function desktopSessionAvailable({ platform = process.platform, run } = {}) {
  if (platform !== 'darwin') return true
  return consoleOwner(run) !== 'root'
}

/**
 * 命令入口。默认只写 output 并提示，供上一步决定后面冒烟的 continue-on-error；
 * --require 用于冒烟步骤自身：没有 GUI 就以退出码 1 失败，交给 continue-on-error 决定是否阻断 job。
 */
export function runDesktopSession({ require: required = false, platform = process.platform, run, output = process.env.GITHUB_OUTPUT, log = console.log } = {}) {
  const available = desktopSessionAvailable({ platform, run })
  if (output) appendFileSync(output, `available=${available}\n`)
  if (available) {
    log('检测到 GUI 会话：Electron 冒烟照常执行')
    return true
  }
  if (required) {
    log('::error::此机器没有 GUI 登录会话（/dev/console 属于 root），Electron 连不上 WindowServer 无法运行；本次冒烟不算有效验证，请在登录了 GUI 的机器上补跑')
    return false
  }
  log('::warning::此机器没有 GUI 登录会话，Electron 冒烟会失败并被放行（continue-on-error），本次不构成有效验证')
  return false
}

if (isMain(import.meta.url)) {
  const required = process.argv.includes('--require')
  const available = runDesktopSession({ require: required })
  // 探测步骤（无 --require）永远成功，只把结论交给后面的 continue-on-error；--require 才以退出码表态。
  if (required && !available) process.exitCode = 1
}

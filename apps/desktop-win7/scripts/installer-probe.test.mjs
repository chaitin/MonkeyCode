/**
 * [INPUT]: 依赖固定 Electron 归档或安装前置检测脚本。
 * [OUTPUT]: 校验 Win7 安装构建的运行环境和输入。
 * [POS]: 兼容宿主的安装构建边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { win32 } from 'node:path'

test('installer probe distinguishes old versions and wrong architecture in Windows PowerShell', { skip: process.platform !== 'win32' }, () => {
  const source = readFileSync(new URL('../build/powershell-probe.ps1', import.meta.url), 'utf8')
  const executable = win32.join(process.env.SystemRoot, process.arch === 'ia32' ? 'Sysnative' : 'System32', 'WindowsPowerShell/v1.0/powershell.exe')
  const cases = [
    ['1.0', 8, 4, 'TOO_OLD'], ['2.0', 8, 0, 'READY_2_0_X64'], ['4.0', 8, 0, 'READY_2_0_X64'],
    ['5.1.14409.1005', 4, 8, 'WRONG_ARCH'], ['5.1.14409.1005', 8, 0, 'READY_2_0_X64'],
  ]
  for (const [version, pointerSize, code, output] of cases) {
    const command = `${source}\nInvoke-MonkeyAiPowerShellProbe -Version '${version}' -PointerSize ${pointerSize}\n`
    const result = spawnSync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], { encoding: 'utf8', timeout: 45000, windowsHide: true })
    assert.ifError(result.error)
    assert.equal(result.status, code, result.stderr + result.stdout)
    assert.match(result.stdout, new RegExp(`MONKEYAI_PS_${output}`))
  }
})

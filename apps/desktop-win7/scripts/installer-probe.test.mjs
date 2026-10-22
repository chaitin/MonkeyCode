/**
 * [INPUT]: 依赖固定 Electron 归档或安装前置检测脚本与 Win7 安装器。
 * [OUTPUT]: 校验 Win7 安装构建的运行环境和输入；PowerShell 检测按合并输出里的就绪标记判断，探针不产生进度记录。
 * [POS]: 兼容宿主的安装构建边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'

const probeSource = () => readFileSync(new URL('../build/powershell-probe.ps1', import.meta.url), 'utf8')

test('installer looks for the ready marker in combined PowerShell output, and the probe silences progress first', () => {
  const installer = readFileSync(new URL('../build/installer.nsh', import.meta.url), 'utf8')
  const probe = probeSource()
  // 探针打印的标记就是安装器找的那个
  const marker = installer.match(/!define MONKEYAI_PS_READY "([^"]+)"/)?.[1]
  assert.equal(marker, 'MONKEYAI_PS_READY_2_0_X64')
  assert.match(probe, new RegExp(`\\[Console\\]::WriteLine\\('${marker}'\\)\\s+exit 0`))
  // ExecToStack 把 stderr 的 CLIXML 记录与 stdout 合在一起：不能要求输出恰好等于标记
  assert.doesNotMatch(installer, /\$MonkeyAiPowerShellOutput [!=]= /)
  assert.match(installer, /Call MonkeyAiFindPowerShellReady\n/)
  assert.match(installer, /\$\{ElseIf\} \$MonkeyAiPowerShellExit != 0\n[^\n]+\n\s+\$\{ElseIf\} \$MonkeyAiPowerShellReady != 1\n/)
  // 首次自动加载模块的进度在第一次调用命令时产生：关进度要在它之前
  const silenced = probe.indexOf("$ProgressPreference = 'SilentlyContinue'")
  assert.ok(silenced > 0 && silenced < probe.indexOf('New-Object System.Text.UTF8Encoding'), probe)
})

test('installer probe distinguishes old versions and wrong architecture in Windows PowerShell', { skip: process.platform !== 'win32' }, () => {
  const source = probeSource()
  const executable = win32.join(process.env.SystemRoot, process.arch === 'ia32' ? 'Sysnative' : 'System32', 'WindowsPowerShell/v1.0/powershell.exe')
  const cases = [
    ['1.0', 8, 4, 'TOO_OLD'], ['2.0', 8, 0, 'READY_2_0_X64'], ['4.0', 8, 0, 'READY_2_0_X64'],
    ['5.1.14409.1005', 4, 8, 'WRONG_ARCH'], ['5.1.14409.1005', 8, 0, 'READY_2_0_X64'],
  ]
  // 每次用全新的模块分析缓存，模拟从没用过 PowerShell 的系统：首次自动加载模块会产生进度记录，-EncodedCommand 下以 CLIXML 写到 stderr
  const caches = mkdtempSync(join(tmpdir(), 'monkeyai-ps-cache-'))
  try {
    for (const [index, [version, pointerSize, code, output]] of cases.entries()) {
      const command = `${source}\nInvoke-MonkeyAiPowerShellProbe -Version '${version}' -PointerSize ${pointerSize}\n`
      const env = { ...process.env, PSModuleAnalysisCachePath: join(caches, `${index}.dat`) }
      const result = spawnSync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], { encoding: 'utf8', timeout: 45000, windowsHide: true, env })
      assert.ifError(result.error)
      assert.equal(result.status, code, result.stderr + result.stdout)
      assert.match(result.stdout, new RegExp(`MONKEYAI_PS_${output}`))
      assert.doesNotMatch(result.stderr, /CLIXML/, result.stderr)
    }
  } finally {
    rmSync(caches, { recursive: true, force: true })
  }
})

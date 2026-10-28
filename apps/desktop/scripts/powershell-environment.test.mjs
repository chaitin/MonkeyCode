/**
 * [INPUT]: 依赖环境隔离函数、真实 Node 子进程与 Windows PowerShell。
 * [OUTPUT]: 验证环境复制与大小写隔离；Windows 使用清理后的环境读取真实目录 ACL。
 * [POS]: 安装烟测的 PowerShell 启动回归；仅在临时目录读取权限，不改系统环境或 ACL。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { windowsPowerShellEnvironment } from './powershell-environment.mjs'

test('子进程不继承任何大小写的 PSModulePath，保留其他变量且不修改父环境', () => {
  for (const value of ['', 'C:\\Program Files\\PowerShell\\7\\Modules']) {
    const source = { ...process.env, PSModulePath: value, PSMODULEPATH: value, psmodulepath: value, MONKEYAI_SMOKE_ENV_TEST: 'preserved' }
    const original = { ...source }
    const output = execFileSync(process.execPath, ['-e', `console.log(JSON.stringify({
      modulePaths: Object.keys(process.env).filter(key => key.toUpperCase() === 'PSMODULEPATH'),
      fixture: process.env.MONKEYAI_SMOKE_ENV_TEST
    }))`], { env: windowsPowerShellEnvironment(source), encoding: 'utf8' })
    assert.deepEqual(JSON.parse(output), { modulePaths: [], fixture: 'preserved' })
    assert.deepEqual(source, original)
  }
})

test('Windows PowerShell 使用隔离环境读取目录 ACL', { skip: process.platform !== 'win32' }, t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-powershell-中文 空格#'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const modules = join(root, 'empty-modules')
  mkdirSync(modules)
  const executable = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const source = {
    ...windowsPowerShellEnvironment(),
    PSModulePath: modules,
    PSModuleAnalysisCachePath: join(root, 'module-cache'),
    MONKEYAI_ACL_PATH: root,
  }
  const script = "$ErrorActionPreference = 'Stop'; $acl = Get-Acl -LiteralPath $env:MONKEYAI_ACL_PATH; if ($acl.GetType().FullName -ne 'System.Security.AccessControl.DirectorySecurity') { throw 'Expected a directory ACL' }; [Console]::WriteLine('ACL_READ_OK')"
  const invoke = env => spawnSync(executable, ['-NoProfile', '-NonInteractive', '-Command', script], { env, encoding: 'utf8', windowsHide: true, timeout: 30_000 })
  // 不同系统可能仍能解析 Get-Acl；污染环境的表现只作诊断，隔离契约由上面的子进程用例守住。
  const polluted = invoke(source)
  assert.ifError(polluted.error)
  if (polluted.status === 0) {
    assert.equal(polluted.stdout.trim(), 'ACL_READ_OK')
    t.diagnostic('此宿主在自定义 PSModulePath 下仍可读取 ACL，继续验证清理后的环境')
  } else {
    assert.notEqual(polluted.status, null, polluted.stdout + polluted.stderr)
    assert.match(polluted.stderr, /Get-Acl/)
  }
  const restored = invoke(windowsPowerShellEnvironment(source))
  assert.ifError(restored.error)
  assert.equal(restored.status, 0, restored.stdout + restored.stderr)
  assert.equal(restored.stdout.trim(), 'ACL_READ_OK')
})

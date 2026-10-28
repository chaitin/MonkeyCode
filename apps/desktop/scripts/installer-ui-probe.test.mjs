/**
 * [INPUT]: 依赖 PowerShell、探针的实际按钮确认函数及 Windows 上的真实 MessageBox。
 * [OUTPUT]: 验证实际控件 ID/句柄、歧义拒绝与发送失败；Windows 另验证完整弹窗关闭。
 * [POS]: 安装烟测回归；跨平台逻辑测试只替换消息发送，原生用例只启动临时弹窗。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { windowsPowerShellEnvironment } from './powershell-environment.mjs'

const probePath = fileURLToPath(new URL('./fixtures/installer-ui-probe.ps1', import.meta.url))
const powershell = process.platform === 'win32'
  ? join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  : process.env.MONKEYAI_TEST_POWERSHELL

async function runPowerShellFixture(t, script, environment = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-dialog-logic-'))
  t.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }))
  const path = join(directory, 'test.ps1')
  writeFileSync(path, '\ufeff' + script)
  return promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path], {
    env: { ...windowsPowerShellEnvironment(), MONKEYAI_DIALOG_PROBE: probePath, ...environment }, windowsHide: true, timeout: 20_000,
  })
}

test('错误弹窗使用真实按钮标识，并拒绝歧义、禁用控件与发送失败', { skip: !powershell }, async t => {
  const script = `
$ErrorActionPreference = 'Stop'
$tokens = $null; $parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($env:MONKEYAI_DIALOG_PROBE, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
$function = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Confirm-InstallerErrorDialog' }, $true)
if ($null -eq $function) { throw 'Missing production confirmation function' }
. ([scriptblock]::Create($function.Extent.Text))
Add-Type @'
using System;
public static class InstallerDialogProbe {
  public static bool Succeed = true;
  public static int Calls;
  public static long Window, Button, Id;
  public static bool PostMessage(IntPtr window, uint message, IntPtr wparam, IntPtr lparam) {
    if (message != 0x111) throw new Exception("Expected WM_COMMAND / BN_CLICKED");
    Calls++; Window = window.ToInt64(); Id = wparam.ToInt64(); Button = lparam.ToInt64();
    return Succeed;
  }
}
'@
function Control([int]$Id, [long]$Handle = 0x123456789) {
  return [pscustomobject]@{ Id=$Id; Handle=[IntPtr]::new($Handle); Class='Button'; Visible=$true; Enabled=$true; Style=1 }
}
function Expect-Rejection([object[]]$Controls, [string]$Message) {
  $calls = [InstallerDialogProbe]::Calls
  $failure = $null
  try { [void](Confirm-InstallerErrorDialog ([IntPtr]42) $Controls) } catch { $failure = $_.Exception.Message }
  if (-not $failure -or $failure -notmatch $Message) { throw "Expected $Message; received $failure" }
  if ([InstallerDialogProbe]::Calls -ne $calls) { throw 'Rejected controls must not receive a command' }
}
foreach ($id in @(1, 2, 1042)) {
  $actual = Confirm-InstallerErrorDialog ([IntPtr]42) @((Control $id))
  if ($actual -ne $id -or [InstallerDialogProbe]::Id -ne $id -or [InstallerDialogProbe]::Window -ne 42 -or [InstallerDialogProbe]::Button -ne 0x123456789) {
    throw 'Actual control ID and full pointer must reach WM_COMMAND unchanged'
  }
}
$hidden = Control 1; $hidden.Visible = $false
$group = Control 3; $group.Style = 7
$label = Control 4; $label.Class = 'Static'
if ((Confirm-InstallerErrorDialog ([IntPtr]42) @($hidden, $group, $label, (Control 2))) -ne 2) { throw 'Only the visible push button may be selected' }
Expect-Rejection @() 'found 0'
Expect-Rejection @((Control 1), (Control 2)) 'found 2'
$disabled = Control 2; $disabled.Enabled = $false
Expect-Rejection @($disabled) 'disabled'
Expect-Rejection @((Control 0)) 'invalid identity'
Expect-Rejection @((Control 65536)) 'invalid identity'
Expect-Rejection @((Control 2 0)) 'invalid identity'
[InstallerDialogProbe]::Succeed = $false
$failure = $null
try { [void](Confirm-InstallerErrorDialog ([IntPtr]42) @((Control 2))) } catch { $failure = $_.Exception.Message }
if (-not $failure -or $failure -notmatch 'Could not post.*id=2') { throw "Expected posting failure, received $failure" }
[Console]::WriteLine('DIALOG_CONTROLS_VERIFIED')
`
  const result = await runPowerShellFixture(t, script)
  assert.equal(result.stdout.trim(), 'DIALOG_CONTROLS_VERIFIED')
})

test('完整探针通过窗口 API 替身验证控件枚举，并等待弹窗实际关闭', { skip: !powershell }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-dialog-enumeration-'))
  t.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }))
  const fixture = join(directory, 'probe.ps1')
  const interop = `Add-Type @'
using System;
using System.Diagnostics;
using System.Text;
public static class InstallerDialogProbe {
  public delegate bool WindowCallback(IntPtr window, IntPtr data);
  public static int Posts, ClosedChecks;
  public static bool EnumWindows(WindowCallback callback, IntPtr data) { return callback(new IntPtr(44), data) && callback(new IntPtr(11), data); }
  public static bool EnumChildWindows(IntPtr parent, WindowCallback callback, IntPtr data) {
    if (parent.ToInt64() == 44) return callback(new IntPtr(45), data) && callback(new IntPtr(46), data);
    if (parent.ToInt64() != 11) throw new Exception("wrong parent");
    return callback(new IntPtr(22), data) && callback(new IntPtr(33), data);
  }
  public static uint GetWindowThreadProcessId(IntPtr window, out uint processId) { processId = (uint)Process.GetCurrentProcess().Id; return 1; }
  public static bool IsWindowVisible(IntPtr window) { return window.ToInt64() != 11 || Posts == 0 || ++ClosedChecks < 2; }
  public static bool IsWindowEnabled(IntPtr window) { return true; }
  public static int GetWindowText(IntPtr window, StringBuilder text, int length) {
    long id = window.ToInt64();
    text.Append(id == 11 || id == 44 ? "Fixture dialog" : id == 22 || id == 45 ? "OK" : id == 33 ? "expected error text" : "unrelated error text"); return text.Length;
  }
  public static int GetClassName(IntPtr window, StringBuilder text, int length) {
    long id = window.ToInt64();
    text.Append(id == 11 || id == 44 ? "#32770" : id == 22 || id == 45 ? "Button" : "Static"); return text.Length;
  }
  public static int GetWindowStyle(IntPtr window, int index) { return 0x50010001; }
  public static int GetDlgCtrlID(IntPtr window) { return window.ToInt64() == 22 || window.ToInt64() == 45 ? 2 : -1; }
  public static IntPtr GetDlgItem(IntPtr window, int id) { return id == 2 ? new IntPtr(22) : IntPtr.Zero; }
  public static bool PostMessage(IntPtr window, uint message, IntPtr wparam, IntPtr lparam) {
    if (window.ToInt64() != 11 || message != 0x111 || wparam.ToInt64() != 2 || lparam.ToInt64() != 22) throw new Exception("wrong button command");
    Posts++; return true;
  }
  public static IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wparam, IntPtr lparam, uint flags, uint timeout, out UIntPtr result) {
    result = UIntPtr.Zero; throw new Exception("unexpected window message");
  }
}
'@`
  const source = readFileSync(probePath, 'utf8')
  const declaration = /Add-Type @'\r?\n[\s\S]*?\r?\n'@/
  assert.match(source, declaration)
  writeFileSync(fixture, source.replace(declaration, () => interop))
  const result = await runPowerShellFixture(t, `
$ErrorActionPreference = 'Stop'
$processFile = $env:MONKEYAI_DIALOG_FIXTURE + '.pid'
[IO.File]::WriteAllText($processFile, "$PID\n")
$executable = [Diagnostics.Process]::GetCurrentProcess().MainModule.FileName
& $env:MONKEYAI_DIALOG_FIXTURE -InstallerProcessFile $processFile -InstallerExecutable $executable -Mode error -ExpectedText 'expected error text'
if ([InstallerDialogProbe]::Posts -ne 1 -or [InstallerDialogProbe]::ClosedChecks -lt 2) { throw 'Must post once and wait for the dialog to close' }
[Console]::WriteLine('DIALOG_ENUMERATION_VERIFIED')
`, { MONKEYAI_DIALOG_FIXTURE: fixture })
  assert.match(result.stdout, /INSTALLER_DIALOG_CONFIRMED .*buttonId=2/)
  assert.match(result.stdout, /DIALOG_ENUMERATION_VERIFIED/)
})

test('安装器探针关闭正文匹配的原生错误弹窗', { skip: process.platform !== 'win32', timeout: 50_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-dialog-中文 空格#'))
  const processFile = join(directory, 'dialog.pid')
  const executable = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const expectedText = randomUUID() + ' exit code: 2'
  const env = { ...windowsPowerShellEnvironment(), MONKEYAI_DIALOG_TEXT: '卸载失败 / Uninstaller ' + expectedText }
  const exec = promisify(execFile), processes = []
  t.after(async () => {
    for (const pending of processes) pending.child.kill()
    await Promise.allSettled(processes)
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
  })
  const start = args => {
    const pending = exec(executable, ['-NoProfile', '-NonInteractive', ...args], { env, windowsHide: true, timeout: 45_000 })
    pending.catch(() => {})
    processes.push(pending)
    return pending
  }
  const observer = start(['-ExecutionPolicy', 'Bypass', '-File', probePath,
    '-InstallerProcessFile', processFile, '-InstallerExecutable', executable, '-Mode', 'error', '-ExpectedText', expectedText])
  const deadline = Date.now() + 10_000
  while (!existsSync(processFile + '.ready')) {
    assert.ok(Date.now() < deadline, 'dialog observer did not become ready')
    await Promise.race([delay(50), observer.then(() => { throw new Error('dialog observer exited before its PID handshake') })])
  }
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class DialogFixture {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int MessageBox(IntPtr owner, string text, string title, uint type);
}
'@
$result = [DialogFixture]::MessageBox([IntPtr]::Zero, $env:MONKEYAI_DIALOG_TEXT, 'MonkeyAI dialog probe', 0)
if ($result -ne 1) { throw "Expected IDOK, received $result" }
[Console]::WriteLine('DIALOG_ACKNOWLEDGED')
`
  const dialog = start(['-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')])
  assert.ok(dialog.child.pid)
  writeFileSync(processFile + '.tmp', String(dialog.child.pid) + '\n')
  renameSync(processFile + '.tmp', processFile)
  const [observed, result] = await Promise.all([observer, dialog])
  assert.match(observed.stdout, /INSTALLER_DIALOG_CONFIRMED .*buttonId=\d+/)
  t.diagnostic(observed.stdout.trim())
  assert.equal(result.stdout.trim(), 'DIALOG_ACKNOWLEDGED')
})

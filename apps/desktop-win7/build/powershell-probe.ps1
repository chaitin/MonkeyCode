# [INPUT]: 依赖系统版本、架构与 PowerShell 检测。
# [OUTPUT]: 在安装前拒绝不满足基线的系统，保留诊断输出。
# [POS]: Win7 安装前置检查；不在后台安装系统更新。
# [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
function Invoke-MonkeyAiPowerShellProbe {
  param(
    [Version] $Version = $PSVersionTable.PSVersion,
    [int] $PointerSize = [IntPtr]::Size
  )
  $ErrorActionPreference = 'Stop'
  try {
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
    if ($PointerSize -ne 8) {
      [Console]::WriteLine('MONKEYAI_PS_WRONG_ARCH: version=' + $Version + '; bits=' + ($PointerSize * 8))
      exit 8
    }
    if ($Version -lt [Version]'2.0') {
      [Console]::WriteLine('MONKEYAI_PS_TOO_OLD: version=' + $Version + '; bits=64')
      exit 4
    }
    [Console]::WriteLine('MONKEYAI_PS_READY_2_0_X64')
    exit 0
  } catch {
    [Console]::WriteLine('MONKEYAI_PS_PROBE_ERROR: ' + $_.Exception.Message)
    exit 9
  }
}

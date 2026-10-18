#Requires -Version 2.0
# [INPUT]: 依赖验收工具包；完整验收还需要已安装应用目录。
# [OUTPUT]: 执行完整自动子集或仅 Go 终端原生探针，保留目标机结果。
# [POS]: Win7 PowerShell 2.0 验收入口，发行主程序的 fuse 保持关闭。
# [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
[CmdletBinding()]
param(
  [string]$AppDirectory,
  [string]$ReportDirectory,
  [switch]$TerminalOnly,
  [switch]$AllowModern
)
$ErrorActionPreference = 'Stop'
$scriptDirectory = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ReportDirectory) { $ReportDirectory = Join-Path $scriptDirectory 'results' }
if ($TerminalOnly) { $AppDirectory = '-' }
elseif (-not $AppDirectory) { throw 'AppDirectory is required unless TerminalOnly is set' }
else { $AppDirectory = (Resolve-Path -LiteralPath $AppDirectory).Path }
$executable = Join-Path $scriptDirectory 'probe-electron\electron.exe'
$runner = Join-Path $scriptDirectory 'win7-acceptance.cjs'
foreach ($file in @($executable, $runner)) {
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing acceptance input: $file" }
}
$previousRunAsNode = $env:ELECTRON_RUN_AS_NODE
try {
  $env:ELECTRON_RUN_AS_NODE = '1'
  $arguments = @($runner, $AppDirectory, $ReportDirectory)
  if ($AllowModern) { $arguments += '--allow-modern' }
  if ($TerminalOnly) { $arguments += '--terminal-only' }
  & $executable @arguments | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "Installed acceptance checks failed: $LASTEXITCODE" }
} finally { $env:ELECTRON_RUN_AS_NODE = $previousRunAsNode }

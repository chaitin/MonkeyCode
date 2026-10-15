#Requires -Version 2.0
# [INPUT]: 依赖验收工具包与已安装应用目录。
# [OUTPUT]: 执行隔离探针并保留自动检查结果，不启动用户的真实 profile。
# [POS]: Win7 PowerShell 2.0 验收入口，发行主程序的 fuse 保持关闭。
# [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$AppDirectory,
  [string]$ReportDirectory,
  [switch]$AllowModern
)
$ErrorActionPreference = 'Stop'
$scriptDirectory = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ReportDirectory) { $ReportDirectory = Join-Path $scriptDirectory 'results' }
$AppDirectory = (Resolve-Path -LiteralPath $AppDirectory).Path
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
  & $executable @arguments | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "Installed acceptance checks failed: $LASTEXITCODE" }
} finally { $env:ELECTRON_RUN_AS_NODE = $previousRunAsNode }

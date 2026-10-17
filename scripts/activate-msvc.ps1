# [INPUT]: 依赖 runner 的微软 Visual Studio Installer 与 GitHub Actions 环境文件。
# [OUTPUT]: 为后续构建激活 x64 MSVC 和 Windows SDK。
# [POS]: Windows CI 的原生 Rust 前置步骤；缺少官方安装环境时失败。
# [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
$ErrorActionPreference = 'Stop'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path $vswhere)) { throw 'Install Visual Studio Build Tools with the C++ desktop workload.' }
$installation = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if ($LASTEXITCODE -ne 0 -or -not $installation) { throw 'No Visual Studio x64 C++ tools found.' }
$developer = Join-Path $installation 'Common7\Tools\VsDevCmd.bat'
$lines = & $env:ComSpec /d /s /c "`"`"$developer`" -arch=x64 -host_arch=x64 >nul && set`""
if ($LASTEXITCODE -ne 0) { throw 'VsDevCmd failed.' }
foreach ($line in $lines) {
  $pair = $line -split '=', 2
  if ($pair.Length -ne 2 -or $pair[0] -notmatch '^(PATH|INCLUDE|LIB|LIBPATH|VC.*|VS.*|WindowsSdk.*|WindowsSDK.*|UCRT.*|UniversalCRT.*|Platform)$') { continue }
  [Environment]::SetEnvironmentVariable($pair[0], $pair[1], 'Process')
  if ($env:GITHUB_ENV) { [IO.File]::AppendAllText($env:GITHUB_ENV, ($pair[0] + '=' + $pair[1] + "`n"), (New-Object Text.UTF8Encoding $false)) }
}
if ($env:VSCMD_ARG_TGT_ARCH -ne 'x64') { throw 'MSVC did not activate the x64 target.' }
Write-Host ('MSVC ' + $env:VCToolsVersion + '; SDK ' + $env:WindowsSDKVersion)

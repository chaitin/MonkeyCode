# [INPUT]: 依赖 runner 的微软 Visual Studio Installer 与 GitHub Actions 环境文件。
# [OUTPUT]: 支持带空格的安装路径，为后续构建激活 x64 MSVC 和 Windows SDK。
# [POS]: Windows CI 的原生 Rust 前置步骤；缺少官方安装环境时失败。
# [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
$ErrorActionPreference = 'Stop'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path $vswhere)) { throw 'Install Visual Studio Build Tools with the C++ desktop workload.' }
$installation = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if ($LASTEXITCODE -ne 0 -or -not $installation) { throw 'No Visual Studio x64 C++ tools found.' }
$developer = Join-Path $installation 'Common7\Tools\VsDevCmd.bat'
# 不把安装路径拼进 cmd 命令行：VS 装在 "Program Files" 下，路径含空格，
# PowerShell 的 /s /c 引号剥离规则很难一次写对（实测 -arch=x64 会被当成独立命令，
# 结果是 exit code 21）。先把调用写进一个临时 .bat 再执行，引号只在文件里出现一次。
$tools = Split-Path -Parent $developer
$wrapper = Join-Path ([IO.Path]::GetTempPath()) ('monkeyai-vsdevcmd-' + [Guid]::NewGuid().ToString('N') + '.bat')
try {
  # 进入 Tools 目录后按裸名 call：路径（含空格）只出现在 pushd 里，call 那一行不带引号，
  # 不用再和 cmd 的引号剥离规则纠缠。%ERRORLEVEL% 放在 call 之后的独立行展开。
  # 编码用系统 ANSI（cmd 读 .bat 用的就是它），避免路径里有中文时变成乱码。
  $body = "@echo off`r`npushd `"$tools`"`r`ncall VsDevCmd.bat -arch=x64 -host_arch=x64 >nul`r`nif errorlevel 1 exit /b %ERRORLEVEL%`r`npopd`r`nset`r`n"
  [IO.File]::WriteAllText($wrapper, $body, [Text.Encoding]::GetEncoding(0))
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = $env:ComSpec
  $start.Arguments = '/d /s /c ""{0}""' -f $wrapper
  $start.UseShellExecute = $false
  $start.RedirectStandardOutput = $true
  $process = [System.Diagnostics.Process]::Start($start)
  try {
    $lines = $process.StandardOutput.ReadToEnd() -split "\r?\n"
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) { throw ('VsDevCmd failed with exit code ' + $process.ExitCode + '.') }
  } finally {
    $process.Dispose()
  }
} finally {
  Remove-Item $wrapper -Force -ErrorAction SilentlyContinue
}
foreach ($line in $lines) {
  $pair = $line -split '=', 2
  if ($pair.Length -ne 2 -or $pair[0] -notmatch '^(PATH|INCLUDE|LIB|LIBPATH|VC.*|VS.*|WindowsSdk.*|WindowsSDK.*|UCRT.*|UniversalCRT.*|Platform)$') { continue }
  [Environment]::SetEnvironmentVariable($pair[0], $pair[1], 'Process')
  if ($env:GITHUB_ENV) { [IO.File]::AppendAllText($env:GITHUB_ENV, ($pair[0] + '=' + $pair[1] + "`n"), (New-Object Text.UTF8Encoding $false)) }
}
if ($env:VSCMD_ARG_TGT_ARCH -ne 'x64') { throw 'MSVC did not activate the x64 target.' }
Write-Host ('MSVC ' + $env:VCToolsVersion + '; SDK ' + $env:WindowsSDKVersion)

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
# 不在 cmd 命令行里拼 `"<路径>" ...`：安装路径含 & 时会被 cmd 当成命令分隔符，
# 参数传不进去（实测 exit code 21），而 VS 装在 "Program Files" 下本来就有空格，
# 再叠一层引号后 /s /c 的剥离规则也很难在 PowerShell 里写对。
# 先把调用写进一个临时 .bat，再执行它：路径只在 set 与 call 里出现，不经过命令解析。
$wrapper = Join-Path ([IO.Path]::GetTempPath()) ('monkeyai-vsdevcmd-' + [Guid]::NewGuid().ToString('N') + '.bat')
try {
  # %ERRORLEVEL% 必须在 call 之后的独立行里展开；写在同一行会在解析时就替换成旧值。
  # 编码用系统 ANSI（cmd 读 .bat 用的就是它），避免路径里有中文时变成乱码。
  $body = "@echo off`r`ncall `"$developer`" -arch=x64 -host_arch=x64 >nul`r`nif errorlevel 1 exit /b %ERRORLEVEL%`r`nset`r`n"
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

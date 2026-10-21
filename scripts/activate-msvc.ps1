# [INPUT]: 依赖 runner 的微软 Visual Studio Installer（含 C++ 桌面工作负载）与 GitHub Actions 环境文件。
# [OUTPUT]: 支持带空格的安装路径，为后续构建激活 x64 MSVC 和 Windows SDK。
# [POS]: Windows CI 的原生 Rust 前置步骤；缺少官方安装环境时失败。
# [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
$ErrorActionPreference = 'Stop'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path $vswhere)) { throw 'Install Visual Studio Build Tools with the C++ desktop workload.' }
$installation = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if ($LASTEXITCODE -ne 0 -or -not $installation) { throw 'No Visual Studio x64 C++ tools found.' }

# 优先用微软的 DevShell 模块：Enter-VsDevShell 通过参数接收安装路径，内部帮我们跑 VsDevCmd 并把
# 变量写回当前进程，不用自己拼 cmd 命令行（VS 装在 "Program Files" 下，路径含空格，
# /s /c 的引号剥离规则很难写对，实测会把 -arch=x64 当成独立命令并以 exit code 21 结束）。
# 装了 C++ 工作负载的 VS 2017+ 都带这个 DLL；缺失时回退到下面直接调 VsDevCmd。
$devShell = Join-Path $installation 'Common7\Tools\Microsoft.VisualStudio.DevShell.dll'
if (Test-Path $devShell) {
  Import-Module $devShell
  Enter-VsDevShell -VsInstallPath $installation -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64'
} else {
  # 回退路径：把 pushd / call / set 写进临时 .bat 再执行。进入 Tools 目录后按裸名 call，
  # 带空格的路径只出现在 pushd 里，call 那一行不带引号，不与 cmd 的引号剥离规则纠缠。
  $tools = Join-Path $installation 'Common7\Tools'
  $wrapper = Join-Path ([IO.Path]::GetTempPath()) ('monkeyai-vsdevcmd-' + [Guid]::NewGuid().ToString('N') + '.bat')
  try {
    # %ERRORLEVEL% 必须在 call 之后的独立行里展开；写在同一行会在解析时就替换成旧值。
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
  }
}

if ($env:VSCMD_ARG_TGT_ARCH -ne 'x64') { throw 'MSVC did not activate the x64 target.' }

# 两条路径都只改动当前 PowerShell 进程；后续步骤是独立进程，必须经 GITHUB_ENV 交接。
# 只导出白名单变量，别把整个环境（含 runner 的令牌、代理）复制进构建步骤。
if ($env:GITHUB_ENV) {
  $exported = Get-ChildItem env: | Where-Object { $_.Name -match '^(PATH|INCLUDE|LIB|LIBPATH|VC.*|VS.*|WindowsSdk.*|WindowsSDK.*|UCRT.*|UniversalCRT.*|Platform)$' }
  $text = ($exported | ForEach-Object { $_.Name + '=' + $_.Value + "`n" }) -join ''
  [IO.File]::AppendAllText($env:GITHUB_ENV, $text, (New-Object Text.UTF8Encoding $false))
}
Write-Host ('MSVC ' + $env:VCToolsVersion + '; SDK ' + $env:WindowsSDKVersion)

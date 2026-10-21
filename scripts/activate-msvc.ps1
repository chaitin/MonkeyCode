# [INPUT]: 依赖 runner 的微软 Visual Studio Installer（含 C++ 桌面工作负载）与 GitHub Actions 环境文件。
# [OUTPUT]: 支持带空格的安装路径，为后续构建激活 x64 MSVC 和 Windows SDK。
# [POS]: Windows CI 的原生 Rust 前置步骤；缺少官方安装环境时失败。
# [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
$ErrorActionPreference = 'Stop'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path $vswhere)) { throw 'Install Visual Studio Build Tools with the C++ desktop workload.' }
$installation = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if ($LASTEXITCODE -ne 0 -or -not $installation) { throw 'No Visual Studio x64 C++ tools found.' }

# 用微软的 DevShell 模块：Enter-VsDevShell 通过参数接收安装路径，内部跑 VsDevCmd 并把变量写回
# 当前进程。不自己拼 cmd 命令行——VS 装在 "Program Files" 下，路径含空格，/s /c 的引号剥离
# 规则很难写对（实测 -arch=x64 会被当成独立命令，以 exit code 21 结束）；绕开它的写法（临时
# 批处理、pushd + 裸名 call）在真实环境同样不可靠，而装了 C++ 工作负载的 VS 2017+ 必然带这个
# DLL，所以直接依赖它，缺失时让人去补工作负载。
$devShell = Join-Path $installation 'Common7\Tools\Microsoft.VisualStudio.DevShell.dll'
if (-not (Test-Path $devShell)) { throw "Missing $devShell. Install the 'Desktop development with C++' workload for Visual Studio." }
Import-Module $devShell
Enter-VsDevShell -VsInstallPath $installation -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64'

if ($env:VSCMD_ARG_TGT_ARCH -ne 'x64') { throw 'MSVC did not activate the x64 target.' }

# Enter-VsDevShell 只改动当前 PowerShell 进程；后续步骤是独立进程，必须经 GITHUB_ENV 交接。
# 只导出白名单变量，别把整个环境（含 runner 的令牌、代理）复制进构建步骤。
if ($env:GITHUB_ENV) {
  $exported = Get-ChildItem env: | Where-Object { $_.Name -match '^(PATH|INCLUDE|LIB|LIBPATH|VC.*|VS.*|WindowsSdk.*|WindowsSDK.*|UCRT.*|UniversalCRT.*|Platform)$' }
  $text = ($exported | ForEach-Object { $_.Name + '=' + $_.Value + "`n" }) -join ''
  [IO.File]::AppendAllText($env:GITHUB_ENV, $text, (New-Object Text.UTF8Encoding $false))
}
Write-Host ('MSVC ' + $env:VCToolsVersion + '; SDK ' + $env:WindowsSDKVersion)

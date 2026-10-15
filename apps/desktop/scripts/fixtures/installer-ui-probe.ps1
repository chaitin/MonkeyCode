# [INPUT]: 接收隔离安装器 PID、可执行路径、界面场景与预期失败文件名。
# [OUTPUT]: 首次安装逐页确认；失败场景仅确认包含预期文件名的可见提示。
# [POS]: 原生安装界面烟测；只操作指定进程，首次安装遇到错误弹窗即停止推进。
# [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
param(
  [Parameter(Mandatory = $true)][int]$InstallerProcessId,
  [Parameter(Mandatory = $true)][string]$InstallerExecutable,
  [Parameter(Mandatory = $true)][ValidateSet('wizard', 'error')][string]$Mode,
  [string]$ExpectedFileName = ''
)
$ErrorActionPreference = 'Stop'
if ($Mode -eq 'error' -and -not $ExpectedFileName) { throw 'ExpectedFileName is required for error dialogs.' }
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class InstallerDialogProbe {
  public delegate bool WindowCallback(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] public static extern bool EnumWindows(WindowCallback callback, IntPtr data);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, WindowCallback callback, IntPtr data);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr parent, int id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr wparam, IntPtr lparam);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr wparam, IntPtr lparam);
}
'@

$deadline = [DateTime]::UtcNow.AddSeconds(40)
$initialProcess = Get-Process -Id $InstallerProcessId -ErrorAction Stop
$null = $initialProcess.Handle
if (-not [string]::Equals($initialProcess.Path, $InstallerExecutable, [StringComparison]::OrdinalIgnoreCase)) {
  throw 'Installer process identity does not match.'
}
$script:confirmed = $false
$script:pages = 0
$script:lastPage = ''
while (-not $script:confirmed -and [DateTime]::UtcNow -lt $deadline) {
  # 持有原进程句柄判断退出，避免退出边界反复查询 PID 造成误判。
  if ($initialProcess.HasExited) {
    if ($Mode -eq 'wizard') {
      if ($script:pages -lt 3) { throw "Fresh installation skipped expected pages: $script:pages" }
      $script:confirmed = $true
      break
    }
    throw 'Installer exited before the expected error dialog appeared.'
  }
  $visitWindow = [InstallerDialogProbe+WindowCallback] {
    param($window, $unused)
    [uint32]$owner = 0
    [void][InstallerDialogProbe]::GetWindowThreadProcessId($window, [ref]$owner)
    if ($owner -ne $InstallerProcessId -or -not [InstallerDialogProbe]::IsWindowVisible($window)) { return $true }
    $script:matchingText = $false
    $script:pageText = [Text.StringBuilder]::new()
    $visitChild = [InstallerDialogProbe+WindowCallback] {
      param($child, $unusedChild)
      $text = [Text.StringBuilder]::new(4096)
      [void][InstallerDialogProbe]::GetWindowText($child, $text, $text.Capacity)
      if ($text.ToString().Contains($ExpectedFileName)) { $script:matchingText = $true }
      [void]$script:pageText.AppendLine($text.ToString())
      return $true
    }
    [void][InstallerDialogProbe]::EnumChildWindows($window, $visitChild, [IntPtr]::Zero)
    $next = [InstallerDialogProbe]::GetDlgItem($window, 1)
    if ($Mode -eq 'error' -and $script:matchingText -and $next -ne [IntPtr]::Zero) {
      # WM_COMMAND / IDOK：只确认包含本例失败文件名的原生提示。
      [void][InstallerDialogProbe]::SendMessage($window, 0x111, [IntPtr]1, [IntPtr]::Zero)
      $script:confirmed = $true
      return $false
    }
    if ($Mode -eq 'wizard' -and [InstallerDialogProbe]::IsWindowEnabled($window) -and
        [InstallerDialogProbe]::GetDlgItem($window, 2) -ne [IntPtr]::Zero -and
        [InstallerDialogProbe]::GetDlgItem($window, 3) -ne [IntPtr]::Zero -and
        $next -ne [IntPtr]::Zero -and [InstallerDialogProbe]::IsWindowEnabled($next)) {
      $page = $script:pageText.ToString()
      if ($page -ne $script:lastPage) {
        # 只按向导主窗口的下一步/完成；模态错误会禁用主窗口，不会被误确认。
        if ([InstallerDialogProbe]::PostMessage($window, 0x111, [IntPtr]1, [IntPtr]::Zero)) {
          $script:lastPage = $page
          $script:pages++
        }
      }
    }
    return $true
  }
  [void][InstallerDialogProbe]::EnumWindows($visitWindow, [IntPtr]::Zero)
  if (-not $script:confirmed) { Start-Sleep -Milliseconds 100 }
}
if (-not $script:confirmed) { throw "Installer UI check timed out: $Mode $ExpectedFileName" }
$initialProcess.Dispose()

# [INPUT]: 接收原子发布的隔离安装器 PID 文件、可执行路径、界面场景，以及错误场景要等的弹窗文字。
# [OUTPUT]: 原子发布就绪信号；限时查询界面，错误场景枚举真实按钮、按实际标识点击并确认弹窗关闭，失败保留控件证据。
# [POS]: 原生安装界面烟测；只操作指定进程，升级观察不点击按钮。
# [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
param(
  [Parameter(Mandatory = $true)][string]$InstallerProcessFile,
  [Parameter(Mandatory = $true)][string]$InstallerExecutable,
  [Parameter(Mandatory = $true)][ValidateSet('wizard', 'update', 'error')][string]$Mode,
  # error 场景：弹窗文字要匹配的正则
  [string]$ExpectedText = ''
)
if ($Mode -eq 'error' -and -not $ExpectedText) { throw 'The error mode needs -ExpectedText.' }
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
# 进程树判定要在 EnumWindows 的回调里用 ManagementObjectSearcher；先加载程序集，
# 免得第一次解析类型失败被 catch 吞掉、静默退化成只按路径判定。
Add-Type -AssemblyName System.Management -ErrorAction SilentlyContinue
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
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] public static extern int GetWindowStyle(IntPtr window, int index);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr parent, int id);
  [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr window);
  [DllImport("user32.dll", SetLastError = true)] public static extern bool PostMessage(IntPtr window, uint message, IntPtr wparam, IntPtr lparam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wparam, IntPtr lparam, uint flags, uint timeout, out UIntPtr result);
}
'@

# 跨进程查询均设置超时；查询进度条也可能遇到挂起窗口，不能先同步阻塞再检查响应。
function Send-InstallerMessage([IntPtr]$Window, [uint32]$Message) {
  [UIntPtr]$reply = [UIntPtr]::Zero
  if ([InstallerDialogProbe]::SendMessageTimeout($Window, $Message, [IntPtr]::Zero, [IntPtr]::Zero, 2, 500, [ref]$reply) -eq [IntPtr]::Zero) {
    throw "Installer window did not respond to message $Message."
  }
  return $reply.ToUInt64()
}

# --- 单按钮错误框：使用枚举到的控件标识，不把 MessageBox 返回值当作控件 ID ---
function Confirm-InstallerErrorDialog([IntPtr]$Window, [object[]]$Controls) {
  $buttons = [Collections.Generic.List[object]]::new()
  foreach ($control in $Controls) {
    # BS_PUSHBUTTON / BS_DEFPUSHBUTTON；组框、勾选框和隐藏按钮都不是确认动作。
    if ($control.Class -eq 'Button' -and $control.Visible -and ($control.Style -band 0xF) -in @(0, 1)) {
      $buttons.Add($control)
    }
  }
  if ($buttons.Count -ne 1) { throw "Matching error dialog needs exactly one visible push button; found $($buttons.Count)." }
  $button = $buttons[0]
  if (-not $button.Enabled) { throw "Matching error dialog button is disabled: id=$($button.Id)." }
  if ($button.Handle -eq [IntPtr]::Zero -or $button.Id -le 0 -or $button.Id -gt 0xFFFF) {
    throw "Matching error dialog button has an invalid identity: id=$($button.Id) handle=$($button.Handle)."
  }
  # WM_COMMAND / BN_CLICKED，保留控件实际 ID 和 HWND，弹窗过程负责返回 MessageBox 结果。
  if (-not [InstallerDialogProbe]::PostMessage($Window, 0x111, [IntPtr]::new([int]$button.Id), $button.Handle)) {
    throw "Could not post the error dialog button: id=$($button.Id) win32=$([Runtime.InteropServices.Marshal]::GetLastWin32Error())."
  }
  return [int]$button.Id
}

# --- 就绪握手：编译探针后才允许 Node 启动短时间显示完成提示的安装器 ---
$deadline = [DateTime]::UtcNow.AddSeconds(40)
[IO.File]::WriteAllText($InstallerProcessFile + '.ready.tmp', "ready`n")
[IO.File]::Move($InstallerProcessFile + '.ready.tmp', $InstallerProcessFile + '.ready')
$processText = ''
while ($processText -notmatch '^\d+\s+$') {
  if ([DateTime]::UtcNow -ge $deadline) { throw 'Timed out waiting for installer PID.' }
  if (Test-Path -LiteralPath $InstallerProcessFile) { $processText = [IO.File]::ReadAllText($InstallerProcessFile) }
  if ($processText -notmatch '^\d+\s+$') { Start-Sleep -Milliseconds 50 }
}
[int]$InstallerProcessId = $processText.Trim()
$initialProcess = Get-Process -Id $InstallerProcessId -ErrorAction Stop
$null = $initialProcess.Handle
if (-not [string]::Equals($initialProcess.Path, $InstallerExecutable, [StringComparison]::OrdinalIgnoreCase)) {
  throw 'Installer process identity does not match.'
}
$script:confirmed = $false
$script:pages = 0
$script:lastPage = ''
$script:completionWatch = $null
$script:confirmationWindow = [IntPtr]::Zero
$script:confirmationNote = ''
# 诊断用：枚举到的窗口各留一份。只看「非安装器窗口」无法判断弹窗到底有没有出现、
# 属于哪个进程、里面有什么文本。按 pid+类+标题 去重，不按轮询次数计数——之前用
# 「记录满 20 条就停」，同一个窗口一秒就占满，真正晚出现的弹窗一条都留不下。
$script:installerWindows = [Collections.Generic.Dictionary[string,string]]::new()
$script:allTopLevel = [Collections.Generic.Dictionary[string,string]]::new()
$script:windowErrors = [Collections.Generic.Dictionary[string,string]]::new()
# 窗口归属同时看路径与进程树。安装器在 .onInit 里 SetSilent 改变静默状态时会重启
# 自己，实测重启后的进程 PID 和可执行文件路径都变了（弹窗落在它名下），但它仍是原
# 进程的子孙。只按路径判定会把它当成无关窗口，只按握手 PID 判定更早就会漏。
$script:installerPids = @{}
$script:pidNotes = @{}
# 这条判定在 EnumWindows 的 C# 回调里执行，回调内只调用 .NET 方法、不调用 cmdlet：
# scriptblock 转成的 delegate 跑在同一条 pipeline 上，混入 cmdlet 容易出问题。
function Get-ParentProcessId([uint32]$ProcessId) {
  try {
    $query = [System.Management.ManagementObjectSearcher]::new("SELECT ParentProcessId FROM Win32_Process WHERE ProcessId = $ProcessId")
    foreach ($row in $query.Get()) { return [uint32]$row['ParentProcessId'] }
  } catch {
    # WMI 不可用或进程已退出：按查不到处理。
  }
  return 0
}
function Get-ProcessPath([uint32]$ProcessId) {
  $process = $null
  try {
    $process = [Diagnostics.Process]::GetProcessById([int]$ProcessId)
    return $process.MainModule.FileName
  } catch {
    return $null
  } finally {
    if ($process) { $process.Dispose() }
  }
}
function Test-InstallerProcess([uint32]$ProcessId) {
  if ($script:installerPids.ContainsKey($ProcessId)) { return $script:installerPids[$ProcessId] }
  $isInstaller = $false
  $path = Get-ProcessPath $ProcessId
  $note = if ($path) { "path=$path" } else { 'path=读取失败' }
  if ($path -and [string]::Equals($path, $InstallerExecutable, [StringComparison]::OrdinalIgnoreCase)) { $isInstaller = $true }
  if (-not $isInstaller) {
    # 沿祖先链向上找握手 PID；限深避免异常数据绕圈。
    $cursor = $ProcessId
    for ($depth = 0; $depth -lt 8 -and $cursor -gt 0; $depth++) {
      $parent = Get-ParentProcessId $cursor
      if ($parent -eq $InstallerProcessId) { $isInstaller = $true; break }
      if ($parent -eq 0 -or $parent -eq $cursor) { break }
      $cursor = $parent
    }
    if ($isInstaller) { $note = "$note ancestor=$InstallerProcessId" }
  }
  $script:installerPids[$ProcessId] = $isInstaller
  $script:pidNotes[$ProcessId] = $note
  return $isInstaller
}
while (-not $script:confirmed -and [DateTime]::UtcNow -lt $deadline) {
  # PostMessage 成功仅表示消息已入队；弹窗消失后才算成功，原启动进程退出不能代替子进程弹窗关闭。
  if ($script:confirmationWindow -ne [IntPtr]::Zero) {
    if (-not [InstallerDialogProbe]::IsWindowVisible($script:confirmationWindow)) {
      [Console]::WriteLine("INSTALLER_DIALOG_CONFIRMED $script:confirmationNote")
      $script:confirmed = $true
      break
    }
    Start-Sleep -Milliseconds 100
    continue
  }
  # 持有原进程句柄判断退出，避免退出边界反复查询 PID 造成误判。
  if ($initialProcess.HasExited) {
    if ($Mode -eq 'wizard') {
      if ($script:pages -lt 3) { throw "Fresh installation skipped expected pages: $script:pages" }
      $script:confirmed = $true
      break
    }
    throw "Installer exited before the expected UI was confirmed: $Mode"
  }
  $script:completionThisPass = $false
  $visitWindow = [InstallerDialogProbe+WindowCallback] {
    param($window, $unused)
    # 回调是 PowerShell 脚本块转成的 C# delegate：这里抛异常会中断整轮 EnumWindows，
    # 后面的窗口（可能正是要找的弹窗）就再也访问不到。单个窗口出错必须吞掉并继续。
    try {
      [uint32]$owner = 0
      [void][InstallerDialogProbe]::GetWindowThreadProcessId($window, [ref]$owner)
      if (-not [InstallerDialogProbe]::IsWindowVisible($window)) { return $true }
      if (-not (Test-InstallerProcess $owner)) {
        # 非安装器窗口也去重记一份：弹窗若根本不在这里，说明它没出现在枚举结果里。
        if ($script:allTopLevel.Count -lt 60) {
          $title = [Text.StringBuilder]::new(256)
          [void][InstallerDialogProbe]::GetWindowText($window, $title, $title.Capacity)
          $class = [Text.StringBuilder]::new(256)
          [void][InstallerDialogProbe]::GetClassName($window, $class, $class.Capacity)
          $key = "$owner|$($class.ToString())|$($title.ToString())"
          if (-not $script:allTopLevel.ContainsKey($key)) { $script:allTopLevel[$key] = 'seen' }
        }
        return $true
      }
      $script:completeProgress = $false
      $script:pageText = [Text.StringBuilder]::new()
      $script:dialogControls = [Collections.Generic.List[object]]::new()
      $script:buttonNotes = [Collections.Generic.List[string]]::new()
      $visitChild = [InstallerDialogProbe+WindowCallback] {
        param($child, $unusedChild)
        try {
          $visible = [InstallerDialogProbe]::IsWindowVisible($child)
          $text = [Text.StringBuilder]::new(4096)
          [void][InstallerDialogProbe]::GetWindowText($child, $text, $text.Capacity)
          $class = [Text.StringBuilder]::new(256)
          [void][InstallerDialogProbe]::GetClassName($child, $class, $class.Capacity)
          if ($class.ToString() -eq 'Button') {
            $control = [pscustomobject]@{
              Handle = $child; Id = [InstallerDialogProbe]::GetDlgCtrlID($child); Class = $class.ToString()
              Visible = $visible; Enabled = [InstallerDialogProbe]::IsWindowEnabled($child)
              Style = [InstallerDialogProbe]::GetWindowStyle($child, -16)
            }
            $script:dialogControls.Add($control)
            $script:buttonNotes.Add("id=$($control.Id) hwnd=$child visible=$visible enabled=$($control.Enabled) style=$($control.Style) text=$($text.ToString())")
          }
          if (-not $visible) { return $true }
          [void]$script:pageText.AppendLine($text.ToString())
          if ($Mode -eq 'update') {
            # GWL_STYLE / PBS_MARQUEE；完成后必须是确定进度，不能继续循环滚动。
            if ($class.ToString() -eq 'msctls_progress32' -and
                ([InstallerDialogProbe]::GetWindowStyle($child, -16) -band 0x8) -eq 0) {
              $position = Send-InstallerMessage $child 0x408
              $maximum = Send-InstallerMessage $child 0x407
              if ($maximum -gt 0 -and $position -eq $maximum) { $script:completeProgress = $true }
            }
          }
        } catch {
          # 个别子窗口查询失败不影响其它子窗口。
          $script:windowErrors["child:$child"] = $_.Exception.GetBaseException().Message
        }
        return $true
      }
      [void][InstallerDialogProbe]::EnumChildWindows($window, $visitChild, [IntPtr]::Zero)
      $page = $script:pageText.ToString()
      $selfTitle = [Text.StringBuilder]::new(256)
      [void][InstallerDialogProbe]::GetWindowText($window, $selfTitle, $selfTitle.Capacity)
      $selfClass = [Text.StringBuilder]::new(256)
      [void][InstallerDialogProbe]::GetClassName($window, $selfClass, $selfClass.Capacity)
      # 按 pid+类+标题 去重：同一个窗口反复出现只留一条，但不同窗口（例如向导页与
      # 后出现的错误弹窗）各留一条，弹窗时间再晚也不会被计数上限挤掉。
      $key = "$owner|$($selfClass.ToString())|$($selfTitle.ToString())"
      $flat = ($page -replace '\r?\n', ' / ').Trim()
      if ($flat.Length -gt 400) { $flat = $flat.Substring(0, 400) + '…' }
      $buttons = [string]::Join(' | ', $script:buttonNotes)
      $script:installerWindows[$key] = "pid=$owner class=$($selfClass.ToString()) title=$($selfTitle.ToString()) text=$flat buttons=[$buttons]"
      # 本文件必须是带 BOM 的 UTF-8：Windows PowerShell 5.1 读无 BOM 脚本时按系统代码页解码，
      # 中文的末字节会被当作 GBK 前导字节吃掉换行，注释与下一行代码合并后整份脚本解析失败。
      # 带 BOM 后可直接写汉字，不必再用单引号字符串里并不生效的 \u 转义。
      if ($Mode -eq 'update' -and $script:completeProgress -and
          $page -match 'Update complete|更新完成' -and
          $page -match 'Starting |正在启动 ') {
        [void](Send-InstallerMessage $window 0)
        $script:completionThisPass = $true
        if ($null -eq $script:completionWatch) { $script:completionWatch = [Diagnostics.Stopwatch]::StartNew() }
        if ($script:completionWatch.ElapsedMilliseconds -ge 500) {
          $script:confirmed = $true
          return $false
        }
      }
      # --- 错误弹窗：正文匹配后只接受一个可见操作按钮，不依赖标题语言或固定控件 ID ---
      if ($Mode -eq 'error' -and $selfClass.ToString() -eq '#32770' -and $page -match $ExpectedText) {
        $buttonId = Confirm-InstallerErrorDialog $window ($script:dialogControls.ToArray())
        $script:confirmationWindow = $window
        $script:confirmationNote = "pid=$owner buttonId=$buttonId buttons=[$buttons]"
        return $false
      }
      $next = [InstallerDialogProbe]::GetDlgItem($window, 1)
      if ($Mode -eq 'wizard' -and [InstallerDialogProbe]::IsWindowEnabled($window) -and
          [InstallerDialogProbe]::GetDlgItem($window, 2) -ne [IntPtr]::Zero -and
          [InstallerDialogProbe]::GetDlgItem($window, 3) -ne [IntPtr]::Zero -and
          $next -ne [IntPtr]::Zero -and [InstallerDialogProbe]::IsWindowEnabled($next)) {
        if ($page -ne $script:lastPage) {
          # 只按向导主窗口的下一步/完成；模态错误会禁用主窗口，不会被误确认。
          if ([InstallerDialogProbe]::PostMessage($window, 0x111, [IntPtr]1, [IntPtr]::Zero)) {
            $script:lastPage = $page
            $script:pages++
          }
        }
      }
    } catch {
      # 单个窗口出错不能中断整轮枚举，否则后面的窗口（可能正是弹窗）会被漏掉。
      $script:windowErrors[$window.ToString()] = $_.Exception.GetBaseException().Message
    }
    return $true
  }
  [void][InstallerDialogProbe]::EnumWindows($visitWindow, [IntPtr]::Zero)
  if (-not $script:completionThisPass) { $script:completionWatch = $null }
  if (-not $script:confirmed) { Start-Sleep -Milliseconds 100 }
}
if (-not $script:confirmed) {
  # 把看到的东西写进日志再抛错：只说超时无法区分「弹窗根本没出现」和「窗口属于
  # 非安装器进程」。安装器窗口与所有顶层窗口分别去重列出，含标题与子窗口文本。
  $notes = ($script:installerPids.Keys | Sort-Object | ForEach-Object { "[pid=$_ installer=$($script:installerPids[$_]) $($script:pidNotes[$_])]" }) -join ' '
  $mine = if ($script:installerWindows.Count) { (@($script:installerWindows.Values) -join ' || ') } else { '无' }
  $top = if ($script:allTopLevel.Count) { (@($script:allTopLevel.Keys) -join ' | ') } else { '无' }
  $failures = if ($script:windowErrors.Count) { (@($script:windowErrors.Values) -join ' | ') } else { '无' }
  throw "Installer UI check timed out: $Mode (握手 pid=$InstallerProcessId; 查过的进程: $notes; 安装器窗口: $mine; 顶层窗口: $top; 窗口操作失败: $failures; confirmation=$script:confirmationNote)"
}
$initialProcess.Dispose()

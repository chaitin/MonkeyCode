; [INPUT]: 接收编译器指定的输出路径、可选的文件版本与退出码；由隔离安装器启动。
; [OUTPUT]: 将启动参数追加到所在目录的 launch-probe.txt，把自己看到的临时目录写进 launch-temp.txt；
;           带 PROBE_VERSION 时写入文件版本，带 PROBE_EXIT 时以它退出。
; [POS]: Windows 更新烟测的应用替身，也替身返回失败的旧版卸载程序；不启动 Electron，不访问用户 profile。
; [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md

Unicode true
Name "MonkeyAI Installer Launch Probe"
OutFile "${PROBE_OUTPUT}"
RequestExecutionLevel user
SilentInstall silent
!include FileFunc.nsh

; 安装器按 exe 的文件版本核对装上的是不是本次构建；替身也要带版本
!ifdef PROBE_VERSION
  VIProductVersion "${PROBE_VERSION}"
  VIFileVersion "${PROBE_VERSION}"
  VIAddVersionKey "ProductName" "MonkeyAI Installer Launch Probe"
  VIAddVersionKey "FileVersion" "${PROBE_VERSION}"
!endif

Section
  ; 安装器打开应用时不能把为卸载换过的临时目录传下来。先写它：烟测等 launch-probe.txt 写完就来读
  FileOpen $0 "$EXEDIR\launch-temp.txt" w
  FileWrite $0 "$TEMP$\r$\n"
  FileClose $0
  ${GetParameters} $1
  FileOpen $0 "$EXEDIR\launch-probe.txt" a
  FileWrite $0 "$1$\r$\n"
  FileClose $0
  !ifdef PROBE_EXIT
    SetErrorLevel ${PROBE_EXIT}
  !endif
SectionEnd

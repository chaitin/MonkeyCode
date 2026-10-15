; [INPUT]: 接收编译器指定的输出路径；由隔离安装器启动。
; [OUTPUT]: 将启动参数追加到安装目录的 launch-probe.txt。
; [POS]: Windows 更新烟测的应用替身；不启动 Electron，不访问用户 profile。
; [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md

Unicode true
Name "MonkeyAI Installer Launch Probe"
OutFile "${PROBE_OUTPUT}"
RequestExecutionLevel user
SilentInstall silent
!include FileFunc.nsh

Section
  ${GetParameters} $1
  FileOpen $0 "$EXEDIR\launch-probe.txt" a
  FileWrite $0 "$1$\r$\n"
  FileClose $0
SectionEnd

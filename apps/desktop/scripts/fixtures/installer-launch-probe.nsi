; [INPUT]: 接收编译器指定的输出路径、可选的文件版本与退出码；由隔离安装器启动。
; [OUTPUT]: 将启动参数追加到所在目录的 launch-probe.txt；
;           被当作旧版卸载程序（参数末尾带 _?=<安装目录>）启动时，把继承到的临时目录写进安装目录的 uninstaller-temp.txt；
;           带 PROBE_VERSION 时写入文件版本，带 PROBE_EXIT 时以它退出。
; [POS]: Windows 更新烟测的应用替身，也替身旧版卸载程序（返回失败、记下临时目录）；不启动 Electron，不访问用户 profile。
; [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md

Unicode true
Name "MonkeyAI Installer Launch Probe"
OutFile "${PROBE_OUTPUT}"
RequestExecutionLevel user
SilentInstall silent
!include FileFunc.nsh
!include LogicLib.nsh
!include WordFunc.nsh

; 安装器按 exe 的文件版本核对装上的是不是本次构建；替身也要带版本
!ifdef PROBE_VERSION
  VIProductVersion "${PROBE_VERSION}"
  VIFileVersion "${PROBE_VERSION}"
  VIAddVersionKey "ProductName" "MonkeyAI Installer Launch Probe"
  VIAddVersionKey "FileVersion" "${PROBE_VERSION}"
!endif

Section
  ${GetParameters} $1
  ; 上游按卸载程序的方式启动旧版卸载程序：参数末尾是 _?=<安装目录>。exehead 只在卸载程序里解析 _?=
  ; 并设置 $INSTDIR（Source/exehead/Main.c 的 g_is_uninstaller 分支），替身是普通安装程序，只能自己取；
  ; _?= 照约定在最后，之后的整段（可含空格）都是目录
  ClearErrors
  ${WordFind} $1 "_?=" "E+1}" $2
  ${IfNot} ${Errors}
    FileOpen $0 "$2\uninstaller-temp.txt" w
    FileWrite $0 "$TEMP$\r$\n"
    FileClose $0
  ${EndIf}
  FileOpen $0 "$EXEDIR\launch-probe.txt" a
  FileWrite $0 "$1$\r$\n"
  FileClose $0
  !ifdef PROBE_EXIT
    SetErrorLevel ${PROBE_EXIT}
  !endif
SectionEnd

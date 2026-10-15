; [INPUT]: 依赖正式安装扩展、真实 MUI/StdUtils 与可控安装记录。
; [OUTPUT]: 原生验证安装范围、提权前后的显示模式和日志错误状态；失败退出码为 3。
; [POS]: 安装状态的隔离回归；不写入注册表，不触发提权，只写测试目录和唯一缓存。
; [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md

Unicode true
Name "MonkeyAI Installer State Probe"
OutFile "${PROBE_OUTPUT}"
RequestExecutionLevel user
SilentInstall silent
!addincludedir "${NSIS_TEMPLATE_DIR}/include"
!addplugindir /x86-unicode "${NSIS_PLUGIN_DIR}/x86-unicode"
!include MUI2.nsh
!include UAC.nsh
!include StdUtils.nsh
!include "${FLAGS_INCLUDE}"
!define PRODUCT_NAME "MonkeyAI Installer State Probe"
!define VERSION "1.0.0"
!define APP_EXECUTABLE_FILENAME "probe.exe"
!define APP_INSTALLER_STORE_FILE "${PROBE_CACHE_NAME}\installer.exe"
Var hasPerUserInstallation
Var hasPerMachineInstallation
Var isForceCurrentInstall
Var isForceMachineInstall
Var installMode
Var appExe
Var launchLink
!include "${INSTALLER_INCLUDE}"
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro customFinishPage
!insertmacro MUI_LANGUAGE "English"
!insertmacro customHeader

Function .onInit
  ${StdUtils.GetParameter} $0 "elevation-probe" "0"
  ; 安装器退出码看不出它走了哪条分支、提权与静默状态如何；固定路径留一份轨迹便于事后判断。
  Call MonkeyAIProbeTrace
  ${If} $0 == "1"
    StrCpy $installMode "all"
    StrCpy $hasPerMachineInstallation "1"
    StrCpy $hasPerUserInstallation "0"
    !insertmacro customInit
    Call MonkeyAIProbeTrace
    ${If} ${UAC_IsAdmin}
      ${If} ${Silent}
        SetErrorLevel 3
      ${EndIf}
    ${Else}
      ${IfNot} ${Silent}
        SetErrorLevel 3
      ${EndIf}
    ${EndIf}
    ; Quit 在 NSIS 里属于「脚本中止」，退出码默认是 2（Installation aborted by script）。
    ; 这条路径是断言通过后的正常提前结束，必须显式归零，否则 smoke 会把它当成安装失败。
    SetErrorLevel 0
    Quit
  ${EndIf}
FunctionEnd

; 每次 .onInit 都追加一行：重启后的进程会再写一行，两个进程的状态差异一眼可见。
Function MonkeyAIProbeTrace
  Push $8
  Push $9
  FileOpen $9 "$EXEDIR\probe-init.log" a
  ${IfNot} ${Errors}
    StrCpy $8 "probe=$0 installMode=$installMode visible=$MonkeyAIVisibleUpdate"
    ${If} ${UAC_IsAdmin}
      StrCpy $8 "$8 admin=1"
    ${Else}
      StrCpy $8 "$8 admin=0"
    ${EndIf}
    ${If} ${Silent}
      StrCpy $8 "$8 silent=1"
    ${Else}
      StrCpy $8 "$8 silent=0"
    ${EndIf}
    FileWriteUTF16LE $9 "$8$\r$\n"
    FileClose $9
  ${EndIf}
  ClearErrors
  Pop $9
  Pop $8
FunctionEnd

!macro AssertMode visible user machine expectedUser expectedMachine
  StrCpy $MonkeyAIVisibleUpdate "${visible}"
  StrCpy $hasPerUserInstallation "${user}"
  StrCpy $hasPerMachineInstallation "${machine}"
  StrCpy $isForceCurrentInstall "0"
  StrCpy $isForceMachineInstall "0"
  !insertmacro customInstallMode
  ${If} $isForceCurrentInstall != "${expectedUser}"
  ${OrIf} $isForceMachineInstall != "${expectedMachine}"
    SetErrorLevel 3
    Quit
  ${EndIf}
!macroend

Section
  !insertmacro AssertMode 0 1 0 0 0
  !insertmacro AssertMode 0 0 1 0 0
  !insertmacro AssertMode 1 1 0 1 0
  !insertmacro AssertMode 1 0 1 0 1
  !insertmacro AssertMode 1 1 1 0 0
  !insertmacro AssertMode 1 0 0 0 0

  System::Call 'kernel32::GetTickCount() i.r0'
  StrCpy $MonkeyAIStarted $0
  StrCpy $MonkeyAILogPath "$EXEDIR\state-probe.log"
  FileOpen $0 "$MonkeyAILogPath" w
  FileWriteWord $0 65279
  FileClose $0
  StrCpy $0 "caller-register"
  SetErrors
  Push "error-state-preserved"
  Call MonkeyAIInstallLog
  ${IfNot} ${Errors}
    SetErrorLevel 3
    Quit
  ${EndIf}
  ${If} $0 != "caller-register"
    SetErrorLevel 3
    Quit
  ${EndIf}
  ClearErrors
  Push "clear-state-preserved"
  Call MonkeyAIInstallLog
  ${If} ${Errors}
    SetErrorLevel 3
    Quit
  ${EndIf}

  ; 写入失败也不能污染调用方状态。
  StrCpy $MonkeyAILogPath "$EXEDIR\missing-directory\state-probe.log"
  Push "cannot-open"
  Call MonkeyAIInstallLog
  ${If} ${Errors}
    SetErrorLevel 3
    Quit
  ${EndIf}
  SetErrors
  Push "cannot-open-with-error"
  Call MonkeyAIInstallLog
  ${IfNot} ${Errors}
    SetErrorLevel 3
    Quit
  ${EndIf}
  ClearErrors
SectionEnd

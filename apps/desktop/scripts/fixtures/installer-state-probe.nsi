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
  ${If} $0 == "1"
    StrCpy $installMode "all"
    StrCpy $hasPerMachineInstallation "1"
    StrCpy $hasPerUserInstallation "0"
    !insertmacro customInit
    ${If} ${UAC_IsAdmin}
      ${If} ${Silent}
        SetErrorLevel 3
      ${EndIf}
    ${Else}
      ${IfNot} ${Silent}
        SetErrorLevel 3
      ${EndIf}
    ${EndIf}
    Quit
  ${EndIf}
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

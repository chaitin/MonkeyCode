; [INPUT]: 依赖系统版本、架构、PowerShell 检测、prerequisite-copy.nsh 和共享安装语言映射、更新临时目录宏。
; [OUTPUT]: 按安装语言显示 Legacy 名称和安装前检查失败的恢复步骤；安装前拒绝不满足基线的系统，保留诊断输出；
;           PowerShell 检测按退出码 0 且合并输出里有就绪标记判断，stderr 混入的 CLIXML 记录不影响结果；
;           更新时安装目录与临时目录不同卷，旧版卸载程序用安装目录旁边的临时目录，卸载完还原。
; [POS]: Win7 安装边界；名称交给上游创建、更新和删除快捷方式，不改变安装标识，也不在后台安装系统更新。
; [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
!include WinVer.nsh
!include x64.nsh
!include FileFunc.nsh
!include LogicLib.nsh
!include "${__FILEDIR__}\prerequisite-copy.nsh"
!include "${__FILEDIR__}\..\resources\installer\powershell-probe.nsh"
!include "${__FILEDIR__}\..\..\desktop\scripts\windows-branding.nsh"
!include "${__FILEDIR__}\..\..\desktop\scripts\windows-update-temp.nsh"

; --- addLangs 之后展开；安装器和卸载程序共用同一份名称 ---
!macro customHeader
  ; 品牌名由 OEM 包装层定义；未定义时回落到现网名称。
  !ifdef MONKEYAI_BRAND_EN
    !insertmacro MonkeyAILangStrings "${MONKEYAI_BRAND_EN}" "${MONKEYAI_BRAND_ZH}" MonkeyAICheck
  !else
    !insertmacro MonkeyAILangStrings "MonkeyAI Legacy" "百智办公兼容版" MonkeyAICheck
  !endif
!macroend

!ifndef BUILD_UNINSTALLER
Var MonkeyAiPrerequisiteLog
Var MonkeyAiPrerequisiteHandle
Var MonkeyAiPrerequisiteErrors
Var MonkeyAiPrerequisiteCode
Var MonkeyAiPowerShellPath
Var MonkeyAiPowerShellExit
Var MonkeyAiPowerShellOutput
Var MonkeyAiPowerShellReady

!define MONKEYAI_PS_READY "MONKEYAI_PS_READY_2_0_X64"

; -EncodedCommand 启动的 PowerShell 把进度等非输出记录以 CLIXML 写到 stderr，ExecToStack 又把它与 stdout 合在一起，
; 探针关掉了进度也挡不住别的记录：不要求输出恰好是标记，只在合并的输出里找。标记只在全部检查通过的分支打印，配合退出码 0 判断。
Function MonkeyAiFindPowerShellReady
  Push $0
  Push $1
  Push $2
  StrCpy $MonkeyAiPowerShellReady 0
  StrLen $2 "${MONKEYAI_PS_READY}"
  StrCpy $0 0
  ${Do}
    StrCpy $1 "$MonkeyAiPowerShellOutput" $2 $0
    ${If} $1 == "${MONKEYAI_PS_READY}"
      StrCpy $MonkeyAiPowerShellReady 1
      ${ExitDo}
    ${EndIf}
    ${If} $1 == ""
      ${ExitDo}
    ${EndIf}
    IntOp $0 $0 + 1
  ${Loop}
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

!macro MonkeyAiPrerequisiteFailure CODE MESSAGE
  StrCpy $MonkeyAiPrerequisiteErrors "$MonkeyAiPrerequisiteErrors[${CODE}] ${MESSAGE}$\r$\n$\r$\n"
  ${If} $MonkeyAiPrerequisiteCode == 0
    StrCpy $MonkeyAiPrerequisiteCode ${CODE}
  ${EndIf}
!macroend

; 首装与更新均在覆盖文件前检测；/CHECKONLY 只检测，不安装。
!macro customInit
  StrCpy $MonkeyAiPrerequisiteErrors ""
  StrCpy $MonkeyAiPrerequisiteCode 0
  GetTempFileName $MonkeyAiPrerequisiteLog "$TEMP"
  FileOpen $MonkeyAiPrerequisiteHandle "$MonkeyAiPrerequisiteLog" w
  FileWriteWord $MonkeyAiPrerequisiteHandle 0xFEFF
  FileWriteUTF16LE $MonkeyAiPrerequisiteHandle "MonkeyAI Legacy ${VERSION} installer prerequisites$\r$\nInstaller=$EXEPATH$\r$\n"
  ${Unless} ${IsNativeAMD64}
    !insertmacro MonkeyAiPrerequisiteFailure 5101 "$(MonkeyAICheckX64Required)"
  ${EndUnless}
  ${Unless} ${AtLeastWin7}
    !insertmacro MonkeyAiPrerequisiteFailure 5102 "$(MonkeyAICheckVersionRequired)"
  ${EndUnless}
  ${If} ${IsWin7}
    ${Unless} ${AtLeastServicePack} 1
      !insertmacro MonkeyAiPrerequisiteFailure 5102 "$(MonkeyAICheckInstallSP1)"
    ${EndUnless}
  ${EndIf}

  ${If} $MonkeyAiPrerequisiteCode == 0
    ; 直接探测 API，接受提供相同能力的替代更新。
    System::Call 'kernel32::GetModuleHandleW(w "kernel32.dll") p.r0'
    System::Call 'kernel32::GetProcAddress(p r0, m "AddDllDirectory") p.r1'
    FileWriteUTF16LE $MonkeyAiPrerequisiteHandle "InstallerKernel32.AddDllDirectory=$1$\r$\n"
    ${If} $1 == 0
      !insertmacro MonkeyAiPrerequisiteFailure 5103 "$(MonkeyAICheckDllUpdate)$\r$\nhttps://www.microsoft.com/download/details.aspx?id=47442"
    ${EndIf}

    ; 32 位安装器通过 Sysnative 选择 64 位 PowerShell，保留插件的重定向。
    StrCpy $MonkeyAiPowerShellPath "$WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
    ${If} ${IsWow64}
      StrCpy $MonkeyAiPowerShellPath "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    ${EndIf}
    FileWriteUTF16LE $MonkeyAiPrerequisiteHandle "PowerShellPath=$MonkeyAiPowerShellPath$\r$\n"
    ${IfNot} ${FileExists} "$MonkeyAiPowerShellPath"
      !insertmacro MonkeyAiPrerequisiteFailure 5105 "$(MonkeyAICheckShellMissing)"
    ${Else}
      nsExec::ExecToStack /TIMEOUT=45000 '"$MonkeyAiPowerShellPath" -NoLogo -NoProfile -NonInteractive -InputFormat None -EncodedCommand ${MONKEYAI_POWERSHELL_PROBE}'
      Pop $MonkeyAiPowerShellExit
      Pop $MonkeyAiPowerShellOutput
      FileWriteUTF16LE $MonkeyAiPrerequisiteHandle "PowerShellExit=$MonkeyAiPowerShellExit$\r$\nPowerShellOutput=$MonkeyAiPowerShellOutput$\r$\n"
      Call MonkeyAiFindPowerShellReady
      ${If} $MonkeyAiPowerShellExit == "error"
        !insertmacro MonkeyAiPrerequisiteFailure 5106 "$(MonkeyAICheckShellStart)"
      ${ElseIf} $MonkeyAiPowerShellExit == "timeout"
        !insertmacro MonkeyAiPrerequisiteFailure 5107 "$(MonkeyAICheckShellTimeout)"
      ${ElseIf} $MonkeyAiPowerShellExit == 4
        !insertmacro MonkeyAiPrerequisiteFailure 5104 "$(MonkeyAICheckShellVersion)"
      ${ElseIf} $MonkeyAiPowerShellExit == 8
        !insertmacro MonkeyAiPrerequisiteFailure 5108 "$(MonkeyAICheckShellArch)"
      ${ElseIf} $MonkeyAiPowerShellExit != 0
        !insertmacro MonkeyAiPrerequisiteFailure 5109 "$(MonkeyAICheckShellFailed)"
      ${ElseIf} $MonkeyAiPowerShellReady != 1
        !insertmacro MonkeyAiPrerequisiteFailure 5109 "$(MonkeyAICheckShellInvalid)"
      ${EndIf}
    ${EndIf}
  ${EndIf}

  FileWriteUTF16LE $MonkeyAiPrerequisiteHandle "Result=$MonkeyAiPrerequisiteCode$\r$\n$MonkeyAiPrerequisiteErrors"
  FileClose $MonkeyAiPrerequisiteHandle
  ${If} $MonkeyAiPrerequisiteCode != 0
    MessageBox MB_OK|MB_ICONSTOP "$(MonkeyAICheckFailed)$\r$\n$\r$\n$MonkeyAiPrerequisiteErrors$(MonkeyAICheckLogLabel)$\r$\n$MonkeyAiPrerequisiteLog" /SD IDOK
    SetErrorLevel $MonkeyAiPrerequisiteCode
    Quit
  ${EndIf}
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} "$0" "/CHECKONLY" $1
  ${Unless} ${Errors}
    SetErrorLevel 0
    Quit
  ${EndUnless}
  ; 旧版卸载程序挪文件用的临时目录换到安装目录所在的卷上；提权后的内层实例不继承外层的环境，自己再换一次
  ${If} ${isUpdated}
    Call MonkeyAIUpdateTempRedirect
    DetailPrint "update-temp $MonkeyAIUpdateTempResult"
  ${EndIf}
!macroend

; 所有卸载都已做完：之后打开的应用不继承为卸载换过的临时目录
!macro customInstall
  Call MonkeyAIUpdateTempRestore
  ${If} $MonkeyAIUpdateTempResult != ""
    DetailPrint "update-temp $MonkeyAIUpdateTempResult"
  ${EndIf}
!macroend
!endif

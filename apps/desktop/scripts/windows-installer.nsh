; [INPUT]: 依赖 electron-builder 的升级标志、安装范围、语言表、MUI/Win32 控件与 Web 构建入口。
; [OUTPUT]: 主动更新显示活动进度、校验后填满并短暂显示完成，再自动启动；后台更新静默；按安装器语言提供产品名 LangString。
; [POS]: Windows NSIS 扩展；复用上游卸载、解压、复制及提权，不复制安装流程；快捷方式和卸载条目的名字交给上游按 LangString 处理。
; [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md

; --- 产品名按安装器语言：electron-builder.yml 的 nsis.shortcutName / uninstallDisplayName 引用 $(monkeyaiName)，
; 上游据此建、改、删快捷方式并把名字记进注册表 ShortcutName，升级、换语言、卸载都走它自己的逻辑，这里不另写一套。
; LangString 要在语言表装载之后定义：customHeader 在 addLangs 之后插入，安装器和卸载程序两边都有。
; -WX 下打包的每种语言都得有一条（installer-fixtures.test.mjs 核对与 electron-builder 的语言表一致）。
; exe、安装目录、卸载程序文件名仍是 ${PRODUCT_NAME}。
!macro MonkeyAILangStrings
  LangString monkeyaiName ${LANG_ENGLISH} "MonkeyAI"
  LangString monkeyaiName ${LANG_GERMAN} "MonkeyAI"
  LangString monkeyaiName ${LANG_FRENCH} "MonkeyAI"
  LangString monkeyaiName ${LANG_SPANISHINTERNATIONAL} "MonkeyAI"
  LangString monkeyaiName ${LANG_SIMPCHINESE} "百智办公"
  LangString monkeyaiName ${LANG_TRADCHINESE} "百智办公"
  LangString monkeyaiName ${LANG_JAPANESE} "MonkeyAI"
  LangString monkeyaiName ${LANG_KOREAN} "MonkeyAI"
  LangString monkeyaiName ${LANG_ITALIAN} "MonkeyAI"
  LangString monkeyaiName ${LANG_DUTCH} "MonkeyAI"
  LangString monkeyaiName ${LANG_DANISH} "MonkeyAI"
  LangString monkeyaiName ${LANG_SWEDISH} "MonkeyAI"
  LangString monkeyaiName ${LANG_NORWEGIAN} "MonkeyAI"
  LangString monkeyaiName ${LANG_FINNISH} "MonkeyAI"
  LangString monkeyaiName ${LANG_RUSSIAN} "MonkeyAI"
  LangString monkeyaiName ${LANG_PORTUGUESE} "MonkeyAI"
  LangString monkeyaiName ${LANG_PORTUGUESEBR} "MonkeyAI"
  LangString monkeyaiName ${LANG_POLISH} "MonkeyAI"
  LangString monkeyaiName ${LANG_UKRAINIAN} "MonkeyAI"
  LangString monkeyaiName ${LANG_CZECH} "MonkeyAI"
  LangString monkeyaiName ${LANG_SLOVAK} "MonkeyAI"
  LangString monkeyaiName ${LANG_HUNGARIAN} "MonkeyAI"
  LangString monkeyaiName ${LANG_ARABIC} "MonkeyAI"
  LangString monkeyaiName ${LANG_TURKISH} "MonkeyAI"
  LangString monkeyaiName ${LANG_THAI} "MonkeyAI"
  LangString monkeyaiName ${LANG_VIETNAMESE} "MonkeyAI"
!macroend

!ifndef BUILD_UNINSTALLER
!include LogicLib.nsh
!include FileFunc.nsh
!include WinMessages.nsh
!define MONKEYAI_PBM_SETMARQUEE 0x40a
!define MONKEYAI_PBS_MARQUEE 0x8
!define MONKEYAI_MARQUEE_STYLE 0x50000008 ; WS_CHILD | WS_VISIBLE | PBS_MARQUEE
!define MONKEYAI_MARQUEE_ID 19801
!define MONKEYAI_COMPLETE_DISPLAY_MS 1200

; --- 本次构建的入口：名称由 Vite 产物读取，缺失时直接阻断打包 ---
!searchparse /file "${PROJECT_DIR}/../web/dist/index.html" 'src="/assets/' MONKEYAI_ENTRY_SCRIPT '"'
!searchparse /file "${PROJECT_DIR}/../web/dist/index.html" 'rel="stylesheet" crossorigin href="/assets/' MONKEYAI_ENTRY_STYLE '"'

Var MonkeyAIVisibleUpdate
Var MonkeyAIValidated
Var MonkeyAILaunched
Var MonkeyAIFailure
Var MonkeyAILogPath
Var MonkeyAIStarted
Var MonkeyAIUpdateTitle
Var MonkeyAIUpdateSubtitle
Var MonkeyAIVerifyingText
Var MonkeyAICompleteTitle
Var MonkeyAIStartingText
Var MonkeyAIFailureText
Var MonkeyAILaunchFailureText

; --- 旧客户端已经发送 --updated /S --force-run，无需先升级客户端调用方式 ---
!macro customInit
  StrCpy $MonkeyAIVisibleUpdate "0"
  StrCpy $MonkeyAIValidated "0"
  StrCpy $MonkeyAILaunched "0"
  ${If} ${isUpdated}
  ${AndIf} ${isForceRun}
    StrCpy $MonkeyAIVisibleUpdate "1"
    !ifndef INSTALL_MODE_PER_ALL_USERS
      ${If} $hasPerMachineInstallation == "1"
      ${AndIf} $hasPerUserInstallation == "0"
      ${AndIfNot} ${UAC_IsAdmin}
        ; 外层保留原模板的静默提权及错误提示；获得权限的内层进程再显示更新页。
        SetSilent silent
      ${Else}
        SetSilent normal
      ${EndIf}
    !else
      SetSilent normal
    !endif
  ${EndIf}
  Call MonkeyAIInitInstallLog
!macroend

; 仅安装记录唯一时自动选择。复用原页面的提权分支，不能强制所有用户走当前用户安装。
!macro customInstallMode
  ${If} $MonkeyAIVisibleUpdate == "1"
    ${If} $hasPerMachineInstallation == "1"
    ${AndIf} $hasPerUserInstallation == "0"
      StrCpy $isForceMachineInstall "1"
    ${ElseIf} $hasPerUserInstallation == "1"
    ${AndIf} $hasPerMachineInstallation == "0"
      StrCpy $isForceCurrentInstall "1"
    ${EndIf}
  ${EndIf}
!macroend

; 首次安装保留上游目录规范化；升级必须精确保留注册表中的旧目录，不能追加应用名。
!macro customPageAfterChangeDir
  !ifdef MUI_PAGE_CUSTOMFUNCTION_PRE
    !define MONKEYAI_ORIGINAL_INSTFILES_PRE "${MUI_PAGE_CUSTOMFUNCTION_PRE}"
    !undef MUI_PAGE_CUSTOMFUNCTION_PRE
  !endif
  !define MUI_PAGE_CUSTOMFUNCTION_PRE MonkeyAIInstFilesPre
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW MonkeyAIShowUpdateProgress
!macroend

!macro customInstall
  Push "files-installed scope=$installMode directory=$INSTDIR"
  Call MonkeyAIInstallLog
  ${If} $MonkeyAIVisibleUpdate == "1"
    !insertmacro MUI_HEADER_TEXT "$MonkeyAIUpdateTitle" "$MonkeyAIVerifyingText"
  ${EndIf}
  Call MonkeyAIVerifyPayload
  ${If} $MonkeyAIFailure != ""
    Push "verification-failed path=$MonkeyAIFailure"
    Call MonkeyAIInstallLog
    MessageBox MB_OK|MB_ICONSTOP "$MonkeyAIFailureText$\r$\n$MonkeyAIFailure$\r$\n$\r$\nLog: $MonkeyAILogPath" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  StrCpy $MonkeyAIValidated "1"
  Push "payload-verified"
  Call MonkeyAIInstallLog
  Call MonkeyAIShowUpdateComplete
!macroend

; --- 普通安装保留完成页；主动更新在校验成功后启动一次并跳过完成页 ---
!macro customFinishPage
  !ifndef HIDE_RUN_AFTER_FINISH
    Function MonkeyAIStartFromFinish
      ${If} ${isUpdated}
        StrCpy $1 "--updated"
      ${Else}
        StrCpy $1 ""
      ${EndIf}
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
    FunctionEnd
    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION MonkeyAIStartFromFinish
  !endif
  !define MUI_PAGE_CUSTOMFUNCTION_PRE MonkeyAIUpdateFinish
  !insertmacro MUI_PAGE_FINISH
!macroend

!endif

!macro customHeader
  !insertmacro MonkeyAILangStrings
  !ifndef BUILD_UNINSTALLER
  Function MonkeyAIInstFilesPre
    ${IfNot} ${isUpdated}
      !ifdef MONKEYAI_ORIGINAL_INSTFILES_PRE
        Call "${MONKEYAI_ORIGINAL_INSTFILES_PRE}"
      !endif
    ${EndIf}
  FunctionEnd

  Function .onInstFailed
    Push "install-failed"
    Call MonkeyAIInstallLog
    SetErrorLevel 2
  FunctionEnd

  Function MonkeyAIInitInstallLog
    Push $0
    Push $1
    System::Call 'kernel32::GetTickCount() i.r0'
    StrCpy $MonkeyAIStarted $0
    ; 日志放在现有 updater 缓存中。Shell 上下文恢复到实际安装范围。
    SetShellVarContext current
    ${GetParent} "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}" $0
    CreateDirectory "$0"
    StrCpy $MonkeyAILogPath "$0\install.log"
    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
    ClearErrors
    FileOpen $1 "$MonkeyAILogPath" w
    ${IfNot} ${Errors}
      FileWriteWord $1 65279
      FileClose $1
    ${EndIf}
    StrCpy $MonkeyAIUpdateTitle "Updating $(monkeyaiName)"
    StrCpy $MonkeyAIUpdateSubtitle "The app will open automatically when the update is complete. Please wait."
    StrCpy $MonkeyAIVerifyingText "Checking the installed files..."
    StrCpy $MonkeyAICompleteTitle "Update complete"
    StrCpy $MonkeyAIStartingText "Starting $(monkeyaiName)..."
    StrCpy $MonkeyAIFailureText "Installation is incomplete. An application file is missing, empty, or unreadable. Please run the installer again."
    StrCpy $MonkeyAILaunchFailureText "The update is installed, but the app could not be opened. Please start it from the shortcut."
    IntOp $0 $LANGUAGE & 0x3ff
    ${If} $0 == 4
      StrCpy $MonkeyAIUpdateTitle "正在更新$(monkeyaiName)"
      StrCpy $MonkeyAIUpdateSubtitle "更新完成后将自动打开应用，请稍候。"
      StrCpy $MonkeyAIVerifyingText "正在检查安装文件…"
      StrCpy $MonkeyAICompleteTitle "更新完成"
      StrCpy $MonkeyAIStartingText "正在启动$(monkeyaiName)…"
      StrCpy $MonkeyAIFailureText "安装未完成：应用文件缺失、为空或暂时无法读取。请重新运行安装包。"
      StrCpy $MonkeyAILaunchFailureText "更新已安装，但无法自动打开应用。请通过快捷方式启动。"
    ${EndIf}
    Push "begin requested-progress=$MonkeyAIVisibleUpdate scope=$installMode directory=$INSTDIR"
    Call MonkeyAIInstallLog
    ClearErrors
    Pop $1
    Pop $0
  FunctionEnd

  ; 安装日志独立于已退出的主程序；耗时从安装初始化计起，UTF-16 保留中文路径。
  Function MonkeyAIInstallLog
    Exch $0
    Push $1
    Push $2
    Push $3
    Push $4
    StrCpy $4 "0"
    ${If} ${Errors}
      StrCpy $4 "1"
    ${EndIf}
    System::Call 'kernel32::GetTickCount() i.r2'
    IntOp $2 $2 - $MonkeyAIStarted
    ${StdUtils.Time} $3
    ClearErrors
    FileOpen $1 "$MonkeyAILogPath" a
    ${IfNot} ${Errors}
      FileSeek $1 0 END
      FileWriteUTF16LE $1 "$3 +$2ms [${VERSION}] $0$\r$\n"
      FileClose $1
    ${EndIf}
    ; 日志失败不能改写调用方的错误状态；成功打开的句柄始终关闭。
    ${If} $4 == "1"
      SetErrors
    ${Else}
      ClearErrors
    ${EndIf}
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  Function MonkeyAIShowUpdateProgress
    ${If} $MonkeyAIVisibleUpdate != "1"
      Return
    ${EndIf}
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    Push $5
    Push $6
    !insertmacro MUI_HEADER_TEXT "$MonkeyAIUpdateTitle" "$MonkeyAIUpdateSubtitle"
    ; NSIS 会持续向原控件发送 PBM_SETPOS，不能把原控件改成 marquee。
    ; 在同一位置创建独立控件；原控件仍接收引擎消息，随页面一起销毁。
    StrCpy $0 $mui.InstFilesPage.ProgressBar
    System::Alloc 16
    Pop $1
    ${If} $1 != 0
      System::Call 'user32::GetWindowRect(p r0, p r1) i.r2'
      ${If} $2 != 0
        System::Call 'user32::MapWindowPoints(p 0, p $mui.InstFilesPage, p r1, i 2) i'
        System::Call '*$1(i .r2, i .r3, i .r4, i .r5)'
        IntOp $4 $4 - $2
        IntOp $5 $5 - $3
        System::Call 'kernel32::GetModuleHandleW(p 0) p.r6'
        System::Call 'user32::CreateWindowExW(i 0, w "msctls_progress32", w "", i ${MONKEYAI_MARQUEE_STYLE}, i r2, i r3, i r4, i r5, p $mui.InstFilesPage, p ${MONKEYAI_MARQUEE_ID}, p r6, p 0) p.r2'
      ${EndIf}
      System::Free $1
      ${If} $2 != 0
        ShowWindow $0 ${SW_HIDE}
        SendMessage $2 ${MONKEYAI_PBM_SETMARQUEE} 1 30
        Push "progress-visible marquee=1"
      ${Else}
        Push "progress-visible marquee=0"
      ${EndIf}
    ${Else}
      Push "progress-visible marquee=0"
    ${EndIf}
    Call MonkeyAIInstallLog
    Pop $6
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; --- 完成反馈：仅在安装和文件校验成功后显示，随后沿用完成页的单次启动入口 ---
  Function MonkeyAIShowUpdateComplete
    ${If} $MonkeyAIVisibleUpdate != "1"
      Return
    ${EndIf}
    Push $0
    Push $1
    Push $2
    !insertmacro MUI_HEADER_TEXT "$MonkeyAICompleteTitle" "$MonkeyAIStartingText"
    GetDlgItem $0 $mui.InstFilesPage ${MONKEYAI_MARQUEE_ID}
    ${If} $0 != 0
      ; 先停止动画并移除 marquee 样式，再设置确定进度；不能向 marquee 发送 PBM_SETPOS。
      SendMessage $0 ${MONKEYAI_PBM_SETMARQUEE} 0 0
      System::Call 'user32::GetWindowLongW(p r0, i ${GWL_STYLE}) i.r1'
      IntOp $2 ${MONKEYAI_PBS_MARQUEE} ~
      IntOp $1 $1 & $2
      System::Call 'user32::SetWindowLongW(p r0, i ${GWL_STYLE}, i r1) i'
    ${Else}
      StrCpy $0 $mui.InstFilesPage.ProgressBar
    ${EndIf}
    SendMessage $0 ${PBM_SETRANGE32} 0 100
    SendMessage $0 ${PBM_SETPOS} 100 0
    Push "update-complete"
    Call MonkeyAIInstallLog
    ; 此函数在安装工作线程执行；停留供用户读完提示，界面线程继续响应和绘制。
    Sleep ${MONKEYAI_COMPLETE_DISPLAY_MS}
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  Function MonkeyAICheckFile
    Exch $0
    Push $1
    Push $2
    ${If} $MonkeyAIFailure == ""
      ClearErrors
      FileOpen $1 "$INSTDIR\$0" r
      ${If} ${Errors}
        StrCpy $MonkeyAIFailure "$INSTDIR\$0"
      ${Else}
        FileReadByte $1 $2
        ${If} ${Errors}
          StrCpy $MonkeyAIFailure "$INSTDIR\$0"
        ${EndIf}
        FileClose $1
      ${EndIf}
    ${EndIf}
    ClearErrors
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  Function MonkeyAIVerifyPayload
    StrCpy $MonkeyAIFailure ""
    Push "${APP_EXECUTABLE_FILENAME}"
    Call MonkeyAICheckFile
    Push "resources\app.asar"
    Call MonkeyAICheckFile
    Push "resources\web\index.html"
    Call MonkeyAICheckFile
    Push "resources\web\assets\${MONKEYAI_ENTRY_SCRIPT}"
    Call MonkeyAICheckFile
    Push "resources\web\assets\${MONKEYAI_ENTRY_STYLE}"
    Call MonkeyAICheckFile
  FunctionEnd

  Function MonkeyAIUpdateFinish
    ${If} $MonkeyAIVisibleUpdate != "1"
      Return
    ${EndIf}
    ${If} $MonkeyAIValidated == "1"
    ${AndIf} $MonkeyAILaunched != "1"
      StrCpy $MonkeyAILaunched "1"
      ; 直接启动本次安装的可执行文件；仍由 StdUtils 交回桌面用户，避免继承管理员权限。
      ${StdUtils.ExecShellAsUser} $0 "$appExe" "open" "--updated"
      Push "launch-result=$0"
      Call MonkeyAIInstallLog
      ${If} $0 != "ok"
      ${AndIf} $0 != "fallback"
        MessageBox MB_OK|MB_ICONEXCLAMATION "$MonkeyAILaunchFailureText$\r$\n$\r$\nLog: $MonkeyAILogPath"
      ${EndIf}
    ${EndIf}
    Abort
  FunctionEnd
  !endif
!macroend

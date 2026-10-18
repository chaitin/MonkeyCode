; [INPUT]: 依赖共享 windows-branding.nsh、installer-payload-defines.mjs 生成的版本与哈希、electron-builder 升级标志、安装范围、
;          上游的进程检查与卸载结果钩子、MUI/Win32 控件与 Web 构建入口。
; [OUTPUT]: 主动更新显示活动进度和关闭、移除、复制、检查各阶段的文案，校验后填满并短暂显示完成，再自动启动；后台更新静默；
;           旧版卸载程序运行后失败即中止（启动不了时照上游继续），卸载完旧版后还原客户端换过的临时目录；
;           装上的 exe 文件版本或 app.asar 与本次构建不符时重新解压一次，仍不符就报错退出、不启动；
;           各阶段写进 install.log；按安装器语言提供产品名 LangString。
; [POS]: Windows NSIS 扩展；复用上游卸载、解压、复制及提权，不复制安装流程；快捷方式和卸载条目的名字交给上游按 LangString 处理。
; [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md

; --- 产品名按安装器语言：electron-builder.yml 的 nsis.shortcutName / uninstallDisplayName 引用 $(monkeyaiName)，
; 上游据此建、改、删快捷方式并把名字记进注册表 ShortcutName，升级、换语言、卸载都走它自己的逻辑，这里不另写一套。
; LangString 要在语言表装载之后定义：customHeader 在 addLangs 之后插入，安装器和卸载程序两边都有。
; -WX 下打包的每种语言都得有一条（installer-fixtures.test.mjs 核对与 electron-builder 的语言表一致）。
; exe、安装目录、卸载程序文件名仍是 ${PRODUCT_NAME}。
!include "${__FILEDIR__}/windows-branding.nsh"

; --- 定义了 customCheckAppRunning 之后，上游（allowOnlyOneInstallerInstance.nsh）不再引入 getProcessInfo.nsh、不再声明 $pid，
; 而下面包进来的上游检查仍要用它们；安装器和卸载程序两边都在这里补上 ---
!include "getProcessInfo.nsh"
Var pid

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

; --- 本次构建的 exe 版本与 app.asar 哈希：编译期由脚本从本架构的应用目录算出，安装后核对装上的文件来自同一次构建。
; 应用目录由 7z 包所在的输出目录推出（多架构安装器只核对版本）；找不到或版本对不上时脚本失败，打包随之中止 ---
!tempfile MONKEYAI_PAYLOAD_DEFINES
!define MONKEYAI_PAYLOAD_ARGS ""
!ifdef APP_BUILD_DIR
  !define /redef MONKEYAI_PAYLOAD_ARGS `${MONKEYAI_PAYLOAD_ARGS} "--app-dir=${APP_BUILD_DIR}"`
!endif
!ifdef APP_64
  !define /redef MONKEYAI_PAYLOAD_ARGS `${MONKEYAI_PAYLOAD_ARGS} "--x64=${APP_64}"`
!endif
!ifdef APP_ARM64
  !define /redef MONKEYAI_PAYLOAD_ARGS `${MONKEYAI_PAYLOAD_ARGS} "--arm64=${APP_ARM64}"`
!endif
!ifdef APP_32
  !define /redef MONKEYAI_PAYLOAD_ARGS `${MONKEYAI_PAYLOAD_ARGS} "--ia32=${APP_32}"`
!endif
; 期望的 exe 版本从本次构建的 exe 里读：带预发布后缀的版本号，electron-builder 写进 exe 的不是字面上的三段
!ifdef PRODUCT_FILENAME
  !define /redef MONKEYAI_PAYLOAD_ARGS `${MONKEYAI_PAYLOAD_ARGS} "--exe=${PRODUCT_FILENAME}.exe"`
!endif
!system `node "${__FILEDIR__}/installer-payload-defines.mjs" "--version=${VERSION}" "--out=${MONKEYAI_PAYLOAD_DEFINES}"${MONKEYAI_PAYLOAD_ARGS}` = 0
!include "${MONKEYAI_PAYLOAD_DEFINES}"
!delfile "${MONKEYAI_PAYLOAD_DEFINES}"
!undef MONKEYAI_PAYLOAD_DEFINES
!undef MONKEYAI_PAYLOAD_ARGS
!ifdef MONKEYAI_SKIP_EXE_VERSION
  !define MONKEYAI_VERSION_LOG "skipped"
!else
  !define MONKEYAI_VERSION_LOG "${MONKEYAI_EXPECTED_VERSION}"
!endif
!ifdef MONKEYAI_PAYLOAD_UNKNOWN
  !define MONKEYAI_ASAR_LOG "skipped"
!else
  !define MONKEYAI_ASAR_LOG "ok"
!endif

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
Var MonkeyAIIdentityFailure
Var MonkeyAIClosingText
Var MonkeyAIRemovingText
Var MonkeyAICopyingText
Var MonkeyAIRepairingText
Var MonkeyAIUninstallFailedText
Var MonkeyAIIdentityFailedText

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

; --- 旧版本卸载的结果：上游定义了这个钩子就只插入它并直接返回，日志、中止都由这里负责。
; 卸载程序运行了却失败（文件被占用时它会把挪走的文件放回去并返回非零）：中止，不往旧文件上覆盖。
; 卸载程序根本启动不了（被隔离、被删、被策略拦下）：照上游继续，否则这个目录永远更新、重装、卸载不了；
; 覆盖后的 exe 版本与 app.asar 由 customInstall 核对 ---
!macro customUnInstallCheck
  Push $5
  ${If} ${Errors}
    StrCpy $5 "launch-failed"
  ${ElseIf} $R0 != 0
    StrCpy $5 "exit=$R0"
  ${Else}
    StrCpy $5 "ok"
  ${EndIf}
  Push "uninstall-old-version scope=$rootKey_uninstallResult result=$5"
  Call MonkeyAIInstallLog
  ${If} $5 != "ok"
  ${AndIf} $5 != "launch-failed"
    MessageBox MB_OK|MB_ICONSTOP "$MonkeyAIUninstallFailedText$\r$\n$\r$\nInstaller: $EXEPATH$\r$\nLog: $MonkeyAILogPath" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  ${If} $MonkeyAIVisibleUpdate == "1"
    !insertmacro MUI_HEADER_TEXT "$MonkeyAIUpdateTitle" "$MonkeyAICopyingText"
  ${EndIf}
  Pop $5
!macroend

!macro customUnInstallCheckCurrentUser
  !insertmacro customUnInstallCheck
!macroend

; --- 装上的 exe 或 app.asar 与本次构建不符（旧进程占着 exe、复制落到了非原子的覆盖）：结束安装目录里残留的进程，
; 从 $PLUGINSDIR 里的 7z 包重新解压一次再核对。内置压缩器或 zip 包没有可重解的包，只记一笔 ---
!macro MonkeyAIRepairPayload
  !ifdef APP_BUILD_DIR | ZIP_COMPRESSION
    Push "identity-mismatch kind=$MonkeyAIIdentityFailure repair=unavailable"
    Call MonkeyAIInstallLog
  !else
    Push "identity-mismatch kind=$MonkeyAIIdentityFailure repair=extract"
    Call MonkeyAIInstallLog
    ${If} $MonkeyAIVisibleUpdate == "1"
      !insertmacro MUI_HEADER_TEXT "$MonkeyAIUpdateTitle" "$MonkeyAIRepairingText"
    ${EndIf}
    ; 提权后的内层实例没跑过上游的进程检查，$pid 与 PowerShell 探测结果都没有：不查杀，只重解
    ${IfNot} ${UAC_IsInnerInstance}
      !insertmacro KILL_PROCESS "${APP_EXECUTABLE_FILENAME}" 1
    ${EndIf}
    Sleep 2000
    SetOutPath $INSTDIR
    Nsis7z::Extract "$PLUGINSDIR\app-$packageArch.${COMPRESSION_METHOD}"
    Call MonkeyAIVerifyIdentity
    ${If} $MonkeyAIIdentityFailure == ""
      Push "repair-succeeded"
    ${Else}
      Push "repair-failed kind=$MonkeyAIIdentityFailure"
    ${EndIf}
    Call MonkeyAIInstallLog
  !endif
!macroend

!macro customInstall
  ; 所有卸载都已做完：之后打开的应用不该再继承为卸载换过的临时目录
  Call MonkeyAIRestoreTemp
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
  Call MonkeyAIVerifyIdentity
  ${If} $MonkeyAIIdentityFailure != ""
    !insertmacro MonkeyAIRepairPayload
  ${EndIf}
  ${If} $MonkeyAIIdentityFailure != ""
    ; 混着新旧文件的程序启动即被 asar 完整性校验拒绝：报错退出，不启动
    Push "identity-failed kind=$MonkeyAIIdentityFailure"
    Call MonkeyAIInstallLog
    MessageBox MB_OK|MB_ICONSTOP "$MonkeyAIIdentityFailedText$\r$\n$\r$\nInstaller: $EXEPATH$\r$\nLog: $MonkeyAILogPath" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  Push "identity-verified version=${MONKEYAI_VERSION_LOG} asar=${MONKEYAI_ASAR_LOG}"
  Call MonkeyAIInstallLog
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

; --- 关闭旧版本：包一层上游检查（PowerShell 探测、按安装目录查杀照旧），前后写日志、换阶段文案。
; 卸载程序的 un.checkAppRunning 也插入这里，只有上游检查本身 ---
!macro customCheckAppRunning
  !ifndef BUILD_UNINSTALLER
    ${If} $MonkeyAIVisibleUpdate == "1"
      !insertmacro MUI_HEADER_TEXT "$MonkeyAIUpdateTitle" "$MonkeyAIClosingText"
    ${EndIf}
    Push "closing-old-version"
    Call MonkeyAIInstallLog
  !endif
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
  !ifndef BUILD_UNINSTALLER
    Push "old-version-closed powershell=$IsPowerShellAvailable"
    Call MonkeyAIInstallLog
    ${If} $MonkeyAIVisibleUpdate == "1"
      !insertmacro MUI_HEADER_TEXT "$MonkeyAIUpdateTitle" "$MonkeyAIRemovingText"
    ${EndIf}
  !endif
!macroend

!macro customHeader
  !insertmacro MonkeyAILangStrings "MonkeyAI" "百智办公"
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
    StrCpy $MonkeyAIClosingText "Closing the previous version..."
    StrCpy $MonkeyAIRemovingText "Removing the previous version's files..."
    StrCpy $MonkeyAICopyingText "Copying the new files..."
    StrCpy $MonkeyAIRepairingText "Some files were not replaced. Copying them again..."
    StrCpy $MonkeyAIUninstallFailedText "The previous version could not be removed, so the update was not installed. Close $(monkeyaiName) and run the installer again."
    StrCpy $MonkeyAIIdentityFailedText "Installation is incomplete: some files are still from the previous version. End $(monkeyaiName) in Task Manager, then run the installer again."
    IntOp $0 $LANGUAGE & 0x3ff
    ${If} $0 == 4
      StrCpy $MonkeyAIUpdateTitle "正在更新$(monkeyaiName)"
      StrCpy $MonkeyAIUpdateSubtitle "更新完成后将自动打开应用，请稍候。"
      StrCpy $MonkeyAIVerifyingText "正在检查安装文件…"
      StrCpy $MonkeyAICompleteTitle "更新完成"
      StrCpy $MonkeyAIStartingText "正在启动$(monkeyaiName)…"
      StrCpy $MonkeyAIFailureText "安装未完成：应用文件缺失、为空或暂时无法读取。请重新运行安装包。"
      StrCpy $MonkeyAILaunchFailureText "更新已安装，但无法自动打开应用。请通过快捷方式启动。"
      StrCpy $MonkeyAIClosingText "正在关闭旧版本…"
      StrCpy $MonkeyAIRemovingText "正在移除旧版本的文件…"
      StrCpy $MonkeyAICopyingText "正在复制新文件…"
      StrCpy $MonkeyAIRepairingText "有文件没能替换，正在重新复制…"
      StrCpy $MonkeyAIUninstallFailedText "旧版本没能移除，更新没有安装。请关闭$(monkeyaiName)后重新运行安装包。"
      StrCpy $MonkeyAIIdentityFailedText "安装未完成：部分文件仍是旧版本。请在任务管理器中结束$(monkeyaiName)后重新运行安装包。"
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

  ; 客户端为了让卸载旧版的改名留在同一个卷上，把 TMP、TEMP 换到了安装目录旁边，原值放在 MONKEYAI_RESTORE_* 里（update-temp.ts）。
  ; 卸载做完后还原本进程的环境：安装器之后打开的应用（找不到桌面外壳时直接启动）不再继承那个目录。
  ; $TEMP 与 $PLUGINSDIR 在启动时已经定下，改环境不影响它们
  Function MonkeyAIRestoreTemp
    Push $0
    Push $1
    StrCpy $1 ""
    ClearErrors
    ReadEnvStr $0 MONKEYAI_RESTORE_TMP
    ${IfNot} ${Errors}
    ${AndIf} $0 != ""
      System::Call 'kernel32::SetEnvironmentVariableW(w "TMP", w r0) i'
      System::Call 'kernel32::SetEnvironmentVariableW(w "MONKEYAI_RESTORE_TMP", p 0) i'
      StrCpy $1 "TMP"
    ${EndIf}
    ClearErrors
    ReadEnvStr $0 MONKEYAI_RESTORE_TEMP
    ${IfNot} ${Errors}
    ${AndIf} $0 != ""
      System::Call 'kernel32::SetEnvironmentVariableW(w "TEMP", w r0) i'
      System::Call 'kernel32::SetEnvironmentVariableW(w "MONKEYAI_RESTORE_TEMP", p 0) i'
      ${If} $1 == ""
        StrCpy $1 "TEMP"
      ${Else}
        StrCpy $1 "$1,TEMP"
      ${EndIf}
    ${EndIf}
    ${If} $1 != ""
      Push "temp-restored names=$1"
      Call MonkeyAIInstallLog
    ${EndIf}
    ClearErrors
    Pop $1
    Pop $0
  FunctionEnd

  ; 装上的 exe 文件版本与 app.asar 的 SHA-256 都要等于编译期从本次构建记下的值。混着新旧文件的安装（旧 exe 被占着没换掉、
  ; asar 换了一半）启动时会被 Electron 的 asar 完整性校验拒绝，只查文件在不在拦不住它
  Function MonkeyAIVerifyIdentity
    Push $0
    Push $1
    Push $2
    Push $3
    StrCpy $MonkeyAIIdentityFailure ""
    !ifndef MONKEYAI_SKIP_EXE_VERSION
      ClearErrors
      GetDLLVersion "$INSTDIR\${APP_EXECUTABLE_FILENAME}" $0 $1
      ${If} ${Errors}
        StrCpy $MonkeyAIIdentityFailure "exe-version unreadable"
      ${Else}
        ; 从 exe 读出期望值时比较全部四段，按版本号推出时只比较前三段（掩码去掉构建号）
        IntOp $2 $1 & ${MONKEYAI_EXPECTED_VERSION_LS_MASK}
        ${If} $0 <> ${MONKEYAI_EXPECTED_VERSION_MS}
        ${OrIf} $2 <> ${MONKEYAI_EXPECTED_VERSION_LS}
          IntOp $3 $0 >> 16
          IntOp $3 $3 & 0xFFFF
          IntOp $0 $0 & 0xFFFF
          IntOp $2 $1 >> 16
          IntOp $2 $2 & 0xFFFF
          IntOp $1 $1 & 0xFFFF
          StrCpy $MonkeyAIIdentityFailure "exe-version $3.$0.$2.$1"
        ${EndIf}
      ${EndIf}
    !endif
    !ifndef MONKEYAI_PAYLOAD_UNKNOWN
      ${If} $MonkeyAIIdentityFailure == ""
        ${StdUtils.HashFile} $0 "SHA2-256" "$INSTDIR\resources\app.asar"
        ${If} $0 != "${MONKEYAI_ASAR_SHA256}"
          StrCpy $MonkeyAIIdentityFailure "asar-hash $0"
        ${EndIf}
      ${EndIf}
    !endif
    ClearErrors
    Pop $3
    Pop $2
    Pop $1
    Pop $0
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

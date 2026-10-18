; [INPUT]: 依赖 $INSTDIR、NSIS 启动时定下的 $TEMP、${PRODUCT_NAME}，以及 kernel32 的目录句柄与最终路径查询。
; [OUTPUT]: 提供 MonkeyAIUpdateTempRedirect、MonkeyAIUpdateTempRestore：更新时安装目录与临时目录不在同一个卷上，
;           把本进程的 TMP、TEMP 换到安装目录旁边，之后启动的旧版卸载程序继承它，挪旧文件是同卷改名；
;           所有卸载做完后还原，收拾卸载程序留下的条目，目录空了就删。结果写进 $MonkeyAIUpdateTempResult 供调用方记日志。
; [POS]: 现代版与 Legacy 安装器共用（docs/WINDOWS-UPDATE-HARDENING-PLAN.md 第 4.1 与第 10 节）；只在安装器里展开。
;        MONKEYAI_UPDATE_TEMP_FORCE_REDIRECT 只给烟测：同一个卷上也换，正式打包从不定义。
; [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md

!ifndef MONKEYAI_UPDATE_TEMP_INCLUDED
!define MONKEYAI_UPDATE_TEMP_INCLUDED
!ifndef BUILD_UNINSTALLER
!include LogicLib.nsh
!include FileFunc.nsh

; 旧版卸载程序（un.atomicRMDir）把安装目录里的每个条目改名挪进 $PLUGINSDIR\old-install。$PLUGINSDIR 在它继承的 TMP 下：
; 跨卷时改名退化成复制加删除，被占用的旧 exe 删不掉也报成功，留在原地，随后装上的新文件与它混在一起。
; 换到安装目录旁边，卸载程序的 $PLUGINSDIR 与安装目录同卷，改名才重新是原子的。本安装器自己的 $TEMP、$PLUGINSDIR
; 启动时就定了，不受影响；之后启动的子进程（旧版卸载程序、进程检查用的 PowerShell）继承新值。
;
; 挪过去的路径比原路径长：<临时目录>\nsXXXX.tmp（11）\old-install（12）再接相对路径。不能超过 MAX_PATH - 1，
; 目录还要给 8.3 文件名留 12 个字符（CreateDirectory 的限制）；超了改名失败，卸载程序回滚并返回失败，更新每次都装不上。
!define MONKEYAI_UPDATE_TEMP_RENAME_EXTRA 23
!define MONKEYAI_UPDATE_TEMP_PATH_LIMIT 259
!define MONKEYAI_UPDATE_TEMP_DIRECTORY_RESERVE 12
; 卷的 GUID 路径 \\?\Volume{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}\ 的长度
!define MONKEYAI_UPDATE_TEMP_VOLUME_LENGTH 49
; 环境变量原本没有：| 不会出现在路径里
!define MONKEYAI_UPDATE_TEMP_UNSET "|"

Var MonkeyAIUpdateTempDir
Var MonkeyAIUpdateTempResult
Var MonkeyAIUpdateTempTMP
Var MonkeyAIUpdateTempTEMP

; 目录的最终路径：flags 为 1 时是卷 GUID 形式（网络位置没有，失败），为 0 时是盘符形式；解开目录联接与挂载点。失败返回空。
; 用法：Push 路径、Push flags、Call、Pop 结果
Function MonkeyAIFinalPath
  Exch $1
  Exch
  Exch $0
  Push $2
  Push $3
  ; FILE_READ_ATTRIBUTES，共享读写删，OPEN_EXISTING，FILE_FLAG_BACKUP_SEMANTICS（目录句柄要它）
  System::Call 'kernel32::CreateFileW(w r0, i 0x80, i 7, p 0, i 3, i 0x02000000, p 0) p.r2'
  StrCpy $0 ""
  ${If} $2 <> -1
  ${AndIf} $2 <> 0
    System::Call 'kernel32::GetFinalPathNameByHandleW(p r2, w .r3, i ${NSIS_MAX_STRLEN}, i r1) i.r1'
    System::Call 'kernel32::CloseHandle(p r2)'
    ${If} $1 > 0
    ${AndIf} $1 < ${NSIS_MAX_STRLEN}
      StrCpy $0 $3
    ${EndIf}
  ${EndIf}
  Pop $3
  Pop $2
  Exch
  Pop $1
  Exch $0
FunctionEnd

; 路径所在卷的 GUID 路径；查不到（网络位置、路径不存在）返回空。用法：Push 路径、Call、Pop 结果
Function MonkeyAIVolumeOf
  Exch $0
  Push $1
  Push $0
  Push 1
  Call MonkeyAIFinalPath
  Pop $0
  StrCpy $1 $0 11
  ${If} $1 == "\\?\Volume{"
    StrCpy $0 $0 ${MONKEYAI_UPDATE_TEMP_VOLUME_LENGTH}
  ${Else}
    StrCpy $0 ""
  ${EndIf}
  Pop $1
  Exch $0
FunctionEnd

; 安装目录里最长的相对路径（含开头的反斜杠），目录多算 MONKEYAI_UPDATE_TEMP_DIRECTORY_RESERVE。
; 用法：Push 相对目录（根目录传空串）、Call、Pop 结果
Function MonkeyAILongestEntry
  Exch $0
  Push $1
  Push $2
  Push $3
  Push $4
  StrCpy $3 0
  ClearErrors
  FindFirst $1 $2 "$INSTDIR$0\*.*"
  ${DoWhile} $2 != ""
    ${If} $2 != "."
    ${AndIf} $2 != ".."
      StrLen $4 "$0\$2"
      ${If} ${FileExists} "$INSTDIR$0\$2\*.*"
        IntOp $4 $4 + ${MONKEYAI_UPDATE_TEMP_DIRECTORY_RESERVE}
        ${If} $4 > $3
          StrCpy $3 $4
        ${EndIf}
        Push "$0\$2"
        Call MonkeyAILongestEntry
        Pop $4
      ${EndIf}
      ${If} $4 > $3
        StrCpy $3 $4
      ${EndIf}
    ${EndIf}
    FindNext $1 $2
  ${Loop}
  ${If} $1 != ""
    FindClose $1
  ${EndIf}
  ClearErrors
  StrCpy $0 $3
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; 只删 NSIS 自己命名的条目：ns*.tmp 是 $PLUGINSDIR（被占用的旧 exe 挪进去后删不掉就留在这里），
; ~nsu*.tmp 是不带 _?= 运行时卸载程序复制自己的目录。仍被占用的留到下次。用法：Push 目录、Call
Function MonkeyAISweepUpdateTemp
  Exch $0
  Push $1
  Push $2
  Push $3
  Push $4
  ClearErrors
  FindFirst $1 $2 "$0\*.tmp"
  ${DoWhile} $2 != ""
    ; 通配符也按 8.3 短名匹配：长名自己再核对一遍
    StrCpy $3 $2 2
    StrCpy $4 $2 4
    ${If} $3 == "ns"
    ${OrIf} $4 == "~nsu"
      StrCpy $3 $2 "" -4
      ${If} $3 == ".tmp"
        RMDir /r "$0\$2"
        Delete "$0\$2"
      ${EndIf}
    ${EndIf}
    FindNext $1 $2
  ${Loop}
  ${If} $1 != ""
    FindClose $1
  ${EndIf}
  ClearErrors
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; 更新时、启动旧版卸载程序之前调用；重复调用不再换。换不了就沿用系统临时目录（之前的行为），由调用方核对装上的文件
Function MonkeyAIUpdateTempRedirect
  ${If} $MonkeyAIUpdateTempDir != ""
    Return
  ${EndIf}
  Push $0
  Push $1
  Push $2
  Push $3
  ; 卷按 GUID 比较：网络位置取不到 GUID，不换；序列号相同的克隆盘 GUID 不同
  Push $INSTDIR
  Call MonkeyAIVolumeOf
  Pop $0
  Push $TEMP
  Call MonkeyAIVolumeOf
  Pop $1
  ${If} $0 == ""
  ${OrIf} $1 == ""
    StrCpy $MonkeyAIUpdateTempResult "skipped reason=unknown-volume"
    Goto done
  ${EndIf}
  !ifndef MONKEYAI_UPDATE_TEMP_FORCE_REDIRECT
    ${If} $0 == $1
      StrCpy $MonkeyAIUpdateTempResult "skipped reason=same-volume"
      Goto done
    ${EndIf}
  !endif
  ; 安装目录经过目录联接时，挪文件发生在它真正所在的卷上：放到真实位置旁边，不放进安装目录里（会被一起挪走）
  Push $INSTDIR
  Push 0
  Call MonkeyAIFinalPath
  Pop $2
  StrCpy $3 $2 4
  ${If} $3 != "\\?\"
    StrCpy $MonkeyAIUpdateTempResult "skipped reason=unknown-path"
    Goto done
  ${EndIf}
  StrCpy $2 $2 "" 4
  StrCpy $3 $2 4
  ${If} $3 == "UNC\"
    StrCpy $MonkeyAIUpdateTempResult "skipped reason=unknown-volume"
    Goto done
  ${EndIf}
  ${GetParent} $2 $3
  ${If} $3 == ""
    StrCpy $MonkeyAIUpdateTempResult "skipped reason=unknown-path"
    Goto done
  ${EndIf}
  ; 下划线开头、带产品名：不以安装目录开头，现代版与 Legacy 装在同一个父目录时互不干扰
  StrCpy $3 "$3\_${PRODUCT_NAME}-update-temp"
  Push ""
  Call MonkeyAILongestEntry
  Pop $1
  StrLen $2 $3
  IntOp $2 $2 + ${MONKEYAI_UPDATE_TEMP_RENAME_EXTRA}
  IntOp $2 $2 + $1
  ${If} $2 > ${MONKEYAI_UPDATE_TEMP_PATH_LIMIT}
    StrCpy $MonkeyAIUpdateTempResult "skipped reason=path-too-long length=$2"
    Goto done
  ${EndIf}
  ClearErrors
  CreateDirectory $3
  ${IfNot} ${FileExists} "$3\*.*"
    StrCpy $MonkeyAIUpdateTempResult "skipped reason=create-failed"
    Goto done
  ${EndIf}
  ; 建出来的目录不在安装目录所在的卷上（挂载点之类）：不换
  Push $3
  Call MonkeyAIVolumeOf
  Pop $1
  ${If} $1 != $0
    RMDir $3
    StrCpy $MonkeyAIUpdateTempResult "skipped reason=volume-mismatch"
    Goto done
  ${EndIf}
  ; 上次更新留下的（当时还被占用的旧 exe）：那些进程早已退出
  Push $3
  Call MonkeyAISweepUpdateTemp
  ClearErrors
  ReadEnvStr $MonkeyAIUpdateTempTMP TMP
  ${If} ${Errors}
    StrCpy $MonkeyAIUpdateTempTMP "${MONKEYAI_UPDATE_TEMP_UNSET}"
  ${EndIf}
  ClearErrors
  ReadEnvStr $MonkeyAIUpdateTempTEMP TEMP
  ${If} ${Errors}
    StrCpy $MonkeyAIUpdateTempTEMP "${MONKEYAI_UPDATE_TEMP_UNSET}"
  ${EndIf}
  ClearErrors
  System::Call 'kernel32::SetEnvironmentVariableW(w "TMP", w r3) i.r1'
  System::Call 'kernel32::SetEnvironmentVariableW(w "TEMP", w r3) i.r2'
  StrCpy $MonkeyAIUpdateTempDir $3
  ${If} $1 = 0
  ${OrIf} $2 = 0
    Call MonkeyAIUpdateTempRestore
    StrCpy $MonkeyAIUpdateTempResult "skipped reason=environment"
    Goto done
  ${EndIf}
  StrCpy $MonkeyAIUpdateTempResult "redirected dir=$3"
  done:
  ClearErrors
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; 所有卸载做完后调用（也可在失败退出前调用）：还原 TMP、TEMP，安装器之后打开的应用不继承那个目录；
; 收拾卸载程序留下的条目，目录空了就删。没换过时结果为空
Function MonkeyAIUpdateTempRestore
  ${If} $MonkeyAIUpdateTempDir == ""
    StrCpy $MonkeyAIUpdateTempResult ""
    Return
  ${EndIf}
  Push $0
  ${If} $MonkeyAIUpdateTempTMP == "${MONKEYAI_UPDATE_TEMP_UNSET}"
    System::Call 'kernel32::SetEnvironmentVariableW(w "TMP", p 0) i'
  ${Else}
    StrCpy $0 $MonkeyAIUpdateTempTMP
    System::Call 'kernel32::SetEnvironmentVariableW(w "TMP", w r0) i'
  ${EndIf}
  ${If} $MonkeyAIUpdateTempTEMP == "${MONKEYAI_UPDATE_TEMP_UNSET}"
    System::Call 'kernel32::SetEnvironmentVariableW(w "TEMP", p 0) i'
  ${Else}
    StrCpy $0 $MonkeyAIUpdateTempTEMP
    System::Call 'kernel32::SetEnvironmentVariableW(w "TEMP", w r0) i'
  ${EndIf}
  Push $MonkeyAIUpdateTempDir
  Call MonkeyAISweepUpdateTemp
  RMDir $MonkeyAIUpdateTempDir
  ${If} ${FileExists} "$MonkeyAIUpdateTempDir\*.*"
    ; 旧进程还占着挪过去的 exe：留到下次更新再收拾
    StrCpy $MonkeyAIUpdateTempResult "restored kept=1"
  ${Else}
    StrCpy $MonkeyAIUpdateTempResult "restored kept=0"
  ${EndIf}
  StrCpy $MonkeyAIUpdateTempDir ""
  ClearErrors
  Pop $0
FunctionEnd

!endif
!endif

; [INPUT]: 依赖 NSIS 已加载的语言表，以及宿主提供的中英文显示名。
; [OUTPUT]: 提供 MonkeyAILangStrings 宏，定义各安装语言的 monkeyaiName。
; [POS]: 现代版与 Legacy 安装器共用的名称映射；在各自 customHeader 中展开，文件名和安装标识由宿主配置决定。
; [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md

!ifndef MONKEYAI_WINDOWS_BRANDING_INCLUDED
!define MONKEYAI_WINDOWS_BRANDING_INCLUDED

; --- 语言覆盖与 electron-builder 的默认语言表一致，缺项会被 -WX 拒绝 ---
!macro MonkeyAILangStrings ENGLISH_NAME CHINESE_NAME
  LangString monkeyaiName ${LANG_ENGLISH} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_GERMAN} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_FRENCH} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_SPANISHINTERNATIONAL} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_SIMPCHINESE} "${CHINESE_NAME}"
  LangString monkeyaiName ${LANG_TRADCHINESE} "${CHINESE_NAME}"
  LangString monkeyaiName ${LANG_JAPANESE} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_KOREAN} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_ITALIAN} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_DUTCH} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_DANISH} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_SWEDISH} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_NORWEGIAN} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_FINNISH} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_RUSSIAN} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_PORTUGUESE} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_PORTUGUESEBR} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_POLISH} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_UKRAINIAN} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_CZECH} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_SLOVAK} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_HUNGARIAN} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_ARABIC} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_TURKISH} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_THAI} "${ENGLISH_NAME}"
  LangString monkeyaiName ${LANG_VIETNAMESE} "${ENGLISH_NAME}"
!macroend

!endif

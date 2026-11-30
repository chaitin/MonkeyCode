; [INPUT]: 依赖 NSIS 已加载的语言表、宿主提供的品牌名和对应安装流程的十语文案宏。
; [OUTPUT]: 提供 MonkeyAILangStrings 宏，为每种安装语言定义品牌名和对应安装文案。
; [POS]: 现代版与 Legacy 安装器共用的系统语言映射；在各自 customHeader 中展开，文件名和安装标识由宿主配置决定。
; [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md

!ifndef MONKEYAI_WINDOWS_BRANDING_INCLUDED
!define MONKEYAI_WINDOWS_BRANDING_INCLUDED

; --- 语言覆盖与 electron-builder 的默认语言表一致，缺项会被 -WX 拒绝 ---
!macro MonkeyAIWindowsLanguage LANGUAGE DISPLAY_NAME COPY
  LangString monkeyaiName ${LANGUAGE} "${DISPLAY_NAME}"
  !ifndef BUILD_UNINSTALLER
    !insertmacro ${COPY} ${LANGUAGE}
  !endif
!macroend

!macro MonkeyAILangStrings ENGLISH_NAME CHINESE_NAME COPY
  !insertmacro MonkeyAIWindowsLanguage ${LANG_ENGLISH} "${ENGLISH_NAME}" ${COPY}_en
  !insertmacro MonkeyAIWindowsLanguage ${LANG_GERMAN} "${ENGLISH_NAME}" ${COPY}_de
  !insertmacro MonkeyAIWindowsLanguage ${LANG_FRENCH} "${ENGLISH_NAME}" ${COPY}_fr
  !insertmacro MonkeyAIWindowsLanguage ${LANG_SPANISHINTERNATIONAL} "${ENGLISH_NAME}" ${COPY}_es
  !insertmacro MonkeyAIWindowsLanguage ${LANG_SIMPCHINESE} "${CHINESE_NAME}" ${COPY}_zh
  !insertmacro MonkeyAIWindowsLanguage ${LANG_TRADCHINESE} "${CHINESE_NAME}" ${COPY}_tw
  !insertmacro MonkeyAIWindowsLanguage ${LANG_JAPANESE} "${ENGLISH_NAME}" ${COPY}_ja
  !insertmacro MonkeyAIWindowsLanguage ${LANG_KOREAN} "${ENGLISH_NAME}" ${COPY}_ko
  !insertmacro MonkeyAIWindowsLanguage ${LANG_ITALIAN} "${ENGLISH_NAME}" ${COPY}_en
  !insertmacro MonkeyAIWindowsLanguage ${LANG_DUTCH} "${ENGLISH_NAME}" ${COPY}_en
  !insertmacro MonkeyAIWindowsLanguage ${LANG_DANISH} "${ENGLISH_NAME}" ${COPY}_en
  !insertmacro MonkeyAIWindowsLanguage ${LANG_SWEDISH} "${ENGLISH_NAME}" ${COPY}_en
  !insertmacro MonkeyAIWindowsLanguage ${LANG_NORWEGIAN} "${ENGLISH_NAME}" ${COPY}_en
  !insertmacro MonkeyAIWindowsLanguage ${LANG_FINNISH} "${ENGLISH_NAME}" ${COPY}_en
  !insertmacro MonkeyAIWindowsLanguage ${LANG_RUSSIAN} "${ENGLISH_NAME}" ${COPY}_ru
  !insertmacro MonkeyAIWindowsLanguage ${LANG_PORTUGUESE} "${ENGLISH_NAME}" ${COPY}_en
  !insertmacro MonkeyAIWindowsLanguage ${LANG_PORTUGUESEBR} "${ENGLISH_NAME}" ${COPY}_en
  !insertmacro MonkeyAIWindowsLanguage ${LANG_POLISH} "${ENGLISH_NAME}" ${COPY}_en
  !insertmacro MonkeyAIWindowsLanguage ${LANG_UKRAINIAN} "${ENGLISH_NAME}" ${COPY}_en
  !insertmacro MonkeyAIWindowsLanguage ${LANG_CZECH} "${ENGLISH_NAME}" ${COPY}_en
  !insertmacro MonkeyAIWindowsLanguage ${LANG_SLOVAK} "${ENGLISH_NAME}" ${COPY}_en
  !insertmacro MonkeyAIWindowsLanguage ${LANG_HUNGARIAN} "${ENGLISH_NAME}" ${COPY}_en
  !insertmacro MonkeyAIWindowsLanguage ${LANG_ARABIC} "${ENGLISH_NAME}" ${COPY}_ar
  !insertmacro MonkeyAIWindowsLanguage ${LANG_TURKISH} "${ENGLISH_NAME}" ${COPY}_en
  !insertmacro MonkeyAIWindowsLanguage ${LANG_THAI} "${ENGLISH_NAME}" ${COPY}_en
  !insertmacro MonkeyAIWindowsLanguage ${LANG_VIETNAMESE} "${ENGLISH_NAME}" ${COPY}_en
!macroend

!endif

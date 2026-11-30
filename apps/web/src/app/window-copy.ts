/**
 * [INPUT]: 对应桌面语言清单与应用窗口的启动、最小化、最大化和还原操作。
 * [OUTPUT]: 提供 windowCopy，供启动失败页和鸿蒙自绘窗口按钮读取。
 * [POS]: 随渲染入口静态加载，语言包或宿主初始化失败时仍可显示恢复入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { DesktopLocale } from '@monkeyai/host-bridge'

export const windowCopy = {
  'zh-CN': {
    startup: "{{app}}无法启动",
    reload: "重新加载",
    minimize: "最小化",
    maximize: "最大化",
    restore: "还原",
    close: "关闭",
  },
  'en-US': {
    startup: "{{app}} could not start",
    reload: "Reload",
    minimize: "Minimize",
    maximize: "Maximize",
    restore: "Restore window",
    close: "Close",
  },
  'zh-TW': {
    startup: "無法啟動{{app}}",
    reload: "重新載入",
    minimize: "最小化",
    maximize: "最大化",
    restore: "還原視窗",
    close: "關閉",
  },
  'ja-JP': {
    startup: "{{app}} を起動できませんでした",
    reload: "再読み込み",
    minimize: "最小化",
    maximize: "最大化",
    restore: "元のサイズに戻す",
    close: "閉じる",
  },
  'ko-KR': {
    startup: "{{app}} 앱을 시작할 수 없습니다",
    reload: "다시 로드",
    minimize: "최소화",
    maximize: "최대화",
    restore: "이전 크기로 복원",
    close: "닫기",
  },
  'es-419': {
    startup: "No se pudo iniciar {{app}}",
    reload: "Volver a cargar",
    minimize: "Minimizar",
    maximize: "Maximizar",
    restore: "Restaurar ventana",
    close: "Cerrar",
  },
  'fr-FR': {
    startup: "Impossible de démarrer {{app}}",
    reload: "Recharger",
    minimize: "Réduire",
    maximize: "Agrandir",
    restore: "Restaurer la fenêtre",
    close: "Fermer",
  },
  'de-DE': {
    startup: "{{app}} konnte nicht gestartet werden",
    reload: "Neu laden",
    minimize: "Minimieren",
    maximize: "Maximieren",
    restore: "Fenster wiederherstellen",
    close: "Schließen",
  },
  'ru-RU': {
    startup: "Не удалось запустить {{app}}",
    reload: "Перезагрузить",
    minimize: "Свернуть",
    maximize: "Развернуть",
    restore: "Восстановить размер окна",
    close: "Закрыть",
  },
  'ar': {
    startup: "تعذّر بدء تشغيل ⁨{{app}}⁩",
    reload: "إعادة التحميل",
    minimize: "تصغير",
    maximize: "تكبير",
    restore: "استعادة حجم النافذة",
    close: "إغلاق",
  },
} satisfies Record<DesktopLocale, Record<'startup' | 'reload' | 'minimize' | 'maximize' | 'restore' | 'close', string>>

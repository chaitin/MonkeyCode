/**
 * [INPUT]: 接收原生界面语言、更新通道可用性及宿主恢复动作。
 * [OUTPUT]: 提供 webPayloadDialog 文案和 createWebPayloadRecovery 恢复策略。
 * [POS]: 主进程的界面恢复策略；合并并发提示，允许再次唤起时重试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { Locale } from './locale'

// --- 原生恢复：不依赖页面 IPC，也不把一次读取失败断言为安装包损坏 ---

export interface PayloadDialog {
  title: string
  message: string
  detail: string
  buttons: string[]
  retryIndex: number
  /** “检查更新”在 buttons 里的下标；更新不可用时为 -1 */
  updateIndex: number
  cancelId: number
}

const TEXT: Record<Locale, { title: string; message: string; recoverable: string; terminal: string; retry: string; update: string; quit: string }> = {
  'zh-TW': {
    title: "無法啟動百智办公",
    message: "暫時無法讀取應用程式的介面檔案。",
    recoverable: "請先重新載入。如果仍無法開啟，請結束後重新啟動，或檢查更新。可從系統匣中的百智办公選單查看更新進度（macOS 請查看選單列）。多次嘗試仍失敗時，請重新下載安裝程式並覆蓋安裝。",
    terminal: "請先重新載入。如果仍無法開啟，請結束後重新啟動。多次嘗試仍失敗時，請重新下載安裝程式並覆蓋安裝。",
    retry: "重新載入",
    update: "檢查更新",
    quit: "結束",
  },
  'ja-JP': {
    title: "MonkeyAI を起動できません",
    message: "画面の表示に必要なファイルを読み込めませんでした。",
    recoverable: "まず再読み込みしてください。開けない場合はアプリを終了して起動し直すか、アップデートを確認してください。更新の進行状況は通知領域（macOS ではメニューバー）の MonkeyAI メニューで確認できます。それでも開けない場合は、インストーラーを再度ダウンロードして再インストールしてください。",
    terminal: "まず再読み込みしてください。開けない場合はアプリを終了して起動し直してください。それでも開けない場合は、インストーラーを再度ダウンロードして再インストールしてください。",
    retry: "再読み込み",
    update: "アップデートを確認",
    quit: "終了",
  },
  'ko-KR': {
    title: "MonkeyAI를 시작할 수 없습니다",
    message: "앱 화면을 표시하는 데 필요한 파일을 읽을 수 없습니다.",
    recoverable: "먼저 다시 로드하세요. 그래도 열리지 않으면 앱을 종료한 후 다시 시작하거나 업데이트를 확인하세요. 업데이트 진행 상황은 시스템 트레이(macOS에서는 메뉴 막대)의 MonkeyAI 메뉴에서 확인할 수 있습니다. 여러 번 시도해도 열리지 않으면 설치 파일을 다시 다운로드해 재설치하세요.",
    terminal: "먼저 다시 로드하세요. 그래도 열리지 않으면 앱을 종료한 후 다시 시작하세요. 여러 번 시도해도 열리지 않으면 설치 파일을 다시 다운로드해 재설치하세요.",
    retry: "다시 로드",
    update: "업데이트 확인",
    quit: "종료",
  },
  'es-419': {
    title: "No se pudo iniciar MonkeyAI",
    message: "No se pudieron leer los archivos de la interfaz de la aplicación.",
    recoverable: "Primero, vuelve a cargar la aplicación. Si no se abre, ciérrala y vuelve a iniciarla o busca actualizaciones. Puedes ver el progreso en el menú de MonkeyAI en el área de notificaciones (en la barra de menús en macOS). Si el problema persiste, vuelve a descargar el instalador y reinstala la aplicación.",
    terminal: "Primero, vuelve a cargar la aplicación. Si no se abre, ciérrala y vuelve a iniciarla. Si el problema persiste, vuelve a descargar el instalador y reinstala la aplicación.",
    retry: "Volver a cargar",
    update: "Buscar actualizaciones",
    quit: "Salir",
  },
  'fr-FR': {
    title: "Impossible de démarrer MonkeyAI",
    message: "Les fichiers de l’interface de l’application sont illisibles pour le moment.",
    recoverable: "Essayez de recharger l’application. Si elle ne s’ouvre toujours pas, quittez-la et relancez-la, ou recherchez des mises à jour. Suivez la progression dans le menu MonkeyAI de la zone de notification (dans la barre des menus sous macOS). Si le problème persiste, téléchargez à nouveau le programme d’installation et réinstallez l’application.",
    terminal: "Essayez de recharger l’application. Si elle ne s’ouvre toujours pas, quittez-la et relancez-la. Si le problème persiste, téléchargez à nouveau le programme d’installation et réinstallez l’application.",
    retry: "Recharger",
    update: "Rechercher des mises à jour",
    quit: "Quitter",
  },
  'de-DE': {
    title: "MonkeyAI kann nicht gestartet werden",
    message: "Die Dateien für die Benutzeroberfläche konnten nicht gelesen werden.",
    recoverable: "Lade die Oberfläche zunächst neu. Falls das nicht hilft, beende die App und starte sie erneut oder suche nach Updates. Den Fortschritt siehst du im MonkeyAI-Menü im Infobereich (unter macOS in der Menüleiste). Falls das Problem weiterhin besteht, lade das Installationsprogramm erneut herunter und installiere die App noch einmal.",
    terminal: "Lade die Oberfläche zunächst neu. Falls das nicht hilft, beende die App und starte sie erneut. Falls das Problem weiterhin besteht, lade das Installationsprogramm erneut herunter und installiere die App noch einmal.",
    retry: "Neu laden",
    update: "Nach Updates suchen",
    quit: "Beenden",
  },
  'ru-RU': {
    title: "Не удалось запустить MonkeyAI",
    message: "Не удалось прочитать файлы интерфейса приложения.",
    recoverable: "Попробуйте перезагрузить интерфейс. Если он не откроется, закройте и снова запустите приложение или проверьте обновления. Ход обновления можно посмотреть в меню MonkeyAI в области уведомлений (в строке меню на macOS). Если проблема повторяется, скачайте установщик ещё раз и переустановите приложение.",
    terminal: "Попробуйте перезагрузить интерфейс. Если он не откроется, закройте и снова запустите приложение. Если проблема повторяется, скачайте установщик ещё раз и переустановите приложение.",
    retry: "Перезагрузить интерфейс",
    update: "Проверить обновления",
    quit: "Выйти",
  },
  'ar': {
    title: "تعذّر بدء تشغيل MonkeyAI",
    message: "تعذّرت قراءة الملفات اللازمة لعرض واجهة التطبيق.",
    recoverable: "جرّب إعادة تحميل الواجهة أولًا. إذا لم تفتح، فأنهِ التطبيق وشغّله مجددًا أو تحقّق من وجود تحديثات. يمكنك متابعة التحديث من قائمة MonkeyAI في منطقة الإعلام (في شريط القوائم على macOS). إذا استمرت المشكلة، فنزّل برنامج التثبيت مجددًا وأعِد تثبيت التطبيق.",
    terminal: "جرّب إعادة تحميل الواجهة أولًا. إذا لم تفتح، فأنهِ التطبيق وشغّله مجددًا. إذا استمرت المشكلة، فنزّل برنامج التثبيت مجددًا وأعِد تثبيت التطبيق.",
    retry: "إعادة التحميل",
    update: "التحقق من وجود تحديثات",
    quit: "إنهاء",
  },
  'zh-CN': {
    title: '百智办公无法启动',
    message: '暂时无法读取应用的界面文件。',
    recoverable: '请先重新加载。若仍无法打开，可退出后重新启动，或检查更新；更新进度显示在系统托盘（macOS 在顶部菜单栏）的百智办公菜单里。多次重试仍失败时，请重新下载安装包并覆盖安装。',
    terminal: '请先重新加载。若仍无法打开，请退出后重新启动。多次重试仍失败时，请重新下载安装包并覆盖安装。',
    retry: '重新加载',
    update: '检查更新',
    quit: '退出',
  },
  'en-US': {
    title: 'MonkeyAI cannot start',
    message: 'The app’s interface files could not be read.',
    recoverable: 'Try reloading first. If the app still cannot open, quit and restart, or check for updates. Update progress appears in the MonkeyAI tray menu (the menu bar on macOS). If repeated attempts fail, download the installer again and reinstall.',
    terminal: 'Try reloading first. If the app still cannot open, quit and restart. If repeated attempts fail, download the installer again and reinstall.',
    retry: 'Reload',
    update: 'Check for Updates',
    quit: 'Quit',
  },
}

export function webPayloadDialog(locale: Locale, canUpdate: boolean): PayloadDialog {
  const text = TEXT[locale]
  const buttons = canUpdate ? [text.retry, text.update, text.quit] : [text.retry, text.quit]
  return {
    title: text.title,
    message: text.message,
    detail: canUpdate ? text.recoverable : text.terminal,
    buttons,
    retryIndex: 0,
    updateIndex: canUpdate ? 1 : -1,
    cancelId: buttons.length - 1,
  }
}

interface PayloadRecoveryActions {
  prompt: () => Promise<'retry' | 'update' | 'quit'>
  reload: () => void
  update: () => void
  quit: () => void
}

export function createWebPayloadRecovery(actions: PayloadRecoveryActions) {
  let failed = false
  let prompting = false
  const retry = (): boolean => {
    if (!failed || prompting) return false
    failed = false
    actions.reload()
    return true
  }
  return {
    retry,
    // Ctrl+R 和程序重载都开始新一轮；成功后的正常唤起不应跳回首页。
    loading: () => { failed = false },
    report: async (): Promise<void> => {
      if (failed) return
      failed = true
      if (prompting) return
      prompting = true
      let action: Awaited<ReturnType<PayloadRecoveryActions['prompt']>>
      try { action = await actions.prompt() } finally { prompting = false }
      if (action === 'retry') retry()
      else if (action === 'update') actions.update()
      else actions.quit()
    },
  }
}

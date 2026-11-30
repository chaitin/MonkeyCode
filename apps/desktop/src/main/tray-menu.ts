/**
 * [INPUT]: 接收语言、宿主动作、更新状态及可选的安全存储指引入口。
 * [OUTPUT]: 生成原生托盘菜单和更新动作的纯数据模板；主动安装的复检与调度期间禁用更新入口。
 * [POS]: 主进程菜单文案与状态映射；入口可在登录失败或 renderer 不可用时使用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { UpdateStatus } from '@monkeyai/host-bridge'
import type { Locale } from './locale'

// 托盘按设备语言重建；进度按该语言的数字和百分号格式呈现。
// 更新项也放在这里：设置页和更新弹窗都在渲染进程，前端产物损坏白屏时它们都不存在，
// 托盘是唯一还能触达更新的地方，所以这条入口不能依赖渲染进程。

interface TrayLabels {
  show: string
  quit: string
  check: string
  checking: string
  download: (version: string) => string
  downloading: (percent: string) => string
  install: (version: string) => string
  installing: string
  secureStorageHelp: string
}

const TRAY_LABELS: Record<Locale, TrayLabels> = {
  'zh-TW': {
    show: '顯示百智办公',
    quit: '結束',
    check: '檢查更新…',
    checking: '正在檢查更新…',
    download: version => `下載更新 ${version}`,
    downloading: percent => `正在下載更新（${percent}）`,
    install: version => `重新啟動並安裝 ${version}`,
    installing: '正在安裝更新…',
    secureStorageHelp: '安全儲存設定…',
  },
  'ja-JP': {
    show: 'MonkeyAI を表示',
    quit: '終了',
    check: 'アップデートを確認…',
    checking: 'アップデートを確認中…',
    download: version => `アップデート ${version} をダウンロード`,
    downloading: percent => `アップデートをダウンロード中（${percent}）`,
    install: version => `再起動して ${version} をインストール`,
    installing: 'アップデートをインストール中…',
    secureStorageHelp: 'セキュアストレージの設定…',
  },
  'ko-KR': {
    show: 'MonkeyAI 표시',
    quit: '종료',
    check: '업데이트 확인…',
    checking: '업데이트 확인 중…',
    download: version => `업데이트 ${version} 다운로드`,
    downloading: percent => `업데이트 다운로드 중(${percent})`,
    install: version => `다시 시작하여 ${version} 설치`,
    installing: '업데이트 설치 중…',
    secureStorageHelp: '보안 저장소 설정…',
  },
  'es-419': {
    show: 'Mostrar MonkeyAI',
    quit: 'Salir',
    check: 'Buscar actualizaciones…',
    checking: 'Buscando actualizaciones…',
    download: version => `Descargar la actualización ${version}`,
    downloading: percent => `Descargando la actualización (${percent})`,
    install: version => `Reiniciar e instalar ${version}`,
    installing: 'Instalando la actualización…',
    secureStorageHelp: 'Configuración del almacenamiento seguro…',
  },
  'fr-FR': {
    show: 'Afficher MonkeyAI',
    quit: 'Quitter',
    check: 'Rechercher des mises à jour…',
    checking: 'Recherche de mises à jour…',
    download: version => `Télécharger la mise à jour ${version}`,
    downloading: percent => `Téléchargement de la mise à jour (${percent})`,
    install: version => `Redémarrer et installer la version ${version}`,
    installing: 'Installation de la mise à jour…',
    secureStorageHelp: 'Paramètres du stockage sécurisé…',
  },
  'de-DE': {
    show: 'MonkeyAI anzeigen',
    quit: 'Beenden',
    check: 'Nach Updates suchen…',
    checking: 'Updates werden gesucht…',
    download: version => `Update ${version} herunterladen`,
    downloading: percent => `Update wird heruntergeladen (${percent})`,
    install: version => `Neu starten und ${version} installieren`,
    installing: 'Update wird installiert…',
    secureStorageHelp: 'Einstellungen für den sicheren Speicher…',
  },
  'ru-RU': {
    show: 'Показать MonkeyAI',
    quit: 'Выйти',
    check: 'Проверить обновления…',
    checking: 'Проверка обновлений…',
    download: version => `Скачать обновление ${version}`,
    downloading: percent => `Скачивание обновления (${percent})`,
    install: version => `Перезапустить и установить ${version}`,
    installing: 'Установка обновления…',
    secureStorageHelp: 'Настройки защищённого хранилища…',
  },
  'ar': {
    show: 'إظهار MonkeyAI',
    quit: 'إنهاء',
    check: 'التحقق من وجود تحديثات…',
    checking: 'جارٍ التحقق من وجود تحديثات…',
    download: version => `تنزيل التحديث ${version}`,
    downloading: percent => `جارٍ تنزيل التحديث (${percent})`,
    install: version => `إعادة التشغيل وتثبيت ${version}`,
    installing: 'جارٍ تثبيت التحديث…',
    secureStorageHelp: 'إعدادات التخزين الآمن…',
  },
  'zh-CN': {
    show: '显示百智办公',
    quit: '退出',
    check: '检查更新…',
    checking: '正在检查更新…',
    download: version => `下载更新 ${version}`,
    downloading: percent => `正在下载更新 ${percent}`,
    install: version => `重启并安装 ${version}`,
    installing: '正在安装更新…',
    secureStorageHelp: '安全存储设置…',
  },
  'en-US': {
    show: 'Show MonkeyAI',
    quit: 'Quit',
    check: 'Check for Updates…',
    checking: 'Checking for Updates…',
    download: version => `Download Update ${version}`,
    downloading: percent => `Downloading Update ${percent}`,
    install: version => `Restart and Install ${version}`,
    installing: 'Installing Update…',
    secureStorageHelp: 'Secure Storage Settings…',
  },
}

export interface TrayActions {
  show(): void
  quit(): void
  checkUpdate(): void
  downloadUpdate(): void
  installUpdate(): void
  secureStorageHelp?(): void
}

export interface TrayItem {
  label?: string
  type?: 'separator'
  enabled?: boolean
  click?: () => void
}

/** 当前更新状态对应的托盘项；更新不可用（未配置 / 不支持）时不显示这一项 */
export function trayUpdateItem(locale: Locale, actions: TrayActions, status?: UpdateStatus): TrayItem | null {
  if (!status || status.state === 'unsupported' || status.state === 'unconfigured') return null
  const labels = TRAY_LABELS[locale]
  const version = status.version ?? ''
  if (status.installPending) return { label: labels.installing, enabled: false }
  switch (status.state) {
    case 'checking':
      return { label: labels.checking, enabled: false }
    // 下载入口要的是“这个版本还能下”，跳过和稍后提醒都由 canDownload 反映
    case 'available':
      return status.canDownload && version ? { label: labels.download(version), click: actions.downloadUpdate } : { label: labels.check, click: actions.checkUpdate }
    case 'downloading': {
      const fraction = (status.progress?.percent ?? 0) / 100
      const percent = fraction.toLocaleString(locale, { style: 'percent' })
      return { label: labels.downloading(percent), enabled: false }
    }
    case 'downloaded':
      return version ? { label: labels.install(version), click: actions.installUpdate } : { label: labels.check, click: actions.checkUpdate }
    case 'installing':
      return { label: labels.installing, enabled: false }
    default:
      return { label: labels.check, click: actions.checkUpdate }
  }
}

/**
 * Menu.buildFromTemplate 的模板；纯数据，便于测试。
 *
 * `quitInMenu` 为 false 时不放「退出」项：鸿蒙的状态栏托盘由系统在应用菜单之后
 * 自动追加一个「退出」（走 TrayExitResponse，仍然会经过应用的退出流程），
 * 我们自己再放一个就出现两个「退出」。
 */
export function trayMenuTemplate(locale: Locale, actions: TrayActions, status?: UpdateStatus, quitInMenu = true): TrayItem[] {
  const labels = TRAY_LABELS[locale]
  const update = trayUpdateItem(locale, actions, status)
  return [
    { label: labels.show, click: actions.show },
    ...(update ? [{ type: 'separator' as const }, update] : []),
    ...(actions.secureStorageHelp ? [{ label: labels.secureStorageHelp, click: actions.secureStorageHelp }] : []),
    ...(quitInMenu ? [{ type: 'separator' as const }, { label: labels.quit, click: actions.quit }] : []),
  ]
}

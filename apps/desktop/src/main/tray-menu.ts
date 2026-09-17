import type { UpdateStatus } from '@monkeyai/host-bridge'
import type { Locale } from './locale'

// 托盘菜单文案：主进程没有 i18n 库，中英两套按当前语言取，语言变化时重建菜单。
// 更新项也放在这里：设置页和更新弹窗都在渲染进程，前端产物损坏白屏时它们都不存在，
// 托盘是唯一还能触达更新的地方，所以这条入口不能依赖渲染进程。

interface TrayLabels {
  show: string
  quit: string
  check: string
  checking: string
  download: (version: string) => string
  downloading: (percent: number) => string
  install: (version: string) => string
  installing: string
}

const TRAY_LABELS: Record<Locale, TrayLabels> = {
  'zh-CN': {
    show: '显示 MonkeyAI',
    quit: '退出',
    check: '检查更新…',
    checking: '正在检查更新…',
    download: version => `下载更新 ${version}`,
    downloading: percent => `正在下载更新 ${percent}%`,
    install: version => `重启并安装 ${version}`,
    installing: '正在安装更新…',
  },
  'en-US': {
    show: 'Show MonkeyAI',
    quit: 'Quit',
    check: 'Check for Updates…',
    checking: 'Checking for Updates…',
    download: version => `Download Update ${version}`,
    downloading: percent => `Downloading Update ${percent}%`,
    install: version => `Restart and Install ${version}`,
    installing: 'Installing Update…',
  },
}

export interface TrayActions {
  show(): void
  quit(): void
  checkUpdate(): void
  downloadUpdate(): void
  installUpdate(): void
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
  switch (status.state) {
    case 'checking':
      return { label: labels.checking, enabled: false }
    // 下载入口要的是“这个版本还能下”，跳过和稍后提醒都由 canDownload 反映
    case 'available':
      return status.canDownload && version ? { label: labels.download(version), click: actions.downloadUpdate } : { label: labels.check, click: actions.checkUpdate }
    case 'downloading':
      return { label: labels.downloading(Math.round(status.progress?.percent ?? 0)), enabled: false }
    case 'downloaded':
      return version ? { label: labels.install(version), click: actions.installUpdate } : { label: labels.check, click: actions.checkUpdate }
    case 'installing':
      return { label: labels.installing, enabled: false }
    default:
      return { label: labels.check, click: actions.checkUpdate }
  }
}

/** Menu.buildFromTemplate 的模板；纯数据，便于测试 */
export function trayMenuTemplate(locale: Locale, actions: TrayActions, status?: UpdateStatus): TrayItem[] {
  const labels = TRAY_LABELS[locale]
  const update = trayUpdateItem(locale, actions, status)
  return [
    { label: labels.show, click: actions.show },
    ...(update ? [{ type: 'separator' as const }, update] : []),
    { type: 'separator' },
    { label: labels.quit, click: actions.quit },
  ]
}

/**
 * [INPUT]: 接收原生界面语言和更新通道可用性。
 * [OUTPUT]: 生成界面产物缺失时的对话框文案与按钮索引。
 * [POS]: 主进程的启动恢复文案；不依赖损坏或缺失的 Web 产物。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { Locale } from './locale'

// 前端产物缺失时的原生兜底对话框文案。渲染进程起不来，设置页和更新弹窗都不存在，
// 这个对话框和托盘菜单是仅有的两个出口，所以文案要把托盘那条路指出来。

export interface PayloadDialog {
  title: string
  message: string
  detail: string
  buttons: string[]
  /** “检查更新”在 buttons 里的下标；更新不可用时为 -1，此时只剩退出 */
  updateIndex: number
  cancelId: number
}

const TEXT: Record<Locale, { title: string; message: string; recoverable: string; terminal: string; update: string; quit: string }> = {
  'zh-CN': {
    title: 'MonkeyAI 无法启动',
    message: '应用的界面文件缺失，窗口只会显示空白。',
    recoverable: '这份安装包不完整。可以立即检查更新，装上修复版本；下载和安装的进度显示在系统托盘（macOS 在顶部菜单栏）的 MonkeyAI 菜单里。也可以退出后重新下载安装包。',
    terminal: '这份安装包不完整，请重新下载安装包并覆盖安装。',
    update: '检查更新',
    quit: '退出',
  },
  'en-US': {
    title: 'MonkeyAI cannot start',
    message: 'The app’s interface files are missing, so the window stays blank.',
    recoverable: 'This installation is incomplete. You can check for an update to install a fixed version; download and install progress appears in the MonkeyAI tray menu (the menu bar on macOS). You can also quit and download the installer again.',
    terminal: 'This installation is incomplete. Please download the installer again and reinstall.',
    update: 'Check for Updates',
    quit: 'Quit',
  },
}

export function webPayloadDialog(locale: Locale, canUpdate: boolean): PayloadDialog {
  const text = TEXT[locale]
  const buttons = canUpdate ? [text.update, text.quit] : [text.quit]
  return {
    title: text.title,
    message: text.message,
    detail: canUpdate ? text.recoverable : text.terminal,
    buttons,
    updateIndex: canUpdate ? 0 : -1,
    cancelId: buttons.length - 1,
  }
}

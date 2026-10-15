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
  'zh-CN': {
    title: 'MonkeyAI 无法启动',
    message: '暂时无法读取应用的界面文件。',
    recoverable: '请先重新加载。若仍无法打开，可退出后重新启动，或检查更新；更新进度显示在系统托盘（macOS 在顶部菜单栏）的 MonkeyAI 菜单里。多次重试仍失败时，请重新下载安装包并覆盖安装。',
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

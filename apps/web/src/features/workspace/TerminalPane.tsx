/**
 * [INPUT]: 依赖宿主 terminal、延迟加载的 xterm、主题和剪贴板快捷键。
 * [OUTPUT]: 提供TerminalPane，连接会话终端、回放输出并同步输入与尺寸。
 * [POS]: workspace 终端入口；卸载时解除附着，终端进程由宿主保持。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { RefreshIcon } from '@hugeicons/core-free-icons'
import type { ITheme, Terminal } from '@xterm/xterm'
import { Button } from '@monkeyai/ui/components/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuTrigger } from '@monkeyai/ui/components/context-menu'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { browserUrl, type TerminalEvent, type TerminalState, type WorkspaceScope } from '@monkeyai/host-bridge'
import { host } from '@/services/host'
import { useIsDark } from '@/shared/theme/ThemeProvider'
import { useWorkspacePanel } from './store'
import { terminalShortcut, terminalShortcutLabel, type TerminalClipboardAction } from './terminal-clipboard'
import '@xterm/xterm/css/xterm.css'

// 选区颜色跟随主题：xterm 默认是 30% 的白色，叠在浅色背景上看不出选中了什么
function terminalTheme(dark: boolean): ITheme {
  return dark
    ? { background: '#151515', foreground: '#ddd', cursor: '#ddd', selectionBackground: 'rgba(221, 221, 221, 0.28)', selectionInactiveBackground: 'rgba(221, 221, 221, 0.16)' }
    : { background: '#fcfcfc', foreground: '#252525', cursor: '#252525', selectionBackground: 'rgba(37, 37, 37, 0.18)', selectionInactiveBackground: 'rgba(37, 37, 37, 0.1)' }
}

/** 快捷键和右键菜单共用。粘贴经 term.paste 走 xterm 自己的换行归一和括号粘贴处理。 */
function clipboardAction(term: Terminal, action: TerminalClipboardAction | 'clear'): void {
  switch (action) {
    case 'copy':
      if (term.hasSelection()) void navigator.clipboard.writeText(term.getSelection()).catch(() => {})
      return
    case 'paste':
      void navigator.clipboard.readText().then((text) => { if (text) term.paste(text) }).catch(() => {})
      return
    case 'selectAll':
      term.selectAll()
      return
    case 'clear':
      term.clear()
  }
}

export function TerminalPane({ scope, active }: { scope: WorkspaceScope; active: boolean }) {
  const { t } = useTranslation()
  const container = useRef<HTMLDivElement>(null)
  const current = useRef<TerminalState | null>(null)
  const [state, setState] = useState<TerminalState | null>(null)
  const [error, setError] = useState(false)
  const [revision, setRevision] = useState(0)
  const [visible, setVisible] = useState(document.visibilityState !== 'hidden')
  const [hasSelection, setHasSelection] = useState(false)
  const dark = useIsDark()
  const theme = useRef(dark)
  const terminal = useRef<Terminal | null>(null)
  useEffect(() => {
    const change = () => setVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', change)
    return () => document.removeEventListener('visibilitychange', change)
  }, [])
  useEffect(() => {
    theme.current = dark
    if (terminal.current) terminal.current.options.theme = terminalTheme(dark)
  }, [dark])
  useEffect(() => {
    if (!active || !visible || !container.current) return
    if (!host.terminal || host.kind !== 'electron') {
      setError(true)
      return
    }
    let disposed = false,
      ready = false,
      id: string | null = null,
      sequence = 0
    const attachmentId = crypto.randomUUID()
    const queued: TerminalEvent[] = []
    const cleanup: (() => void)[] = []
    setState(null)
    setError(false)
    current.current = null
    const openLink = (url: string) => {
      try {
        useWorkspacePanel.getState().browse(scope, browserUrl(url))
      } catch {
        /* 不打开终端输出中的非网页协议 */
      }
    }
    const apply = (event: TerminalEvent) => {
      if (!terminal.current || event.id !== id || event.sequence <= sequence) return
      sequence = event.sequence
      if (event.data)
        terminal.current.write(event.data, () => {
          if (!disposed && id) void host.terminal.acknowledge(scope, id, event.sequence).catch(() => {})
        })
      if (event.exitCode !== undefined) {
        terminal.current.options.disableStdin = true
        setState((previous) => (previous ? { ...previous, running: false, exitCode: event.exitCode } : previous))
      }
    }
    cleanup.push(
      host.terminal.onData((event) => {
        if (event.accountId !== scope.accountId || event.sessionId !== scope.sessionId) return
        if (ready) apply(event)
        else queued.push(event)
      }),
    )
    void Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit'), import('@xterm/addon-web-links')])
      .then(async ([xterm, fitModule, links]) => {
        if (disposed || !container.current) return
        const term = new xterm.Terminal({
          fontFamily: 'Menlo, Consolas, monospace',
          // 终端自己画字，同样读不了 CSS 变量：12 对应 --text-xs
          fontSize: 12,
          lineHeight: 1.25,
          scrollback: 5000,
          cursorBlink: true,
          // vim、htop 之类接管了鼠标的程序里，按住 Option 拖动仍然可以选中文字
          macOptionClickForcesSelection: true,
          theme: terminalTheme(theme.current),
          linkHandler: { activate: (_event, url) => openLink(url) },
        })
        terminal.current = term
        // 复制、粘贴不交给系统菜单：Windows / Linux 没有对应的原生快捷键，macOS 也不依赖应用菜单是否存在
        term.attachCustomKeyEventHandler((event) => {
          const action = terminalShortcut(event, host.platform, term.hasSelection())
          if (!action) return true
          event.preventDefault()
          clipboardAction(term, action)
          return false
        })
        const fit = new fitModule.FitAddon()
        term.loadAddon(fit)
        term.loadAddon(new links.WebLinksAddon((_event, url) => openLink(url)))
        term.open(container.current)
        fit.fit()
        const resize = new ResizeObserver(() => {
          if (disposed || !container.current?.clientWidth || !container.current.clientHeight) return
          fit.fit()
          if (id) void host.terminal.resize(scope, id, term.cols, term.rows).catch(() => {})
        })
        resize.observe(container.current)
        cleanup.push(
          () => resize.disconnect(),
          () => {
            term.dispose()
            if (terminal.current === term) terminal.current = null
          },
        )
        const input = term.onData((data) => {
          if (!ready || !id) return
          for (let start = 0; start < data.length; start += 16384)
            void host.terminal.write(scope, id, data.slice(start, start + 16384)).catch(() => {
              if (!disposed) setError(true)
            })
        })
        const title = term.onTitleChange((value) => {
          if (disposed) return
          setState((previous) => previous ? { ...previous, title: value || current.current?.title || previous.title } : previous)
        })
        cleanup.push(() => input.dispose(), () => title.dispose())
        const opened = await host.terminal.open(scope, term.cols, term.rows, attachmentId)
        id = opened.id
        if (disposed) {
          void host.terminal.detach(scope, opened.id, attachmentId).catch(() => {})
          return
        }
        current.current = opened
        setState(opened)
        sequence = opened.sequence
        term.options.disableStdin = !opened.running
        term.write(opened.output, () => {
          if (disposed) return
          ready = true
          for (const event of queued.splice(0)) apply(event)
          term.focus()
        })
      })
      .catch(() => {
        if (!disposed) setError(true)
      })
    return () => {
      disposed = true
      ready = false
      for (const dispose of cleanup) dispose()
      if (id) void host.terminal.detach(scope, id, attachmentId).catch(() => {})
    }
  }, [scope.accountId, scope.sessionId, active, visible, revision])
  const restart = async () => {
    try {
      if (current.current) await host.terminal.close(scope, current.current.id)
      setRevision((value) => value + 1)
    } catch {
      setError(true)
    }
  }
  const act = (action: TerminalClipboardAction | 'clear') => {
    if (terminal.current) clipboardAction(terminal.current, action)
  }
  const menuItem = (action: TerminalClipboardAction, disabled: boolean) => (
    <ContextMenuItem disabled={disabled} onClick={() => act(action)}>
      {t('workspace.terminal.' + action)}
      <ContextMenuShortcut>{terminalShortcutLabel(action, host.platform)}</ContextMenuShortcut>
    </ContextMenuItem>
  )
  return (
    <div className="workspace-terminal" data-dark={dark || undefined}>
      <div className="workspace-pane-toolbar">
        <span title={state?.title}><bdi>{state?.title || t('workspace.tabs.terminal')}</bdi></span>
        <Button variant="ghost" size="icon-xs" title={t('workspace.terminal.restart')} aria-label={t('workspace.terminal.restart')} onClick={() => void restart()}>
          <HugeiconsIcon icon={RefreshIcon} size={13} />
        </Button>
      </div>
      {/* Electron 没有默认右键菜单；xterm 自己会在右键时选中光标下的词，所以打开时再读一次选区 */}
      <ContextMenu
        onOpenChange={(open) => { if (open) setHasSelection(terminal.current?.hasSelection() ?? false) }}
        onOpenChangeComplete={(open) => { if (!open) terminal.current?.focus() }}
      >
        <ContextMenuTrigger ref={container} className="workspace-terminal-screen" />
        <ContextMenuContent>
          {menuItem('copy', !hasSelection)}
          {menuItem('paste', !state?.running)}
          <ContextMenuSeparator />
          {menuItem('selectAll', !state)}
          <ContextMenuItem disabled={!state} onClick={() => act('clear')}>{t('workspace.terminal.clear')}</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {error && (
        <div className="workspace-terminal-notice" role="alert">
          {t('workspace.terminal.error')}
          <Button variant="ghost" size="xs" onClick={() => void restart()}>
            {t('session.retry')}
          </Button>
        </div>
      )}
      {!state && !error && active && (
        <div className="workspace-terminal-notice">
          <Spinner className="size-3" />
          {t('workspace.terminal.starting')}
        </div>
      )}
      {state && !state.running && (
        <div className="workspace-terminal-notice">
          {t('workspace.terminal.exited', { code: state.exitCode ?? 0 })}
          <Button variant="ghost" size="xs" onClick={() => void restart()}>
            {t('workspace.terminal.new')}
          </Button>
        </div>
      )}
    </div>
  )
}

/**
 * [INPUT]: 依赖终端服务、xterm 显示器、主题、剪贴板和独立的宿主错误提示。
 * [OUTPUT]: 提供本机与远程终端界面、输入接管、明确新建/结束及恢复提示；浅色字符层使用白底，与面板一致。
 * [POS]: workspace 终端显示入口；隐藏只解除附着，进程由目标 runtime 持有。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import type { ITheme, Terminal } from '@xterm/xterm'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { browserUrl } from '@monkeyai/host-bridge'
import { Button } from '@monkeyai/ui/components/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuTrigger } from '@monkeyai/ui/components/context-menu'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { clientTerminals } from '@/services/terminal/index.ts'
import { host } from '@/services/host'
import { friendlyError } from '@/shared/errors'
import { notifyError } from '@/shared/notify-error'
import { useIsDark } from '@/shared/theme/ThemeProvider'
import { useWorkspacePanel } from './store'
import { terminalShortcut, terminalShortcutLabel, type TerminalClipboardAction, type TerminalKeyAction } from './terminal-clipboard'
import { createTerminalDisplay, type WorkspaceTerminalDisplay } from './terminal-display'
import { TerminalListDialog } from './TerminalListDialog'
import '@xterm/xterm/css/xterm.css'

// 选区颜色跟随主题：xterm 默认是 30% 的白色，叠在浅色背景上看不出选中了什么
function terminalTheme(dark: boolean, wallpaper: boolean): ITheme {
  const background = wallpaper ? 'transparent' : dark ? '#151515' : '#ffffff'
  return dark
    ? { background, foreground: '#ddd', cursor: '#ddd', selectionBackground: 'rgba(221, 221, 221, 0.28)', selectionInactiveBackground: 'rgba(221, 221, 221, 0.16)' }
    : { background, foreground: '#252525', cursor: '#252525', selectionBackground: 'rgba(37, 37, 37, 0.18)', selectionInactiveBackground: 'rgba(37, 37, 37, 0.1)' }
}

function useWallpaper() {
  return useSyncExternalStore(
    onChange => {
      if (typeof MutationObserver === 'undefined') return () => {}
      const observer = new MutationObserver(onChange)
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-custom-background'] })
      return () => observer.disconnect()
    },
    () => document.documentElement.hasAttribute('data-custom-background'),
    () => false,
  )
}

/** 快捷键和右键菜单共用。粘贴经 term.paste 走 xterm 自己的换行归一和括号粘贴处理。 */
function clipboardAction(term: Terminal, action: TerminalKeyAction): void {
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
  const entry = useMemo(() => clientTerminals.session(scope), [scope.accountId, scope.sessionId])
  const state = useSyncExternalStore(entry.subscribe, entry.snapshot)
  const support = useSyncExternalStore(clientTerminals.subscribe, clientTerminals.snapshot)
  const container = useRef<HTMLDivElement>(null)
  const display = useRef<WorkspaceTerminalDisplay | null>(null)
  const dark = useIsDark()
  const wallpaper = useWallpaper()
  const theme = useRef({ dark, wallpaper }); theme.current = { dark, wallpaper }
  const [visible, setVisible] = useState(document.visibilityState !== 'hidden')
  const [hasSelection, setHasSelection] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  const [linkNotice, setLinkNotice] = useState<string | null>(null)
  const [endRequested, setEndRequested] = useState(false)
  const [shellTitle, setShellTitle] = useState('')
  const focused = useRef(false)
  useEffect(() => { if (state.activeLimitReached) setListOpen(true) }, [state.activeLimitReached])
  useEffect(() => {
    const changed = () => setVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', changed)
    return () => document.removeEventListener('visibilitychange', changed)
  }, [])
  useEffect(() => { display.current?.theme(terminalTheme(dark, wallpaper)) }, [dark, wallpaper])
  useEffect(() => {
    if (!active || !visible || !support || !container.current) return
    let disposed = false
    let observer: ResizeObserver | null = null
    let resizeTimer: ReturnType<typeof setTimeout> | null = null
    let releaseKeys: (() => void) | null = null
    let releaseTitle: (() => void) | null = null
    const openLink = (text: string) => {
      try {
        const url = new URL(browserUrl(text))
        if (entry.remote && (['localhost', '0.0.0.0', '[::1]', '[::]'].includes(url.hostname) || url.hostname.endsWith('.localhost') || /^127(?:\.\d{1,3}){3}$/.test(url.hostname))) { setLinkNotice(url.href); return }
        if (entry.remote) { void host.openExternal(url.href).catch(error => notifyError(error)); return }
        useWorkspacePanel.getState().browse(scope, url.href)
      } catch { /* 终端链接只接受网页地址。 */ }
    }
    const mount = async () => {
      const cached = entry.display as WorkspaceTerminalDisplay | null
      const current = cached ?? await createTerminalDisplay({ theme: terminalTheme(theme.current.dark, theme.current.wallpaper), input: data => entry.input(data), link: openLink })
      if (disposed || !container.current) { if (!cached) current.dispose(); return }
      display.current = current
      focused.current = false
      setShellTitle(current.title)
      releaseTitle = current.subscribeTitle(() => setShellTitle(current.title))
      current.link(openLink)
      current.theme(terminalTheme(theme.current.dark, theme.current.wallpaper)); current.mount(container.current)
      current.terminal.attachCustomKeyEventHandler(event => {
        const action = terminalShortcut(event, host.platform, current.terminal.hasSelection())
        if (!action) return true
        if (action === 'paste' && !entry.snapshot().controlling) return false
        event.preventDefault(); clipboardAction(current.terminal, action); return false
      })
      releaseKeys = () => current.terminal.attachCustomKeyEventHandler(() => true)
      entry.show(current)
      observer = new ResizeObserver(() => {
        if (resizeTimer) clearTimeout(resizeTimer)
        resizeTimer = setTimeout(() => {
          const size = current.measure(), info = entry.snapshot().info
          if (!disposed && size && info && (size.cols !== info.cols || size.rows !== info.rows)) entry.resize(size)
        }, 100)
      })
      observer.observe(container.current)
    }
    void mount().catch(error => entry.report(error))
    return () => {
      disposed = true; observer?.disconnect(); releaseKeys?.(); releaseTitle?.()
      if (resizeTimer) clearTimeout(resizeTimer)
      if (display.current) display.current.element.remove()
      display.current = null; entry.hide()
    }
  }, [entry, active, visible, support?.runtimeInstanceId])
  useEffect(() => {
    const current = display.current
    if (!current) return
    current.terminal.options.disableStdin = !state.controlling
    if (state.phase === 'ready' && !focused.current) { current.terminal.focus(); focused.current = true }
    if (state.controlling) {
      const size = current.measure()
      if (size && state.info && (size.cols !== state.info.cols || size.rows !== state.info.rows)) entry.resize(size)
    }
  }, [entry, state.phase, state.controlling, state.info?.cols, state.info?.rows])
  const run = (action: Promise<unknown>) => { void action.catch(error => entry.report(error)) }
  const create = () => run(entry.create(display.current?.measure() ?? { cols: 80, rows: 24 }))
  const terminal = display.current?.terminal
  const clearShortcut = terminalShortcutLabel('clear', host.platform)
  const act = (action: TerminalKeyAction) => { if (terminal && (action !== 'paste' || state.controlling)) clipboardAction(terminal, action) }
  const menuItem = (action: TerminalClipboardAction, disabled: boolean) => (
    <ContextMenuItem disabled={disabled} onClick={() => act(action)}>
      {t('workspace.terminal.' + action)}<ContextMenuShortcut>{terminalShortcutLabel(action, host.platform)}</ContextMenuShortcut>
    </ContextMenuItem>
  )
  const ended = state.info && ['empty', 'exited', 'closed', 'failed'].includes(state.info.state)
  const failure = state.error || state.info?.lastError
  const busy = state.phase === 'loading' || state.phase === 'connecting' || state.info?.state === 'starting'
  return (
    <div className="workspace-terminal" data-dark={dark || undefined}>
      <div className="workspace-pane-toolbar gap-2">
        <span className="min-w-0 truncate" title={shellTitle || state.info?.shell}><bdi>{shellTitle || state.info?.shell || t('workspace.tabs.terminal')}</bdi></span>
        {state.phase === 'ready' && !ended && <span className="text-xs text-muted-foreground">{t(state.controlling ? 'workspace.terminal.controlling' : 'workspace.terminal.observing')}</span>}
        <div className="ml-auto flex items-center gap-1">
          {!state.controlling && state.phase === 'ready' && state.info?.state === 'running' && <Button variant="ghost" size="xs" onClick={() => entry.claim()}>{t('workspace.terminal.claim')}</Button>}
          <Button variant="ghost" size="xs" disabled={!support} onClick={() => setListOpen(true)}>{t('workspace.terminal.running')}</Button>
          {state.info && ['starting', 'running'].includes(state.info.state) && <Button variant="ghost" size="xs" onClick={() => setEndRequested(true)}>{t('workspace.terminal.end')}</Button>}
        </div>
      </div>
      <ContextMenu onOpenChange={open => { if (open) setHasSelection(display.current?.terminal.hasSelection() ?? false) }} onOpenChangeComplete={open => { if (!open) display.current?.terminal.focus() }}>
        <ContextMenuTrigger ref={container} className="workspace-terminal-screen" />
        <ContextMenuContent>
          {menuItem('copy', !hasSelection)}{menuItem('paste', !state.controlling)}<ContextMenuSeparator />
          {menuItem('selectAll', !state.info)}
          <ContextMenuItem disabled={!state.info} onClick={() => act('clear')}>{t('workspace.terminal.clear')}{clearShortcut && <ContextMenuShortcut>{clearShortcut}</ContextMenuShortcut>}</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {!support && <p className="workspace-terminal-notice" role="status">{t('errors.codes.terminal_unavailable')}</p>}
      {busy && <div className="workspace-terminal-notice"><Spinner className="size-3" />{t('workspace.terminal.starting')}</div>}
      {state.info?.outputTruncated && <p className="workspace-terminal-notice" role="status">{t('workspace.terminal.outputTruncated')}</p>}
      {state.inputUnknown && <div className="workspace-terminal-notice" role="alert">{t('workspace.terminal.inputUnknown')}<Button variant="ghost" size="xs" onClick={() => entry.acknowledgeInput()}>{t('workspace.terminal.continueInput')}</Button></div>}
      {state.historyLost && <div className="workspace-terminal-notice" role="alert">{t('errors.codes.terminal_history_lost')}<Button variant="ghost" size="xs" onClick={() => run(entry.recentOutput())}>{t('workspace.terminal.recent')}</Button></div>}
      {failure && !state.historyLost && <div className="workspace-terminal-notice" role="alert">{friendlyError(failure, t)}{!state.stale && !ended && <Button variant="ghost" size="xs" onClick={() => run(entry.resume())}>{t('workspace.terminal.reconnect')}</Button>}</div>}
      {ended && state.info && state.info.firstSeq > state.info.lastSeq && state.info.lastSeq > 0 && <p className="workspace-terminal-notice" role="status">{t('workspace.terminal.outputUnavailable')}</p>}
      {support && (ended || state.stale) && !busy && <div className="workspace-terminal-notice">
        {!failure && !state.stale && state.info && state.info.state !== 'empty' && (state.info.exitCode === undefined ? t('workspace.terminal.ended') : t('workspace.terminal.exited', { code: state.info.exitCode }))}
        <Button variant="ghost" size="xs" disabled={state.info?.deleting} onClick={create}>{t('workspace.terminal.new')}</Button>
      </div>}
      {state.info?.state === 'closing' && <div className="workspace-terminal-notice">{t('workspace.terminal.closing')}<Button variant="ghost" size="xs" onClick={() => run(entry.end())}>{t('workspace.terminal.end')}</Button></div>}
      {linkNotice && <div className="workspace-terminal-notice">{t('workspace.terminal.remoteLink')}<Button variant="ghost" size="xs" onClick={() => void navigator.clipboard.writeText(linkNotice).catch(error => notifyError(error))}>{t('workspace.terminal.copy')}</Button></div>}
      {endRequested && <div className="workspace-terminal-notice" role="alert">{t('workspace.terminal.endHint')}<Button size="xs" variant="ghost" onClick={() => { setEndRequested(false); run(entry.end()) }}>{t('workspace.terminal.end')}</Button><Button size="xs" variant="ghost" onClick={() => setEndRequested(false)}>{t('common.cancel')}</Button></div>}
      <TerminalListDialog open={listOpen} onOpenChange={setListOpen} />
    </div>
  )
}

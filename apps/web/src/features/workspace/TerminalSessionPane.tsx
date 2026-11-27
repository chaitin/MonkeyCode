/**
 * [INPUT]: 依赖独立终端槽位、xterm 显示器、主题、剪贴板和宿主错误提示。
 * [OUTPUT]: 提供单个终端的字符显示、剪贴板与异常恢复；壁纸和磨砂灰由面板铺底，字符层使用 xterm 可解析的透明色值；本机链接显式展开浏览器面板，标签和生命周期入口由 TerminalPane 统一提供。
 * [POS]: workspace 单个终端显示器；隐藏只解除附着，进程由目标 runtime 持有。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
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
import type { TerminalSession } from '@/services/terminal/client'
import '@xterm/xterm/css/xterm.css'

// 选区颜色跟随主题：xterm 默认是 30% 的白色，叠在浅色背景上看不出选中了什么
export function terminalTheme(dark: boolean, transparent: boolean): ITheme {
  // xterm 的命名色解析拒绝透明色；显式 RGBA 才不会回退到黑底。
  const background = transparent ? '#00000000' : dark ? '#151515' : '#ffffff'
  return dark
    ? { background, foreground: '#ddd', cursor: '#ddd', selectionBackground: 'rgba(221, 221, 221, 0.28)', selectionInactiveBackground: 'rgba(221, 221, 221, 0.16)' }
    : { background, foreground: '#252525', cursor: '#252525', selectionBackground: 'rgba(37, 37, 37, 0.18)', selectionInactiveBackground: 'rgba(37, 37, 37, 0.1)' }
}

function useTransparentTerminal() {
  return useSyncExternalStore(
    onChange => {
      if (typeof MutationObserver === 'undefined') return () => {}
      const observer = new MutationObserver(onChange)
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-custom-background', 'data-theme'] })
      return () => observer.disconnect()
    },
    () => document.documentElement.matches('[data-custom-background], [data-theme="textured-gray"]'),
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

export function TerminalSessionPane({ scope, active, entry }: { scope: WorkspaceScope; active: boolean; entry: TerminalSession }) {
  const { t } = useTranslation()
  const state = useSyncExternalStore(entry.subscribe, entry.snapshot)
  const support = useSyncExternalStore(clientTerminals.subscribe, clientTerminals.snapshot)
  const container = useRef<HTMLDivElement>(null)
  const display = useRef<WorkspaceTerminalDisplay | null>(null)
  const dark = useIsDark()
  const transparent = useTransparentTerminal()
  const theme = useRef({ dark, transparent }); theme.current = { dark, transparent }
  const [visible, setVisible] = useState(document.visibilityState !== 'hidden')
  const [hasSelection, setHasSelection] = useState(false)
  const [linkNotice, setLinkNotice] = useState<string | null>(null)
  const focused = useRef(false)
  useEffect(() => {
    const changed = () => setVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', changed)
    return () => document.removeEventListener('visibilitychange', changed)
  }, [])
  useEffect(() => { display.current?.theme(terminalTheme(dark, transparent)) }, [dark, transparent])
  useEffect(() => {
    if (!active || !visible || !support || !container.current) return
    let disposed = false
    let observer: ResizeObserver | null = null
    let resizeTimer: ReturnType<typeof setTimeout> | null = null
    let releaseKeys: (() => void) | null = null
    const openLink = (text: string) => {
      try {
        const url = new URL(browserUrl(text))
        if (entry.remote && (['localhost', '0.0.0.0', '[::1]', '[::]'].includes(url.hostname) || url.hostname.endsWith('.localhost') || /^127(?:\.\d{1,3}){3}$/.test(url.hostname))) { setLinkNotice(url.href); return }
        if (entry.remote) { void host.openExternal(url.href).catch(error => notifyError(error)); return }
        const workspace = useWorkspacePanel.getState()
        workspace.browse(scope, url.href)
        workspace.showTool(scope, 'browser')
      } catch { /* 终端链接只接受网页地址。 */ }
    }
    const mount = async () => {
      const cached = entry.display as WorkspaceTerminalDisplay | null
      const current = cached ?? await createTerminalDisplay({ theme: terminalTheme(theme.current.dark, theme.current.transparent), input: data => entry.input(data), link: openLink })
      if (disposed || !container.current) { if (!cached) current.dispose(); return }
      display.current = current
      focused.current = false
      current.link(openLink)
      current.theme(terminalTheme(theme.current.dark, theme.current.transparent)); current.mount(container.current)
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
      disposed = true; observer?.disconnect(); releaseKeys?.()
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
      {support && (state.info?.state === 'empty' || state.stale || state.info?.state === 'failed') && !busy && <div className="workspace-terminal-notice"><Button variant="ghost" size="xs" disabled={state.info?.deleting} onClick={create}>{t('workspace.terminal.retry')}</Button></div>}
      {state.info?.state === 'closing' && <div className="workspace-terminal-notice">{t('workspace.terminal.closing')}<Button variant="ghost" size="xs" onClick={() => run(entry.end())}>{t('workspace.terminal.end')}</Button></div>}
      {linkNotice && <div className="workspace-terminal-notice">{t('workspace.terminal.remoteLink')}<Button variant="ghost" size="xs" onClick={() => void navigator.clipboard.writeText(linkNotice).catch(error => notifyError(error))}>{t('workspace.terminal.copy')}</Button></div>}
    </div>
  )
}

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { RefreshIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { browserUrl, type TerminalEvent, type TerminalState, type WorkspaceScope } from '@monkeyai/host-bridge'
import { host } from '@/services/host'
import { useIsDark } from '@/shared/theme/ThemeProvider'
import { useWorkspacePanel } from './store'
import '@xterm/xterm/css/xterm.css'

export function TerminalPane({ scope, active }: { scope: WorkspaceScope; active: boolean }) {
  const { t } = useTranslation()
  const container = useRef<HTMLDivElement>(null)
  const current = useRef<TerminalState | null>(null)
  const [state, setState] = useState<TerminalState | null>(null)
  const [error, setError] = useState(false)
  const [revision, setRevision] = useState(0)
  const [visible, setVisible] = useState(document.visibilityState !== 'hidden')
  const dark = useIsDark()
  const theme = useRef(dark)
  const terminal = useRef<import('@xterm/xterm').Terminal | null>(null)
  useEffect(() => {
    const change = () => setVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', change)
    return () => document.removeEventListener('visibilitychange', change)
  }, [])
  useEffect(() => {
    theme.current = dark
    if (terminal.current)
      terminal.current.options.theme = dark ? { background: '#151515', foreground: '#ddd', cursor: '#ddd' } : { background: '#fcfcfc', foreground: '#252525', cursor: '#252525' }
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
          fontSize: 12,
          lineHeight: 1.25,
          scrollback: 5000,
          cursorBlink: true,
          theme: theme.current ? { background: '#151515', foreground: '#ddd', cursor: '#ddd' } : { background: '#fcfcfc', foreground: '#252525', cursor: '#252525' },
          linkHandler: { activate: (_event, url) => openLink(url) },
        })
        terminal.current = term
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
  return (
    <div className="workspace-terminal" data-dark={dark || undefined}>
      <div className="workspace-pane-toolbar">
        <span title={state?.title}>{state?.title || t('workspace.tabs.terminal')}</span>
        <Button variant="ghost" size="icon-xs" title={t('workspace.terminal.restart')} aria-label={t('workspace.terminal.restart')} onClick={() => void restart()}>
          <HugeiconsIcon icon={RefreshIcon} size={13} />
        </Button>
      </div>
      <div className="workspace-terminal-screen" ref={container} />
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

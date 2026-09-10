import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowLeft01Icon, ArrowRight01Icon, Cancel01Icon, Globe02Icon, LinkSquare01Icon, RefreshIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Input } from '@monkeyai/ui/components/input'
import { browserUrl, type BrowserState, type WorkspaceScope } from '@monkeyai/host-bridge'
import { host } from '@/services/host'

export function BrowserPane({ scope, active, navigation }: { scope: WorkspaceScope; active: boolean; navigation: { id: number; url: string } | null }) {
  const { t } = useTranslation()
  const viewport = useRef<HTMLDivElement>(null)
  const address = useRef<HTMLInputElement>(null)
  const [url, setUrl] = useState('')
  const [state, setState] = useState<BrowserState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const navigated = useRef<number | null>(null)
  const accept = (next: BrowserState) => {
    if (next.accountId !== scope.accountId || next.sessionId !== scope.sessionId) return
    setState(next)
    setError(next.error ? 'load' : null)
    if (document.activeElement !== address.current) setUrl(next.url === 'about:blank' ? '' : next.url)
  }
  useEffect(() => {
    if (!active) return
    if (!host.browser || host.kind !== 'electron') {
      setError('host')
      return
    }
    let current = true,
      scheduled = 0,
      last = ''
    const update = () => {
      scheduled = 0
      const element = viewport.current
      if (!element || !current) return
      const obscured = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], [data-slot="popover-content"]')].some(
        (node) => (node as HTMLElement).getClientRects().length > 0,
      )
      const rect = element.getBoundingClientRect()
      const visible = !obscured && document.visibilityState !== 'hidden' && rect.width > 0 && rect.height > 0
      const bounds = { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      const key = visible ? JSON.stringify(bounds) : 'hidden'
      if (key === last) return
      last = key
      if (visible)
        void host.browser
          .show(scope, bounds)
          .then((next) => {
            if (current) accept(next)
          })
          .catch(() => {
            if (current) setError('host')
          })
      else void host.browser.hide(scope).catch(() => {})
    }
    const schedule = () => {
      if (!scheduled) scheduled = requestAnimationFrame(update)
    }
    const offState = host.browser.onState((next) => {
      if (current) accept(next)
    })
    const offFocus = host.browser.onFocusAddress((next) => {
      if (next.accountId === scope.accountId && next.sessionId === scope.sessionId) {
        address.current?.focus()
        address.current?.select()
      }
    })
    const resize = new ResizeObserver(schedule),
      mutations = new MutationObserver(schedule)
    if (viewport.current) resize.observe(viewport.current)
    mutations.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'data-open'] })
    window.addEventListener('resize', schedule)
    document.addEventListener('visibilitychange', schedule)
    schedule()
    return () => {
      current = false
      cancelAnimationFrame(scheduled)
      resize.disconnect()
      mutations.disconnect()
      offState()
      offFocus()
      window.removeEventListener('resize', schedule)
      document.removeEventListener('visibilitychange', schedule)
      void host.browser.hide(scope).catch(() => {})
    }
  }, [scope.accountId, scope.sessionId, active])
  const navigate = async (input: string) => {
    try {
      const normalized = browserUrl(input)
      setUrl(normalized === 'about:blank' ? '' : normalized)
      if (!host.browser) throw new Error('host')
      accept(await host.browser.navigate(scope, normalized))
    } catch (error) {
      setError((error as Error).message === 'invalid_browser_url' ? 'url' : 'host')
    }
  }
  useEffect(() => {
    if (!active || !navigation || navigated.current === navigation.id) return
    navigated.current = navigation.id
    void navigate(navigation.url)
  }, [active, navigation?.id, scope.accountId, scope.sessionId])
  const action = (action: 'back' | 'forward' | 'reload' | 'stop') => {
    void host.browser
      ?.action(scope, action)
      .then(accept)
      .catch(() => setError('host'))
  }
  return (
    <div className="workspace-browser">
      <form
        className="workspace-browser-toolbar"
        onSubmit={(event) => {
          event.preventDefault()
          void navigate(url)
        }}
      >
        <Button type="button" variant="ghost" size="icon-xs" aria-label={t('workspace.browser.back')} disabled={!state?.canGoBack} onClick={() => action('back')}>
          <HugeiconsIcon icon={ArrowLeft01Icon} size={14} />
        </Button>
        <Button type="button" variant="ghost" size="icon-xs" aria-label={t('workspace.browser.forward')} disabled={!state?.canGoForward} onClick={() => action('forward')}>
          <HugeiconsIcon icon={ArrowRight01Icon} size={14} />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t(state?.loading ? 'workspace.browser.stop' : 'workspace.browser.reload')}
          onClick={() => action(state?.loading ? 'stop' : 'reload')}
        >
          <HugeiconsIcon icon={state?.loading ? Cancel01Icon : RefreshIcon} size={13} />
        </Button>
        <Input
          ref={address}
          className="workspace-address"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder={t('workspace.browser.address')}
          aria-label={t('workspace.browser.address')}
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setUrl(state?.url === 'about:blank' ? '' : (state?.url ?? ''))
              address.current?.blur()
            }
          }}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t('workspace.browser.external')}
          disabled={!state?.url || state.url === 'about:blank'}
          onClick={() => void host.openExternal(state!.url).catch(() => setError('load'))}
        >
          <HugeiconsIcon icon={LinkSquare01Icon} size={13} />
        </Button>
      </form>
      {state?.loading && <div className="workspace-browser-loading" />}
      <div className="workspace-browser-viewport" ref={viewport}>
        {error ? (
          <div className="workspace-placeholder" role="alert">
            <GlobePlaceholder />
            <p>{t('workspace.browser.errors.' + error)}</p>
            {state?.error && <small>{state.error}</small>}
            {error === 'load' && (
              <Button type="button" variant="outline" size="sm" onClick={() => action('reload')}>
                {t('session.retry')}
              </Button>
            )}
          </div>
        ) : (
          (!state || state.url === 'about:blank') && (
            <div className="workspace-placeholder">
              <GlobePlaceholder />
              <p>{t('workspace.browser.empty')}</p>
              <small>{t('workspace.browser.hint')}</small>
            </div>
          )
        )}
      </div>
    </div>
  )
}
function GlobePlaceholder() {
  return <HugeiconsIcon icon={Globe02Icon} size={26} className="text-muted-foreground/40" aria-hidden="true" />
}

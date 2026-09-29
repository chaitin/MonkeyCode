import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowLeft01Icon, ArrowRight01Icon, Cancel01Icon, Globe02Icon, LinkSquare01Icon, RefreshIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Input } from '@monkeyai/ui/components/input'
import { browserUrl, type BrowserState, type WorkspaceScope } from '@monkeyai/host-bridge'
import { host } from '@/services/host'
import { DesignBrowserChrome } from './DesignBrowserChrome'
import { NativeViewport } from './NativeViewport'

export function BrowserPane({ scope, active, navigation, variant = 'workspace', onShowCanvas, sidebar }: {
  scope: WorkspaceScope
  active: boolean
  navigation: { id: number; url: string } | null
  variant?: 'workspace' | 'design'
  onShowCanvas?(): void
  sidebar?: ReactNode
}) {
  const { t } = useTranslation()
  const address = useRef<HTMLInputElement>(null)
  const [url, setUrl] = useState('')
  const [state, setState] = useState<BrowserState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [bookmarked, setBookmarked] = useState(false)
  const [chromeOffer, setChromeOffer] = useState<string>()
  const [importing, setImporting] = useState(false)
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
    let current = true
    const offState = host.browser.onState((next) => {
      if (current) accept(next)
    })
    const offFocus = host.browser.onFocusAddress((next) => {
      if (next.accountId === scope.accountId && next.sessionId === scope.sessionId) {
        address.current?.focus()
        address.current?.select()
      }
    })
    return () => {
      current = false
      offState()
      offFocus()
    }
  }, [scope.accountId, scope.sessionId, active])
  useEffect(() => {
    if (!active || variant !== 'design') return
    let current = true
    void host.browser.chromeProfile?.().then(offer => {
      if (current && offer.available) setChromeOffer(offer.name)
    }).catch(() => {})
    return () => { current = false }
  }, [active, variant])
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
  const action = (action: 'back' | 'forward' | 'reload' | 'stop' | 'download') => {
    void host.browser
      ?.action(scope, action)
      .then(accept)
      .catch(() => setError('host'))
  }
  const copyUrl = () => {
    if (!state?.url || state.url === 'about:blank') return
    void navigator.clipboard.writeText(state.url).then(() => setBookmarked(true)).catch(() => {})
  }
  const capture = () => {
    void host.browser.capture(scope).then(dataUrl => host.saveImage(dataUrl, 'browser.jpg')).catch(() => setError('host'))
  }
  const openExternal = () => {
    if (state?.url) void host.openExternal(state.url).catch(() => setError('load'))
  }
  const importChrome = () => {
    if (!state?.url || state.url === 'about:blank' || !host.browser.importChromeCookies) return
    setImporting(true)
    void host.browser.importChromeCookies(scope, state.url).catch(() => setError('host')).finally(() => setImporting(false))
  }
  const viewport = (
    <NativeViewport identity={JSON.stringify(scope)} active={active && host.kind === 'electron' && !!host.browser} className="workspace-browser-viewport"
      snapshotKey={state && state.url !== 'about:blank' && !state.error ? JSON.stringify([state.url, state.loading]) : null}
      show={bounds => host.browser.show(scope, bounds)} onShown={accept} hide={() => host.browser.hide(scope)}
      capture={() => host.browser.capture(scope)} onError={() => setError('host')}>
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
    </NativeViewport>
  )
  return (
    <div className="workspace-browser">
      {variant === 'design' ? <DesignBrowserChrome state={state} url={url} addressRef={address} onUrl={setUrl} onNavigate={() => void navigate(url)} onAction={action} onShowCanvas={() => onShowCanvas?.()} onCapture={capture} onOpenExternal={openExternal} onCopy={copyUrl} bookmarked={bookmarked} chromeOffer={chromeOffer} importing={importing} onImportChrome={importChrome} onDismissChrome={() => setChromeOffer(undefined)} /> : <form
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
      </form>}
      {state?.loading && <div className="workspace-browser-loading" />}
      {sidebar ? <div className="design-browser-stage">{sidebar}{viewport}</div> : viewport}
    </div>
  )
}
function GlobePlaceholder() {
  return <HugeiconsIcon icon={Globe02Icon} size={26} className="text-muted-foreground/40" aria-hidden="true" />
}

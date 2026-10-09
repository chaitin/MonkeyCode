import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowLeft01Icon, ArrowRight01Icon, Cancel01Icon, Globe02Icon, LinkSquare01Icon, RefreshIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Input } from '@monkeyai/ui/components/input'
import { browserUrl, type BrowserState, type BrowserTarget, type WorkspaceScope } from '@monkeyai/host-bridge'
import { host } from '@/services/host'
import { errorMessage } from '@/shared/errors'
import { BrowserLoginOffer, DesignBrowserChrome } from './DesignBrowserChrome'
import { NativeViewport } from './NativeViewport'

export function BrowserPane({ scope, active, navigation, variant = 'workspace', onShowCanvas, sidebar, letterbox = false, pageTurnUrl, content, contentTitle, onReloadContent, toolbarStart }: {
  scope: WorkspaceScope
  active: boolean
  navigation: { id: number; url: string } | null
  variant?: 'workspace' | 'design'
  onShowCanvas?(): void
  sidebar?: ReactNode
  /** 幻灯片信箱是深色，圆角裁切露出来的底要跟着变，避免白边。 */
  letterbox?: boolean
  pageTurnUrl?: string
  /** DOM 内容模式不创建原生 WebContentsView，适合需要连续键盘交互的幻灯片。 */
  content?: ReactNode
  contentTitle?: string
  onReloadContent?(): void
  toolbarStart?: ReactNode
}) {
  const { t } = useTranslation()
  const address = useRef<HTMLInputElement>(null)
  const [url, setUrl] = useState('')
  const [state, setState] = useState<BrowserState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [bookmarked, setBookmarked] = useState(false)
  const [chromeOffer, setChromeOffer] = useState<string>()
  const [importing, setImporting] = useState(false)
  const [tabs, setTabs] = useState<{ id: string; title: string }[]>([{ id: 'main', title: '' }])
  const [activeTab, setActiveTab] = useState('main')
  const navigated = useRef<number | null>(null)
  const activeTabRef = useRef(activeTab)
  const tabStates = useRef(new Map<string, BrowserState>())
  const pendingFocus = useRef(false)
  const separateTabs = useRef(false)
  const design = variant === 'design'
  const visibleContent = !design || activeTab === 'main' ? content : undefined
  const visibleSidebar = !design || activeTab === 'main' ? sidebar : undefined
  const displayTabs = content ? tabs.map(tab => tab.id === 'main' ? { ...tab, title: contentTitle?.trim() || '设计预览' } : tab) : tabs
  activeTabRef.current = activeTab
  const targetRef = useRef<BrowserTarget>(scope)
  targetRef.current = design ? { ...scope, tabId: activeTab } : scope
  useEffect(() => {
    setUrl('')
    setState(null)
    setError(null)
    setBookmarked(false)
    setTabs([{ id: 'main', title: '' }])
    setActiveTab('main')
    activeTabRef.current = 'main'
    tabStates.current.clear()
    navigated.current = null
    separateTabs.current = false
  }, [scope.accountId, scope.sessionId])
  const accept = (next: BrowserState) => {
    if (visibleContent || next.accountId !== scope.accountId || next.sessionId !== scope.sessionId) return
    const tabId = next.tabId || 'main'
    if (!design && tabId !== 'main') return
    if (design) {
      tabStates.current.set(tabId, next)
      setTabs(current => current.some(tab => tab.id === tabId) ? current.map(tab => tab.id === tabId ? { ...tab, title: next.title || '' } : tab) : current)
      if (tabId !== activeTabRef.current) return
    }
    setState(next)
    setError(next.error ? 'load' : null)
    if (document.activeElement !== address.current) setUrl(next.url === 'about:blank' ? '' : next.url)
  }
  const acceptRef = useRef(accept)
  acceptRef.current = accept
  useEffect(() => {
    if (!active) return
    if (!host.browser || host.kind !== 'electron') {
      setError('host')
      return
    }
    let current = true
    const offState = host.browser.onState((next) => {
      if (current) acceptRef.current(next)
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
    if (visibleContent) {
      setChromeOffer(undefined)
      return
    }
    if (!active) return
    let current = true
    void host.browser.chromeProfile?.().then(offer => {
      if (current && offer.available) setChromeOffer(offer.name)
    }).catch(() => {})
    return () => { current = false }
  }, [active, visibleContent])
  const navigate = async (input: string) => {
    try {
      const normalized = browserUrl(input)
      setUrl(normalized === 'about:blank' ? '' : normalized)
      if (!host.browser) throw new Error('host')
      accept(await host.browser.navigate(targetRef.current, normalized))
    } catch (error) {
      setError((error as Error).message === 'invalid_browser_url' ? 'url' : 'host')
    }
  }
  useEffect(() => {
    if (visibleContent && navigation) {
      setUrl(navigation.url)
      setState(null)
      setError(null)
      setBookmarked(false)
      return
    }
    if (!active || !navigation || navigated.current === navigation.id) return
    navigated.current = navigation.id
    if (design) void loadTab('main', navigation.url)
    else void navigate(navigation.url)
  }, [active, navigation?.id, scope.accountId, scope.sessionId, visibleContent, design, activeTab])
  const action = (action: 'back' | 'forward' | 'reload' | 'stop' | 'download') => {
    address.current?.blur()
    if (visibleContent) {
      if (action === 'reload') onReloadContent?.()
      return
    }
    void host.browser
      ?.action(targetRef.current, action)
      .then(accept)
      .catch(() => setError('host'))
  }
  const copyUrl = () => {
    if (!state?.url || state.url === 'about:blank') return
    void navigator.clipboard.writeText(state.url).then(() => setBookmarked(true)).catch(() => {})
  }
  const capture = () => {
    void host.browser.capture(targetRef.current).then(dataUrl => host.saveImage(dataUrl, 'browser.jpg')).catch(() => setError('host'))
  }
  const openExternal = () => {
    if (state?.url) void host.openExternal(state.url).catch(() => setError('load'))
  }
  const importChrome = () => {
    if (!state?.url || state.url === 'about:blank' || !host.browser.importChromeCookies) return
    setImporting(true)
    void host.browser.importChromeCookies(targetRef.current, state.url).then(result => {
      if (result.imported > 0) {
        toast.success(`已导入 ${result.imported} 条登录 Cookie，正在刷新页面`)
        setChromeOffer(undefined)
      } else toast.error('没有读取到可用于当前网站的登录 Cookie')
    }).catch(error => {
      setError('host')
      toast.error(`Chrome 登录状态导入失败：${errorMessage(error)}`)
    }).finally(() => setImporting(false))
  }
  const rememberTab = () => {
    if (state) tabStates.current.set(activeTabRef.current, { ...state, tabId: activeTabRef.current })
  }
  const loadTab = async (id: string, input: string) => {
    try {
      const normalized = browserUrl(input)
      if (activeTabRef.current === id) setUrl(normalized === 'about:blank' ? '' : normalized)
      if (!host.browser) throw new Error('host')
      const next = await host.browser.navigate({ ...scope, tabId: id }, normalized)
      if (next.tabId === id) separateTabs.current = true
      const stamped = { ...next, tabId: id }
      tabStates.current.set(id, stamped)
      if (activeTabRef.current === id) accept(stamped)
    } catch {
      if (activeTabRef.current === id) setError('host')
    }
  }
  const showTab = (id: string) => {
    if (id === activeTabRef.current) return
    rememberTab()
    const cached = tabStates.current.get(id)
    activeTabRef.current = id
    setActiveTab(id)
    setState(cached ?? null)
    setUrl(!cached || cached.url === 'about:blank' ? '' : cached.url)
    setError(cached?.error ? 'load' : null)
    setBookmarked(false)
    if (!separateTabs.current) void loadTab(id, cached?.url && cached.url !== 'about:blank' ? cached.url : 'about:blank')
  }
  const newTab = () => {
    if (!design || tabs.length >= 16) return
    rememberTab()
    const id = `tab-${crypto.randomUUID()}`
    setTabs(current => [...current, { id, title: '' }])
    activeTabRef.current = id
    setActiveTab(id)
    setState(null)
    setUrl('')
    setError(null)
    setBookmarked(false)
    pendingFocus.current = true
    void loadTab(id, 'about:blank')
  }
  const closeTab = (id: string) => {
    if (tabs.length <= 1) return
    const index = tabs.findIndex(tab => tab.id === id)
    const next = tabs.filter(tab => tab.id !== id)
    if (index < 0 || next.length === 0) return
    if (activeTabRef.current === id) showTab(next[Math.min(index, next.length - 1)].id)
    setTabs(next)
    tabStates.current.delete(id)
    void host.browser.close?.({ ...scope, tabId: id })
  }
  useEffect(() => {
    if (!pendingFocus.current) return
    pendingFocus.current = false
    address.current?.focus()
    address.current?.select()
  }, [activeTab])
  const viewScope: BrowserTarget = design ? { ...scope, tabId: activeTab } : scope
  const viewport = (
    <NativeViewport identity={JSON.stringify([viewScope, pageTurnUrl])} active={active && !visibleContent && host.kind === 'electron' && !!host.browser} className="workspace-browser-viewport"
      snapshotKey={state && state.url !== 'about:blank' && !state.error ? JSON.stringify([state.url, state.loading, activeTab]) : null}
      show={bounds => host.browser.show(viewScope, bounds, pageTurnUrl)} onShown={accept} hide={() => host.browser.hide(viewScope)}
      capture={() => host.browser.capture(viewScope)} onError={() => setError('host')}>
      {visibleContent ?? (error ? (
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
      ))}
    </NativeViewport>
  )
  return (
    <div className="workspace-browser">
      {variant === 'design' ? <DesignBrowserChrome state={visibleContent ? null : state} url={url} addressRef={address} tabs={displayTabs} activeTabId={activeTab} onUrl={setUrl} onNavigate={() => void navigate(url)} onAction={action} onShowCanvas={() => onShowCanvas?.()} onNewTab={newTab} onFocusHost={() => host.browser.focusHost?.()} onSelectTab={showTab} onCloseTab={closeTab} onCapture={capture} onOpenExternal={openExternal} onCopy={copyUrl} bookmarked={bookmarked} chromeOffer={chromeOffer} importing={importing} onImportChrome={importChrome} onDismissChrome={() => setChromeOffer(undefined)} /> : <form
        className="workspace-browser-toolbar"
        onSubmit={(event) => {
          event.preventDefault()
          void navigate(url)
        }}
      >
        {toolbarStart && <div className="browser-workspace-toolbar-start">{toolbarStart}</div>}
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
      {variant === 'workspace' && chromeOffer && <BrowserLoginOffer
        canImport={Boolean(state?.url && state.url !== 'about:blank')}
        importing={importing}
        onImport={importChrome}
        onDismiss={() => setChromeOffer(undefined)}
      />}
      {state?.loading && <div className="workspace-browser-loading" />}
      {visibleSidebar ? <div className={'design-browser-stage' + (letterbox && (visibleContent || samePreview(state?.url, navigation?.url)) ? ' is-letterbox' : '')}>{visibleSidebar}{viewport}</div> : viewport}
    </div>
  )
}
function samePreview(current?: string, expected?: string): boolean {
  if (!current || !expected) return false
  try {
    const left = new URL(current)
    const right = new URL(expected)
    return left.origin === right.origin && left.pathname === right.pathname
  } catch {
    return current === expected
  }
}
function GlobePlaceholder() {
  return <HugeiconsIcon icon={Globe02Icon} size={26} className="text-muted-foreground/40" aria-hidden="true" />
}

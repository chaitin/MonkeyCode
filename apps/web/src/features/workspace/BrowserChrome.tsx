/**
 * [INPUT]: 依赖 React、共享 UI、国际化、BrowserState 与调用方注入的浏览器动作。
 * [OUTPUT]: 提供 BrowserChrome、BrowserTabs 与 BrowserLoginOffer；标签常驻，加号紧随标签，地址栏独立一行；支持方向键切换标签及工具栏扩展；更多菜单按登录导入、页面操作与系统浏览器管理分组，Cookie 导入保持首项、管理置底；文件源码入口也收入菜单，不挤占窄栏地址框。
 * [POS]: workspace 中普通浏览与设计预览共用的浏览器外观；只展示状态和触发回调，不创建原生视图。幻灯片可显式隐藏标签栏。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Add01Icon, AiDrawingIcon, ArrowLeft01Icon, ArrowRight01Icon, Cancel01Icon, Globe02Icon, MoreHorizontalIcon, RefreshIcon, Shield01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { Input } from '@monkeyai/ui/components/input'
import type { BrowserState } from '@monkeyai/host-bridge'
import './browser-chrome.css'

export function BrowserChrome({ state, url, addressRef, tabs, activeTabId, onUrl, onNavigate, onAction, onShowCanvas, surfaceNavigation, navigationOnly = false, onNewTab, canNewTab = true, onFocusHost, onSelectTab, onCloseTab, onClosePanel, onCapture, onOpenExternal, onManageBrowser, onCopy, onViewSource, bookmarked, onImportCookies, importCookiesLabel, importing = false, toolbarStart, toolbarEnd }: {
  state: BrowserState | null
  url: string
  addressRef: RefObject<HTMLInputElement | null>
  tabs: { id: string; title: string }[]
  activeTabId: string
  onUrl(value: string): void
  onNavigate(): void
  onAction(action: 'back' | 'forward' | 'reload' | 'stop' | 'download'): void
  onShowCanvas?(): void
  surfaceNavigation?: ReactNode
  navigationOnly?: boolean
  onNewTab(): void
  canNewTab?: boolean
  onFocusHost?(): void
  onSelectTab(id: string): void
  onCloseTab(id: string): void
  onClosePanel?(): void
  onCapture(): void
  onOpenExternal(): void
  onManageBrowser?(): void
  onCopy(): void
  onViewSource?(): void
  bookmarked: boolean
  onImportCookies?(): void
  importCookiesLabel?: string
  importing?: boolean
  toolbarStart?: ReactNode
  toolbarEnd?: ReactNode
}) {
  const { t } = useTranslation()
  const canLeave = Boolean(state?.url && state.url !== 'about:blank')
  return <div className="design-browser-chrome" onPointerEnter={onFocusHost}>
    {(surfaceNavigation || onShowCanvas || onClosePanel) && <div className="browser-surface-navigation">
      {surfaceNavigation ?? (onShowCanvas && <Button type="button" variant="ghost" size="sm" onClick={onShowCanvas}><HugeiconsIcon icon={AiDrawingIcon} size={15} />{t('workspace.canvas')}</Button>)}
      {onClosePanel && <Button type="button" variant="ghost" size="icon-xs" className="browser-panel-close" aria-label={t('common.close')} title={t('common.close')} onClick={onClosePanel}><HugeiconsIcon icon={Cancel01Icon} size={14} /></Button>}
    </div>}
    {!navigationOnly && <BrowserTabs tabs={tabs} activeTabId={activeTabId} activeTitle={state?.title} loading={state?.loading} onNewTab={onNewTab} canNewTab={canNewTab} onSelectTab={onSelectTab} onCloseTab={onCloseTab} />}
    <form className="design-browser-nav" onSubmit={event => { event.preventDefault(); onNavigate() }}>
      {toolbarStart && <div className="browser-workspace-toolbar-start">{toolbarStart}</div>}
      <span className="design-browser-nav-group">
        <IconButton label={t('workspace.browser.back')} disabled={!state?.canGoBack} onClick={() => onAction('back')} icon={ArrowLeft01Icon} />
        <IconButton label={t('workspace.browser.forward')} disabled={!state?.canGoForward} onClick={() => onAction('forward')} icon={ArrowRight01Icon} />
        <IconButton label={t(state?.loading ? 'workspace.browser.stop' : 'workspace.browser.reload')} onClick={() => onAction(state?.loading ? 'stop' : 'reload')} icon={state?.loading ? Cancel01Icon : RefreshIcon} />
      </span>
      <Input
        ref={addressRef}
        className="design-browser-address"
        value={url}
        onChange={event => onUrl(event.target.value)}
        placeholder={t('workspace.browser.address')}
        aria-label={t('workspace.browser.address')}
        onFocus={event => event.currentTarget.select()}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            onUrl(state?.url === 'about:blank' ? '' : (state?.url ?? ''))
            addressRef.current?.blur()
          }
        }}
      />
      <span className="design-browser-nav-group browser-toolbar-actions">
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-xs" aria-label={t('workspace.browser.more')} title={t('workspace.browser.more')} />}>
            <HugeiconsIcon icon={MoreHorizontalIcon} size={16} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="browser-more-menu">
            {onImportCookies && <div role="group" className="browser-menu-group">
              <DropdownMenuItem disabled={!canLeave || importing} onClick={onImportCookies}>{importCookiesLabel}</DropdownMenuItem>
            </div>}
            <div role="group" className="browser-menu-group">
              {!navigationOnly && <DropdownMenuItem disabled={!canNewTab} aria-label={t('workspace.browser.newTab')} onClick={onNewTab}>{t('workspace.browser.newTab')}</DropdownMenuItem>}
              <DropdownMenuItem disabled={!canLeave} onClick={onOpenExternal}>{t('workspace.browser.external')}</DropdownMenuItem>
              <DropdownMenuItem disabled={!canLeave} onClick={onCopy}>{t(bookmarked ? 'workspace.browser.copiedLink' : 'workspace.browser.copyLink')}</DropdownMenuItem>
              {onViewSource && <DropdownMenuItem onClick={onViewSource}>{t('workspace.browser.viewSource')}</DropdownMenuItem>}
              <DropdownMenuItem disabled={!canLeave} onClick={onCapture}>{t('workspace.browser.capture')}</DropdownMenuItem>
              <DropdownMenuItem disabled={!canLeave} onClick={() => onAction('download')}>{t('workspace.browser.download')}</DropdownMenuItem>
            </div>
            {onManageBrowser && <div role="group" className="browser-menu-group">
              <DropdownMenuItem onClick={onManageBrowser}>{t('browserControl.manageSystemBrowser')}</DropdownMenuItem>
            </div>}
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
      {toolbarEnd}
    </form>
  </div>
}

export function BrowserTabs({ tabs, activeTabId, activeTitle, loading = false, onNewTab, canNewTab = true, onSelectTab, onCloseTab }: {
  tabs: { id: string; title: string }[]
  activeTabId: string
  activeTitle?: string
  loading?: boolean
  onNewTab(): void
  canNewTab?: boolean
  onSelectTab(id: string): void
  onCloseTab(id: string): void
}) {
  const { t } = useTranslation()
  const list = useRef<HTMLDivElement>(null)
  // ---- 标签导航：选中项保持可见，方向键不进入关闭按钮 ----
  useEffect(() => { list.current?.querySelector<HTMLElement>('.is-active')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }) }, [activeTabId, tabs.length])
  return <div className="design-browser-tabs">
    <div ref={list} className="design-browser-tab-list" role="tablist" aria-label={t('workspace.browser.tabs')}>
      {tabs.map((tab, index) => {
        const active = tab.id === activeTabId
        const title = (active && activeTitle) || tab.title || t('workspace.browser.emptyTab')
        return <div key={tab.id} className={'design-browser-tab' + (active ? ' is-active' : '')} data-browser-tab={tab.id} title={title} role="presentation">
          <button type="button" className="design-browser-tab-main" role="tab" aria-selected={active} tabIndex={active ? 0 : -1} onClick={() => onSelectTab(tab.id)} onKeyDown={event => {
            const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null
            if (next === null) return
            event.preventDefault()
            onSelectTab(tabs[next].id)
            list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
          }}>
            <HugeiconsIcon icon={active && loading ? RefreshIcon : Globe02Icon} size={14} className={active && loading ? 'animate-spin' : undefined} aria-hidden="true" />
            <span>{title}</span>
          </button>
          <button type="button" className="design-browser-tab-close" aria-label={t('workspace.browser.closeTab', { title })} title={t('workspace.browser.closeTab', { title })} onClick={() => onCloseTab(tab.id)}>
            <HugeiconsIcon icon={Cancel01Icon} size={12} />
          </button>
        </div>
      })}
    </div>
    <button type="button" className="design-browser-tab-add" aria-label={t('workspace.browser.newTab')} title={t('workspace.browser.newTab')} disabled={!canNewTab} onClick={onNewTab}>
      <HugeiconsIcon icon={Add01Icon} size={16} />
    </button>
  </div>
}

export function BrowserLoginOffer({ canImport, importing, onImport, onDismiss }: { canImport: boolean; importing: boolean; onImport(): void; onDismiss(): void }) {
  return <div className="design-browser-login">
    <span className="design-browser-login-icon" aria-hidden="true"><HugeiconsIcon icon={Shield01Icon} size={16} /></span>
    <span>
      <strong>从 Chrome 导入登录状态</strong>
      <small>检测到可导入的 Chrome Profile，可将 Cookie 复制到 Browser。</small>
    </span>
    <Button type="button" variant="outline" size="sm" className="design-browser-login-import" disabled={importing || !canImport} onClick={onImport}>{importing ? '导入中…' : '导入'}</Button>
    <Button type="button" variant="ghost" size="icon-xs" aria-label="关闭" title="关闭" onClick={onDismiss}>
      <HugeiconsIcon icon={Cancel01Icon} size={14} />
    </Button>
  </div>
}

function IconButton({ label, icon, disabled, onClick }: { label: string; icon: typeof ArrowLeft01Icon; disabled?: boolean; onClick(): void }) {
  return <Button type="button" variant="ghost" size="icon-xs" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
    <HugeiconsIcon icon={icon} size={15} />
  </Button>
}

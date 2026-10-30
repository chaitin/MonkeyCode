/**
 * [INPUT]: 依赖React、共享 UI、BrowserState 与调用方注入的浏览器动作。
 * [OUTPUT]: 提供 DesignBrowserChrome、BrowserTabs 与 BrowserLoginOffer；页签行接入统一主区导航，PPT 仅显示导航入口。
 * [POS]: workspace 浏览器工具栏；只展示状态和触发回调，不创建原生视图。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { Add01Icon, ArrowDown01Icon, ArrowLeft01Icon, ArrowRight01Icon, Bookmark02Icon, Camera01Icon, Cancel01Icon, Download04Icon, Globe02Icon, LinkSquare01Icon, MoreHorizontalIcon, RefreshIcon, Shield01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { Input } from '@monkeyai/ui/components/input'
import type { BrowserState } from '@monkeyai/host-bridge'

export function DesignBrowserChrome({ state, url, addressRef, tabs, activeTabId, onUrl, onNavigate, onAction, onShowCanvas, surfaceNavigation, navigationOnly = false, onNewTab, onFocusHost, onSelectTab, onCloseTab, onClosePanel, onCapture, onOpenExternal, onCopy, bookmarked, chromeOffer, importing, onImportChrome, onDismissChrome }: {
  state: BrowserState | null
  url: string
  addressRef: RefObject<HTMLInputElement | null>
  tabs: { id: string; title: string }[]
  activeTabId: string
  onUrl(value: string): void
  onNavigate(): void
  onAction(action: 'back' | 'forward' | 'reload' | 'stop' | 'download'): void
  onShowCanvas(): void
  surfaceNavigation?: ReactNode
  navigationOnly?: boolean
  onNewTab(): void
  onFocusHost?(): void
  onSelectTab(id: string): void
  onCloseTab(id: string): void
  onClosePanel?(): void
  onCapture(): void
  onOpenExternal(): void
  onCopy(): void
  bookmarked: boolean
  chromeOffer?: string
  importing: boolean
  onImportChrome(): void
  onDismissChrome(): void
}) {
  const canLeave = Boolean(state?.url && state.url !== 'about:blank')
  return <div className="design-browser-chrome" onPointerEnter={onFocusHost}>
    {navigationOnly ? <div className="design-browser-tabs">{surfaceNavigation}</div> : <BrowserTabs tabs={tabs} activeTabId={activeTabId} activeTitle={state?.title} onShowCanvas={onShowCanvas} onNewTab={onNewTab} onSelectTab={onSelectTab} onCloseTab={onCloseTab} onClosePanel={onClosePanel} surfaceNavigation={surfaceNavigation} />}
    <form className="design-browser-nav" onSubmit={event => { event.preventDefault(); onNavigate() }}>
      <span className="design-browser-nav-group">
        <IconButton label="后退" disabled={!state?.canGoBack} onClick={() => onAction('back')} icon={ArrowLeft01Icon} />
        <IconButton label="前进" disabled={!state?.canGoForward} onClick={() => onAction('forward')} icon={ArrowRight01Icon} />
        <IconButton label={state?.loading ? '停止加载' : '刷新'} onClick={() => onAction(state?.loading ? 'stop' : 'reload')} icon={state?.loading ? Cancel01Icon : RefreshIcon} />
      </span>
      <Input
        ref={addressRef}
        className="design-browser-address"
        value={url}
        onChange={event => onUrl(event.target.value)}
        placeholder="网址或 localhost 地址"
        aria-label="网址或 localhost 地址"
        onFocus={event => event.currentTarget.select()}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            onUrl(state?.url === 'about:blank' ? '' : (state?.url ?? ''))
            addressRef.current?.blur()
          }
        }}
      />
      <span className="design-browser-nav-group is-end">
        <IconButton label={bookmarked ? '已复制链接' : '复制链接'} disabled={!canLeave} pressed={bookmarked} onClick={onCopy} icon={Bookmark02Icon} />
        <IconButton label="截图" disabled={!canLeave} onClick={onCapture} icon={Camera01Icon} />
        <IconButton label="在系统浏览器中打开" disabled={!canLeave} onClick={onOpenExternal} icon={LinkSquare01Icon} />
        <IconButton label="下载" disabled={!canLeave} onClick={() => onAction('download')} icon={Download04Icon} />
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="design-browser-more" aria-label="更多" title="更多" />}>
            <HugeiconsIcon icon={MoreHorizontalIcon} size={16} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={!canLeave} onClick={onCopy}>复制链接</DropdownMenuItem>
            <DropdownMenuItem disabled={!canLeave} onClick={onOpenExternal}>在系统浏览器中打开</DropdownMenuItem>
            <DropdownMenuItem onClick={() => onAction('reload')}>刷新</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
    </form>
    {chromeOffer && <BrowserLoginOffer canImport={canLeave} importing={importing} onImport={onImportChrome} onDismiss={onDismissChrome} />}
  </div>
}

export function BrowserTabs({ tabs, activeTabId, activeTitle, className, surfaceNavigation, bare = false, onShowCanvas, onNewTab, onSelectTab, onCloseTab, onClosePanel }: {
  tabs: { id: string; title: string }[]
  activeTabId: string
  activeTitle?: string
  className?: string
  surfaceNavigation?: ReactNode
  /** 只放标签：右栏里浏览器的身份在上面的模式切换里，新建标签在地址栏一行，这里不再放地球图标、新建和标签列表 */
  bare?: boolean
  onShowCanvas?(): void
  onNewTab(): void
  onSelectTab(id: string): void
  onCloseTab(id: string): void
  onClosePanel?(): void
}) {
  const label = (tab: { id: string; title: string }) => tab.id === activeTabId ? (activeTitle || tab.title || '新标签页') : (tab.title || '新标签页')
  const list = useRef<HTMLDivElement>(null)
  // 标签多到要横向滚动时，当前标签总在看得见的地方
  useEffect(() => { list.current?.querySelector<HTMLElement>('.is-active')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }) }, [activeTabId, tabs.length])
  return <div className={'design-browser-tabs' + (className ? ` ${className}` : '')}>
    {surfaceNavigation ?? (onShowCanvas && <button type="button" className="design-browser-canvas" onClick={onShowCanvas}>
      <CanvasIcon />
      画布
    </button>)}
    {!surfaceNavigation && !bare && <button type="button" className="design-browser-globe" aria-pressed="true" aria-label="浏览器" title="浏览器">
      <HugeiconsIcon icon={Globe02Icon} size={16} />
    </button>}
    <div ref={list} className="design-browser-tab-list">
      {tabs.map(tab => {
        const title = label(tab)
        const active = tab.id === activeTabId
        return <div key={tab.id} className={'design-browser-tab' + (active ? ' is-active' : '')} data-browser-tab={tab.id} title={title}>
          <button type="button" className="design-browser-tab-main" aria-selected={active} onClick={() => onSelectTab(tab.id)}>
            <span>{title}</span>
          </button>
          {tabs.length > 1 && <button type="button" className="design-browser-tab-close" aria-label="关闭标签" title="关闭标签" onClick={() => onCloseTab(tab.id)}>
            <HugeiconsIcon icon={Cancel01Icon} size={12} />
          </button>}
        </div>
      })}
    </div>
    {!bare && <>
      <button type="button" className="design-browser-tab-add" aria-label="新建标签" title="新建标签" onPointerDown={event => { if (event.button === 0) { event.preventDefault(); onNewTab() } }}>
        <HugeiconsIcon icon={Add01Icon} size={16} />
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-xs" aria-label="标签页" title="标签页" />}>
          <HugeiconsIcon icon={ArrowDown01Icon} size={14} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {tabs.map(tab => <DropdownMenuItem key={tab.id} onClick={() => onSelectTab(tab.id)}>{label(tab)}</DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
      {onClosePanel && <button type="button" className="design-tool-close" aria-label="关闭" title="关闭" onClick={onClosePanel}><svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3.5 3.5 7 7m0-7-7 7" /></svg></button>}
    </>}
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

function IconButton({ label, icon, disabled, pressed, onClick }: { label: string; icon: typeof ArrowLeft01Icon; disabled?: boolean; pressed?: boolean; onClick(): void }) {
  return <Button type="button" variant="ghost" size="icon-xs" aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
    <HugeiconsIcon icon={icon} size={15} />
  </Button>
}

function CanvasIcon() {
  return <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><rect x="2.75" y="2.75" width="10.5" height="10.5" rx="2" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
}

/**
 * [INPUT]: 依赖宿主 browser 持续批注与草稿回执、能力范围、React 状态和 NativeViewport。
 * [OUTPUT]: 提供 BrowserPane，附件修改切回原标签并等待浮层退场和原生视图恢复后打开同一编辑框；截图完成通知不遮挡原生网页，外部打开失败只提示且隔离迟到回执，不替换内置页面；地址栏前的四角选框加光标批注入口与点选/拖动提示，提示完全关闭且原生视图恢复后才开启；恢复标签且不重放旧导航；消费宿主前台新页的选中通知，后台新页只加入标签栏；同步原生关闭，并合并恢复期间的标签增删；普通浏览与设计预览共用标签和地址栏，PPT 显式隐藏浏览器页签。登录导入回执只在原会话、原生标签实例和站点显示，手动刷新绑定点击时的文档，已写入后的中断提示先核对账号，不替换页面；登录导入气泡默认不出现，用户提交新地址且该页加载完成后才出现，关掉后不再自动出现。地址栏的更多菜单可打开系统浏览器、进入连接管理及手动导入本机 Cookie，菜单按内容撑宽且选项不折行。只剩一个标签时关闭它会清回起始页，不拒绝关闭。
 * [POS]: workspace 浏览器入口；本地文件页可返回调用方提供的源码入口，离开该文件后隐藏；首页搜索框与地址栏共用输入判断，只搜索关键词，不将本机路径发送到搜索引擎。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { CursorRectangleSelection01Icon, Globe02Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { browserUrl, type ChromeImportProfile, type BrowserState, type BrowserTarget, type WorkspaceScope } from '@monkeyai/host-bridge'
import { host } from '@/services/host'
import { inspirationLogo, inspirationLogoBackground, inspirationRegion, inspirationSiteMark, inspirationSites, inspirationWindow, INSPIRATION_CATEGORY_ORDER, INSPIRATION_VISIBLE_COUNT, type InspirationCategoryId, type InspirationRegion, type InspirationSite } from './browser-inspiration'
import { BrowserLoginOffer, BrowserChrome } from './BrowserChrome'
import { renderBrowserAnnotation, annotationError } from '@/entities/image-preview/browser-annotation'
import type { FileAttachment } from '@monkeyai/host-bridge'
import { NativeViewport } from './NativeViewport'
import type { BrowserAnnotationEditRequest } from './store'

export interface BrowserAnnotationActions { available: boolean; find(id: string): FileAttachment | undefined; save(file: FileAttachment): boolean; remove?(ids: string[]): boolean; send?(ids: string[]): Promise<boolean> }

const MAX_BROWSER_TABS = 16

// 只保留已改变登录状态的回执，不保留网址路径、配置名或 Cookie。切页和面板卸载不丢失迟到的回执。
type ImportReceipt = 'partial' | 'interrupted' | 'imported'
const importReceipts = new Map<string, { notice: ImportReceipt; tabInstanceId: string }>()
const pendingReceiptTabs = new Map<symbol, string>()
const receiptListeners = new Set<() => void>()
function subscribeReceipts(listener: () => void) {
  receiptListeners.add(listener)
  return () => { receiptListeners.delete(listener) }
}
function forgetTabReceipts(instance?: string) {
  if (!instance) return
  for (const [request, tab] of pendingReceiptTabs) if (tab === instance) pendingReceiptTabs.delete(request)
  for (const [key, receipt] of importReceipts) if (receipt.tabInstanceId === instance) importReceipts.delete(key)
  for (const listener of receiptListeners) listener()
}
function rememberReceipt(key: string, receipt?: { notice: ImportReceipt; tabInstanceId: string }) {
  importReceipts.delete(key)
  if (receipt) importReceipts.set(key, receipt)
  if (importReceipts.size > 64) importReceipts.delete(importReceipts.keys().next().value!)
  for (const listener of receiptListeners) listener()
}

export function BrowserPane({ scope, active, navigation, navigationTarget = 'active', onShowCanvas, sidebar, letterbox = false, pageTurnUrl, content, contentTitle, onReloadContent, onManageBrowser, toolbarStart, toolbarEnd, surfaceNavigation, navigationOnly = false, onClosePanel, annotation, annotationEdit, onAnnotationEditHandled, fileSource }: {
  scope: WorkspaceScope
  active: boolean
  navigation: { id: number; url: string } | null
  /** 产物更新固定投递主标签；普通导航跟随当前标签。 */
  navigationTarget?: 'active' | 'main'
  onShowCanvas?(): void
  sidebar?: ReactNode
  /** 幻灯片信箱是深色，圆角裁切露出来的底要跟着变，避免白边。 */
  letterbox?: boolean
  pageTurnUrl?: string
  /** DOM 内容模式不创建原生 WebContentsView，适合需要连续键盘交互的幻灯片。 */
  content?: ReactNode
  contentTitle?: string
  onReloadContent?(): void
  onManageBrowser?(): void
  toolbarStart?: ReactNode
  toolbarEnd?: ReactNode
  surfaceNavigation?: ReactNode
  navigationOnly?: boolean
  onClosePanel?(): void
  annotation?: BrowserAnnotationActions
  annotationEdit?: BrowserAnnotationEditRequest
  onAnnotationEditHandled?(requestId: string): void
  fileSource?: { url: string; open(): void }
}) {
  const { t } = useTranslation()
  const address = useRef<HTMLInputElement>(null)
  const [annotationPicking, setAnnotationPicking] = useState(false)
  const [annotationStarting, setAnnotationStarting] = useState(false)
  const [annotationHintOpen, setAnnotationHintOpen] = useState(false)
  const annotationHintVisible = useRef(false)
  const annotationViewVisible = useRef(false)
  const annotationStart = useRef<{ epoch: number; target: BrowserTarget } | null>(null)
  const annotationEpoch = useRef(0)
  const pendingAnnotationEdit = useRef<{ request: BrowserAnnotationEditRequest; epoch: number } | null>(null)
  const [url, setUrl] = useState('')
  const [state, setState] = useState<BrowserState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const externalOpenEpoch = useRef(0)
  const [bookmarked, setBookmarked] = useState(false)
  const [chromeOffer, setChromeOffer] = useState(false)
  const [chooser, setChooser] = useState<{ profiles: ChromeImportProfile[]; selected: string } | null>(null)
  const [importing, setImporting] = useState(false)
  const [importNotice, setImportNotice] = useState('')
  const importRequest = useRef<symbol | null>(null)
  const [tabs, setTabs] = useState<{ id: string; title: string }[]>([{ id: 'main', title: '' }])
  const tabsRef = useRef(tabs)
  const setTabList = (next: typeof tabs) => { tabsRef.current = next; setTabs(next) }
  const [activeTab, setActiveTab] = useState('main')
  const receiptKey = JSON.stringify([scope.accountId, scope.sessionId, activeTab, state?.tabInstanceId, state?.url && /^https?:/.test(state.url) ? new URL(state.url).origin : null])
  const receipt = useSyncExternalStore(subscribeReceipts, () => importReceipts.get(receiptKey))
  const priorReceipt = useRef<typeof receipt>(undefined)
  const refreshingReceipt = useRef<symbol | null>(null)
  const [refreshFailure, setRefreshFailure] = useState<typeof receipt>(undefined)
  // 用户回到原站点再点导入时，先到的占用提示不能盖住随后到达的实际写入结果。
  const showReceipt = !chooser && receipt && (!importNotice || (importNotice === 'busy' && receipt !== priorReceipt.current))
  const shownNotice = showReceipt ? receipt.notice : importNotice
  const clearNotice = () => { setImportNotice(''); if (showReceipt) rememberReceipt(receiptKey) }
  useEffect(() => () => { externalOpenEpoch.current += 1 }, [scope.accountId, scope.sessionId, active, activeTab, state?.url])
  useLayoutEffect(() => {
    setImporting(false)
    setImportNotice('')
    setChooser(null)
    setRefreshFailure(undefined)
    return () => { importRequest.current = null; refreshingReceipt.current = null }
  }, [scope.accountId, scope.sessionId, active, activeTab, state?.url, state?.documentId, state?.tabInstanceId])
  const navigated = useRef<number | null>(null)
  const scopeKey = JSON.stringify([scope.accountId, scope.sessionId])
  const [restored, setRestored] = useState<{ scope: string; ok: boolean } | null>(null)
  const restoring = useRef(false)
  const closedDuringRestore = useRef(new Set<string>())
  const [restoreVersion, setRestoreVersion] = useState(0)
  const hydrated = restored?.scope === scopeKey
  const navigationRef = useRef(navigation)
  navigationRef.current = navigation
  const activeTabRef = useRef(activeTab)
  const tabStates = useRef(new Map<string, BrowserState>())
  const pendingFocus = useRef(false)
  const separateTabs = useRef(false)
  const canImportCookies = !!state?.tabInstanceId && !!state.documentId && host.features?.chromeImport !== false && !!host.browser?.importChromeCookies
  const visibleContent = activeTab === 'main' ? content : undefined
  const visibleSidebar = activeTab === 'main' ? sidebar : undefined
  const displayTabs = content ? tabs.map(tab => tab.id === 'main' ? { ...tab, title: contentTitle?.trim() || '设计预览' } : tab) : tabs
  activeTabRef.current = activeTab
  const targetRef = useRef<BrowserTarget>(scope)
  targetRef.current = { ...scope, tabId: activeTab }
  const pendingLoginOffer = useRef<{ tabId: string; requested: string; previous: string; seenLoading: boolean } | null>(null)
  const loginOfferEpoch = useRef(0)
  const loginOfferDismissed = useRef(chromeImportPromptDismissed())
  const dismissLoginOffer = () => {
    pendingLoginOffer.current = null
    loginOfferEpoch.current += 1
    setChromeOffer(false)
  }
  const closeLoginOffer = () => {
    loginOfferDismissed.current = true
    rememberChromeImportPromptDismissed()
    dismissLoginOffer()
  }
  const revealLoginOffer = () => {
    if (loginOfferDismissed.current || chromeImportPromptDismissed()) return
    if (host.features?.chromeImport === false || !host.browser?.chromeProfile) return
    const epoch = loginOfferEpoch.current
    void host.browser.chromeProfile().then(offer => {
      if (epoch !== loginOfferEpoch.current || !offer.profiles?.length) return
      setChromeOffer(true)
    }).catch(() => {})
  }
  useEffect(() => {
    setUrl('')
    setState(null)
    setError(null)
    setBookmarked(false)
    setTabList([{ id: 'main', title: '' }])
    setActiveTab('main')
    activeTabRef.current = 'main'
    tabStates.current.clear()
    navigated.current = null
    separateTabs.current = false
    setRestored(null)
    dismissLoginOffer()
  }, [scope.accountId, scope.sessionId])
  useEffect(() => {
    if (!active) return
    let current = true
    restoring.current = true
    closedDuringRestore.current.clear()
    setRestored(null)
    const before = new Map(tabStates.current)
    const selectedBefore = activeTabRef.current
    if (host.kind !== 'electron' || !host.browser) {
      restoring.current = false
      setRestored({ scope: scopeKey, ok: true })
      return
    }
    void host.browser.restore(scope).then(saved => {
      if (!current) return
      const states = new Map(saved.tabs.map(tab => {
        const id = tab.tabId || 'main', latest = tabStates.current.get(id)
        return [id, latest && latest !== before.get(id) ? latest : tab] as const
      }))
      // 恢复回复可能晚于新页和关闭通知；重放这段时间的变化，避免标签丢失或复活。
      for (const [id, latest] of tabStates.current) if (latest.userOpened && latest !== before.get(id)) states.set(id, latest)
      for (const id of closedDuringRestore.current) states.delete(id)
      tabStates.current = states
      setTabList([{ id: 'main', title: states.get('main')?.title || '' }, ...[...states].filter(([id]) => id !== 'main').map(([id, tab]) => ({ id, title: tab.title || '' }))])
      const requested = activeTabRef.current !== selectedBefore ? activeTabRef.current : saved.activeTabId
      const selected = states.has(requested) ? requested : 'main'
      activeTabRef.current = selected
      setActiveTab(selected)
      const next = states.get(selected) ?? null
      setState(next)
      setUrl(next && next.url !== 'about:blank' ? next.url : '')
      setError(next?.error ? 'load' : null)
      separateTabs.current = true
      const request = navigationRef.current
      if (request) {
        try {
          const expected = browserUrl(request.url)
          if ([...states.values()].some(tab => tab.navigation?.id === request.id && tab.navigation.url === expected)) navigated.current = request.id
        } catch { /* 非法地址由导航入口显示地址错误，不把恢复已有页面判为失败。 */ }
      }
      restoring.current = false
      setRestored({ scope: scopeKey, ok: true })
    }).catch(() => {
      if (!current) return
      restoring.current = false
      setError('host')
      setRestored({ scope: scopeKey, ok: false })
    })
    return () => { current = false }
  }, [scope.accountId, scope.sessionId, active, restoreVersion])
  const accept = ({ activate, closed, ...next }: BrowserState) => {
    if (next.accountId !== scope.accountId || next.sessionId !== scope.sessionId) return
    const tabId = next.tabId || 'main'
    if (closed) {
      forgetTabReceipts(next.tabInstanceId)
      const live = tabStates.current.get(tabId)?.tabInstanceId
      if (live && next.tabInstanceId && live !== next.tabInstanceId) return
      if (restoring.current) closedDuringRestore.current.add(tabId)
      removeTab(tabId)
      return
    }
    if (visibleContent || restoring.current && closedDuringRestore.current.has(tabId)) return
    tabStates.current.set(tabId, next)
    const current = tabsRef.current
    setTabList(current.some(tab => tab.id === tabId) ? current.map(tab => tab.id === tabId ? { ...tab, title: next.title || '' } : tab) : next.userOpened ? [...current, { id: tabId, title: next.title || '' }] : current)
    if (next.userOpened && activate) {
      activeTabRef.current = tabId
      setActiveTab(tabId)
      setBookmarked(false)
    }
    if (tabId !== activeTabRef.current) return
    setState(next)
    setError(next.error ? 'load' : null)
    if (document.activeElement !== address.current) setUrl(next.url === 'about:blank' ? '' : next.url)
    // 只在用户提交的新地址真正打开后提示。用户关掉后不再自动出现。打开、恢复、点站点，以及页面还在加载时，都不挡刷新。
    const pending = pendingLoginOffer.current
    if (!pending || pending.tabId !== tabId) return
    if (next.error) {
      pendingLoginOffer.current = null
      return
    }
    if (next.loading) {
      pending.seenLoading = true
      return
    }
    const arrived = canonicalBrowserUrl(next.url)
    const landed = arrived === pending.requested || (pending.seenLoading && arrived !== '' && arrived !== pending.previous)
    if (!landed) return
    pendingLoginOffer.current = null
    revealLoginOffer()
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
    if (!visibleContent) return
    dismissLoginOffer()
  }, [visibleContent])
  const navigate = async (input: string, navigationId?: number, fromAddress = false) => {
    if (fromAddress && !input.trim()) return
    try {
      const normalized = browserUrl(fromAddress ? addressOrSearch(input.trim()) : input)
      const tabId = activeTabRef.current
      const previous = canonicalBrowserUrl(tabStates.current.get(tabId)?.url)
      const offerAfterLoad = fromAddress && /^https?:/.test(normalized) && normalized !== previous && host.features?.chromeImport !== false && !!host.browser?.chromeProfile
      setUrl(normalized === 'about:blank' ? '' : normalized)
      if (!host.browser) throw new Error('host')
      if (offerAfterLoad) {
        pendingLoginOffer.current = null
        loginOfferEpoch.current += 1
        setChromeOffer(false)
      }
      const next = await host.browser.navigate(targetRef.current, normalized, navigationId)
      if (offerAfterLoad && activeTabRef.current === tabId) pendingLoginOffer.current = { tabId, requested: normalized, previous, seenLoading: next.loading }
      accept(next)
    } catch (error) {
      setError((error as Error).message === 'invalid_browser_url' ? 'url' : 'host')
    }
  }
  useEffect(() => {
    if (!hydrated || !restored?.ok || restoring.current) return
    if (visibleContent && navigation) {
      setUrl(navigation.url)
      setState(null)
      setError(null)
      setBookmarked(false)
      return
    }
    if (!active || !navigation || navigated.current === navigation.id) return
    navigated.current = navigation.id
    dismissLoginOffer()
    if (navigationTarget === 'main') void loadTab('main', navigation.url, navigation.id)
    else void navigate(navigation.url, navigation.id)
  }, [active, navigation?.id, scope.accountId, scope.sessionId, visibleContent, navigationTarget, activeTab, restored])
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
  const refreshReceipt = async () => {
    if (!active || visibleContent || !showReceipt || !state?.documentId || !host.browser.reloadDocument || refreshingReceipt.current) return
    const request = Symbol()
    refreshingReceipt.current = request
    setRefreshFailure(undefined)
    try {
      const refreshed = await host.browser.reloadDocument(targetRef.current, state.url, state.documentId)
      if (refreshed && importReceipts.get(receiptKey) === receipt) {
        if (refreshingReceipt.current === request) setImportNotice('')
        rememberReceipt(receiptKey)
      } else if (!refreshed && refreshingReceipt.current === request) setRefreshFailure(receipt)
    } catch {
      if (refreshingReceipt.current === request) setRefreshFailure(receipt)
    } finally {
      if (refreshingReceipt.current === request) refreshingReceipt.current = null
    }
  }
  const copyUrl = () => {
    if (!state?.url || state.url === 'about:blank') return
    void navigator.clipboard.writeText(state.url).then(() => setBookmarked(true)).catch(() => {})
  }
  const capture = () => {
    void host.browser.capture(targetRef.current).then(dataUrl => host.saveImage(dataUrl, 'browser.jpg')).catch(() => setError('host'))
  }
  const openExternal = async () => {
    if (!active || !state?.url || state.url === 'about:blank') return
    const epoch = ++externalOpenEpoch.current, target = targetRef.current, pageUrl = state.url
    try {
      if (host.kind === 'electron') await host.browser.openExternal(target, pageUrl)
      else await host.openExternal(pageUrl)
    } catch {
      if (epoch === externalOpenEpoch.current) toast.error(t('workspace.browser.errors.external'))
    }
  }
  const chooseProfile = async () => {
    if (!active || !state?.documentId || !/^https?:/.test(state.url) || !host.browser.chromeProfile || importRequest.current) return
    dismissLoginOffer()
    const request = Symbol()
    importRequest.current = request
    setImportNotice('loading')
    setChooser(null)
    try {
      const { profiles } = await host.browser.chromeProfile()
      if (importRequest.current !== request) return
      if (!profiles.length) { setImportNotice('noProfiles'); return }
      setChooser({ profiles, selected: profiles.length === 1 ? profiles[0].id : '' })
      setImportNotice('')
    } catch {
      if (importRequest.current === request) setImportNotice('profilesFailed')
    } finally {
      if (importRequest.current === request) importRequest.current = null
    }
  }
  const importChrome = () => {
    if (!chooser?.selected) return
    if (!active || !state?.tabInstanceId || !state.documentId || !/^https?:/.test(state.url) || !host.browser.importChromeCookies || importRequest.current) return
    const request = Symbol()
    importRequest.current = request
    dismissLoginOffer()
    setChooser(null)
    const instance = state.tabInstanceId
    pendingReceiptTabs.set(request, instance)
    priorReceipt.current = importReceipts.get(receiptKey)
    setImportNotice('importing')
    setImporting(true)
    void host.browser.importChromeCookies(targetRef.current, state.url, chooser.selected, state.documentId).then(result => {
      if (!pendingReceiptTabs.has(request)) return
      if (result.imported > 0) {
        rememberReceipt(receiptKey, { tabInstanceId: instance, notice: result.issue === 'interruptedAfterWrite' ? 'interrupted' : result.skipped ? 'partial' : 'imported' })
        if (importRequest.current === request) setImportNotice('')
      } else if (importRequest.current === request) {
        setImportNotice(result.issue === 'busy' ? 'busy' : result.profileUnavailable ? 'profileGone' : result.skipped ? 'failed' : 'unavailable')
      }
    }).catch(() => {
      if (importRequest.current === request) setImportNotice('failed')
    }).finally(() => {
      pendingReceiptTabs.delete(request)
      if (importRequest.current === request) { importRequest.current = null; setImporting(false) }
    })
  }
  const rememberTab = () => {
    if (state) tabStates.current.set(activeTabRef.current, { ...state, tabId: activeTabRef.current })
  }
  const loadTab = async (id: string, input: string, navigationId?: number) => {
    try {
      const normalized = browserUrl(input)
      if (activeTabRef.current === id) setUrl(normalized === 'about:blank' ? '' : normalized)
      if (!host.browser) throw new Error('host')
      const next = await host.browser.navigate({ ...scope, tabId: id }, normalized, navigationId)
      if (next.tabId === id) separateTabs.current = true
      const stamped = { ...next, tabId: id }
      tabStates.current.set(id, stamped)
      if (activeTabRef.current === id) accept(stamped)
    } catch {
      if (activeTabRef.current === id) setError('host')
    }
  }
  const showTab = (id: string, remember = true) => {
    if (id === activeTabRef.current && remember) return
    dismissLoginOffer()
    if (remember) rememberTab()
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
    if (tabsRef.current.length >= MAX_BROWSER_TABS) return
    dismissLoginOffer()
    rememberTab()
    const id = `tab-${crypto.randomUUID()}`
    setTabList([...tabsRef.current, { id, title: '' }])
    activeTabRef.current = id
    setActiveTab(id)
    setState(null)
    setUrl('')
    setError(null)
    setBookmarked(false)
    pendingFocus.current = true
    void loadTab(id, 'about:blank')
  }
  const removeTab = (id: string) => {
    const current = tabsRef.current, index = current.findIndex(tab => tab.id === id)
    tabStates.current.delete(id)
    if (index < 0) return
    const next = current.filter(tab => tab.id !== id)
    if (!next.length) next.push({ id: 'main', title: '' })
    if (activeTabRef.current === id) showTab(next[Math.min(index, next.length - 1)].id, false)
    setTabList(next)
  }
  const closeTab = (id: string) => {
    if (!tabsRef.current.some(tab => tab.id === id)) return
    const last = tabsRef.current.length === 1
    forgetTabReceipts(tabStates.current.get(id)?.tabInstanceId)
    dismissLoginOffer()
    removeTab(id)
    void host.browser.close?.({ ...scope, tabId: id })
    if (last) void loadTab('main', 'about:blank')
  }
  useEffect(() => {
    if (!pendingFocus.current) return
    pendingFocus.current = false
    address.current?.focus()
    address.current?.select()
  }, [activeTab])
  useEffect(() => {
    annotationEpoch.current++
    setAnnotationPicking(false)
    setAnnotationStarting(false)
    setAnnotationHintOpen(false)
    annotationStart.current = null
    const target = { ...scope, tabId: activeTab }
    return () => { annotationEpoch.current++; void host.browser.annotate?.(target, { type: 'stop' }).catch(() => {}) }
  }, [scope.accountId, scope.sessionId, activeTab, active])
  const annotationActions = useRef(annotation)
  annotationActions.current = annotation
  useEffect(() => host.browser.onAnnotationMarker?.(value => {
    if (!active || value.accountId !== scope.accountId || value.sessionId !== scope.sessionId || (value.tabId || 'main') !== activeTab) return
    const data = annotationActions.current?.find(value.id)?.browserAnnotation
    if (!data?.baseUri) { toast.info(t('webAnnotation.sentOrRemoved')); return }
    void host.browser.annotate?.({ ...scope, tabId: activeTab }, { type: 'edit', id: value.id, itemId: value.itemId, annotation: data }).catch(error => toast.error(annotationError(error, t)))
  }), [active, scope.accountId, scope.sessionId, activeTab, t])
  useEffect(() => host.browser.onAnnotationEvent?.(event => {
    if (!active || event.accountId !== scope.accountId || event.sessionId !== scope.sessionId || (event.tabId || 'main') !== activeTab) return
    if (event.type === 'state') { setAnnotationPicking(event.active); return }
    // 成功提示由原生工具条显示；全局 Toast 会让 NativeViewport 藏起网页和批注。
    if (event.type === 'captured') return
    const epoch = annotationEpoch.current, target = { ...scope, tabId: activeTab }
    void (async () => {
      let failure: string | undefined
      try {
        const actions = annotationActions.current
        if (!actions?.available) throw new Error(t('webAnnotation.composerUnavailable'))
        if (event.type === 'save') {
          const image = await renderBrowserAnnotation(event.capture.dataUrl,event.annotation)
          const file = await host.browser.saveAnnotation!(scope,event.annotation,image)
          if (epoch !== annotationEpoch.current) throw new Error(t('webAnnotation.chatChanged'))
          if (!actions.save(file)) throw new Error(t('webAnnotation.cannotAttach'))
        } else if (event.type === 'discard') {
          if (!actions.remove?.(event.ids)) throw new Error(t('webAnnotation.cannotDiscard'))
        } else if (!await actions.send?.(event.ids)) throw new Error(t('webAnnotation.sendFailed'))
      } catch (error) { failure = annotationError(error, t).slice(0,1024) }
      await host.browser.annotate?.(target,{ type: 'result', requestId: event.requestId, ...(failure ? { error: failure } : {}) })
    })().catch(error => { if (epoch === annotationEpoch.current) toast.error(annotationError(error, t)) })
  }), [active, scope.accountId, scope.sessionId, activeTab, t])
  const flushAnnotationEdit = () => {
    const pending = pendingAnnotationEdit.current
    if (!pending || annotationHintVisible.current || !annotationViewVisible.current || (pending.request.tabId || 'main') !== activeTabRef.current) return
    pendingAnnotationEdit.current = null
    onAnnotationEditHandled?.(pending.request.requestId)
    if (pending.epoch !== annotationEpoch.current) return
    const data = annotationActions.current?.find(pending.request.id)?.browserAnnotation
    if (!data?.baseUri) { toast.info(t('webAnnotation.sentOrRemoved')); return }
    void host.browser.annotate?.({ ...scope, tabId: activeTabRef.current }, { type: 'edit', id: pending.request.id, itemId: pending.request.itemId, annotation: data })
      .catch(error => { if (pending.epoch === annotationEpoch.current) toast.error(annotationError(error, t)) })
  }
  useEffect(() => {
    if (!annotationEdit || !active) return
    return () => onAnnotationEditHandled?.(annotationEdit.requestId)
  }, [scope.accountId, scope.sessionId, active, annotationEdit?.requestId])
  useEffect(() => {
    if (!annotationEdit || !active || !hydrated || !restored?.ok) return
    const tabId = annotationEdit.tabId || 'main'
    if (!tabsRef.current.some(tab => tab.id === tabId)) {
      onAnnotationEditHandled?.(annotationEdit.requestId)
      toast.error(t('webAnnotation.originalClosed'))
      return
    }
    if (tabId !== activeTabRef.current) {
      annotationViewVisible.current = false
      showTab(tabId)
      return
    }
    pendingAnnotationEdit.current = { request: annotationEdit, epoch: annotationEpoch.current }
    flushAnnotationEdit()
    return () => {
      if (pendingAnnotationEdit.current?.request === annotationEdit) {
        pendingAnnotationEdit.current = null
      }
    }
  }, [annotationEdit?.requestId, active, hydrated, restored?.ok, activeTab])
  const flushAnnotationStart = () => {
    const request = annotationStart.current
    if (!request || annotationHintVisible.current || !annotationViewVisible.current) return
    annotationStart.current = null
    if (request.epoch !== annotationEpoch.current) return
    void (async () => {
      try { await host.browser.annotate?.(request.target,{ type: 'start' }) }
      catch (error) { if (request.epoch === annotationEpoch.current) { setAnnotationPicking(false); toast.error(annotationError(error, t)) } }
      finally { if (request.epoch === annotationEpoch.current) setAnnotationStarting(false) }
    })()
  }
  const startAnnotation = () => {
    if (!annotation?.available || !active || annotationStarting) return
    annotationStart.current = { epoch: annotationEpoch.current, target: { ...targetRef.current } }
    setAnnotationStarting(true)
    setAnnotationHintOpen(false)
    flushAnnotationStart()
  }
  const viewScope: BrowserTarget = { ...scope, tabId: activeTab }
  const blank = !state || state.url === 'about:blank'
  const viewport = (
    <NativeViewport surface="browser" identity={JSON.stringify([viewScope, pageTurnUrl])} active={active && hydrated && restored?.ok && !visibleContent && host.kind === 'electron' && !!host.browser} className="workspace-browser-viewport"
      snapshotKey={state && state.url !== 'about:blank' && !state.error ? JSON.stringify([state.url, state.loading, activeTab]) : null}
      show={bounds => host.browser.show(viewScope, bounds, pageTurnUrl)} onShown={accept}
      onVisibilityChange={visible => { annotationViewVisible.current = visible; if (visible) { flushAnnotationEdit(); flushAnnotationStart() } }} hide={() => host.browser.hide(viewScope)}
      capture={() => host.browser.capture(viewScope)} onError={() => setError('host')}>
      {visibleContent ?? (error ? (
        <div className="workspace-placeholder" role="alert">
          <GlobePlaceholder />
          <p>{t('workspace.browser.errors.' + error)}</p>
          {state?.error && <small>{state.error}</small>}
          {error === 'host' && host.kind === 'electron' && <Button type="button" variant="outline" size="sm" onClick={() => setRestoreVersion(value => value + 1)}>{t('session.retry')}</Button>}
          {error === 'load' && (
            <Button type="button" variant="outline" size="sm" onClick={() => action('reload')}>
              {t('session.retry')}
            </Button>
          )}
        </div>
      ) : blank ? (
        <BrowserStartPage
          value={url}
          onValue={setUrl}
          onNavigate={(input, typed) => void navigate(input, undefined, typed === true)}
        />
      ) : null)}
    </NativeViewport>
  )
  if (!hydrated) return <div className="workspace-browser">{surfaceNavigation && <div className="design-browser-tabs">{surfaceNavigation}</div>}<div className="workspace-placeholder" role="status">{t('session.loading')}</div></div>
  return (
    <div className="workspace-browser">
      <BrowserChrome
        active={active} state={visibleContent ? null : state} url={url} addressRef={address} tabs={displayTabs} activeTabId={activeTab}
        onUrl={setUrl} onNavigate={() => void navigate(url, undefined, true)} onAction={action}
        onShowCanvas={onShowCanvas} surfaceNavigation={surfaceNavigation} navigationOnly={navigationOnly}
        onNewTab={newTab} canNewTab={tabs.length < MAX_BROWSER_TABS} onFocusHost={() => host.browser.focusHost?.()}
        onSelectTab={showTab} onCloseTab={closeTab} onClosePanel={onClosePanel}
        onCapture={capture} onOpenExternal={openExternal} onManageBrowser={onManageBrowser} onCopy={copyUrl}
        onViewSource={fileSource && !visibleContent && samePreview(state?.url, fileSource.url) ? fileSource.open : undefined} bookmarked={bookmarked}
        onImportCookies={canImportCookies && /^https?:/.test(state?.url ?? '') ? chooseProfile : undefined} importCookiesLabel={t('workspace.browser.importCookies')} importing={importing}
        toolbarEnd={toolbarEnd}
        toolbarStart={toolbarStart || annotation && host.browser.annotate ? <>
          {toolbarStart}
          {annotation && host.browser.annotate && <Tooltip open={annotationHintOpen}
            onOpenChange={open => { if (open) annotationHintVisible.current = true; setAnnotationHintOpen(open) }}
            onOpenChangeComplete={open => { annotationHintVisible.current = open; if (!open) { flushAnnotationEdit(); flushAnnotationStart() } }}>
            <TooltipTrigger render={<Button type="button" size="icon-sm" variant="ghost" className="browser-annotation-toggle" aria-label={annotationPicking ? t('webAnnotation.toggleOff') : t('webAnnotation.toggleOn')} disabled={Boolean(!annotation.available || visibleContent || blank || annotationStarting || !annotationPicking && state?.documentReady === false)} aria-pressed={annotationPicking} aria-busy={annotationStarting}
              onClick={() => { if (annotationPicking) void host.browser.annotate?.(targetRef.current,{ type: 'stop' }); else void startAnnotation() }} />}>
              <HugeiconsIcon icon={CursorRectangleSelection01Icon} size={18} strokeWidth={1.5} aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-[calc(100vw-24px)] text-center">
              {!annotation.available ? t('webAnnotation.needUpdate') : <span><span className="block font-medium">{annotationPicking ? t('webAnnotation.toggleOff') : t('webAnnotation.toggleOn')}</span>{t('webAnnotation.pickHint')}<br /><Trans i18nKey="webAnnotation.interactHint" components={{ key: <kbd className="rounded-sm border border-current px-1 font-sans" /> }} /></span>}
            </TooltipContent>
          </Tooltip>}
        </> : undefined}
      />
      {chromeOffer && active && canImportCookies && !chooser && !shownNotice && <BrowserLoginOffer
        canImport={Boolean(state?.url && state.url !== 'about:blank')}
        importing={importing}
        onImport={chooseProfile}
        onDismiss={closeLoginOffer}
      />}
      {active && chooser && state?.url && <form className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-2 text-sm" onSubmit={event => { event.preventDefault(); importChrome() }}>
        <p className="w-full break-all">{t('workspace.browser.cookieImport.scope', { site: new URL(state.url).host })}</p>
        <label>{t('workspace.browser.cookieImport.source')} <select value={chooser.selected} onChange={event => setChooser({ ...chooser, selected: event.target.value })}>
          <option value="" disabled>{t('workspace.browser.cookieImport.select')}</option>
          {chooser.profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
        </select></label>
        <Button size="sm" type="submit" disabled={!chooser.selected}>{t('workspace.browser.cookieImport.confirm')}</Button>
        <Button size="sm" variant="ghost" type="button" onClick={() => setChooser(null)}>{t('common.cancel')}</Button>
      </form>}
      {active && shownNotice && <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-1 text-xs text-muted-foreground">
        <p role="status">{t('workspace.browser.cookieImport.' + shownNotice)}</p>
        {showReceipt && refreshFailure === receipt && <span role="status">{t('workspace.browser.cookieImport.refreshUnavailable')}</span>}
        {showReceipt && !visibleContent && state?.documentId && host.browser.reloadDocument && <Button size="sm" variant="outline" onClick={refreshReceipt}>{t('workspace.browser.cookieImport.refresh')}</Button>}
        {['failed', 'profileGone', 'profilesFailed', 'noProfiles'].includes(shownNotice) && <Button size="sm" variant="outline" onClick={chooseProfile}>{t('session.retry')}</Button>}
        {!['loading', 'importing'].includes(shownNotice) && <Button size="sm" variant="ghost" onClick={clearNotice}>{t('common.close')}</Button>}
      </div>}
      {state?.loading && <div className="workspace-browser-loading" />}
      {visibleSidebar ? <div className={'design-browser-stage' + (letterbox && (visibleContent || samePreview(state?.url, navigation?.url)) ? ' is-letterbox' : '')}>{visibleSidebar}{viewport}</div> : viewport}
    </div>
  )
}
const CHROME_IMPORT_PROMPT_KEY = 'monkeyai.browser.chrome-import-dismissed'
function chromeImportPromptDismissed(): boolean {
  try { return localStorage.getItem(CHROME_IMPORT_PROMPT_KEY) === '1' } catch { return false }
}
function rememberChromeImportPromptDismissed(): void {
  try { localStorage.setItem(CHROME_IMPORT_PROMPT_KEY, '1') } catch { /* 存不住时，这次页面里的关闭仍然生效。 */ }
}
function canonicalBrowserUrl(value?: string | null): string {
  if (!value || value === 'about:blank') return ''
  try { return browserUrl(value) } catch { return value }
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
const INSPIRATION_CATEGORY_KEYS: Record<InspirationCategoryId, string> = {
  filmMotion: 'workspace.browser.inspiration.category.filmMotion',
  visualDesign: 'workspace.browser.inspiration.category.visualDesign',
  brandCreative: 'workspace.browser.inspiration.category.brandCreative',
  architectureProduct: 'workspace.browser.inspiration.category.architectureProduct',
}

function InspirationLogo({ site }: { site: InspirationSite }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <span className="design-browser-site-mark" aria-hidden="true">{inspirationSiteMark(site.title)}</span>
  return <img src={inspirationLogo(site.id)} data-logo-background={inspirationLogoBackground(site.id)} alt="" width={16} height={16} onError={() => setFailed(true)} />
}

function BrowserStartPage({ value, onValue, onNavigate }: { value: string; onValue(value: string): void; onNavigate(value: string, typed?: boolean): void }) {
  const { t, i18n } = useTranslation()
  const preferred = inspirationRegion(i18n?.language ?? 'zh')
  const [region, setRegion] = useState<InspirationRegion>(preferred)
  const [offset, setOffset] = useState(0)
  useEffect(() => { setRegion(preferred); setOffset(0) }, [preferred])
  const searchLabel = t('workspace.browser.inspiration.search')
  return <div className="design-browser-start">
    <div className="design-browser-start-search-wrap">
      <img className="design-browser-start-mark" src="/browser-sites/monkeyai-browser.gif" alt="" />
      <form className="design-browser-start-search" onSubmit={event => { event.preventDefault(); onNavigate(value, true) }}>
        <input value={value} onChange={event => onValue(event.target.value)} placeholder={searchLabel} aria-label={searchLabel} />
      </form>
    </div>
    <section className="design-browser-inspiration" aria-labelledby="design-browser-inspiration-title">
      <header>
        <h2 id="design-browser-inspiration-title">{t('workspace.browser.inspiration.title')}</h2>
        <div className="design-browser-inspiration-actions">
          <button type="button" className="design-browser-inspiration-shuffle" data-inspiration-shuffle onClick={() => setOffset(current => current + INSPIRATION_VISIBLE_COUNT)}>{t('workspace.browser.inspiration.shuffle')}</button>
          <div className="design-browser-region-switch" role="group" aria-label={t('workspace.browser.inspiration.regionLabel')}>
            {(['domestic', 'overseas'] as const).map(item => <button type="button" key={item} data-region={item} aria-pressed={region === item} onClick={() => { setRegion(item); setOffset(0) }}>
              {t(`workspace.browser.inspiration.region.${item}`)}
              <span>{inspirationSites(item).length}</span>
            </button>)}
          </div>
        </div>
      </header>
      <div className="design-browser-inspiration-grid">
        {INSPIRATION_CATEGORY_ORDER.map(category => <section className="design-browser-inspiration-category" key={category} aria-labelledby={`design-browser-inspiration-${category}`}>
          <h3 id={`design-browser-inspiration-${category}`}>{t(INSPIRATION_CATEGORY_KEYS[category])}</h3>
          <div>
            {inspirationWindow(inspirationSites(region, category), offset).map(site => <button type="button" className="design-browser-site" key={site.id} data-site-id={site.id} title={site.url} aria-label={t('workspace.browser.inspiration.openSite', { title: site.title })} onClick={() => onNavigate(site.url)}>
              <InspirationLogo site={site} />
              <span className="design-browser-site-title">{site.title}</span>
            </button>)}
          </div>
        </section>)}
      </div>
    </section>
  </div>
}

function addressOrSearch(text: string): string {
  const looksLikeUrl = /^[\\/]/.test(text) || /^[a-z][\w+.-]*:/i.test(text)
    || /^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|\[[\da-f:]+\])(?::\d+)?(?:[/?#]|$)/i.test(text)
    || /^[\p{L}\p{M}\p{N}_-]+(?:\.[\p{L}\p{M}\p{N}_-]+)+(?:[:/?#]\S*)?$/u.test(text)
  return looksLikeUrl ? text : `https://www.baidu.com/s?wd=${encodeURIComponent(text)}`
}

function GlobePlaceholder() {
  return <HugeiconsIcon icon={Globe02Icon} size={26} className="text-muted-foreground/40" aria-hidden="true" />
}

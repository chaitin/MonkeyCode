/**
 * [INPUT]: 依赖本机浏览器宿主、可信工作台页面与用户可见状态。
 * [OUTPUT]: 提供带站点图标快照的搜索、分页正文、受限本地文件预览、页签重建与后台新开页和可见状态协调。
 * [POS]: 执行设备的浏览器能力；浏览器事件返回本机工作台，不借用远程工作台身份。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BrowserWindow, type WebContents } from 'electron'
import { applicationWorkspace, workspaceOwner } from '../ipc'
import type { WorkspaceOwner } from '../workbench-owner'
import { BROWSER_URL_LIMIT, BROWSER_TEXT_LIMIT, browserOrigin, isSourceFavicon, type BrowserText, type BrowserSearchEngine, type BrowserScope } from '@monkeyai/protocol/browser'
import type { BrowserHost } from '../browser-host'
import { readPageText, readSearchContent, readPageFavicon, snapshotFavicon } from '../../../../browser-extension/src/content.ts'
import { loadIconBytes, resolveSearchIcons } from './search-favicon.ts'

export interface BrowserResearchHit {
  favicon?: string
  title: string
  url: string
  snippet: string
}

export type BrowserResearchPage = BrowserText & { favicon?: string; rawTabId?: number }

export interface BrowserResearchResult {
  query: string
  hits: BrowserResearchHit[]
  summary: string
  searchUrl: string
  pageQuery?: string
}

export type BrowserPageAccess = <T>(scope: BrowserScope, rawTabId: number, tool: 'browser_research' | 'browser_builtin_open', signal: AbortSignal, run: (signal: AbortSignal) => Promise<T>) => Promise<T>

const SEARCH_ENDPOINTS: Record<BrowserSearchEngine, string> = { baidu: 'https://www.baidu.com/s?wd=', bing: 'https://www.bing.com/search?q=', google: 'https://www.google.com/search?q=' }
const BACKGROUND_TAB = 'agent-background'
const MAX_HITS = 8
const PAGE_TIMEOUT_MS = 20_000
let embedded: BrowserHost | undefined
const panelVisibility = new Map<string, boolean>()

const visibilityKey = (scope: BrowserScope) => `${scope.accountId}:${scope.sessionId}`

export function reportEmbeddedBrowserVisibility(scope: BrowserScope, visible: boolean): void {
  panelVisibility.set(visibilityKey(scope), visible)
}

export function bindEmbeddedBrowser(host: BrowserHost): void {
  embedded = host
}

function browserOwner(): WorkspaceOwner | undefined {
  const application = applicationWorkspace()
  if (application) return application
  const window = BrowserWindow.getAllWindows().find(owner => !owner.isDestroyed())
  return window ? workspaceOwner(window.webContents) ?? undefined : undefined
}

export async function restoreEmbeddedBrowserPages(scope: BrowserScope): Promise<void> {
  const owner = browserOwner()
  if (owner && !owner.isDestroyed()) await embedded?.ready(owner, scope)
}

export async function openEmbeddedBrowserPage(scope: BrowserScope, url: string, signal: AbortSignal) {
  const owner = browserOwner()
  if (!embedded || !owner || owner.isDestroyed()) throw new Error('browser_builtin_unavailable')
  const target = { ...scope, tabId: 'tab-' + crypto.randomUUID() }
  await embedded.ready(owner, scope)
  const contents = embedded.contents(owner, target)
  await waitForLoad(contents, url, signal, () => { embedded!.openTab(owner, target, url) })
  return { tabId: contents.id, url: contents.getURL(), title: contents.getTitle(), active: false, windowId: owner.id }
}

export function embeddedBrowserPages(scope: BrowserScope): ReturnType<BrowserHost['automationPages']> {
  return embedded?.automationPages(scope) ?? []
}

export function closeEmbeddedBrowserPage(scope: BrowserScope, contentsId: number): boolean {
  return embedded?.closeAutomation(scope, contentsId) ?? false
}

function clean(value: unknown, max: number): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function searchUrl(query: string, engine: BrowserSearchEngine): string {
  return SEARCH_ENDPOINTS[engine] + encodeURIComponent(query)
}

function normalizedQuery(value: string): string {
  return clean(value, 4096).replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim()
}

function queryFromUrl(value: string): string {
  try {
    const url = new URL(value)
    return normalizedQuery(url.searchParams.get('wd') || url.searchParams.get('q') || '')
  } catch {
    return ''
  }
}

function waitForLoad(contents: WebContents, expectedUrl: string, signal: AbortSignal, navigate: () => void): Promise<void> {
  const expected = queryFromUrl(expectedUrl)
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {
      if (timer) clearTimeout(timer)
      contents.removeListener('did-finish-load', done)
      contents.removeListener('did-stop-loading', done)
      contents.removeListener('did-fail-load', failed)
      signal.removeEventListener('abort', cancelled)
    }
    const done = () => {
      if (contents.isDestroyed()) return
      const current = contents.getURL()
      const ready = expectedUrl.startsWith('file:') ? current === new URL(expectedUrl).href
        : expected ? current.includes('baidu.com/s') || queryFromUrl(current) === expected
        : current.startsWith('http') && !current.includes('/s?wd=') && !current.includes('/link?url=')
      if (!ready) return
      cleanup()
      resolve()
    }
    const failed = (_event: unknown, code: number, description: string, url: string, isMainFrame: boolean) => {
      if (!isMainFrame || code === -3) return
      cleanup()
      reject(new Error(description || `browser_research_load_failed:${code}:${url}`))
    }
    const cancelled = () => { cleanup(); reject(new Error('cancelled')) }
    contents.on('did-finish-load', done)
    contents.on('did-stop-loading', done)
    contents.on('did-fail-load', failed)
    signal.addEventListener('abort', cancelled, { once: true })
    if (signal.aborted) { cancelled(); return }
    timer = setTimeout(() => { cleanup(); reject(new Error('browser_research_timeout')) }, PAGE_TIMEOUT_MS)
    try { navigate() } catch (error) { cleanup(); reject(error) }
  })
}

async function readSearch(contents: WebContents, requestedQuery: string, engine: BrowserSearchEngine, signal: AbortSignal): Promise<{ pageUrl: string; pageQuery: string; summary: string; hits: BrowserResearchHit[] }> {
  const searchPage = contents.getURL()
  const value = await contents.executeJavaScript('(' + readSearchContent.toString() + ')(' + JSON.stringify(engine) + ',' + MAX_HITS + ',' + snapshotFavicon.toString() + ')', true) as { pageUrl?: unknown; pageQuery?: unknown; summary?: unknown; hits?: unknown }
  if (!value || !Array.isArray(value.hits)) throw new Error('browser_research_invalid_search_page')
  const pageQuery = normalizedQuery(String(value.pageQuery || '')) || queryFromUrl(String(value.pageUrl || contents.getURL()))
  if (pageQuery && pageQuery !== normalizedQuery(requestedQuery) && !contents.getURL().includes('baidu.com/s')) throw new Error(`browser_research_query_mismatch:${pageQuery}`)
  const hits = value.hits.slice(0, MAX_HITS).flatMap(item => {
    if (!item || typeof item !== 'object') return []
    const url = String((item as { url?: unknown }).url ?? '').trim()
    if (url.length > BROWSER_URL_LIMIT) return []
    try { if (!['http:', 'https:'].includes(new URL(url).protocol)) return [] } catch { return [] }
    const title = clean((item as { title?: unknown }).title, 512)
    const snippet = clean((item as { snippet?: unknown }).snippet, 1200)
    const favicon = (item as BrowserResearchHit).favicon
    const faviconUrl = typeof item.faviconUrl === 'string' ? item.faviconUrl : undefined
    return title && url ? [{ title, url, snippet, faviconUrl, ...(isSourceFavicon(favicon) ? { favicon } : {}) }] : []
  })
  const page = new URL(searchPage)
  if (page.protocol === 'https:' && [new URL(SEARCH_ENDPOINTS[engine]).hostname, ...(engine === 'bing' ? ['cn.bing.com'] : [])].includes(page.hostname) && contents.getURL() === searchPage) {
    await resolveSearchIcons(hits, signal, async (url, current) => {
      const icon = await loadIconBytes(url, current)
      if (!icon || current.aborted || contents.isDestroyed() || contents.getURL() !== searchPage) return
      // 仅在隔离的浏览器环境解码不可信的图片；传给会话的是既有规格的 PNG 小图。
      const src = 'data:' + icon.mime + ';base64,' + icon.bytes
      const code = '(async()=>{const i=new Image();i.src=' + JSON.stringify(src) + ';await i.decode();return (' + snapshotFavicon.toString() + ')(i)})()'
      const result: unknown = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code }])
      return isSourceFavicon(result) ? result : undefined
    })
  }
  if (signal.aborted) throw new Error('cancelled')
  return { pageUrl: String(value.pageUrl || contents.getURL()), pageQuery, summary: clean(value.summary, 4000), hits: hits.map(({ faviconUrl: _omit, ...hit }) => hit) }
}

async function readArticle(contents: WebContents): Promise<BrowserResearchPage> {
  const page = await contents.executeJavaScript('(' + readPageText.toString() + ')(0,' + BROWSER_TEXT_LIMIT + ')', true) as BrowserText
  if (!page.url.startsWith('http') || page.url !== contents.getURL()) return page
  try {
    const code = '(' + readPageFavicon.toString() + ')(' + JSON.stringify(page.url) + ',' + snapshotFavicon.toString() + ')'
    const icon: unknown = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code }])
    if (isSourceFavicon(icon)) return { ...page, favicon: icon }
  } catch { /* 导航、关闭或不支持图标读取时仍返回已取得的正文。 */ }
  return page
}

export class BrowserResearch {
  constructor(private readonly ownerFor: (scope: BrowserScope) => WorkspaceOwner | undefined = browserOwner, private readonly access: BrowserPageAccess = (_scope, _tabId, _tool, signal, run) => run(signal)) {}

  private target(scope: BrowserScope, foreground: boolean): BrowserScope & { tabId: string } {
    return { ...scope, tabId: foreground ? 'main' : BACKGROUND_TAB }
  }

  private presentResearch(owner: WorkspaceOwner, scope: BrowserScope, url: string): void {
    owner.webContents.send('workspace:browser:research', { accountId: scope.accountId, sessionId: scope.sessionId, url, phase: 'show' })
  }

  async open(scope: BrowserScope, value: string, signal: AbortSignal): Promise<BrowserResearchPage> {
    if (!embedded) throw new Error('browser_unavailable')
    browserOrigin(value, true)
    const url = new URL(value)
    const owner = this.ownerFor(scope)
    if (!owner || owner.isDestroyed()) throw new Error('browser_unavailable')
    // 可见状态只来自客户端，Agent 不能通过参数或工具改变面板开关。
    await embedded.ready(owner, scope)
    const foreground = this.visibility(scope).visible
    const target = this.target(scope, foreground)
    const contents = embedded.contents(owner, target)
    return this.access(scope, contents.id, 'browser_builtin_open', signal, async current => {
      if (current.aborted) throw new Error('cancelled')
      if (foreground && this.visibility(scope).visible) this.presentResearch(owner, scope, url.href)
      if (!foreground) embedded!.hide(owner, target)
      await waitForLoad(contents, url.href, current, () => { embedded!.navigate(owner, target, url.href) })
      if (current.aborted) throw new Error('cancelled')
      return { ...await readArticle(contents), rawTabId: contents.id }
    })
  }

  async search(scope: BrowserScope, queries: string[], signal: AbortSignal, engine: BrowserSearchEngine = 'baidu'): Promise<BrowserResearchResult[]> {
    if (queries.length < 1) throw new Error('invalid_browser_arguments')
    if (!embedded) throw new Error('browser_unavailable')
    const owner = this.ownerFor(scope)
    if (!owner || owner.isDestroyed()) throw new Error('browser_unavailable')
    const results: BrowserResearchResult[] = []
    for (const query of queries) {
      if (signal.aborted) throw new Error('cancelled')
      const url = searchUrl(query, engine)
      // 每条查询重新读取用户选择，关闭面板不打断检索。
      const foreground = this.visibility(scope).visible
      const target = this.target(scope, foreground)
      const contents = embedded.contents(owner, target)
      const parsed = await this.access(scope, contents.id, 'browser_research', signal, async current => {
        if (current.aborted) throw new Error('cancelled')
        if (foreground && this.visibility(scope).visible) this.presentResearch(owner, scope, url)
        if (!foreground) embedded!.hide(owner, target)
        await waitForLoad(contents, url, current, () => { embedded!.navigate(owner, target, url) })
        if (current.aborted) throw new Error('cancelled')
        return readSearch(contents, query, engine, current)
      })
      results.push({ query, hits: parsed.hits, summary: parsed.summary, searchUrl: parsed.pageUrl, pageQuery: parsed.pageQuery })
    }
    return results
  }

  visibility(scope: BrowserScope): { visible: boolean } {
    return { visible: panelVisibility.get(visibilityKey(scope)) ?? false }
  }

  close(): void {
    panelVisibility.clear()
  }
}

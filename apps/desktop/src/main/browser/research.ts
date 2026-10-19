/**
 * [INPUT]: 依赖本机浏览器宿主、可信工作台页面与用户可见状态。
 * [OUTPUT]: 提供 BrowserResearch 的搜索、页面读取和可见状态协调。
 * [POS]: 执行设备的浏览器能力；浏览器事件返回本机工作台，不借用远程工作台身份。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BrowserWindow, type WebContents } from 'electron'
import { applicationWorkspace, workspaceOwner } from '../ipc'
import type { WorkspaceOwner } from '../workbench-owner'
import { browserOrigin, type BrowserScope } from '@monkeyai/protocol/browser'
import type { BrowserHost } from '../browser-host'

export interface BrowserResearchHit {
  title: string
  url: string
  snippet: string
}

export interface BrowserResearchPage {
  title: string
  url: string
  text: string
}

export interface BrowserResearchResult {
  query: string
  hits: BrowserResearchHit[]
  summary: string
  searchUrl: string
  pageQuery?: string
}

export type BrowserPageAccess = <T>(scope: BrowserScope, rawTabId: number, tool: 'browser_research' | 'browser_builtin_open', signal: AbortSignal, run: (signal: AbortSignal) => Promise<T>) => Promise<T>

const SEARCH_ENDPOINT = 'https://www.baidu.com/s?wd='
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

export function embeddedBrowserPages(scope: BrowserScope): ReturnType<BrowserHost['automationPages']> {
  return embedded?.automationPages(scope) ?? []
}

function clean(value: unknown, max: number): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function searchUrl(query: string): string {
  return SEARCH_ENDPOINT + encodeURIComponent(query)
}

function normalizedQuery(value: string): string {
  return clean(value, 512).replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim()
}

function queryFromUrl(value: string): string {
  try {
    const url = new URL(value)
    return normalizedQuery(url.searchParams.get('wd') || url.searchParams.get('q') || '')
  } catch {
    return ''
  }
}

function waitForLoad(contents: WebContents, expectedUrl: string, signal: AbortSignal): Promise<void> {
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
      const ready = expected ? current.includes('baidu.com/s') || queryFromUrl(current) === expected : current.startsWith('http') && !current.includes('/s?wd=') && !current.includes('/link?url=')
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
  })
}

async function readSearch(contents: WebContents, requestedQuery: string): Promise<{ pageUrl: string; pageQuery: string; summary: string; hits: BrowserResearchHit[] }> {
  const value = await contents.executeJavaScript(`(() => {
    const input = document.querySelector('#kw, input[name="wd"]')
    const summaryNode = [...document.querySelectorAll('div,section')].find(node => {
      const text = node.innerText || ''
      return /百度AI|总结全网/.test(text) && text.length > 40 && text.length < 6000 && ![...node.children].some(child => /百度AI|总结全网/.test(child.innerText || '') && child.innerText.length > 40)
    })
    const cards = [...document.querySelectorAll('#content_left .result, #content_left .c-container, #content_left h3')].slice(0, ${MAX_HITS})
    const hits = cards.map(node => {
      const link = node.matches('h3') ? node.querySelector('a') : node.querySelector('h3 a, h3.t a')
      const card = node.closest?.('.result, .c-container') || node
      const snippet = card.querySelector?.('.c-abstract, .c-span-last, .content-right_8Zs40')
      const directUrl = card.getAttribute?.('mu') || card.getAttribute?.('data-landurl') || link?.getAttribute?.('data-landurl')
      return { title: link?.textContent || '', url: directUrl || link?.href || '', snippet: snippet?.textContent || '' }
    })
    return { pageUrl: location.href, pageQuery: input?.value || '', summary: summaryNode?.innerText || '', hits }
  })()`, true) as { pageUrl?: unknown; pageQuery?: unknown; summary?: unknown; hits?: unknown }
  if (!value || !Array.isArray(value.hits)) throw new Error('browser_research_invalid_search_page')
  const pageQuery = normalizedQuery(String(value.pageQuery || '')) || queryFromUrl(String(value.pageUrl || contents.getURL()))
  if (pageQuery && pageQuery !== normalizedQuery(requestedQuery) && !contents.getURL().includes('baidu.com/s')) throw new Error(`browser_research_query_mismatch:${pageQuery}`)
  const hits = value.hits.flatMap(item => {
    if (!item || typeof item !== 'object') return []
    const url = clean((item as { url?: unknown }).url, 2048)
    try { if (!['http:', 'https:'].includes(new URL(url).protocol)) return [] } catch { return [] }
    const title = clean((item as { title?: unknown }).title, 512)
    const snippet = clean((item as { snippet?: unknown }).snippet, 1200)
    return title && url ? [{ title, url, snippet }] : []
  })
  return { pageUrl: clean(value.pageUrl, 2048), pageQuery, summary: clean(value.summary, 4000), hits }
}

async function readArticle(contents: WebContents): Promise<BrowserResearchPage> {
  const value = await contents.executeJavaScript(`(() => ({ title: document.title, url: location.href, text: (document.body?.innerText || '').replace(/\\s+/g, ' ').slice(0, 4000) }))()`, true) as { title?: unknown; url?: unknown; text?: unknown }
  return { title: clean(value?.title, 512), url: clean(value?.url, 2048), text: clean(value?.text, 4000) }
}

export class BrowserResearch {
  constructor(private readonly ownerFor: (scope: BrowserScope) => WorkspaceOwner | undefined = () => {
    const application = applicationWorkspace()
    if (application) return application
    const window = BrowserWindow.getAllWindows().find(owner => !owner.isDestroyed())
    return window ? workspaceOwner(window.webContents) ?? undefined : undefined
  }, private readonly access: BrowserPageAccess = (_scope, _tabId, _tool, signal, run) => run(signal)) {}

  private target(scope: BrowserScope, foreground: boolean): BrowserScope & { tabId: string } {
    return { ...scope, tabId: foreground ? 'main' : BACKGROUND_TAB }
  }

  private presentResearch(owner: WorkspaceOwner, scope: BrowserScope, url: string): void {
    owner.webContents.send('workspace:browser:research', { accountId: scope.accountId, sessionId: scope.sessionId, url, phase: 'show' })
  }

  async open(scope: BrowserScope, value: string, signal: AbortSignal): Promise<BrowserResearchPage> {
    if (!embedded) throw new Error('browser_unavailable')
    browserOrigin(value)
    const url = new URL(value)
    const owner = this.ownerFor(scope)
    if (!owner || owner.isDestroyed()) throw new Error('browser_unavailable')
    // 可见状态只来自客户端，Agent 不能通过参数或工具改变面板开关。
    const foreground = this.visibility(scope).visible
    const target = this.target(scope, foreground)
    const contents = embedded.contents(owner, target)
    return this.access(scope, contents.id, 'browser_builtin_open', signal, async current => {
      if (current.aborted) throw new Error('cancelled')
      if (foreground && this.visibility(scope).visible) this.presentResearch(owner, scope, url.href)
      if (!foreground) embedded!.hide(owner, target)
      const loading = waitForLoad(contents, url.href, current)
      embedded!.navigate(owner, target, url.href)
      await loading
      if (current.aborted) throw new Error('cancelled')
      return readArticle(contents)
    })
  }

  async search(scope: BrowserScope, queries: string[], signal: AbortSignal): Promise<BrowserResearchResult[]> {
    if (queries.length < 1) throw new Error('browser_research_requires_multiple_queries')
    if (!embedded) throw new Error('browser_unavailable')
    const owner = this.ownerFor(scope)
    if (!owner || owner.isDestroyed()) throw new Error('browser_unavailable')
    const results: BrowserResearchResult[] = []
    for (const query of queries) {
      if (signal.aborted) throw new Error('cancelled')
      const url = searchUrl(query)
      // 每条查询重新读取用户选择，关闭面板不打断检索。
      const foreground = this.visibility(scope).visible
      const target = this.target(scope, foreground)
      const contents = embedded.contents(owner, target)
      const parsed = await this.access(scope, contents.id, 'browser_research', signal, async current => {
        if (current.aborted) throw new Error('cancelled')
        if (foreground && this.visibility(scope).visible) this.presentResearch(owner, scope, url)
        if (!foreground) embedded!.hide(owner, target)
        const loading = waitForLoad(contents, url, current)
        embedded!.navigate(owner, target, url)
        await loading
        if (current.aborted) throw new Error('cancelled')
        return readSearch(contents, query)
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

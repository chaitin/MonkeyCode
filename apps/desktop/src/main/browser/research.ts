import { BrowserWindow, WebContentsView, session, type WebContents } from 'electron'
import type { BrowserScope } from '@monkeyai/protocol/browser'

export interface BrowserResearchHit {
  title: string
  url: string
  snippet: string
}

export interface BrowserResearchResult {
  query: string
  hits: BrowserResearchHit[]
  verification: 'search_snippet_only'
  nextStep: 'webfetch_selected_urls'
}

const SEARCH_ENDPOINT = 'https://www.bing.com/search?setlang=en-US&cc=US&q='
const SEARCH_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const MAX_HITS = 10
const PAGE_TIMEOUT_MS = 15_000
const MAX_QUERY_WORDS = 12

function validateQueries(queries: string[]): void {
  if (queries.length < 3) throw new Error('browser_research_requires_multiple_queries')
  if (queries.some(query => query.trim().split(/\s+/).filter(Boolean).length > MAX_QUERY_WORDS)) {
    throw new Error('browser_research_query_too_broad')
  }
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

function relevantToQuery(item: { title: string; url: string; snippet: string }, query: string): boolean {
  const haystack = `${item.title} ${item.url} ${item.snippet}`.toLocaleLowerCase()
  const quoted = [...query.matchAll(/["“”]([^"“”]+)["“”]/g)].map(match => match[1].trim().toLocaleLowerCase()).filter(Boolean)
  if (quoted.length) return quoted.some(phrase => haystack.includes(phrase))
  const terms = query.toLocaleLowerCase().split(/\s+/).map(term => term.replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, '')).filter(term => term.length > 1)
  return terms.length === 0 || terms.filter(term => haystack.includes(term)).length >= Math.max(1, Math.ceil(terms.length / 3))
}

function waitForLoad(contents: WebContents, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {
      if (timer) clearTimeout(timer)
      contents.removeListener('did-finish-load', done)
      contents.removeListener('did-fail-load', failed)
      signal.removeEventListener('abort', cancelled)
    }
    const done = () => { cleanup(); resolve() }
    const failed = (_event: unknown, _code: number, description: string, _url: string, isMainFrame: boolean) => {
      if (!isMainFrame) return
      cleanup(); reject(new Error(description || 'browser_research_load_failed'))
    }
    const cancelled = () => { cleanup(); reject(new Error('cancelled')) }
    contents.once('did-finish-load', done)
    contents.on('did-fail-load', failed)
    signal.addEventListener('abort', cancelled, { once: true })
    if (signal.aborted) { cancelled(); return }
    timer = setTimeout(() => { cleanup(); reject(new Error('browser_research_timeout')) }, PAGE_TIMEOUT_MS)
  })
}

interface ParsedSearchPage {
  pageUrl: string
  pageQuery: string
  hits: BrowserResearchHit[]
}

async function readResults(contents: WebContents, requestedQuery: string): Promise<ParsedSearchPage> {
  const value = await contents.executeJavaScript(`(() => {
    const bing = Array.from(document.querySelectorAll('li.b_algo')).slice(0, ${MAX_HITS}).map(node => {
      const link = node.querySelector('h2 a')
      const snippet = node.querySelector('.b_caption p')
      return { title: link?.textContent || '', url: link?.href || '', snippet: snippet?.textContent || '' }
    })
    const duck = Array.from(document.querySelectorAll('.result')).slice(0, ${MAX_HITS}).map(node => {
      const link = node.querySelector('a.result__a')
      const snippet = node.querySelector('.result__snippet')
      return { title: link?.textContent || '', url: link?.href || '', snippet: snippet?.textContent || '' }
    })
    const input = document.querySelector('input[name="q"], textarea[name="q"]')
    return { pageUrl: location.href, pageQuery: input?.value || '', hits: (bing.length ? bing : duck).filter(item => /^https?:\\/\\//.test(String(item.url))) }
  })()`, true)
  if (!value || typeof value !== 'object' || !Array.isArray((value as { hits?: unknown }).hits)) throw new Error('browser_research_invalid_search_page')
  const page = value as { pageUrl?: unknown; pageQuery?: unknown; hits: unknown[] }
  const pageQuery = normalizedQuery(String(page.pageQuery ?? ''))
  if (!pageQuery || pageQuery !== normalizedQuery(requestedQuery)) throw new Error('browser_research_query_mismatch')
  const hits = page.hits.flatMap(item => {
    if (!item || typeof item !== 'object') return []
    const url = clean((item as { url?: unknown }).url, 2048)
    try { if (!['http:', 'https:'].includes(new URL(url).protocol)) return [] } catch { return [] }
    const title = clean((item as { title?: unknown }).title, 512)
    const snippet = clean((item as { snippet?: unknown }).snippet, 1200)
    return title && url ? [{ title, url, snippet }] : []
  }).filter(item => relevantToQuery(item, requestedQuery))
  return { pageUrl: clean(page.pageUrl, 2048), pageQuery, hits }
}

export class BrowserResearch {
  private active = new Set<WebContentsView>()
  constructor(private readonly ownerFor: (scope: BrowserScope) => BrowserWindow | undefined) {}

  async search(scope: BrowserScope, queries: string[], signal: AbortSignal): Promise<BrowserResearchResult[]> {
    validateQueries(queries)
    const owner = this.ownerFor(scope)
    if (!owner || owner.isDestroyed()) throw new Error('browser_unavailable')
    const partition = 'persist:monkeyai-browser-' + scope.accountId
    const isolated = session.fromPartition(partition)
    isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
    isolated.setPermissionCheckHandler(() => false)
    const jobs = queries.map(query => this.runQuery(owner, partition, query, signal))
    return Promise.all(jobs)
  }

  private async runQuery(owner: BrowserWindow, partition: string, query: string, signal: AbortSignal): Promise<BrowserResearchResult> {
    const view = new WebContentsView({ webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } })
    // WebContentsView requires an owner, but remains invisible and occupies no user-facing area.
    owner.contentView.addChildView(view)
    view.setBounds({ x: 0, y: 0, width: 1, height: 1 })
    view.setVisible(false)
    this.active.add(view)
    try {
      view.webContents.setUserAgent(SEARCH_USER_AGENT)
      const loading = waitForLoad(view.webContents, signal)
      await view.webContents.loadURL(searchUrl(query))
      await loading
      const page = await readResults(view.webContents, query)
      return { query, hits: page.hits, verification: 'search_snippet_only', nextStep: 'webfetch_selected_urls' }
    } finally {
      this.active.delete(view)
      if (!owner.isDestroyed()) owner.contentView.removeChildView(view)
      if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false })
    }
  }

  close(): void {
    for (const view of this.active) {
      if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false })
    }
    this.active.clear()
  }
}

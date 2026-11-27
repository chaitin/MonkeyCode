/**
 * [INPUT]: 依赖浏览器操作与产物服务、工具投影和界面组件。
 * [OUTPUT]: 查看浏览器工具详情时操作结果默认展开，复用通用结果的后置悬浮箭头和键盘折叠样式，更新保留展开选择；结果、地址、参数、快照和错误保留文字选择。
 * [POS]: 浏览器工具专用渲染器；快照与截图按需读取，保留服务端产物身份。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, Globe02Icon, LinkSquare01Icon, Search01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { CodeSnippet } from '@/shared/ui/CodeSnippet'
import { isStructuredJson } from './presentation'
import { MotionBody, revealDetails } from './disclosure-motion'
import type { BrowserArtifactContent, BrowserOperation, BrowserTab } from '@monkeyai/protocol/browser'
import { browserArtifact, browserOperation } from '@/services/browser'
import type { ToolCallView } from './types'

/** Opaque handles the model passes around; they say nothing to a reader. */
const OPAQUE = new Set(['tabId', 'snapshotId', 'ref', 'frameId', 'dialogId', 'downloadId', 'fileIds'])
/** These carry their result in an artifact behind a button, not in `data`. */
const ARTIFACT_TOOLS = new Set(['browser_snapshot', 'browser_screenshot'])

interface ResearchHit { title: string; url: string; snippet: string }
interface ResearchResult { query: string; hits: ResearchHit[]; page?: { title: string; url: string } }
interface ReadPage { title: string; url: string; text: string }

function researchResults(value: unknown): ResearchResult[] | null {
  if (!Array.isArray(value)) return null
  const results: ResearchResult[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || typeof (item as { query?: unknown }).query !== 'string' || !Array.isArray((item as { hits?: unknown }).hits)) return null
    const record = item as { query: string; hits: unknown[]; page?: unknown }
    const hits = record.hits.flatMap(hit => {
      if (!hit || typeof hit !== 'object') return []
      const candidate = hit as { title?: unknown; url?: unknown; snippet?: unknown }
      return typeof candidate.title === 'string' && typeof candidate.url === 'string'
        ? [{ title: candidate.title, url: candidate.url, snippet: typeof candidate.snippet === 'string' ? candidate.snippet : '' }]
        : []
    })
    const page = record.page && typeof record.page === 'object'
      && typeof (record.page as { title?: unknown }).title === 'string'
      && typeof (record.page as { url?: unknown }).url === 'string'
      ? { title: (record.page as { title: string }).title, url: (record.page as { url: string }).url }
      : undefined
    results.push({ query: record.query, hits, page })
  }
  return results
}

function researchOutput(output: string | undefined): ResearchResult[] | null {
  if (!output) return null
  try {
    const value = JSON.parse(output)
    return researchResults(value?.data ?? value)
  } catch { return null }
}

function readPage(value: unknown): ReadPage | null {
  if (!value || typeof value !== 'object') return null
  const page = value as { title?: unknown; url?: unknown; text?: unknown }
  return typeof page.title === 'string' && typeof page.url === 'string' && typeof page.text === 'string'
    ? { title: page.title, url: page.url, text: page.text }
    : null
}

function readPageOutput(output: string | undefined): ReadPage | null {
  if (!output) return null
  try {
    const value = JSON.parse(output)
    return readPage(value?.data ?? value)
  } catch { return null }
}

function hostname(value: string): string {
  try { return new URL(value).hostname.replace(/^www\./, '') } catch { return '' }
}

function BrowserResearchDetails({ results }: { results: ResearchResult[] }) {
  const { t } = useTranslation()
  const count = results.reduce((total, result) => total + result.hits.length, 0)
  return <div className="browser-research-results">
    <div className="browser-research-heading">
      <HugeiconsIcon icon={Search01Icon} size={14} aria-hidden="true" />
      <span>{t('browserControl.researchResults')}</span>
      <span>{t('browserControl.researchMatches', { count })}</span>
    </div>
    {results.length ? <ol className="browser-research-groups">
      {results.map((result, index) => <li key={`${result.query}/${index}`} className="browser-research-group">
        <div className="browser-research-query"><HugeiconsIcon icon={Globe02Icon} size={15} aria-hidden="true" /><span className="select-text">{result.query}</span></div>
        {result.page && <div className="browser-research-page browser-research-source" title={result.page.url}>
          <span className="browser-research-site" aria-hidden="true"><HugeiconsIcon icon={Tick02Icon} size={12} /></span>
          <span className="browser-research-hit-text select-text"><strong>{result.page.title}</strong>{hostname(result.page.url) && <small>{hostname(result.page.url)}</small>}</span>
          <span className="browser-research-source-label">{t('browserControl.researchSourceRead')}</span>
        </div>}
        {result.hits.length ? <ul className="browser-research-hits">
          {result.hits.slice(0, 3).map((hit, hitIndex) => <li key={`${hit.url}/${hitIndex}`} title={hit.url}>
            <span className="browser-research-site" aria-hidden="true"><HugeiconsIcon icon={LinkSquare01Icon} size={12} /></span>
            <span className="browser-research-hit-text select-text"><strong>{hit.title}</strong>{hostname(hit.url) && <small>{hostname(hit.url)}</small>}</span>
          </li>)}
        </ul> : !result.page && <p className="tool-empty">{t('browserControl.noResearchResults')}</p>}
      </li>)}
    </ol> : <p className="tool-empty">{t('browserControl.noResearchResults')}</p>}
  </div>
}

function BrowserReadDetails({ page }: { page: ReadPage }) {
  const { t } = useTranslation()
  const host = hostname(page.url)
  const title = page.title.trim()
  return <div className="browser-research-results browser-read-result">
    <div className="browser-research-heading"><HugeiconsIcon icon={Tick02Icon} size={14} aria-hidden="true" /><span>{t('browserControl.researchPageRead')}</span></div>
    <div className="browser-research-page browser-read-page" title={page.url}>
      <span className="browser-research-site" aria-hidden="true"><HugeiconsIcon icon={Globe02Icon} size={12} /></span>
      <span className="browser-research-hit-text select-text"><strong>{title || host || page.url}</strong>{title && host && <small>{host}</small>}</span>
      <span className="browser-read-length">{t('browserControl.textLength', { count: page.text.length })}</span>
    </div>
  </div>
}

export function BrowserToolDetails({ call, sessionId }: { call: ToolCallView; sessionId: string }) {
  const [operation, setOperation] = useState<BrowserOperation | null>(null)
  const [artifact, setArtifact] = useState<BrowserArtifactContent | null>(null)
  const [error, setError] = useState(false), [loading, setLoading] = useState(false)
  useEffect(() => {
    let current = true
    setOperation(null); setArtifact(null); setError(false)
    void browserOperation(sessionId, call.id).then(value => { if (current) setOperation(value) }).catch(() => {})
    return () => { current = false }
  }, [sessionId, call.id, call.status])
  const load = async (id: string) => {
    setLoading(true); setError(false)
    try { setArtifact(await browserArtifact(sessionId, id)) } catch { setError(true) } finally { setLoading(false) }
  }
  return <BrowserOperationDetails call={call} operation={operation} artifact={artifact} loading={loading} error={error} onLoad={load} />
}

/** Rendering only, so what an operation records stays checkable without a browser. */
export function BrowserOperationDetails({ call, operation, artifact = null, loading = false, error = false, onLoad }: {
  call: ToolCallView
  operation: BrowserOperation | null
  artifact?: BrowserArtifactContent | null
  loading?: boolean
  error?: boolean
  onLoad?: (artifactId: string) => void
}) {
  const { t } = useTranslation()
  let snapshot = ''
  if (artifact?.kind === 'snapshot') {
    try { snapshot = new TextDecoder().decode(Uint8Array.from(atob(artifact.data), c => c.charCodeAt(0))) } catch { /* Retain the operation summary if a historical artifact is invalid. */ }
  }
  // Long text is recorded as its length only, so the page content stays out of history.
  const describe = (value: unknown): string =>
    value && typeof value === 'object' && !Array.isArray(value) && 'length' in value ? t('browserControl.textLength', { count: Number((value as { length: number }).length) })
      : Array.isArray(value) ? value.join(', ') : String(value)
  const fields = Object.entries(operation?.input ?? {}).filter(([key, value]) => !OPAQUE.has(key) && value !== undefined && value !== null && value !== '')
  const tabs = operation?.tool === 'browser_tabs' && Array.isArray(operation.data) ? operation.data as BrowserTab[] : null
  const research = operation?.tool === 'browser_research'
    ? researchResults(operation.data) ?? researchOutput(call.output)
    : call.name?.endsWith('browser_research') ? researchOutput(call.output) : null
  const openedPage = operation?.tool === 'browser_builtin_open'
    ? readPage(operation.data) ?? readPageOutput(call.output)
    : call.name?.endsWith('browser_builtin_open') ? readPageOutput(call.output) : null
  const data = operation && !tabs && !research && !openedPage && operation.data !== undefined && operation.data !== null && !ARTIFACT_TOOLS.has(operation.tool) ? JSON.stringify(operation.data, null, 2) : ''
  const heading = t(research || openedPage ? 'tools.result' : 'browserControl.history')
  return <div className="execution-tool-details tool-details-compact">
    <details className="tool-section tool-result-details" open onToggle={revealDetails}>
      <summary className="tool-section-heading">
        <span className="tool-result-title">
          <span className="tool-call-label whitespace-nowrap" title={heading}>{heading}</span>
          <HugeiconsIcon icon={ArrowRight01Icon} size={12} className="tool-result-chevron tool-disclosure-chevron" aria-hidden="true" />
        </span>
      </summary>
      <MotionBody open><div className="tool-call-body">
        {!research && !openedPage && <code className="tool-full-name select-text" tabIndex={0} title={call.name}>{call.name}</code>}
    {operation ? <>
      {!!fields.length && !research && !openedPage && <dl className="tool-fields [&_dd]:select-text">{fields.map(([key, value]) => <div key={key}><dt>{t('browserControl.fields.' + key, { defaultValue: key })}</dt>
        {operation.tool === 'browser_evaluate' && key === 'expression' && typeof value === 'string' && value.includes('\n')
          ? <dd><CodeSnippet code={value} language="javascript" title="JavaScript" maxHeight={320} compact /></dd>
          : <dd title={describe(value)}>{describe(value)}</dd>}</div>)}</dl>}
      {operation.page && <dl className="tool-fields [&_dd]:select-text"><div><dt>URL</dt><dd>{operation.page.url}</dd></div><div><dt>{t('tools.fields.name')}</dt><dd>{operation.page.title}</dd></div></dl>}
      {tabs && (tabs.length ? <ul className="flex flex-col gap-2">{tabs.map(tab => <li key={tab.id} className="min-w-0">
        <p className="truncate text-sm select-text">{tab.title || tab.url}</p>
        <p className="truncate text-xs text-muted-foreground select-text">{tab.url}</p>
        <p className="text-xs text-muted-foreground">{t('browserControl.state.' + tab.state)}</p>
      </li>)}</ul> : <p className="text-xs text-muted-foreground">{t('browserControl.noTabs')}</p>)}
      {research && <BrowserResearchDetails results={research} />}
      {openedPage && <BrowserReadDetails page={openedPage} />}
      {data && <CodeSnippet code={data} language="json" title="JSON" maxHeight={384} compact />}
      {operation.error && <p className="text-sm text-destructive select-text" role="status">{t('browserControl.errors.' + operation.error.code, { defaultValue: operation.error.recovery || t('browserControl.failure') })}</p>}
      <div className="flex flex-wrap gap-2">{operation.artifacts?.map(item => <Button key={item.id} variant="outline" size="sm" disabled={loading} onClick={() => onLoad?.(item.id)}>{t(item.kind === 'screenshot' ? 'browserControl.screenshot' : 'browserControl.snapshot')}</Button>)}</div>
      {artifact?.kind === 'screenshot' && <img className="max-h-[32rem] w-full rounded-md border object-contain" src={'data:image/jpeg;base64,' + artifact.data} alt={operation.page?.title ?? t('browserControl.screenshot')} />}
      {snapshot && <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words text-xs select-text">{snapshot}</pre>}
      {error && <p className="text-xs text-muted-foreground">{t('browserControl.expired')}</p>}
      {loading && <p className="text-xs text-muted-foreground" role="status">{t('browserControl.loading')}</p>}
    </> : research ? <BrowserResearchDetails results={research} /> : openedPage ? <BrowserReadDetails page={openedPage} /> : call.output ? (isStructuredJson(call.output)
      ? <CodeSnippet code={call.output} language="json" maxHeight={384} compact /> : <pre className="whitespace-pre-wrap break-words text-xs select-text">{call.output}</pre>) : null}
      </div></MotionBody>
    </details>
  </div>
}

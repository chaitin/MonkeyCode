import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import type { BrowserArtifactContent, BrowserOperation, BrowserTab } from '@monkeyai/protocol/browser'
import { browserArtifact, browserOperation } from '@/services/browser'
import type { ToolCallView } from './types'

/** Opaque handles the model passes around; they say nothing to a reader. */
const OPAQUE = new Set(['tabId', 'snapshotId', 'ref', 'frameId', 'dialogId', 'downloadId', 'fileIds'])
/** These carry their result in an artifact behind a button, not in `data`. */
const ARTIFACT_TOOLS = new Set(['browser_snapshot', 'browser_screenshot'])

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
  const data = operation && !tabs && operation.data !== undefined && operation.data !== null && !ARTIFACT_TOOLS.has(operation.tool) ? JSON.stringify(operation.data, null, 2) : ''
  return <div className="execution-tool-details">
    <div className="tool-details-heading"><span>{t('browserControl.history')}</span><code>{call.name}</code></div>
    {operation ? <>
      {!!fields.length && <dl className="tool-fields">{fields.map(([key, value]) => <div key={key}><dt>{t('browserControl.fields.' + key, { defaultValue: key })}</dt><dd title={describe(value)}>{describe(value)}</dd></div>)}</dl>}
      {operation.page && <dl className="tool-fields"><div><dt>URL</dt><dd>{operation.page.url}</dd></div><div><dt>{t('tools.fields.name')}</dt><dd>{operation.page.title}</dd></div></dl>}
      {tabs && (tabs.length ? <ul className="flex flex-col gap-2">{tabs.map(tab => <li key={tab.id} className="min-w-0">
        <p className="truncate text-sm">{tab.title || tab.url}</p>
        <p className="truncate text-xs text-muted-foreground">{tab.url}</p>
        <p className="text-xs text-muted-foreground">{t('browserControl.state.' + tab.state)}</p>
      </li>)}</ul> : <p className="text-xs text-muted-foreground">{t('browserControl.noTabs')}</p>)}
      {data && <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words text-xs">{data}</pre>}
      {operation.error && <p className="text-sm text-destructive" role="status">{t('browserControl.errors.' + operation.error.code, { defaultValue: operation.error.recovery || t('browserControl.failure') })}</p>}
      <div className="flex flex-wrap gap-2">{operation.artifacts?.map(item => <Button key={item.id} variant="outline" size="sm" disabled={loading} onClick={() => onLoad?.(item.id)}>{t(item.kind === 'screenshot' ? 'browserControl.screenshot' : 'browserControl.snapshot')}</Button>)}</div>
      {artifact?.kind === 'screenshot' && <img className="max-h-[32rem] w-full rounded-md border object-contain" src={'data:image/jpeg;base64,' + artifact.data} alt={operation.page?.title ?? t('browserControl.screenshot')} />}
      {snapshot && <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words text-xs">{snapshot}</pre>}
      {error && <p className="text-xs text-muted-foreground">{t('browserControl.expired')}</p>}
      {loading && <p className="text-xs text-muted-foreground" role="status">{t('browserControl.loading')}</p>}
    </> : call.output ? <pre className="whitespace-pre-wrap break-words text-xs">{call.output}</pre> : null}
  </div>
}

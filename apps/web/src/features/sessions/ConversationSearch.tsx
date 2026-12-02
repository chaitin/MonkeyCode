/**
 * [INPUT]: 依赖独立历史及工具全文读取、正文、工具与小结内容变更订阅、显示中的消息、排版偏好、贴底上下文与搜索缓存。
 * [OUTPUT]: 搜索中的语言变更保留分页读取与用户选择。 提供工具菜单与 Ctrl+F/⌘F 共用的当前对话搜索、进度、固定大小结果窗口、摘要、输入框回车选择和按需跳转；换词清除旧高亮，按钮保留原生键盘激活；工具字段及截断输出在后台索引，选中才展开定位；文件显示名在后台验证，补读恢复只清理对应错误。
 * [POS]: 消息流上方的非模态搜索面板；分时匹配并发布可跳转结果，后台读取不修改显示消息或滚动位置。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ErrorCode } from '@monkeyai/protocol'
import { useStickToBottomContext } from 'use-stick-to-bottom'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import type { MarkdownFiles } from '@/shared/markdown/MarkdownFile'
import { continuedAgentId } from '@/entities/tool-call/presentation'
import { toolSearchLabel } from '@/entities/tool-call/tool-search'
import { fetchToolOutput } from '@/entities/tool-call/output'
import { friendlyError } from '@/shared/errors'
import { usePrefs } from '@/shared/prefs/store'
import { useSessions } from './store'
import { ConversationSearchHistory, type SearchHit } from './conversation-search'
import './conversation-search.css'

const RESULT_BATCH = 20

export function ConversationSearch({ sessionId, files, streamingId }: { sessionId: string; files?: MarkdownFiles; streamingId?: string }) {
  const { t } = useTranslation()
  const translate = useRef(t)
  translate.current = t
  const { scrollRef, stopScroll } = useStickToBottomContext()
  const searchRequest = useSessions(state => state.views[sessionId]?.searchRequest)
  const seenRequest = useRef(searchRequest)
  const readPage = useSessions(state => state.readSearchPage)
  const watchSearch = useSessions(state => state.watchSearch)
  const reveal = useSessions(state => state.revealMessage)
  const clearMatch = useSessions(state => state.clearSearchMatch)
  const ready = useSessions(state => state.ready)
  const messages = useSessions(state => state.views[sessionId]?.messages)
  const toolCalls = useSessions(state => state.views[sessionId]?.toolCalls)
  const tasks = useSessions(state => state.views[sessionId]?.tasks)
  const historyRevision = useSessions(state => state.views[sessionId]?.historySeq ?? 0)
  const userMarkdown = usePrefs(state => state.renderUserMarkdown)
  const cache = useRef(new ConversationSearchHistory())
  // 查找只用验证作用域和候选路径。阅读区换页可能重建打开文件的回调，查找无需重新读历史。
  const fileAdapter = useRef(files)
  fileAdapter.current = files
  const fileContext = files?.contextKey ?? files
  const fileRoot = files?.root
  const paths = files?.paths
  const filePaths = useMemo(() => JSON.stringify(paths), [paths])
  const input = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')
  const query = value.trim()
  const [revision, setRevision] = useState(0)
  const [retry, setRetry] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const [refreshError, setRefreshError] = useState<string>()
  const [selected, setSelected] = useState<string>()
  const [resultPage, setResultPage] = useState(0)
  const enabled = open && Boolean(query)

  const close = () => {
    setOpen(false)
    clearMatch(sessionId)
    if (previousFocus.current?.isConnected) previousFocus.current.focus({ preventScroll: true })
  }

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      const target = event.target instanceof Element ? event.target : document.activeElement
      const dialog = target?.closest('[role="dialog"], [role="alertdialog"]')
      const ownDialog = scrollRef.current?.closest('[role="dialog"], [role="alertdialog"]')
      if (dialog !== ownDialog && (dialog || ownDialog)) return
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        event.stopPropagation()
        if (!open) previousFocus.current = document.activeElement as HTMLElement | null
        setOpen(true)
        input.current?.focus({ preventScroll: true })
        input.current?.select()
      } else if (open && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        clearMatch(sessionId)
        if (previousFocus.current?.isConnected) previousFocus.current.focus({ preventScroll: true })
      }
    }
    window.addEventListener('keydown', keydown, true)
    return () => window.removeEventListener('keydown', keydown, true)
  }, [open, sessionId, scrollRef, clearMatch])

  useEffect(() => {
    if (searchRequest === seenRequest.current) return
    seenRequest.current = searchRequest
    if (!searchRequest) return
    if (!panel.current?.contains(document.activeElement)) previousFocus.current = document.activeElement as HTMLElement | null
    setOpen(true)
    input.current?.focus({ preventScroll: true })
    input.current?.select()
  }, [searchRequest])

  useEffect(() => {
    if (!open) return
    input.current?.focus({ preventScroll: true })
    input.current?.select()
  }, [open])

  useEffect(() => {
    if (!ready) {
      cache.current = new ConversationSearchHistory()
      setRevision(version => version + 1)
    }
    if (!enabled || !ready) { setLoading(false); return }
    let active = true
    let initial = true
    let dirty = false
    let refreshing = false
    let changedSeq = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const history = new ConversationSearchHistory(fileAdapter.current, () => translate.current('files.reference.workspace'), () => { if (active) setRevision(version => version + 1) }, id => fetchToolOutput(sessionId, id), call => {
      const continued = continuedAgentId(call)
      const tasks = useSessions.getState().views[sessionId]?.tasks
      const task = tasks?.find(item => item.toolCallId === call.id || item.lastToolCallId === call.id) ?? (continued ? tasks?.find(item => item.type === 'agent' && item.agentId === continued) : undefined)
      return toolSearchLabel(call, key => translate.current(key), task?.background)
    })
    cache.current = history
    const schedule = () => {
      if (!active || initial || refreshing || timer) return
      timer = setTimeout(() => { timer = undefined; void refresh() }, 150)
    }
    const refresh = async () => {
      if (!active) return
      refreshing = true
      dirty = false
      const requiredSeq = changedSeq
      const known = new Set(history.records.keys())
      try {
        let cursor: string | null = null
        const visited = new Set<string>()
        while (active) {
          const page = await readPage(sessionId, cursor)
          if (!active) return
          if (page.eventSeq < requiredSeq) throw new Error(ErrorCode.historySyncOverflow)
          const overlaps = page.messages.some(message => known.has(message.id))
          // 补读与初始扫描可能交错；记录修订阻止较旧的在途快照覆盖刚收到的正文。
          history.merge(page, cursor)
          setRevision(version => version + 1)
          if (overlaps || page.olderCursor === null) break
          cursor = page.olderCursor
          if (visited.has(cursor)) throw new Error(ErrorCode.historySyncOverflow)
          visited.add(cursor)
        }
        if (active) setRefreshError(undefined)
      } catch (reason) {
        if (active) setRefreshError((reason as Error).message)
      } finally {
        refreshing = false
        if (dirty) schedule()
      }
    }
    const unwatch = watchSearch(sessionId, (eventSeq, summary) => {
      if (summary) history.tools.summarize(summary.toolCallIds, summary.summary)
      changedSeq = Math.max(changedSeq, eventSeq)
      dirty = true
      schedule()
    })
    setLoading(true)
    setError(undefined)
    setRefreshError(undefined)
    void (async () => {
      try {
        // 一次打开期间换词复用缓存；重新开始时从最新页扫描，避免漏掉期间新增的历史。
        const latest = await readPage(sessionId, null)
        if (!active) return
        history.add(latest, null)
        initial = false
        if (dirty) schedule()
        setRevision(version => version + 1)
        const visited = new Set<string>()
        while (!history.complete) {
          const cursor = history.nextCursor
          if (!cursor || visited.has(cursor)) throw new Error(ErrorCode.historySyncOverflow)
          visited.add(cursor)
          const page = await readPage(sessionId, cursor)
          if (!active) return
          history.add(page, cursor)
          setRevision(version => version + 1)
        }
      } catch (reason) {
        if (active) setError((reason as Error).message)
      } finally {
        if (active) setLoading(false)
      }
    })()
    return () => { active = false; history.dispose(); clearTimeout(timer); unwatch() }
  }, [enabled, ready, readPage, watchSearch, sessionId, retry, fileContext, fileRoot, filePaths])

  const request = useMemo(() => ({ sessionId, query, enabled, messages, userMarkdown, historyRevision, streamingId, toolCalls }), [sessionId, query, enabled, messages, userMarkdown, historyRevision, streamingId, toolCalls, revision, tasks, t, ready, retry, fileContext, fileRoot, filePaths])
  const [batch, setBatch] = useState<{ request: typeof request; hits: SearchHit[]; done: boolean }>()
  useEffect(() => {
    if (!request.enabled) { setBatch(undefined); return }
    const scan = cache.current.scan(request.query, request.messages, request.userMarkdown, request.historyRevision, request.streamingId, request.toolCalls)
    const found: SearchHit[] = []
    let published = 0
    let timer: ReturnType<typeof setTimeout>
    const advance = () => {
      const until = performance.now() + 8
      let done = false
      do {
        const item = scan.next()
        if (item.done) { done = true; break }
        if (item.value) found.push(item.value)
      } while (performance.now() < until && found.length - published < (published ? 256 : RESULT_BATCH))
      if (done || found.length > published) {
        published = found.length
        const hits = found.slice()
        // 刷新同一关键词期间保留已可操作的列表，不让慢批次把用户选中的结果暂时移走。
        setBatch(previous => !done && previous?.request.query === request.query && previous.request.sessionId === request.sessionId && previous.hits.length > hits.length ? previous : { request, hits, done })
      }
      if (!done) timer = setTimeout(advance, 0)
    }
    advance()
    return () => { clearTimeout(timer); scan.return(undefined) }
  }, [request])
  const results = batch?.request.query === query && batch.request.sessionId === sessionId ? batch.hits : []
  const current = results.findIndex(hit => hit.key === selected)
  const pendingQuery = enabled && (batch?.request !== request || !batch.done)
  const lastPage = Math.max(0, Math.ceil(results.length / RESULT_BATCH) - 1)
  const windowStart = Math.min(resultPage, lastPage) * RESULT_BATCH
  const choose = (hit: SearchHit) => {
    stopScroll()
    setSelected(hit.key)
    reveal(sessionId, hit.messageId, hit.cursor, { direction: hit.direction, search: { query, occurrence: hit.occurrence, start: hit.start, end: hit.end, ...(hit.tool ? { tool: hit.tool } : {}) } })
  }
  const move = (step: number) => {
    if (!results.length) return
    const next = current < 0 ? (step > 0 ? 0 : results.length - 1) : (current + step + results.length) % results.length
    setResultPage(Math.floor(next / RESULT_BATCH))
    choose(results[next]!)
  }

  useEffect(() => { if (current >= 0) setResultPage(Math.floor(current / RESULT_BATCH)) }, [current])
  useEffect(() => {
    if (selected) panel.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [selected])

  if (!open) return null
  const searching = loading || pendingQuery || cache.current.pendingFiles > 0 || cache.current.tools.pending > 0
  const searchError = error || refreshError || cache.current.tools.error
  return <div ref={panel} className="conversation-search" role="search" aria-label={t('session.search.label')}>
    <div className="conversation-search-toolbar">
      <input ref={input} dir="auto" className="conversation-search-input" type="text" value={value} aria-label={t('session.search.label')} placeholder={t('session.search.placeholder')} onKeyDown={event => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'Enter') {
          event.preventDefault()
          event.stopPropagation()
          move(event.shiftKey ? -1 : 1)
        }
      }} onChange={event => {
        clearMatch(sessionId)
        setValue(event.target.value)
        setSelected(undefined)
        setResultPage(0)
      }} />
      <Button type="button" variant="ghost" size="sm" aria-label={t('session.search.previous')} title={t('session.search.previous')} disabled={!results.length} onClick={() => move(-1)}>↑</Button>
      <Button type="button" variant="ghost" size="sm" aria-label={t('session.search.next')} title={t('session.search.next')} disabled={!results.length} onClick={() => move(1)}>↓</Button>
      <Button type="button" variant="ghost" size="sm" aria-label={t('session.search.close')} title={t('session.search.close')} onClick={close}>×</Button>
    </div>
    <div className="conversation-search-status" role="status" aria-live="polite">
      {searching && <Spinner className="size-3" />}
      {!value.trim() ? t('session.search.hint')
        : !ready ? t('session.search.offline')
        : current >= 0 ? t('session.search.position', { index: current + 1, count: results.length })
        : t(searching || !cache.current.complete || searchError ? 'session.search.partial' : 'session.search.count', { count: results.length })}
      {searching && value.trim() && <span>{t('session.search.searching')}</span>}
    </div>
    {searchError && <div className="conversation-search-error" role="alert">
      <span>{friendlyError(searchError, t)}</span>
      <Button type="button" variant="link" size="xs" onClick={() => {
        cache.current = new ConversationSearchHistory()
        setSelected(undefined)
        setRevision(version => version + 1)
        setRetry(version => version + 1)
      }}>{t('session.retry')}</Button>
    </div>}
    {results.length > 0 && <><ol className="conversation-search-results" start={windowStart + 1} aria-label={t('session.search.results')}>
      {results.slice(windowStart, windowStart + RESULT_BATCH).map((hit, index) => <li key={hit.key} aria-setsize={results.length} aria-posinset={windowStart + index + 1}>
        <button type="button" className="conversation-search-result" aria-current={hit.key === selected ? 'true' : undefined} onClick={() => choose(hit)}>
          <span className="conversation-search-role">{t(hit.tool ? 'session.search.tool' : hit.role === 'user' ? 'session.search.user' : 'session.search.assistant')}</span>
          <span dir="auto" className="conversation-search-excerpt">{hit.before}<mark>{hit.match}</mark>{hit.after}</span>
        </button>
      </li>)}
    </ol>
    {results.length > RESULT_BATCH && <div className="conversation-search-pages">
      <Button type="button" variant="ghost" size="xs" disabled={windowStart === 0} onClick={() => setResultPage(Math.max(0, resultPage - 1))}>{t('session.search.previousResults')}</Button>
      <span>{t('session.search.window', { start: windowStart + 1, end: Math.min(windowStart + RESULT_BATCH, results.length), count: results.length })}</span>
      <Button type="button" variant="ghost" size="xs" disabled={windowStart + RESULT_BATCH >= results.length} onClick={() => setResultPage(Math.min(lastPage, resultPage + 1))}>{t('session.search.nextResults')}</Button>
    </div>}</>}
  </div>
}

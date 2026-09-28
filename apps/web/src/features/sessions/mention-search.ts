import type { WorkspaceSearchResult } from '@monkeyai/protocol'

export type MentionSearchFn = (query: string, signal: AbortSignal) => Promise<WorkspaceSearchResult>
export interface MentionSearchState {
  query: string
  /** 最近一次成功的结果；加载或失败期间沿用，浮层不闪空 */
  result: WorkspaceSearchResult | null
  loading: boolean
  error: unknown
}
export const MENTION_SEARCH_DELAY_MS = 100

/**
 * 输入框 @ 搜索的节流与缓存：敲字防抖，回退删字命中缓存不重复请求，迟到的结果丢弃。
 * 浮层关掉时 cancel() 清缓存，下次打开重新搜，免得看到一轮之前的旧文件表。
 */
export function createMentionSearch(search: MentionSearchFn, onChange: (state: MentionSearchState) => void, delay = MENTION_SEARCH_DELAY_MS) {
  const cache = new Map<string, WorkspaceSearchResult>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let controller: AbortController | null = null
  let current: string | null = null
  let last: WorkspaceSearchResult | null = null
  const stop = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    controller?.abort()
    controller = null
  }
  const run = (query: string) => {
    const abort = new AbortController()
    controller = abort
    search(query, abort.signal).then(
      (result) => {
        if (abort.signal.aborted) return
        cache.set(query, result)
        last = result
        if (current === query) onChange({ query, result, loading: false, error: null })
      },
      (error) => {
        if (abort.signal.aborted || current !== query) return
        onChange({ query, result: last, loading: false, error })
      },
    ).finally(() => {
      if (controller === abort) controller = null
    })
  }
  const request = (query: string) => {
    if (current === query) return
    current = query
    stop()
    const cached = cache.get(query)
    if (cached) {
      last = cached
      onChange({ query, result: cached, loading: false, error: null })
      return
    }
    onChange({ query, result: last, loading: true, error: null })
    timer = setTimeout(() => {
      timer = undefined
      run(query)
    }, delay)
  }
  return {
    request,
    /** 失败后重试当前查询 */
    retry() {
      const query = current
      if (query === null) return
      cache.delete(query)
      current = null
      request(query)
    },
    /** 浮层关掉：停掉在途请求，清缓存 */
    cancel() {
      current = null
      stop()
      cache.clear()
    },
  }
}

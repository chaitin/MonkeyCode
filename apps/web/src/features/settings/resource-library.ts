/**
 * [INPUT]: 依赖 React 状态、账号身份与资源目录条目。
 * [OUTPUT]: 导出 useResourceLibrary 及条目类型，提供分类、检索与分页。
 * [POS]: 设置列表的展示状态；账号切换时重置筛选条件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { ResourceCategory } from '@monkeyai/protocol'
import { useAuth } from '@/entities/account/store'

export interface ResourceLibraryEntry<T> {
  id: string
  name: string
  category: ResourceCategory
  search?: string
  defaultUse?: boolean
  value: T
}

const BATCH_SIZE = 30
const normalize = (text: string) => text.normalize('NFKC').trim().toLocaleLowerCase()
const collator = new Intl.Collator('zh-CN-u-co-pinyin', { numeric: true, sensitivity: 'base' })

export function useResourceLibrary<T>(entries: ResourceLibraryEntry<T>[]) {
  const accountKey = useAuth(s => [s.account?.user.id, s.account?.server?.url].join('\n'))
  const [category, setCategory] = useState<ResourceCategory>('team')
  const [text, setText] = useState('')
  const [defaultOnly, setDefaultOnly] = useState(false)
  const [limit, setLimit] = useState(BATCH_SIZE)
  const deferredText = useDeferredValue(text)
  const rootRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const counts = useMemo(() => {
    const counts = { team: 0, mine: 0, shared: 0 }
    for (const item of entries) counts[item.category]++
    return counts
  }, [entries])
  const matches = useMemo(() => {
    const needle = normalize(deferredText), words = needle.split(/\s+/u).filter(Boolean)
    return entries.filter(item => item.category === category && (!defaultOnly || item.defaultUse))
      .map(item => ({ item, name: normalize(item.name), search: normalize(item.name + ' ' + (item.search ?? '')) }))
      .filter(item => words.every(word => item.search.includes(word)))
      .map(({ item, name }) => ({ item, rank: !needle || name === needle ? 0 : name.startsWith(needle) ? 1 : name.includes(needle) ? 2 : 3 }))
      .sort((a, b) => a.rank - b.rank || Number(Boolean(b.item.defaultUse)) - Number(Boolean(a.item.defaultUse)) || collator.compare(a.item.name, b.item.name) || a.item.id.localeCompare(b.item.id))
      .map(({ item }) => item)
  }, [entries, category, deferredText, defaultOnly])
  const visible = matches.slice(0, limit), total = matches.length, shown = visible.length
  const hasMore = shown < total, canObserve = typeof IntersectionObserver === 'function'
  function resetPage() {
    setLimit(BATCH_SIZE)
    const node = rootRef.current
    const scroller = node?.closest('[data-settings-scroll]') ?? node?.ownerDocument.scrollingElement ?? node?.ownerDocument.documentElement
    if (scroller) scroller.scrollTop = 0
  }
  useEffect(() => { setCategory('team'); setText(''); setDefaultOnly(false); setLimit(BATCH_SIZE) }, [accountKey])
  useEffect(() => {
    const bottom = bottomRef.current
    if (!bottom || !hasMore || !canObserve || text !== deferredText) return
    let consumed = false
    const observer = new IntersectionObserver(items => {
      if (consumed || !items.some(item => item.isIntersecting)) return
      consumed = true
      observer.disconnect()
      setLimit(current => Math.min(total, current + BATCH_SIZE))
    }, { root: bottom.closest('[data-settings-scroll]'), rootMargin: '0px 0px 160px 0px' })
    observer.observe(bottom)
    return () => { consumed = true; observer.disconnect() }
  }, [hasMore, canObserve, total, shown, category, text, deferredText, defaultOnly, accountKey])
  return {
    category, text, defaultOnly, counts, visible, total, hasMore, canObserve, rootRef, bottomRef,
    filtered: Boolean(text || defaultOnly),
    changeCategory(value: ResourceCategory) { setCategory(value); setText(''); resetPage() },
    changeText(value: string) { setText(value); resetPage() },
    changeDefaultOnly(value: boolean) { setDefaultOnly(value); resetPage() },
    clear() { setText(''); setDefaultOnly(false); resetPage() },
    loadMore() { setLimit(current => Math.min(total, current + BATCH_SIZE)) },
  }
}

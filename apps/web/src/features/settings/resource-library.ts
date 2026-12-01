/**
 * [INPUT]: 依赖账号身份、资源目录、可选的作者清单与默认启用排序快照。
 * [OUTPUT]: 导出 useResourceLibrary 及条目类型，提供分类、检索、标签筛选、分页及创建后的个人目录定位。
 * [POS]: 设置列表的展示状态；本次停留期间开关不触发重排，重进分区按最新默认值排序；账号切换重置视图。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { ResourceCategory, ResourceTag } from '@monkeyai/protocol'
import { useAuth } from '@/entities/account/store'
import { UNTAGGED } from './skill-library'
import { useResourceDefaultOrder } from './useResourceDefaultOrder'

export interface ResourceLibraryEntry<T> {
  id: string
  name: string
  category: ResourceCategory
  resourceId?: string
  search?: string
  defaultUse?: boolean
  /** 只有团队资源的标签参与筛选，与技能库一致 */
  tags?: ResourceTag[]
  value: T
}

const BATCH_SIZE = 30
const normalize = (text: string) => text.normalize('NFKC').trim().toLocaleLowerCase()
const collator = new Intl.Collator('zh-CN-u-co-pinyin', { numeric: true, sensitivity: 'base' })

export function useResourceLibrary<T>(entries: ResourceLibraryEntry<T>[], authorItems?: ReadonlyMap<string, { name: string }>) {
  const accountKey = useAuth(s => [s.account?.user.id, s.account?.server?.url].join('\n'))
  const defaultOrder = useResourceDefaultOrder(accountKey, entries, entry => Boolean(entry.defaultUse))
  const [category, setCategory] = useState<ResourceCategory>('team')
  const [text, setText] = useState('')
  const [defaultOnly, setDefaultOnly] = useState(false)
  const [tags, setTags] = useState<string[]>([])
  const [limit, setLimit] = useState(BATCH_SIZE)
  const deferredText = useDeferredValue(text)
  const rootRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const counts = useMemo(() => {
    const counts = { team: 0, mine: 0, shared: 0 }
    for (const item of entries) counts[item.category]++
    return counts
  }, [entries])
  const personalIds = useMemo(() => new Set(entries.filter(item => item.category === 'mine').map(item => item.resourceId ?? item.id)), [entries])
  const teamTags = useMemo(() => new Set(entries.filter(item => item.category === 'team').flatMap(item => item.tags?.map(tag => tag.id) ?? [])), [entries])
  const { matches, tagCounts, untagged } = useMemo(() => {
    const needle = normalize(deferredText), words = needle.split(/\s+/u).filter(Boolean)
    const searched = entries.filter(item => item.category === category && (!defaultOnly || item.defaultUse))
      .map(item => ({ item, name: normalize(item.name), search: normalize([item.name, item.category === 'mine' && authorItems?.get(item.resourceId ?? item.id)?.name, item.search, ...(item.tags ?? []).map(tag => tag.name)].filter(Boolean).join(' ')) }))
      .filter(item => words.every(word => item.search.includes(word)))
    // 标签计数按文本和默认启用筛选后的结果算，不受已选标签影响，便于继续追加
    const tagCounts = new Map<string, number>()
    let untagged = 0
    if (category === 'team') for (const { item } of searched) {
      if (!item.tags?.length) untagged++
      for (const tag of item.tags ?? []) tagCounts.set(tag.id, (tagCounts.get(tag.id) ?? 0) + 1)
    }
    const matches = searched
      .filter(({ item }) => category !== 'team' || !tags.length || item.tags?.some(tag => tags.includes(tag.id)) || !item.tags?.length && tags.includes(UNTAGGED))
      .map(({ item, name }) => ({ item, rank: !needle || name === needle ? 0 : name.startsWith(needle) ? 1 : name.includes(needle) ? 2 : 3 }))
      .sort((a, b) => a.rank - b.rank || Number(defaultOrder.get(b.item.id)) - Number(defaultOrder.get(a.item.id)) || collator.compare(a.item.name, b.item.name) || a.item.id.localeCompare(b.item.id))
      .map(({ item }) => item)
    return { matches, tagCounts, untagged }
  }, [entries, category, deferredText, defaultOnly, tags, defaultOrder, authorItems])
  const visible = matches.slice(0, limit), total = matches.length, shown = visible.length
  const hasMore = shown < total, canObserve = typeof IntersectionObserver === 'function'
  function resetPage() {
    setLimit(BATCH_SIZE)
    const node = rootRef.current
    const scroller = node?.closest('[data-settings-scroll]') ?? node?.ownerDocument.scrollingElement ?? node?.ownerDocument.documentElement
    if (scroller) scroller.scrollTop = 0
  }
  useEffect(() => { setCategory('team'); setText(''); setDefaultOnly(false); setTags([]); setLimit(BATCH_SIZE) }, [accountKey])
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
  }, [hasMore, canObserve, total, shown, category, text, deferredText, defaultOnly, tags, accountKey])
  return {
    category, text, defaultOnly, tags, counts, personalIds, visible, total, hasMore, canObserve, rootRef, bottomRef,
    teamTags, tagCounts, untagged,
    filtered: Boolean(text || defaultOnly || tags.length),
    changeCategory(value: ResourceCategory) { setCategory(value); setText(''); setTags([]); resetPage() },
    changeText(value: string) { setText(value); resetPage() },
    changeDefaultOnly(value: boolean) { setDefaultOnly(value); resetPage() },
    changeTags(value: string[]) { setTags(value); resetPage() },
    showCreated() { setCategory('mine'); setText(''); setDefaultOnly(false); setTags([]); resetPage() },
    clear() { setText(''); setDefaultOnly(false); setTags([]); resetPage() },
    loadMore() { setLimit(current => Math.min(total, current + BATCH_SIZE)) },
  }
}

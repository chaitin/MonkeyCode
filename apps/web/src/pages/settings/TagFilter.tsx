/**
 * [INPUT]: 依赖标签目录读取入口、团队资源上的标签与当前结果的计数。
 * [OUTPUT]: 导出 TagFilter 与 TagBadges：按标签筛选的弹层（打开时读取目录、检索、分批展示与重试）和行内标签。
 * [POS]: 设置资源列表的标签筛选；技能、专家、连接器共用，文案按分区前缀取。滚动条槽与计数分开。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon } from '@hugeicons/core-free-icons'
import type { ResourceTags } from '@monkeyai/protocol'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Input } from '@monkeyai/ui/components/input'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { useAuth } from '@/entities/account/store'
import { UNTAGGED } from '@/features/settings/skill-library'
import { SectionLoading } from './shared'

const TAG_BATCH = 30

/**
 * 标签名以标签接口为准，只列团队资源上真的出现过的标签；"未标记"排第一。
 * 目录在每次打开时读取，账号切换后作废；超过一批时滚到底部再追加。
 * 列表右缘留出滚动条槽，计数不和滑块重合。
 */
export function TagFilter({ textKey, loadTags, available, counts, untagged, selected, onChange }: {
  /** 文案前缀，如 settings.skills、settings.resources */
  textKey: string
  loadTags(): Promise<ResourceTags>
  /** 团队资源上出现过的标签 id */
  available: Set<string>
  counts: Map<string, number>
  untagged: number
  selected: string[]
  onChange(tags: string[]): void
}) {
  const { t } = useTranslation()
  const accountKey = useAuth(s => [s.account?.user.id, s.account?.server?.url].join('\n'))
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(TAG_BATCH)
  const [catalog, setCatalog] = useState<{ accountKey: string; tags: ResourceTags['tags'] } | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => { setQuery(''); setLimit(TAG_BATCH); setOpen(false); setCatalog(null) }, [accountKey])
  useEffect(() => {
    if (!open) return
    let active = true
    setLoading(true)
    setFailed(false)
    setCatalog(null)
    void loadTags().then(result => {
      if (active) setCatalog({ accountKey, tags: result.tags })
    }).catch(() => {
      if (active) setFailed(true)
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [open, accountKey, loadTags, retry])
  const options = useMemo(() => {
    if (catalog?.accountKey !== accountKey) return []
    const tags = catalog.tags.filter(tag => available.has(tag.id)).map(tag => ({ ...tag, count: counts.get(tag.id) ?? 0 }))
    return [{ id: UNTAGGED, name: t(textKey + '.untagged'), count: untagged }, ...tags].filter(tag => tag.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  }, [catalog, accountKey, available, counts, untagged, query, textKey, t])
  return <Popover open={open} onOpenChange={value => { setOpen(value); if (value) { setQuery(''); setLimit(TAG_BATCH) } }}>
    <PopoverTrigger render={<Button variant="outline" />}>{t(textKey + '.filterTags')}{selected.length > 0 && ` (${selected.length})`}<HugeiconsIcon icon={ArrowDown01Icon} size={14} /></PopoverTrigger>
    <PopoverContent align="end" className="w-72 space-y-3 p-3">
      <Input data-search-field aria-label={t(textKey + '.searchTags')} placeholder={t(textKey + '.searchTags')} value={query} onChange={event => { setQuery(event.target.value); setLimit(TAG_BATCH); if (listRef.current) listRef.current.scrollTop = 0 }} />
      <div ref={listRef} data-tag-filter-scroll className="-me-3 max-h-64 space-y-1 overflow-y-auto overscroll-contain pe-3 [scrollbar-gutter:stable]" onScroll={event => {
        const node = event.currentTarget
        if (node.scrollHeight - node.scrollTop - node.clientHeight <= 48 && limit < options.length) setLimit(Math.min(options.length, limit + TAG_BATCH))
      }}>
        {loading && <SectionLoading />}
        {failed && <div role="alert" className="space-y-2 py-2 text-sm">
          <p className="text-muted-foreground">{t(textKey + '.tagsUnavailable')}</p>
          <Button size="sm" variant="ghost" onClick={() => setRetry(value => value + 1)}>{t(textKey + '.retry')}</Button>
        </div>}
        {options.slice(0, limit).map(tag => <label key={tag.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1.5 hover:bg-accent">
          <Checkbox checked={selected.includes(tag.id)} onCheckedChange={checked => onChange(checked ? [...selected, tag.id] : selected.filter(id => id !== tag.id))} />
          <span className="min-w-0 flex-1 truncate" title={tag.name}>{tag.name}</span><span className="text-xs tabular-nums text-muted-foreground">{tag.count}</span>
        </label>)}
        {!loading && !failed && !options.length && <p className="py-3 text-sm text-muted-foreground">{t(textKey + '.noTagMatches')}</p>}
      </div>
      {selected.length > 0 && <Button size="sm" variant="ghost" onClick={() => onChange([])}>{t(textKey + '.clearTags')}</Button>}
    </PopoverContent>
  </Popover>
}

/** 行内的标签：最多显示三个，其余以 +N 表示；点一个就只按它筛选 */
export function TagBadges({ tags, onSelect }: { tags: ResourceTags['tags']; onSelect(id: string): void }) {
  if (!tags.length) return null
  return <>
    {tags.slice(0, 3).map(tag => <Badge key={tag.id} variant="secondary" className="max-w-full rounded-full font-normal" render={<button type="button" onClick={() => onSelect(tag.id)} />}>
      <span className="truncate" title={tag.name}>{tag.name}</span>
    </Badge>)}
    {tags.length > 3 && <span className="text-xs text-muted-foreground">+{tags.length - 3}</span>}
  </>
}

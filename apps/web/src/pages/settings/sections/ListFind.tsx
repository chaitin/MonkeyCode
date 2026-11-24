/**
 * [INPUT]: 依赖列表标题、检索词、匹配数与总数；共享 InputGroup 排列图标、输入框与行内计数。
 * [OUTPUT]: 行内或浮层查找框，以及 listMatches、listFindText 两个纯函数。
 * [POS]: 专家编辑弹窗里规则、技能、连接器三个列表共用；只过滤可见项，不改动已选依赖，行内搜索回车不提交外层表单。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Search01Icon } from '@hugeicons/core-free-icons'
import type { LocalizedText } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@monkeyai/ui/components/input-group'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { resourceSearchText } from '@/features/settings/localized'

/** 一个资源参与查找的文本：标识、命令名、连接器 slug，以及所有语言的名称和描述 */
export function listFindText(resource: { id: string; name: string; description?: string; command_name?: string | null; slug?: string } & LocalizedText): string {
  return [resource.id, resource.command_name ?? '', resource.slug ?? '', resourceSearchText(resource)].filter(Boolean).join(' ')
}

/** 空格分开的每个词都要出现；任一语言的名称或描述命中即可 */
export function listMatches(query: string, text: string): boolean {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const target = text.toLocaleLowerCase()
  return words.every(word => target.includes(word))
}

export function ListFind({ label, query, onChange, matches, total, inline = false }: {
  /** 无障碍名称，如「在规则中查找」 */
  label: string
  query: string
  onChange(query: string): void
  matches: number
  total: number
  inline?: boolean
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const id = useId()
  const filtering = Boolean(query.trim())
  const searchField = <InputGroup data-search-field role="search" aria-label={label} className={inline ? 'expert-dependency-search' : 'border-0 shadow-none'}>
    <InputGroupAddon><HugeiconsIcon icon={Search01Icon} size={15} aria-hidden="true" /></InputGroupAddon>
    <InputGroupInput id={id} type={inline ? 'search' : 'text'} autoFocus={!inline} aria-label={label}
      placeholder={inline ? label : t('settings.experts.findPlaceholder')} value={query} onChange={event => onChange(event.target.value)}
      onKeyDown={event => {
        if (inline && event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault()
      }} />
    {inline && filtering && <InputGroupAddon align="inline-end" className="shrink-0 text-xs tabular-nums">
      <span data-list-find-count aria-live="polite">{matches}/{total}</span>
    </InputGroupAddon>}
  </InputGroup>
  if (inline) return searchField
  return <div className="flex items-center gap-1.5">
    {/* 筛选生效时把结果数放在按钮左边：浮层关掉后仍能看出列表被过滤了多少 */}
    {filtering && <span data-list-find-count className="shrink-0 text-xs tabular-nums text-muted-foreground" aria-live="polite">{matches}/{total}</span>}
    <Popover open={open} onOpenChange={setOpen}>
      {/* 收起浮层不撤销筛选：用户正是要关掉它去点结果，检索词要留着 */}
      <PopoverTrigger render={<Button type="button" variant="ghost" size="icon-sm" aria-label={label} title={label}
        aria-pressed={filtering} className={filtering ? 'bg-primary/15 font-semibold text-primary ring-1 ring-primary/30 hover:bg-primary/20' : undefined} />}>
        <HugeiconsIcon icon={Search01Icon} size={15} strokeWidth={filtering ? 2.6 : undefined} />
      </PopoverTrigger>
      <PopoverContent align="end" side="bottom" className="w-72 p-2">
        {searchField}
        {filtering && !matches && <p className="px-1 pt-2 text-xs text-muted-foreground">{t('settings.experts.findNoMatches')}</p>}
      </PopoverContent>
    </Popover>
  </div>
}

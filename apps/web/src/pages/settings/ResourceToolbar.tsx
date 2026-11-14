/**
 * [INPUT]: 依赖调用方的分类、检索和筛选状态，以及标签目录控件与布局切换。
 * [OUTPUT]: 导出 ResourceToolbar，组合搜索、按需展开的默认启用与标签筛选、清除入口和布局按钮。
 * [POS]: 六类资源共用的受控工具栏；不计算分类数量，不修改资源偏好。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useId, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon, FilterHorizontalIcon, Search01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Field, FieldLabel } from '@monkeyai/ui/components/field'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@monkeyai/ui/components/input-group'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { Switch } from '@monkeyai/ui/components/switch'
import { ResourceLayoutToggle } from './ResourceLayout'
import { TagFilter } from './TagFilter'

export function ResourceToolbar({ children, textKey = 'settings.resources', searchLabel, placeholder = searchLabel, value, onChange, showSearch = true, defaults, tags, filtered, onClear }: {
  children: ReactNode
  textKey?: string
  searchLabel: string
  placeholder?: string
  value: string
  onChange(value: string): void
  showSearch?: boolean
  defaults?: { checked: boolean; onChange(value: boolean): void }
  tags?: Omit<ComponentProps<typeof TagFilter>, 'open'>
  filtered?: boolean
  onClear?(): void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const defaultId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const filtersActive = Boolean(defaults?.checked || tags?.selected.length)
  return <div className="resource-toolbar-block">
    <div className="resource-toolbar">
      {children}
      <div className="resource-toolbar-controls">
        {showSearch && <InputGroup data-search-field className="resource-search">
          <InputGroupAddon><HugeiconsIcon icon={Search01Icon} size={16} /></InputGroupAddon>
          <InputGroupInput ref={inputRef} aria-label={searchLabel} placeholder={placeholder} value={value} onChange={event => onChange(event.target.value)} />
          {value && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-xs" aria-label={t('settings.resources.clearSearch')} onClick={() => { onChange(''); inputRef.current?.focus() }}><HugeiconsIcon icon={Cancel01Icon} size={13} /></InputGroupButton></InputGroupAddon>}
        </InputGroup>}
        {showSearch && (defaults || tags) && <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger render={<Button variant="ghost" size="icon-sm" className="resource-filter-trigger" data-active={filtersActive || undefined} aria-label={t('settings.resources.filters')} />}>
            <HugeiconsIcon icon={FilterHorizontalIcon} size={18} />{filtersActive && <span className="resource-filter-dot" />}
          </PopoverTrigger>
          <PopoverContent align="end" className="resource-filter-popover w-72 space-y-3 p-3">
            {defaults && <Field orientation="horizontal" className="justify-between gap-3">
              <FieldLabel htmlFor={defaultId} className="font-normal">{t(textKey + '.onlyDefaults')}</FieldLabel>
              <Switch id={defaultId} aria-label={t(textKey + '.onlyDefaults')} checked={defaults.checked} onCheckedChange={defaults.onChange} />
            </Field>}
            {tags && <div className={defaults ? 'border-t pt-3' : undefined}><TagFilter {...tags} open={open} /></div>}
          </PopoverContent>
        </Popover>}
        <ResourceLayoutToggle />
      </div>
    </div>
    {filtered && onClear && <div className="resource-active-filters">
      {defaults?.checked && <button type="button" onClick={() => defaults.onChange(false)}>{t(textKey + '.onlyDefaults')}<HugeiconsIcon icon={Cancel01Icon} size={12} /></button>}
      {Boolean(tags?.selected.length) && <button type="button" onClick={() => tags?.onChange([])}>{t(textKey + '.filterTags')} · {tags?.selected.length}<HugeiconsIcon icon={Cancel01Icon} size={12} /></button>}
      <Button variant="ghost" size="sm" onClick={onClear}>{t(textKey + '.clearFilters')}</Button>
    </div>}
  </div>
}

/**
 * [INPUT]: 依赖资源列表状态与共享分类、检索控件。
 * [OUTPUT]: 导出 ResourceGroup，组合来源切换、检索、团队资源的标签筛选、默认启用筛选与分页入口。来源下划线跟着选项滑动。
 * [POS]: 设置资源分组的视图框架；查询和分页交给 useResourceLibrary。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useId, type ReactNode } from 'react'
import type { ResourceTags } from '@monkeyai/protocol'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Search01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Field, FieldLabel } from '@monkeyai/ui/components/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@monkeyai/ui/components/input-group'
import { Separator } from '@monkeyai/ui/components/separator'
import { Switch } from '@monkeyai/ui/components/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import { RESOURCE_CATEGORIES, type ResourceCategory } from '@/features/settings/resources'
import type { useResourceLibrary } from '@/features/settings/resource-library'
import { TagFilter } from './TagFilter'

export function ResourceGroup({ library, searchLabel, defaults = false, loadTags, actions, children }: {
  library: ReturnType<typeof useResourceLibrary>
  searchLabel: string
  defaults?: boolean
  /** 提供时在团队分类下显示标签筛选 */
  loadTags?(): Promise<ResourceTags>
  actions?: ReactNode
  children: ReactNode
}) {
  const { t } = useTranslation()
  const defaultFilterId = useId()
  return <div ref={library.rootRef}>
    <Tabs value={library.category} className="gap-3" onValueChange={value => {
      if (RESOURCE_CATEGORIES.includes(value as ResourceCategory)) library.changeCategory(value as ResourceCategory)
    }}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-2">
        <TabsList variant="line" aria-label={t('settings.resources.categoriesLabel')} className="gap-3 px-0 [--tabs-line:var(--primary-text)]">
          {RESOURCE_CATEGORIES.map(category => <TabsTrigger key={category} value={category} aria-label={t('settings.resources.categories.' + category)} className="gap-2 px-3 after:bg-primary-text data-active:text-primary-text dark:data-active:text-primary-text">
            {t('settings.resources.categories.' + category)}
            <span aria-hidden="true" className="text-xs tabular-nums text-muted-foreground">{library.counts[category]}</span>
          </TabsTrigger>)}
        </TabsList>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
      {RESOURCE_CATEGORIES.map(category => <TabsContent key={category} value={category}>
        {category === library.category && <div data-resource-category={category} className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <InputGroup data-search-field className="min-w-52 flex-1">
              <InputGroupAddon><HugeiconsIcon icon={Search01Icon} size={16} /></InputGroupAddon>
              <InputGroupInput aria-label={searchLabel} placeholder={searchLabel} value={library.text} onChange={event => library.changeText(event.target.value)} />
            </InputGroup>
            {loadTags && category === 'team' && <TagFilter textKey="settings.resources" loadTags={loadTags} available={library.teamTags} counts={library.tagCounts} untagged={library.untagged}
              selected={library.tags} onChange={library.changeTags} />}
            {library.filtered && <Button size="sm" variant="ghost" onClick={library.clear}>{t('settings.resources.clearFilters')}</Button>}
            {defaults && <>
              <Separator orientation="vertical" className="hidden h-5 data-vertical:self-center sm:block" />
              <Field orientation="horizontal" className="w-auto gap-3">
                <FieldLabel htmlFor={defaultFilterId} className="cursor-pointer whitespace-nowrap font-normal">{t('settings.resources.onlyDefaults')}</FieldLabel>
                <Switch id={defaultFilterId} aria-label={t('settings.resources.onlyDefaults')} checked={library.defaultOnly} onCheckedChange={library.changeDefaultOnly} />
              </Field>
            </>}
          </div>
          {children}
          {library.hasMore && (library.canObserve
            ? <div ref={library.bottomRef} data-resource-list-bottom aria-hidden="true" className="h-px" />
            : <Button size="sm" variant="ghost" className="self-center" onClick={library.loadMore}>{t('settings.resources.showMore')}</Button>)}
        </div>}
      </TabsContent>)}
    </Tabs>
  </div>
}

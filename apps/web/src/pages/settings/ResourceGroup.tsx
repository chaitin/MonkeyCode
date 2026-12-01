/**
 * [INPUT]: 依赖作者草稿补充个人分类数量与搜索。 依赖资源列表状态与共享分类、检索控件。
 * [OUTPUT]: 导出 ResourceGroup，分段分类与共享工具栏；支持短搜索占位与完整可访问名称；空分类无筛选条件时收起检索控件，分页沿用列表状态。
 * [POS]: 设置资源分组的视图框架；查询和分页交给 useResourceLibrary。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { DraftReadError, DraftRowsContext, useDraftRows } from './ResourceReviews'
import type { ReactNode } from 'react'
import type { ResourceTags } from '@monkeyai/protocol'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import { ResourceToolbar } from './ResourceToolbar'
import { RESOURCE_CATEGORIES, type ResourceCategory } from '@/features/settings/resources'
import type { useResourceLibrary } from '@/features/settings/resource-library'

export function ResourceGroup({ library, searchLabel, searchPlaceholder, defaults = false, loadTags, children }: {
  library: ReturnType<typeof useResourceLibrary>
  searchLabel: string
  searchPlaceholder?: string
  defaults?: boolean
  /** 提供时在团队分类下显示标签筛选 */
  loadTags?(): Promise<ResourceTags>
  children: ReactNode
}) {
  const { t } = useTranslation()
  const drafts = useDraftRows(library.category === 'mine', library.text, library.defaultOnly, library.personalIds)
  return <div ref={library.rootRef}>
    <Tabs value={library.category} className="gap-6" onValueChange={value => {
      if (RESOURCE_CATEGORIES.includes(value as ResourceCategory)) library.changeCategory(value as ResourceCategory)
    }}>
      <ResourceToolbar searchLabel={searchLabel} placeholder={searchPlaceholder} value={library.text} onChange={library.changeText}
        showSearch={library.counts[library.category] > 0 || library.category === 'mine' && drafts.extra > 0 || library.filtered} filtered={library.filtered} onClear={library.clear}
        defaults={defaults ? { checked: library.defaultOnly, onChange: library.changeDefaultOnly } : undefined}
        tags={loadTags && library.category === 'team' ? { textKey: 'settings.resources', loadTags, available: library.teamTags, counts: library.tagCounts, untagged: library.untagged, selected: library.tags, onChange: library.changeTags } : undefined}>
        <TabsList aria-label={t('settings.resources.categoriesLabel')}>
          {RESOURCE_CATEGORIES.map(category => <TabsTrigger key={category} value={category} aria-label={t('settings.resources.categories.' + category)} className="gap-2">
            {t('settings.resources.categories.' + category)}
            <span aria-hidden="true" className="resource-category-count">{library.counts[category] + (category === 'mine' ? drafts.extra : 0)}</span>
          </TabsTrigger>)}
        </TabsList>
      </ResourceToolbar>
      {RESOURCE_CATEGORIES.map(category => <TabsContent key={category} value={category}>
        {category === library.category && <div data-resource-category={category} className="flex min-w-0 flex-col gap-3">
          {category === 'mine' && <DraftReadError />}
          <DraftRowsContext.Provider value={drafts.rows}>{children}</DraftRowsContext.Provider>
          {library.hasMore && (library.canObserve
            ? <div ref={library.bottomRef} data-resource-list-bottom aria-hidden="true" className="h-px" />
            : <Button size="sm" variant="ghost" className="self-center" onClick={library.loadMore}>{t('settings.resources.showMore')}</Button>)}
        </div>}
      </TabsContent>)}
    </Tabs>
  </div>
}

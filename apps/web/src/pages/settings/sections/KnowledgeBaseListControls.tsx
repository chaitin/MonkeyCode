/**
 * [INPUT]: 依赖共享输入、按钮、图标、错误文案和知识库分页大小。
 * [OUTPUT]: 提供搜索、刷新、骨架、空态、分页和可重试的读取错误提示。
 * [POS]: 库与文档共用的无状态视图；库骨架复用资源目录的标题、权限、描述与进度页脚布局；分页只在多页时显示按钮。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useRef } from 'react'
import { KNOWLEDGE_PAGE_SIZE } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@monkeyai/ui/components/input-group'
import { HugeiconsIcon } from '@hugeicons/react'
import { AlertCircleIcon, LibraryIcon, Cancel01Icon, RefreshIcon, Search01Icon } from '@hugeicons/core-free-icons'
import { errorMessage } from '@/shared/errors'

export function KnowledgeSearch({ label, value, onChange }: { label: string; value: string; onChange(value: string): void }) {
  const { t } = useTranslation()
  const inputRef = useRef<HTMLInputElement>(null)
  return <InputGroup className="knowledge-search" data-search-field>
    <InputGroupAddon><HugeiconsIcon icon={Search01Icon} size={16} aria-hidden="true" /></InputGroupAddon>
    <InputGroupInput ref={inputRef} aria-label={label} placeholder={label} value={value} onChange={event => onChange(event.target.value)} />
    {value && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-xs" aria-label={t('settings.knowledgeBases.clearSearch')} onClick={() => { onChange(''); inputRef.current?.focus() }}><HugeiconsIcon icon={Cancel01Icon} size={13} /></InputGroupButton></InputGroupAddon>}
  </InputGroup>
}
export function KnowledgeRefresh({ loading, onRefresh }: { loading: boolean; onRefresh(): void }) {
  const { t } = useTranslation()
  return <Button variant="ghost" size="icon-sm" disabled={loading} aria-label={t('settings.resources.refresh')} title={t('settings.resources.refresh')} onClick={onRefresh}><HugeiconsIcon icon={RefreshIcon} size={16} className={loading ? 'knowledge-refreshing' : undefined} /></Button>
}
export function KnowledgeLoading({ documents = false }: { documents?: boolean }) {
  const { t } = useTranslation()
  return <div role="status" aria-label={t('settings.common.loading')} className={documents ? 'knowledge-skeleton-list' : 'knowledge-grid'}>
    {Array.from({ length: 4 }, (_, index) => documents
      ? <div key={index} className="knowledge-skeleton-row" aria-hidden="true"><i /><i /></div>
      : <div key={index} className="resource-card knowledge-card knowledge-card-skeleton" aria-hidden="true">
        <div className="resource-card-heading">
          <span className="resource-item-media knowledge-book" />
          <div className="resource-card-name"><div className="knowledge-skeleton-title"><i /></div><div className="knowledge-access"><i /></div></div>
        </div>
        <div className="resource-card-content"><div className="resource-card-description"><i /></div></div>
        <div className="resource-card-footer">
          <div className="resource-card-meta"><i /></div>
          <div className="resource-card-summary knowledge-card-progress"><i /></div>
          <div className="resource-card-default knowledge-card-default"><i /></div>
        </div>
      </div>)}
  </div>
}
export function KnowledgeEmpty({ title, hint, filtered, onClear, className = '' }: { title: string; hint: string; filtered?: boolean; onClear?: () => void; className?: string }) {
  const { t } = useTranslation()
  return <div className={`knowledge-empty ${className}`} role="status">
    <span className="knowledge-empty-icon"><HugeiconsIcon icon={filtered ? Search01Icon : LibraryIcon} size={26} strokeWidth={1.5} aria-hidden="true" /></span>
    <h3>{title}</h3><p>{hint}</p>
    {onClear && <Button size="sm" variant="outline" onClick={onClear}>{t('settings.knowledgeBases.clearFilters')}</Button>}
  </div>
}
export function KnowledgeError({ error, onRetry }: { error: unknown; onRetry(): void }) {
  const { t } = useTranslation()
  const message = errorMessage(error)
  if (message === 'knowledge_unavailable') return <KnowledgeEmpty className="knowledge-unavailable" title={t('settings.knowledgeBases.unavailableTitle')} hint={t('settings.knowledgeBases.unavailableHint')} />
  return <div role="alert" className="knowledge-error">
    <HugeiconsIcon icon={AlertCircleIcon} size={20} aria-hidden="true" />
    <div className="knowledge-error-copy"><p>{t('settings.knowledgeBases.loadError')}</p><p>{t('settings.knowledgeBases.loadErrorHint')}</p></div>
    <Button size="sm" variant="outline" onClick={onRetry}>{t('settings.resources.reload')}</Button>
  </div>
}
export function KnowledgePagination({ page, total, onPage }: { page: number; total: number; onPage(page: number): void }) {
  const { t } = useTranslation()
  if (total <= KNOWLEDGE_PAGE_SIZE && page === 1) return null
  return <div className="knowledge-pagination"><div><Button size="sm" variant="outline" disabled={page === 1} onClick={() => onPage(page - 1)}>{t('settings.knowledgeBases.previous')}</Button><Button size="sm" variant="outline" disabled={page * KNOWLEDGE_PAGE_SIZE >= total} onClick={() => onPage(page + 1)}>{t('settings.knowledgeBases.next')}</Button></div></div>
}

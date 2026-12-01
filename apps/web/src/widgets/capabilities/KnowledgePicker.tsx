/**
 * [INPUT]: 依赖当前账号、知识库分页查询与共享图标、当前会话或草稿的已选库。
 * [OUTPUT]: 提供已发布知识库的分页多选面板。只读时保留搜索、翻页和重试。
 * [POS]: composer 的账号资源入口；不读取连接器开关，保存确认后才更新选中态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useDeferredValue, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { LibraryIcon } from '@hugeicons/core-free-icons'
import { KNOWLEDGE_PAGE_SIZE, KNOWLEDGE_SELECTION_LIMIT, type ResourcePreferenceChange } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { DropdownMenuCheckboxItem, DropdownMenuItem } from '@monkeyai/ui/components/dropdown-menu'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useAuth } from '@/entities/account/store'
import { useKnowledgeClient } from '@/entities/account/useKnowledgeClient'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import { KnowledgeBaseIcon } from '@/features/settings/KnowledgeBaseIcon'
import { PickerSearchInput } from '@/shared/ui/PickerSearchInput'
import { errorMessage } from '@/shared/errors'

interface Props {
  ids: string[]
  requiredIds?: string[]
  disabled?: boolean
  onChange(change: ResourcePreferenceChange): Promise<void>
  onManage(): void
}

export function KnowledgePicker(props: Props) {
  const { t } = useTranslation()
  const account = useAuth(s => s.account)
  if (!account) return <p role="status" className="capability-empty">{t('settings.common.loadError')}</p>
  return <AccountKnowledgePicker key={account.server.url + '\n' + account.user.id} {...props} userId={account.user.id} serverUrl={account.server.url} />
}

function AccountKnowledgePicker({ ids, requiredIds = [], disabled, onChange, onManage, userId, serverUrl }: Props & { userId: string; serverUrl: string }) {
  const { t } = useTranslation()
  const client = useKnowledgeClient(userId, serverUrl)
  const [query, setQuery] = useState(''), [page, setPage] = useState(1)
  const q = useDeferredValue(query)
  const load = useCallback(() => client.list({ owner: 'all', q, page, page_size: KNOWLEDGE_PAGE_SIZE }), [client, q, page])
  const state = useKnowledgeQuery(load)
  const [pending, setPending] = useState(false), [error, setError] = useState<string | null>(null)
  const sending = useRef(false)
  const choose = async (next: string[]) => {
    if (sending.current) return
    sending.current = true
    setPending(true); setError(null)
    try { await onChange({ kind: 'knowledge_selection', ids: next }) }
    catch (cause) { setError(errorMessage(cause)) }
    finally { sending.current = false; setPending(false) }
  }
  const busy = disabled || pending
  const searching = state.loading || query !== q
  const unavailable = errorMessage(state.error) === 'knowledge_unavailable'
  return <div className="capability-panel">
    {unavailable ? <div role="status" className="flex flex-col items-center px-6 py-7 text-center">
      <span aria-hidden="true" className="mb-3 flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground"><HugeiconsIcon icon={LibraryIcon} size={24} strokeWidth={1.5} /></span>
      <p className="text-sm font-medium text-foreground">{t('settings.knowledgeBases.unavailableTitle')}</p>
      <p className="mt-1.5 max-w-64 whitespace-pre-line text-xs leading-relaxed text-muted-foreground">{t('settings.knowledgeBases.unavailableHint')}</p>
    </div> : <>
      <PickerSearchInput value={query} placeholder={t('settings.knowledgeBases.search')} aria-label={t('settings.knowledgeBases.search')}
        onChange={event => { setQuery(event.target.value); setPage(1) }} onKeyDown={event => {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            const list = event.currentTarget.closest('[role="menu"]')?.querySelector('.capability-list')
            const next = list?.querySelector<HTMLElement>('[role="menuitemcheckbox"]:not([aria-disabled="true"])')
              ?? list?.querySelector<HTMLElement>('[role="menuitemcheckbox"]')
            next?.focus()
          }
          if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation()
        }} />
      {(ids.length > 0 || !disabled) && <p className="capability-note" role="status">{t(ids.length ? 'settings.knowledgeBases.selectedCount' : 'settings.knowledgeBases.selectionHint', { count: ids.length })}</p>}
      {ids.length >= KNOWLEDGE_SELECTION_LIMIT && <p className="capability-note">{t('settings.knowledgeBases.selectionLimit', { count: KNOWLEDGE_SELECTION_LIMIT })}</p>}
      {Boolean(state.error) && <div role="alert" className="px-3 py-3 text-sm">
        <p className="font-medium">{t('settings.knowledgeBases.loadError')}</p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t('settings.knowledgeBases.loadErrorHint')}</p>
        <Button className="mt-3" size="xs" variant="outline" onClick={state.refresh}>{t('session.retry')}</Button>
      </div>}
      <div className="capability-list" aria-busy={searching || pending}>
        {searching && !state.data && <div role="status" className="capability-note flex items-center gap-2"><Spinner className="size-4" />{t('session.loading')}</div>}
        {state.data?.knowledge_bases.filter(item => item.has_effective_content !== false).map(item => <DropdownMenuCheckboxItem key={item.id} checked={ids.includes(item.id)} closeOnClick={false}
          label={item.name} className="capability-choice" disabled={requiredIds.includes(item.id) || busy || searching || Boolean(state.error) || !ids.includes(item.id) && (!item.enabled || ids.length >= KNOWLEDGE_SELECTION_LIMIT)}
          onCheckedChange={checked => { void choose(checked ? [...ids, item.id] : ids.filter(id => id !== item.id)) }}>
          <span className="capability-initial" aria-hidden="true"><KnowledgeBaseIcon kb={item} /></span>
          <span className="min-w-0 flex-1"><span className="capability-name">{item.name}{requiredIds.includes(item.id) && ' · '+t('settings.experts.requiredKnowledge')}</span>
            {item.description && <span className="capability-description">{item.description}</span>}
            <span className="capability-description">{t('settings.knowledgeBases.counts', { learned: item.learned_count, total: item.document_count })}</span>
          </span>
        </DropdownMenuCheckboxItem>)}
        {!state.loading && !state.error && !state.data?.knowledge_bases.some(item => item.has_effective_content !== false) && <p className="capability-empty">{t(query ? 'capabilities.noMatches' : 'settings.knowledgeBases.empty')}</p>}
      </div>
      {state.data && (state.data.total_count > KNOWLEDGE_PAGE_SIZE || page > 1) && <div className="flex items-center justify-between gap-2 px-3 py-2">
        <Button size="xs" variant="ghost" disabled={searching || page === 1} onClick={() => setPage(value => value - 1)}>{t('settings.knowledgeBases.previous')}</Button>
        <span className="text-xs text-muted-foreground">{t('settings.knowledgeBases.page', { page, total: state.data.total_count })}</span>
        <Button size="xs" variant="ghost" disabled={searching || page * KNOWLEDGE_PAGE_SIZE >= state.data.total_count} onClick={() => setPage(value => value + 1)}>{t('settings.knowledgeBases.next')}</Button>
      </div>}
    </>}
    {error && <p role="alert" className="px-3 py-2 text-sm text-destructive">{error}</p>}
    {(!unavailable || ids.length > 0) && <div className="capability-panel-footer">
      {ids.some(id=>!requiredIds.includes(id)) && <DropdownMenuItem closeOnClick={false} disabled={busy} onClick={() => { void choose(requiredIds) }}>{t('settings.knowledgeBases.clearSelection')}</DropdownMenuItem>}
      {!unavailable && <DropdownMenuItem disabled={disabled} onClick={onManage}>{t('settings.knowledgeBases.manage')}</DropdownMenuItem>}
    </div>}
  </div>
}

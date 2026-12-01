/**
 * [INPUT]: 读取当前账号可访问的已发布知识库，以及调用方传入的已选和排除项。
 * [OUTPUT]: ExpertKnowledgePicker 提供搜索、分页和选择，返回所选知识库 ID。
 * [POS]: 专家编辑与 ZIP 导入共用的知识库选择器，导入时每个引用单选并排除已绑定项。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { KNOWLEDGE_PAGE_SIZE, KNOWLEDGE_SELECTION_LIMIT } from '@monkeyai/protocol'
import { useAuth } from '@/entities/account/store'
import { useKnowledgeClient } from '@/entities/account/useKnowledgeClient'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Input } from '@monkeyai/ui/components/input'
import { Button } from '@monkeyai/ui/components/button'

export function ExpertKnowledgePicker({ids, onChange, single = false, excluded = []}: {ids: string[]; onChange(ids: string[]): void; single?: boolean; excluded?: string[]}) {
  const { t } = useTranslation()
  const account = useAuth(s => s.account)
  const client = useKnowledgeClient(account?.user.id ?? '', account?.server.url ?? '')
  const [page, setPage] = useState(1), [q, setQuery] = useState('')
  const load = useCallback(() => client.list({owner: 'all', page, q, page_size: KNOWLEDGE_PAGE_SIZE}), [client, page, q])
  const {data, error, loading, refresh} = useKnowledgeQuery(load)
  return <fieldset className="expert-dependencies" aria-label={t('settings.sections.knowledgeBases')}>
    <Input aria-label={t('settings.knowledgeBases.search')} placeholder={t('settings.knowledgeBases.search')} value={q} onChange={e => {setQuery(e.target.value);setPage(1)}} />
    {Boolean(error) && <Button type="button" onClick={refresh}>{t('settings.knowledgeBases.loadError')} · {t('session.retry')}</Button>}
    <div className="expert-dependencies-list" aria-busy={loading}>
      {data?.knowledge_bases.filter(k => k.has_effective_content !== false).map(k => <label className="expert-dependency-row" key={k.id}><Checkbox aria-label={k.name} checked={ids.includes(k.id)} disabled={!ids.includes(k.id) && (!k.enabled || excluded.includes(k.id) || (!single && ids.length >= KNOWLEDGE_SELECTION_LIMIT))} onCheckedChange={on => onChange(on ? single ? [k.id] : [...ids,k.id] : ids.filter(id => id !== k.id))}/><span>{k.name}</span></label>)}
      {data && !data.knowledge_bases.some(k => k.has_effective_content !== false) && <p>{t('capabilities.noMatches')}</p>}
    </div>
    {data && (page > 1 || page * KNOWLEDGE_PAGE_SIZE < data.total_count) && <div><Button type="button" disabled={page<=1} onClick={()=>setPage(page-1)}>{t('settings.knowledgeBases.previous')}</Button><Button type="button" disabled={page*KNOWLEDGE_PAGE_SIZE>=data.total_count} onClick={()=>setPage(page+1)}>{t('settings.knowledgeBases.next')}</Button></div>}
  </fieldset>
}

/**
 * [INPUT]: 依赖连接器目录与专家依赖草稿。
 * [OUTPUT]: 提供普通连接器依赖勾选和工具范围编辑。
 * [POS]: 专家表单的连接器分区；知识库由会话独立选择，不在此新增依赖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ConnectorDependency, LocalizedText } from '@monkeyai/protocol'
import { KNOWLEDGE_BASE_CONNECTOR_ID } from '@monkeyai/protocol'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Input } from '@monkeyai/ui/components/input'
import { localizedNameWithSlug } from '@/features/settings/localized'
import { ListFind, listFindText, listMatches } from './ListFind'

export function ConnectorDependencies({ items, value, onChange }: {
  items: (LocalizedText & { id: string; name: string; description?: string; slug?: string })[]
  value: ConnectorDependency[]
  onChange(value: ConnectorDependency[]): void
}) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const choices: (LocalizedText & { id: string; name: string; description?: string; slug?: string })[] = [...items, ...value.filter(c => !items.some(i => i.id === c.connector_id)).map(c => ({ id: c.connector_id, name: t('settings.experts.unavailableDependency', { id: c.connector_id }), slug: undefined }))].filter(item => item.id !== KNOWLEDGE_BASE_CONNECTOR_ID)
  const visible = choices.filter(item => listMatches(query, listFindText(item)))
  const update = (id: string, patch: Partial<ConnectorDependency>) => onChange(value.map(c => c.connector_id === id ? { ...c, ...patch } : c))
  return <fieldset aria-label={t('settings.sections.tools')} className="min-w-0 space-y-2">
    <div className="flex items-center justify-between gap-2">
      <div className="text-sm font-medium">{t('settings.sections.tools')}</div>
      {choices.length > 0 && <ListFind label={t('settings.experts.findConnectors')} query={query} onChange={setQuery} matches={visible.length} total={choices.length} />}
    </div>
    {choices.length ? <div className="max-h-40 space-y-2 overflow-y-auto rounded-md border p-3">
      {visible.map(item => {
        const dependency = value.find(c => c.connector_id === item.id)
        const name = localizedNameWithSlug(item, item.slug)
        return <div key={item.id} className="space-y-2">
          <label className="flex items-start gap-3 text-sm"><Checkbox id={'expert-connector-' + item.id} aria-label={name} checked={Boolean(dependency)} onCheckedChange={checked => onChange(checked ? [...value, { connector_id: item.id, required: true }] : value.filter(c => c.connector_id !== item.id))} /><span className="min-w-0 break-words">{name}</span></label>
          {dependency && <details className="pl-6 text-xs"><summary className="cursor-pointer text-muted-foreground">{t('settings.tools.dependencyOptions')}</summary>
            <div className="mt-3 space-y-3">
              <label className="flex items-center gap-2"><Checkbox checked={dependency.required ?? false} onCheckedChange={checked => update(item.id, { required: Boolean(checked) })} />{t('settings.liveResources.required')}</label>
              {(['tool_allowlist', 'tool_denylist'] as const).map(field => <label className="block space-y-1" key={field}>
                <span>{t('settings.liveResources.' + (field === 'tool_allowlist' ? 'whitelist' : 'blacklist'))}</span>
                <ToolNames names={dependency[field] ?? []} onChange={names => update(item.id, { [field]: names })} />
              </label>)}
              <p className="text-muted-foreground">{t('settings.liveResources.filterHint')}</p>
            </div>
          </details>}
        </div>
      })}
      {!visible.length && <p className="text-xs text-muted-foreground">{t('settings.experts.findNoMatches')}</p>}
    </div> : <p className="text-xs text-muted-foreground">{t('settings.experts.noDependencies')}</p>}
  </fieldset>
}

function ToolNames({ names, onChange }: { names: string[]; onChange(names: string[]): void }) {
  const [text, setText] = useState(names.join(', '))
  return <Input value={text} onChange={event => { setText(event.target.value); onChange(event.target.value.split(',').map(n => n.trim()).filter(Boolean)) }} />
}

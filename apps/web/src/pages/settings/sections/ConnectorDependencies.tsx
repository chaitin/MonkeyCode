import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ConnectorDependency } from '@monkeyai/protocol'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Input } from '@monkeyai/ui/components/input'

export function ConnectorDependencies({ items, value, onChange }: {
  items: { id: string; name: string }[]; value: ConnectorDependency[]; onChange(value: ConnectorDependency[]): void
}) {
  const { t } = useTranslation()
  const choices = [...items, ...value.filter(c => !items.some(i => i.id === c.connector_id)).map(c => ({ id: c.connector_id, name: t('settings.experts.unavailableDependency', { id: c.connector_id }) }))]
  const update = (id: string, patch: Partial<ConnectorDependency>) => onChange(value.map(c => c.connector_id === id ? { ...c, ...patch } : c))
  return <fieldset className="space-y-2"><legend className="mb-2 text-sm font-medium">{t('settings.sections.tools')}</legend>
    {choices.map(item => {
      const dependency = value.find(c => c.connector_id === item.id)
      return <div key={item.id} className="space-y-2 rounded-md border p-3">
        <label className="flex items-center gap-2 text-sm"><Checkbox id={'expert-connector-' + item.id} checked={Boolean(dependency)} onCheckedChange={checked => onChange(checked ? [...value, { connector_id: item.id, required: true }] : value.filter(c => c.connector_id !== item.id))} />{item.name}</label>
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
    {!choices.length && <p className="text-xs text-muted-foreground">{t('settings.experts.noDependencies')}</p>}
  </fieldset>
}

function ToolNames({ names, onChange }: { names: string[]; onChange(names: string[]): void }) {
  const [text, setText] = useState(names.join(', '))
  return <Input value={text} onChange={event => { setText(event.target.value); onChange(event.target.value.split(',').map(n => n.trim()).filter(Boolean)) }} />
}

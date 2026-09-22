import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Switch } from '@monkeyai/ui/components/switch'
import { useSettings } from '@/features/settings/store'
import { errorMessage } from '@/shared/errors'

export function ResourceSwitch({ name, label, checked, disabled, size = 'sm', save }: { name: string; label?: string; checked: boolean; disabled?: boolean; size?: 'sm' | 'default'; save: (enabled: boolean) => Promise<void> }) {
  const { t } = useTranslation()
  const [pending, setPending] = useState(false)
  return <Switch size={size} aria-label={label ?? t('settings.liveResources.toggle', { name })} title={label} checked={checked} disabled={disabled || pending} onCheckedChange={enabled => {
    setPending(true)
    void save(enabled).catch(error => toast.error(errorMessage(error))).finally(() => setPending(false))
  }} />
}

export function ResourceToggle({ id, name, defaultEnabled = true, size }: { id: string; name: string; defaultEnabled?: boolean; size?: 'sm' | 'default' }) {
  const { t } = useTranslation()
  const enabled = useSettings(s => s.config?.resourcePreferences.enabled[id] ?? defaultEnabled)
  const save = useSettings(s => s.setResourceEnabled)
  return <ResourceSwitch name={name} label={t('settings.liveResources.defaultToggle', { name })} checked={enabled} size={size} save={value => save(id, value)} />
}

export function ToolToggle({ server, name }: { server: string; name: string }) {
  const enabled = useSettings(s => s.config?.resourcePreferences.tool_states[server]?.[name] !== false)
  const save = useSettings(s => s.setToolEnabled)
  return <ResourceSwitch name={name} checked={enabled} save={value => save(server, name, value)} />
}

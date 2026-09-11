import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Switch } from '@monkeyai/ui/components/switch'
import { useSettings } from '@/features/settings/store'
import { hostErrorMessage } from '@/features/auth/store'

export function ResourceSwitch({ name, checked, disabled, save }: { name: string; checked: boolean; disabled?: boolean; save: (enabled: boolean) => Promise<void> }) {
  const { t } = useTranslation()
  const [pending, setPending] = useState(false)
  return <Switch size="sm" aria-label={t('settings.liveResources.toggle', { name })} checked={checked} disabled={disabled || pending} onCheckedChange={enabled => {
    setPending(true)
    void save(enabled).catch(error => toast.error(hostErrorMessage(error))).finally(() => setPending(false))
  }} />
}

export function ResourceToggle({ id, name, defaultEnabled = true }: { id: string; name: string; defaultEnabled?: boolean }) {
  const enabled = useSettings(s => s.config?.resourcePreferences.enabled[id] ?? defaultEnabled)
  const save = useSettings(s => s.setResourceEnabled)
  return <ResourceSwitch name={name} checked={enabled} save={value => save(id, value)} />
}

export function ToolToggle({ server, name }: { server: string; name: string }) {
  const enabled = useSettings(s => s.config?.resourcePreferences.tool_states[server]?.[name] !== false)
  const save = useSettings(s => s.setToolEnabled)
  return <ResourceSwitch name={name} checked={enabled} save={value => save(server, name, value)} />
}

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { host } from '@/services/host'
import { hostErrorMessage } from '@/features/auth/store'

export function AutoDownloadOption({ enabled, disabled, onError }: { enabled: boolean; disabled?: boolean; onError: (message: string) => void }) {
  const { t } = useTranslation()
  const [saving, setSaving] = useState(false)
  return (
    <label className="flex w-fit cursor-pointer items-center gap-2.5 text-[13px] text-muted-foreground">
      <Checkbox checked={enabled} disabled={disabled || saving} onCheckedChange={checked => {
        setSaving(true)
        onError('')
        void host.setUpdateAutoDownload(checked).catch(error => onError(hostErrorMessage(error))).finally(() => setSaving(false))
      }} />
      {t('settings.updates.autoDownload')}
    </label>
  )
}

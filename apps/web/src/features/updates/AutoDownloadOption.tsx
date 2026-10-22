/**
 * [INPUT]: 依赖受控开关值、宿主偏好写入、复选框和错误说明。
 * [OUTPUT]: 导出 AutoDownloadOption，提交期间禁用开关，失败回传调用方。
 * [POS]: 设置页与更新弹窗共用的自动下载选项；显示值随宿主状态更新。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { host } from '@/services/host'
import { errorMessage } from '@/shared/errors'

export function AutoDownloadOption({ enabled, disabled, onError }: { enabled: boolean; disabled?: boolean; onError: (message: string) => void }) {
  const { t } = useTranslation()
  const [saving, setSaving] = useState(false)
  return (
    <label className="flex w-fit cursor-pointer items-center gap-2.5 text-sm text-muted-foreground">
      <Checkbox checked={enabled} disabled={disabled || saving} onCheckedChange={checked => {
        setSaving(true)
        onError('')
        void host.setUpdateAutoDownload(checked).catch(error => onError(errorMessage(error))).finally(() => setSaving(false))
      }} />
      {t('settings.updates.autoDownload')}
    </label>
  )
}

/**
 * [INPUT]: 依赖设置仓库的资源偏好写入、共享开关、Tooltip 和错误提示。
 * [OUTPUT]: 导出资源和工具开关；默认启用说明在悬停或聚焦时显示，ResourceToggle 支持启用前检查。
 * [POS]: 设置资源的通用开关；保存期间禁用交互，失败时显示本地化原因及旧设备升级提示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Switch } from '@monkeyai/ui/components/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { useSettings } from '@/features/settings/store'
import { friendlyError } from '@/shared/errors'

export function ResourceSwitch({ name, label, checked, disabled, size = 'sm', save }: { name: string; label?: string; checked: boolean; disabled?: boolean; size?: 'sm' | 'default'; save: (enabled: boolean) => Promise<void> }) {
  const { t } = useTranslation()
  const [pending, setPending] = useState(false)
  const control = <Switch size={size} aria-label={label ?? t('settings.liveResources.toggle', { name })} className="cursor-pointer data-disabled:cursor-not-allowed" checked={checked} disabled={disabled || pending} onCheckedChange={enabled => {
    setPending(true)
    void save(enabled).catch(error => toast.error(friendlyError(error, t))).finally(() => setPending(false))
  }} />
  return label ? <Tooltip><TooltipTrigger data-slot="switch" render={control} /><TooltipContent>{label}</TooltipContent></Tooltip> : control
}

export function ResourceToggle({ id, name, defaultEnabled = true, size, beforeEnable }: { id: string; name: string; defaultEnabled?: boolean; size?: 'sm' | 'default'; beforeEnable?: () => boolean | Promise<boolean> }) {
  const { t } = useTranslation()
  const enabled = useSettings(s => s.config?.resourcePreferences.enabled[id] ?? defaultEnabled)
  const save = useSettings(s => s.setResourceEnabled)
  return <ResourceSwitch name={name} label={t('settings.liveResources.defaultToggle', { name })} checked={enabled} size={size} save={async value => {
    if (value && beforeEnable && !await beforeEnable()) return
    await save(id, value)
  }} />
}

export function ToolToggle({ server, name }: { server: string; name: string }) {
  const enabled = useSettings(s => s.config?.resourcePreferences.tool_states[server]?.[name] !== false)
  const save = useSettings(s => s.setToolEnabled)
  return <ResourceSwitch name={name} checked={enabled} save={value => save(server, name, value)} />
}

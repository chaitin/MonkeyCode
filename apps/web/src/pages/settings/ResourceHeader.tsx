/**
 * [INPUT]: 依赖调用方的标题、用途说明与操作，复用成员审核提示与共享 Popover。
 * [OUTPUT]: 导出 ResourceHeader。标题旁标出管理员限制，窄栏用短标签打开完整策略。
 * [POS]: 六类资源共用的页头。分区注入目录操作，策略提示从当前账号上下文读取。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { InformationCircleIcon, LockKeyIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { ResourcePolicyNotice, useResourcePolicy } from './ResourcePolicy'
import './resource-layout.css'

export function ResourceHeader({ title, hint, actions }: { title: string; hint?: string; actions?: ReactNode }) {
  const { t } = useTranslation()
  const { rule } = useResourcePolicy()
  const writeDenied = rule?.write === 'deny', shareDenied = rule?.share === 'deny'
  const restricted = writeDenied || shareDenied
  const restriction = restricted ? t('settings.resources.sharing.restriction.' + (writeDenied && shareDenied ? 'both' : writeDenied ? 'write' : 'share')) : undefined
  const compactLabel = t('settings.resources.sharing.restriction.compact')
  const helpLabel = t('settings.resources.help', { name: title })
  return <header className="resource-header">
    <div className="resource-heading">
      <h2 className="settings-section-title">{title}</h2>
      {hint && <div className="resource-heading-help" data-compact-label={compactLabel}>
        <Popover>
          <PopoverTrigger openOnHover render={<Button type="button" variant="ghost" size={restricted ? 'xs' : 'icon-xs'} className={restricted ? 'resource-policy-limit' : 'text-muted-foreground'} aria-label={restricted ? `${restriction} · ${helpLabel}` : helpLabel} aria-description={hint} />}>
            <HugeiconsIcon icon={restricted ? LockKeyIcon : InformationCircleIcon} className="size-4 shrink-0" aria-hidden="true" />
            {restricted && <><span className="resource-limit-scope">{restriction}</span><span className="resource-limit-compact">{compactLabel}</span></>}
          </PopoverTrigger>
          <PopoverContent align="start" sideOffset={8} aria-label={helpLabel} className="w-80 max-w-[calc(100vw-2rem)] space-y-2 leading-relaxed">
            <ResourcePolicyNotice />
            <p>{hint}</p>
          </PopoverContent>
        </Popover>
      </div>}
    </div>
    {actions && <div className="resource-header-actions">{actions}</div>}
  </header>
}

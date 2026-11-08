/**
 * [INPUT]: 依赖设置目录里的专家定义、摘要、同步状态与编译错误，以及会话资源状态、界面语言、资源头像、固定配色默认头像与共享 Tooltip。
 * [OUTPUT]: 导出 ExpertChip 与 ExpertDeletedNotice；名称放不下时只展示头像，空间恢复后显示全名；用头像标出当前执行专家；通用助理使用内置头像，设计专家使用 20px 小图，其余无头像专家使用按稳定 ID 配色、不铺底色的默认头像图形，支持同任务切换菜单，或新建草稿的清除入口；已选专家从已同步目录消失时仅提示删除，不自动改选。
 * [POS]: 专家入口；切换只提交用户选择，当前角色始终以会话已确认身份为准，缺失的资源详情不清空身份。名称与入口结构变化时同步测量；尺寸与字体通知合并到一帧，回调身份变化不重测。
 * 删除提示保留最近成功目录的结论；同步中、失败与重连不清空提示。会话页按账号和会话 key 隔离，改选专家或成功目录重新列出专家时清除。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon } from '@hugeicons/core-free-icons'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { useSettings } from '@/features/settings/store'
import { Button } from '@monkeyai/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { ExpertPanel, type CapabilitySection } from './CapabilityPickers'
import { useLocalizedConfig, useLocalizedExpert } from '@/features/settings/useLocalized'
import { ResourceAvatar } from '@/features/settings/ResourceAvatar'
import { ExpertAvatarFallback } from '@/features/settings/ExpertAvatarFallback'

/** 删除依据完整目录；刷新中保留已确认结果。会话页以账号与会话 key 隔离确认状态。 */
export function ExpertDeletedNotice({ expertId }: { expertId?: string }) {
  const { t } = useTranslation()
  const observed = useSettings(({ config }) => {
    if (!expertId || expertId === 'monkeyai-design') return false
    if (!config || config.resourceSyncStatus?.experts?.state !== 'ok') return null
    return !config.experts.some(expert => expert.id === expertId)
      && !config.server.experts.some(expert => expert.id === expertId)
      && !config.expertSummaries.some(expert => expert.id === expertId)
      && !Object.hasOwn(config.expertIssues, expertId)
  })
  // 同步中与失败都是未知状态；只用成功目录覆盖已确认结果，换专家时丢弃旧结果。
  const [confirmed, setConfirmed] = useState({ expertId, deleted: observed ?? false })
  if (confirmed.expertId !== expertId || (observed !== null && observed !== confirmed.deleted)) {
    setConfirmed({ expertId, deleted: observed ?? false })
  }
  const deleted = observed ?? (confirmed.expertId === expertId && confirmed.deleted)
  return deleted ? <p role="status" className="mb-2 text-sm text-muted-foreground">{t('capabilities.experts.deleted')}</p> : null
}

/** 执行角色在工具栏常驻；可编辑任务提供同任务切换，只读入口保留悬停说明。 */
export function ExpertChip({ sessionId, expertId, configurationRevision, disabled, onClear, onSelect, onManage }: {
  sessionId?: string
  expertId?: string
  configurationRevision?: number
  disabled?: boolean
  onClear?(): void
  onSelect?(id: string): void
  onManage?(section: CapabilitySection): void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const config = useLocalizedConfig()
  const resources = useSettings(s => sessionId ? s.sessionResources[sessionId] : undefined)
  const useSnapshot = resources && (resources.configurationRevision ?? 0) >= (configurationRevision ?? 0)
  const activeId = (useSnapshot ? resources.expert?.id : undefined) ?? expertId ?? ''
  const expert = useLocalizedExpert((useSnapshot ? resources.expert : undefined) ?? config?.expertSummaries.find(e => e.id === activeId))
  const name = expert?.name ?? (activeId || t('home.generalExpert'))
  const nameRef = useRef<HTMLSpanElement>(null)
  const selectable = Boolean(onSelect), clearable = Boolean(onClear), hasExpert = Boolean(expert)
  useLayoutEffect(() => {
    const label = nameRef.current
    const chip = label?.parentElement
    if (!label || !chip) return
    let frame = 0
    const measure = () => {
      frame = 0
      // 先恢复名称的正常布局，避免收起后的宽度让名称永久无法恢复。
      if (chip.hasAttribute('data-avatar-only')) chip.removeAttribute('data-avatar-only')
      const width = label.clientWidth
      if (width > 0 && label.scrollWidth > width) {
        chip.setAttribute('data-avatar-only', '')
      }
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure) }
    measure()
    const observer = new ResizeObserver(schedule)
    const toolbar = chip.closest('.composer-toolbar')
    if (toolbar) {
      observer.observe(toolbar)
      toolbar.querySelectorAll('.composer-actions, .composer-tools > *').forEach(element => {
        if (element !== chip && !element.contains(chip)) observer.observe(element)
      })
    }
    document.fonts?.addEventListener('loadingdone', schedule)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      document.fonts?.removeEventListener('loadingdone', schedule)
    }
  }, [name, selectable, clearable, hasExpert])
  const avatarClassName = `composer-expert-avatar${activeId === 'monkeyai-design' ? ' composer-expert-avatar-design' : ''}`
  const avatar = <ResourceAvatar kind="expert" variant="compact" id={activeId} path={expert?.avatar_path} className={avatarClassName}
    fallback={<ExpertAvatarFallback id={activeId} plain className={avatarClassName} />} />
  if (onSelect) {
    const roleLabel = t('capabilities.experts.currentRole', { name })
    return <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <Tooltip>
        <TooltipTrigger render={<DropdownMenuTrigger disabled={disabled || !config} aria-label={roleLabel}
          render={<Button type="button" variant="ghost" size="xs" className="composer-expert" />} />}>
          {avatar}
          <span ref={nameRef} className="composer-expert-name">{name}</span>
        </TooltipTrigger>
        <TooltipContent side="top" align="start" sideOffset={8} className="composer-tooltip">{roleLabel}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="top" align="start" sideOffset={8} className="composer-menu capability-submenu">
        <ExpertPanel experts={config?.expertSummaries ?? []} value={activeId} disabled={disabled}
          onSelect={id => { setOpen(false); onSelect(id) }} onManage={section => { setOpen(false); onManage?.(section) }} />
      </DropdownMenuContent>
    </DropdownMenu>
  }
  if (!expert) return null
  const label = t('capabilities.experts.currentRole', { name: expert.name })
  // 浮层和工具栏其它入口同款。胶囊本身不是按钮：有清除键时由它的焦点带出浮层，只读会话让胶囊可聚焦，键盘也能看到角色。
  return <Tooltip>
    <TooltipTrigger render={<span className="composer-expert" tabIndex={onClear ? undefined : 0} />}>
      {avatar}
      <span ref={nameRef} className="composer-expert-name" aria-hidden="true">{expert.name}</span>
      <span className="sr-only">{label}</span>
      {onClear && <button type="button" className="composer-expert-clear" disabled={disabled}
        aria-label={t('capabilities.experts.useGeneral')} onClick={onClear}>
        <HugeiconsIcon icon={Cancel01Icon} size={11} strokeWidth={1.8} aria-hidden="true" />
      </button>}
    </TooltipTrigger>
    <TooltipContent side="top" align="start" sideOffset={8} className="composer-tooltip composer-expert-tooltip">
      <div className="space-y-1">
        <p className="font-medium">{label}</p>
        {expert.description && <p className="opacity-80">{expert.description}</p>}
        {onClear && <p className="opacity-60">{t('capabilities.experts.clearHint')}</p>}
      </div>
    </TooltipContent>
  </Tooltip>
}

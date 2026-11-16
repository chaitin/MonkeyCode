/**
 * [INPUT]: 头像草稿、已有专家图片地址、本机图片准备器与共享头像展示组件。
 * [OUTPUT]: 导出 ExpertAvatarField，选择、更换、移除头像并报告准备状态。
 * [POS]: 服务端专家身份区的紧凑头像入口；选图只更新草稿，关闭后丢弃迟到结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { ExpertAvatarFallback } from '@/features/settings/ExpertAvatarFallback'
import { ResourceAvatar } from '@/features/settings/ResourceAvatar'
import { EXPERT_AVATAR_ACCEPT, prepareExpertAvatar } from '@/features/settings/expert-avatar'

export function ExpertAvatarField({ id, path, value, onChange, onBusy }: {
  id: string | null; path?: string; value: string | null | undefined
  onChange: (value: string | null | undefined) => void; onBusy: (busy: boolean) => void
}) {
  const { t } = useTranslation()
  const inputId = useId()
  const input = useRef<HTMLInputElement>(null)
  const active = useRef(true)
  const picking = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  const hasAvatar = value === undefined ? Boolean(path) : Boolean(value)
  const fallback = <ExpertAvatarFallback id={id ?? 'new-expert'} className="expert-avatar-image" />
  async function pick(file: File) {
    if (picking.current) return
    picking.current = true
    setBusy(true)
    onBusy(true)
    setError('')
    try {
      const image = await prepareExpertAvatar(file)
      if (active.current) onChange(image)
    } catch (error) {
      if (active.current) setError(error instanceof Error && ['unsupported', 'tooLarge'].includes(error.message) ? error.message : 'invalidImage')
    } finally {
      picking.current = false
      if (active.current) { setBusy(false); onBusy(false) }
    }
  }
  const actionLabel = t(busy ? 'settings.experts.avatar.preparing' : hasAvatar ? 'settings.experts.avatar.replace' : 'settings.experts.avatar.upload')
  return <>
    <div className="expert-avatar-field" aria-busy={busy}>
      <input ref={input} id={inputId} type="file" aria-label={t('settings.experts.avatar.label')} accept={EXPERT_AVATAR_ACCEPT} hidden disabled={busy} onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) void pick(file)
      }} />
      <Button type="button" variant="ghost" className="expert-avatar-upload" disabled={busy} aria-describedby={inputId + '-hint'} title={t('settings.experts.avatar.hint')} onClick={() => input.current?.click()}>
        {value ? <img src={value} alt="" className="expert-avatar-image" />
          : value === undefined && id && path ? <ResourceAvatar kind="expert" id={id} path={path} fallback={fallback} className="expert-avatar-image" /> : fallback}
        <span>{actionLabel}</span>
      </Button>
      <span id={inputId + '-hint'} className="sr-only">{t('settings.experts.avatar.hint')}</span>
      {hasAvatar && <Button type="button" size="sm" variant="ghost" className="expert-avatar-remove" title={t('settings.experts.avatar.remove')} disabled={busy} onClick={() => { setError(''); onChange(path ? null : undefined) }}><HugeiconsIcon icon={Cancel01Icon} size={12} aria-hidden="true" /><span className="sr-only">{t('settings.experts.avatar.remove')}</span></Button>}
    </div>
    {error && <p role="alert" className="expert-avatar-error">{t(`settings.experts.avatar.${error}`)}</p>}
  </>
}

/**
 * [INPUT]: 头像草稿、已有专家图片地址、本机图片准备器与共享头像展示组件。
 * [OUTPUT]: 导出 ExpertAvatarField，选择、更换、移除头像并报告准备状态。
 * [POS]: 服务端专家表单的头像字段；选图只更新草稿，关闭后丢弃迟到结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { Field, FieldDescription, FieldLabel } from '@monkeyai/ui/components/field'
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
  const fallback = <ExpertAvatarFallback id={id ?? 'new-expert'} className="size-14 rounded-lg" />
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
  return <Field>
    <FieldLabel htmlFor={inputId}>{t('settings.experts.avatar.label')}</FieldLabel>
    <div className="flex items-center gap-4" aria-busy={busy}>
      {value ? <img src={value} alt="" className="size-14 rounded-lg object-contain" />
        : value === undefined && id && path ? <ResourceAvatar kind="expert" id={id} path={path} fallback={fallback} className="size-14 rounded-lg object-contain" /> : fallback}
      <div className="space-y-2">
        <input ref={input} id={inputId} type="file" accept={EXPERT_AVATAR_ACCEPT} hidden disabled={busy} onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void pick(file)
        }} />
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => input.current?.click()}>
            {t(busy ? 'settings.experts.avatar.preparing' : hasAvatar ? 'settings.experts.avatar.replace' : 'settings.experts.avatar.upload')}
          </Button>
          {hasAvatar && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { setError(''); onChange(path ? null : undefined) }}>{t('settings.experts.avatar.remove')}</Button>}
        </div>
        <FieldDescription>{t('settings.experts.avatar.hint')}</FieldDescription>
      </div>
    </div>
    {error && <p role="alert" className="text-xs text-destructive">{t(`settings.experts.avatar.${error}`)}</p>}
  </Field>
}

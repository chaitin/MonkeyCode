/**
 * [INPUT]: 依赖调用方的预览、文案分区和草稿回调，以及共享图片准备器。
 * [OUTPUT]: 提供 ResourceAvatarField，选择图片、报告准备状态及可选的撤销或移除入口。
 * [POS]: 专家和知识库表单共用的头像交互；不保存资源，卸载丢弃迟到结果，清除语义由调用方决定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { AVATAR_ACCEPT, prepareAvatarImage } from '@/features/settings/avatar-image'
import './resource-avatar-field.css'

export function ResourceAvatarField({ preview, hasImage, translationKey, onPick, onClear, onBusy, disabled = false }: {
  preview: ReactNode; hasImage: boolean; translationKey: 'settings.experts.avatar' | 'settings.knowledgeBases.avatar'
  onPick(value: string): void; onClear?: () => void; onBusy(busy: boolean): void; disabled?: boolean
}) {
  const { t } = useTranslation()
  const inputId = useId(), input = useRef<HTMLInputElement>(null)
  const active = useRef(true), picking = useRef(false)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  async function pick(file: File) {
    if (disabled || picking.current) return
    picking.current = true
    setBusy(true); onBusy(true); setError('')
    try {
      const image = await prepareAvatarImage(file)
      if (active.current) onPick(image)
    } catch (cause) {
      if (active.current) setError(cause instanceof Error && ['unsupported', 'tooLarge'].includes(cause.message) ? cause.message : 'invalidImage')
    } finally {
      picking.current = false
      if (active.current) { setBusy(false); onBusy(false) }
    }
  }
  const actionLabel = t(`${translationKey}.${busy ? 'preparing' : hasImage ? 'replace' : 'upload'}`)
  return <>
    <div className="resource-avatar-field" aria-busy={busy}>
      <input ref={input} id={inputId} type="file" aria-label={t(`${translationKey}.label`)} accept={AVATAR_ACCEPT} hidden disabled={disabled || busy} onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) void pick(file)
      }} />
      <Button type="button" variant="ghost" className="resource-avatar-upload" disabled={disabled || busy} aria-describedby={inputId + '-hint'} title={t(`${translationKey}.hint`)} onClick={() => input.current?.click()}>
        <span className="resource-avatar-image">{preview}</span>
        <span>{actionLabel}</span>
      </Button>
      <span id={inputId + '-hint'} className="sr-only">{t(`${translationKey}.hint`)}</span>
      {onClear && <Button type="button" size="sm" variant="ghost" className="resource-avatar-remove" title={t(`${translationKey}.remove`)} disabled={disabled || busy} onClick={() => { setError(''); onClear() }}><HugeiconsIcon icon={Cancel01Icon} size={12} aria-hidden="true" /><span className="sr-only">{t(`${translationKey}.remove`)}</span></Button>}
    </div>
    {error && <p role="alert" className="resource-avatar-error">{t(`${translationKey}.${error}`)}</p>}
  </>
}

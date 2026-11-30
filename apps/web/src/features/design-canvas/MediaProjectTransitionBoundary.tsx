/**
 * [INPUT]: 依赖转场类型、实际接缝时长上限与桌面语言资源。
 * [OUTPUT]: 提供转场的类型、时长和删除操作；锁定时可查看参数。
 * [POS]: 接缝位置沿用工程毫秒坐标，读数按当前语言显示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useState } from 'react'
import type { MediaProjectTransition, MediaProjectTransitionKind } from '@monkeyai/protocol'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { mediaProjectTransitionEntries, MEDIA_PROJECT_TRANSITION_MAX_MS, MEDIA_PROJECT_TRANSITION_MIN_MS } from './media-project-transitions'
import { MediaProjectIcon } from './MediaProjectVisuals'

export function MediaProjectTransitionBoundary({ transition, left, selected, disabled, maxDurationMs, onSelect, onChange, onRemove }: {
  transition: MediaProjectTransition
  left: string
  selected: boolean
  disabled: boolean
  maxDurationMs: number
  onSelect(): void
  onChange(update: Partial<MediaProjectTransition>): void
  onRemove(): void
}) {
  const [open, setOpen] = useState(false)
  const { t, i18n } = useTranslation()
  const label = t('mediaTimeline.transitions.names.' + transition.kind)
  const seconds = (transition.durationMs / 1000).toLocaleString(i18n.language, { style: 'unit', unit: 'second', minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const changeType = (kind: MediaProjectTransitionKind) => { onChange({ kind }); setOpen(false) }
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger render={<button type="button" className={`media-project-transition-boundary is-applied${selected ? ' is-selected' : ''}`} style={{ left }} aria-label={t('mediaTimeline.transitions.editor.edit', { name: label })} aria-pressed={selected} title={`${label} · ${seconds}`} onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); onSelect() }} />}>
      <MediaProjectIcon name="transition" size={13} />
    </PopoverTrigger>
    {open && <PopoverContent side="top" align="start" sideOffset={10} className="media-project-transition-picker" aria-label={t('mediaTimeline.transitions.editor.dialog')} onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <strong>{t('mediaTimeline.library.transition')}</strong>
      <div role="group" aria-label={t('mediaTimeline.transitions.editor.types')}>
        {mediaProjectTransitionEntries(t).map(item => <button type="button" key={item.kind} aria-label={t('mediaTimeline.transitions.editor.change', { name: item.label })} aria-pressed={transition.kind === item.kind} disabled={disabled} onClick={() => changeType(item.kind)}>
          <span><b>{item.label}</b><small>{item.description}</small></span>{transition.kind === item.kind && <MediaProjectIcon name="check" size={14} />}
        </button>)}
      </div>
      <label className="media-project-transition-duration">{t('mediaTimeline.transitions.editor.duration')} <span>{seconds}</span>
        <input aria-label={t('mediaTimeline.transitions.editor.duration')} type="range" dir="ltr" aria-valuetext={seconds} min={Math.min(MEDIA_PROJECT_TRANSITION_MIN_MS, maxDurationMs)} max={Math.min(MEDIA_PROJECT_TRANSITION_MAX_MS, maxDurationMs)} step={100} value={transition.durationMs} disabled={disabled} onChange={event => onChange({ durationMs: Number(event.target.value) })} />
      </label>
      <button type="button" className="media-project-transition-remove" disabled={disabled} onClick={() => { setOpen(false); onRemove() }}><MediaProjectIcon name="delete" size={13} />{t('mediaTimeline.tools.deleteTransition')}</button>
    </PopoverContent>}
  </Popover>
}

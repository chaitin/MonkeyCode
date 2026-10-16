import { useState } from 'react'
import type { MediaProjectTransition, MediaProjectTransitionKind } from '@monkeyai/protocol'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { MEDIA_PROJECT_TRANSITIONS, MEDIA_PROJECT_TRANSITION_MAX_MS, MEDIA_PROJECT_TRANSITION_MIN_MS } from './media-project-transitions'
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
  const label = MEDIA_PROJECT_TRANSITIONS.find(item => item.kind === transition.kind)!.label
  const changeType = (kind: MediaProjectTransitionKind) => { onChange({ kind }); setOpen(false) }
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger render={<button type="button" className={`media-project-transition-boundary is-applied${selected ? ' is-selected' : ''}`} style={{ left }} aria-label={`编辑 ${label}`} aria-pressed={selected} title={`${label} · ${(transition.durationMs / 1000).toFixed(1)} 秒`} onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); onSelect() }} />}>
      <MediaProjectIcon name="transition" size={13} />
    </PopoverTrigger>
    {open && <PopoverContent side="top" align="start" sideOffset={10} className="media-project-transition-picker" aria-label="编辑转场" onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <strong>转场</strong>
      <div role="group" aria-label="转场类型">
        {MEDIA_PROJECT_TRANSITIONS.map(item => <button type="button" key={item.kind} aria-label={`切换转场 ${item.label}`} aria-pressed={transition.kind === item.kind} disabled={disabled} onClick={() => changeType(item.kind)}>
          <span><b>{item.label}</b><small>{item.description}</small></span>{transition.kind === item.kind && <MediaProjectIcon name="check" size={14} />}
        </button>)}
      </div>
      <label className="media-project-transition-duration">转场时长 <span>{(transition.durationMs / 1000).toFixed(1)} 秒</span>
        <input aria-label="转场时长" type="range" min={Math.min(MEDIA_PROJECT_TRANSITION_MIN_MS, maxDurationMs)} max={Math.min(MEDIA_PROJECT_TRANSITION_MAX_MS, maxDurationMs)} step={100} value={transition.durationMs} disabled={disabled} onChange={event => onChange({ durationMs: Number(event.target.value) })} />
      </label>
      <button type="button" className="media-project-transition-remove" disabled={disabled} onClick={() => { setOpen(false); onRemove() }}><MediaProjectIcon name="delete" size={13} />删除转场</button>
    </PopoverContent>}
  </Popover>
}

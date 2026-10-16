import { useState } from 'react'
import type { MediaProjectEffect, MediaProjectEffectKind, MediaProjectMediaClip } from '@monkeyai/protocol'
import { MEDIA_PROJECT_EFFECT_DRAG_TYPE, MEDIA_PROJECT_EFFECT_GROUPS } from './media-project-effects'
import { MediaProjectIcon } from './MediaProjectVisuals'
import { useMediaProjectEffectPreviews } from './use-media-project-effect-previews'

const USAGE_HINT = '拖到片段上以应用 · 双击应用到已选片段'

export function MediaProjectEffectsPanel({ sessionId, designPath, clip, effects, disabled, reason, dragDisabled = false, onApply, onDragStateChange }: {
  sessionId: string
  designPath: string
  clip?: MediaProjectMediaClip
  effects: MediaProjectEffect[]
  disabled: boolean
  /** 未选中片段或轨道锁定时说明原因，避免用户以为点击无效。 */
  reason: string
  dragDisabled?: boolean
  onApply(kind: MediaProjectEffectKind): void
  onDragStateChange?(dragging: boolean): void
}) {
  const [query, setQuery] = useState('')
  const [hovered, setHovered] = useState<MediaProjectEffectKind>()
  const [focused, setFocused] = useState<MediaProjectEffectKind>()
  const applied = new Set(effects.map(item => item.kind))
  const keyword = query.trim().toLowerCase()
  const groups = MEDIA_PROJECT_EFFECT_GROUPS.map(group => ({ ...group, effects: group.effects.filter(item => !keyword || item.label.toLowerCase().includes(keyword) || item.description.toLowerCase().includes(keyword)) })).filter(group => group.effects.length)
  const preview = useMediaProjectEffectPreviews({ sessionId, designPath, clip, effects, kinds: groups.flatMap(group => group.effects.map(item => item.kind)).join(','), activeKind: hovered ?? focused })
  const placeholder = preview.status === 'empty' ? '选择片段预览' : preview.status === 'error' ? '预览不可用' : '读取片段画面…'
  return <div className="media-project-effect-panel" role="region" aria-label="效果">
    <label className="media-project-source-search"><MediaProjectIcon name="search" size={14} /><input aria-label="搜索效果" placeholder="搜索效果" value={query} onChange={event => setQuery(event.target.value)} /></label>
    <div className="media-project-effect-scroll">
      {groups.map(group => <section className="media-project-effect-group" key={group.title}>
        <header><h4>{group.title}</h4><span>{group.description}</span></header>
        <div className="media-project-effect-grid">
          {group.effects.map(item => <button type="button" key={item.kind} className={`media-project-effect-card${applied.has(item.kind) ? ' is-applied' : ''}`} aria-pressed={applied.has(item.kind)} aria-label={`应用效果 ${item.label}`} aria-disabled={disabled} title={disabled ? `${USAGE_HINT}\n${reason}` : USAGE_HINT} draggable={!dragDisabled} onMouseEnter={() => setHovered(item.kind)} onMouseLeave={() => setHovered(undefined)} onFocus={() => setFocused(item.kind)} onBlur={() => setFocused(undefined)}
            onDoubleClick={() => { if (!disabled) onApply(item.kind) }}
            onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); if (!disabled) onApply(item.kind) } }}
            onDragStart={event => { if (dragDisabled) { event.preventDefault(); return } event.dataTransfer.setData(MEDIA_PROJECT_EFFECT_DRAG_TYPE, item.kind); event.dataTransfer.setData('text/plain', `effect:${item.kind}`); event.dataTransfer.effectAllowed = 'copy'; setHovered(undefined); setFocused(undefined); onDragStateChange?.(true) }} onDragEnd={() => onDragStateChange?.(false)}>
            <span className="media-project-effect-thumb" data-preview-status={preview.status} aria-hidden="true">
              <canvas key={preview.key} ref={element => { if (element) preview.canvases.current.set(item.kind, element); else preview.canvases.current.delete(item.kind) }} className="media-project-effect-preview" hidden={preview.status !== 'ready'} />
              {preview.status !== 'ready' && <span className="media-project-effect-placeholder"><MediaProjectIcon name="image" size={22} /><span>{placeholder}</span></span>}
              {applied.has(item.kind) && <span className="media-project-effect-check"><MediaProjectIcon name="check" size={11} /></span>}
            </span>
            <strong>{item.label}</strong>
            <small>{item.description}</small>
          </button>)}
        </div>
      </section>)}
      {groups.length === 0 && <p className="media-project-effect-hint">{`没有找到「${query.trim()}」相关的效果`}</p>}
    </div>
  </div>
}

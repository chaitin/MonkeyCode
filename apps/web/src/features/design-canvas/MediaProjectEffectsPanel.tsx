/**
 * [INPUT]: 读取语言词表、效果目录、选中片段、GPU 预览与锁定状态。
 * [OUTPUT]: 按当前语言的名称和描述搜索效果。预览、双击及拖放使用效果标识。
 * [POS]: 效果面板展示当前片段预览，轨道草稿由工程编辑器更新。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useState } from 'react'
import type { MediaProjectEffect, MediaProjectEffectKind, MediaProjectMediaClip } from '@monkeyai/protocol'
import { MEDIA_PROJECT_EFFECT_DRAG_TYPE, MEDIA_PROJECT_EFFECT_GROUPS } from './media-project-effects'
import { MediaProjectIcon } from './MediaProjectVisuals'
import { useMediaProjectEffectPreviews } from './use-media-project-effect-previews'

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
  const { t, i18n } = useTranslation()
  const label = (key: string) => t('mediaInspector.fx.catalog.' + key)
  const [query, setQuery] = useState('')
  const [hovered, setHovered] = useState<MediaProjectEffectKind>()
  const [focused, setFocused] = useState<MediaProjectEffectKind>()
  const applied = new Set(effects.map(item => item.kind))
  const keyword = query.trim().toLocaleLowerCase(i18n.language)
  const groups = MEDIA_PROJECT_EFFECT_GROUPS.map(group => ({
    id: group.id,
    effects: group.effects.map(({ kind }) => ({
      kind, label: t('mediaInspector.fx.names.' + kind), description: t('mediaInspector.fx.descriptions.' + kind),
    })).filter(item => !keyword || item.label.toLocaleLowerCase(i18n.language).includes(keyword) || item.description.toLocaleLowerCase(i18n.language).includes(keyword)),
  })).filter(group => group.effects.length)
  const preview = useMediaProjectEffectPreviews({ sessionId, designPath, clip, effects, kinds: groups.flatMap(group => group.effects.map(item => item.kind)).join(','), activeKind: hovered ?? focused })
  const placeholder = label(preview.status === 'empty' ? 'empty' : preview.status === 'error' ? 'error' : 'loading')
  return <div className="media-project-effect-panel" role="region" aria-label={t('mediaInspector.effects')}>
    <label className="media-project-source-search"><MediaProjectIcon name="search" size={14} /><input aria-label={label('search')} placeholder={label('search')} value={query} onChange={event => setQuery(event.target.value)} /></label>
    <div className="media-project-effect-scroll">
      {groups.map(group => <section className="media-project-effect-group" key={group.id}>
        <header><h4>{label(group.id)}</h4><span>{label(group.id + 'Hint')}</span></header>
        <div className="media-project-effect-grid">
          {group.effects.map(item => <button type="button" key={item.kind} className={`media-project-effect-card${applied.has(item.kind) ? ' is-applied' : ''}`} aria-pressed={applied.has(item.kind)} aria-label={t('mediaInspector.fx.catalog.apply', { name: item.label })} aria-disabled={disabled} title={disabled ? `${label('usage')}\n${reason}` : label('usage')} draggable={!dragDisabled} onMouseEnter={() => setHovered(item.kind)} onMouseLeave={() => setHovered(undefined)} onFocus={() => setFocused(item.kind)} onBlur={() => setFocused(undefined)}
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
      {groups.length === 0 && <p className="media-project-effect-hint">{t('mediaInspector.fx.catalog.none', { query: query.trim() })}</p>}
    </div>
  </div>
}

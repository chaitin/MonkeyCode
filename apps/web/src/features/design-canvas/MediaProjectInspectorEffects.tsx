import { useState, type ReactNode } from 'react'
import type { MediaProjectClip, MediaProjectMediaClip, MediaProjectTransform } from '@monkeyai/protocol'
import { DEFAULT_MEDIA_PROJECT_TRANSFORM, MEDIA_PROJECT_PIP_PRESETS, mediaProjectActivePipPreset, mediaProjectPipPreset } from './media-project-adjustments'
import { MediaProjectIcon } from './MediaProjectVisuals'
import { MEDIA_PROJECT_EFFECTS } from './media-project-effects'
import { MediaProjectChromaKeyControls } from './MediaProjectChromaKeyControls'
import { MediaProjectMaskControls } from './MediaProjectMaskControls'

function EffectsSection({ title, id, children, defaultOpen = false }: { title: string; id: string; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return <section className="media-project-effects-section" data-section-id={id}><button className="media-project-effects-disclosure" type="button" aria-expanded={open} onClick={() => setOpen(!open)}><MediaProjectIcon name="chevronRight" size={12} /><span>{title}</span></button>{open && <div className="media-project-effects-section-body">{children}</div>}</section>
}

function PipRange({ label, value, min, max, unit = '', disabled, onChange }: { label: string; value: number; min: number; max: number; unit?: string; disabled: boolean; onChange(value: number): void }) {
  return <label className="media-project-pip-range"><span><span>{label}</span><output>{value.toFixed(2)}{unit}</output></span><input type="range" aria-label={`画中画${label}`} min={min} max={max} step={.01} value={value} disabled={disabled} onChange={event => onChange(Number(event.target.value))} /></label>
}

interface Props {
  clip: MediaProjectMediaClip
  disabled: boolean
  videoEffects: ReactNode
  onChange(update: (clip: MediaProjectClip) => MediaProjectClip): void
}

function PictureInPicture({ clip, disabled, onChange }: Omit<Props, 'videoEffects'>) {
  const [advanced, setAdvanced] = useState(false)
  const transform = clip.transform ?? DEFAULT_MEDIA_PROJECT_TRANSFORM
  const active = mediaProjectActivePipPreset(transform)
  const change = (patch: Partial<MediaProjectTransform>) => onChange(current => current.kind === 'video' || current.kind === 'image' ? { ...current, transform: { ...DEFAULT_MEDIA_PROJECT_TRANSFORM, ...current.transform, ...patch } } : current)
  return <>
    {(['角落位置', '分屏', '居中与全屏'] as const).map(group => <div className="media-project-pip-group" key={group}><span>{group}</span><div className={`media-project-pip-presets${group === '居中与全屏' ? ' is-center' : ''}`}>{MEDIA_PROJECT_PIP_PRESETS.filter(item => item.group === group).map(preset => <button key={preset.id} type="button" title={preset.label} aria-label={`画中画${preset.label}`} aria-pressed={active === preset.id} disabled={disabled} onClick={() => onChange(current => current.kind === 'video' || current.kind === 'image' ? { ...current, transform: mediaProjectPipPreset(current.transform ?? DEFAULT_MEDIA_PROJECT_TRANSFORM, preset.id) } : current)}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">{group === '角落位置' ? <rect x="4" y="4" width="16" height="16" rx="1" /> : group === '分屏' ? <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" /> : <path d="M14 3h7v7M21 3l-7 7M3 14v7h7M3 21l7-7" />}</svg><span>{preset.label}</span></button>)}</div></div>)}
    <button type="button" className="media-project-effects-action is-muted" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>{advanced ? '隐藏高级控制' : '显示高级控制'}</button>
    {advanced && <div className="media-project-pip-advanced"><span>位置</span><PipRange label="X 位置" value={transform.x - .5} min={-1} max={1} disabled={disabled} onChange={value => change({ x: .5 + value })} /><PipRange label="Y 位置" value={transform.y - .5} min={-1} max={1} disabled={disabled} onChange={value => change({ y: .5 + value })} /><span>缩放</span><PipRange label="统一缩放" value={transform.scaleX} min={.1} max={2} disabled={disabled} onChange={value => change({ scaleX: value, scaleY: value })} /><PipRange label="X 缩放" value={transform.scaleX} min={.1} max={2} disabled={disabled} onChange={value => change({ scaleX: value })} /><PipRange label="Y 缩放" value={transform.scaleY} min={.1} max={2} disabled={disabled} onChange={value => change({ scaleY: value })} /><span>外观</span><PipRange label="圆角" value={transform.borderRadius ?? 0} min={0} max={50} unit="px" disabled={disabled} onChange={borderRadius => change({ borderRadius })} /><PipRange label="不透明度" value={transform.opacity} min={0} max={1} disabled={disabled} onChange={opacity => change({ opacity })} /></div>}
    <button type="button" className="media-project-effects-action is-muted" disabled={disabled} onClick={() => change({ x: .5, y: .5, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, borderRadius: 0 })}><MediaProjectIcon name="undo" size={12} />恢复默认</button>
  </>
}

export function MediaProjectInspectorEffects({ clip, disabled, onChange, videoEffects }: Props) {
  const effects = clip.effects ?? []
  const remove = (kind: string) => onChange(current => current.kind === 'text' || current.kind === 'audio' ? current : { ...current, effects: (current.effects ?? []).filter(effect => effect.kind !== kind) })
  return <div className="media-project-effects-panel">
    {effects.length > 0 && <EffectsSection title={`已应用效果 (${effects.length})`} id="applied-effects" defaultOpen>{effects.map(effect => <div key={effect.kind} className="media-project-effects-applied"><span>{MEDIA_PROJECT_EFFECTS.find(item => item.kind === effect.kind)?.label ?? effect.kind}</span><span>{effect.enabled !== false ? 'On' : 'Off'}</span><button type="button" disabled={disabled} aria-label={`从已应用效果移除${effect.kind}`} onClick={() => remove(effect.kind)}><MediaProjectIcon name="close" size={12} /></button></div>)}</EffectsSection>}
    <EffectsSection title="视频效果" id="video-effects"><div className="media-project-video-effects">{videoEffects}</div></EffectsSection>
    <EffectsSection title="色键 / 绿幕" id="green-screen"><MediaProjectChromaKeyControls clip={clip} disabled={disabled} onChange={onChange} /></EffectsSection>
    <EffectsSection title="画中画" id="pip"><PictureInPicture clip={clip} disabled={disabled} onChange={onChange} /></EffectsSection>
    <EffectsSection title="基础蒙版" id="masking"><MediaProjectMaskControls clip={clip} disabled={disabled} onChange={onChange} /></EffectsSection>
  </div>
}

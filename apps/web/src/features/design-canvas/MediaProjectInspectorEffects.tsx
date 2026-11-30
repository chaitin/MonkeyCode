/**
 * [INPUT]: 读取选中片段、语言词表、画中画预设和片段更新入口。
 * [OUTPUT]: 提供效果检查器分区和画中画变换，挂载色键与蒙版控件。
 * [POS]: 媒体工程片段检查器。预设和滑杆将变换写入同一片段。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState, type ReactNode } from 'react'
import type { MediaProjectClip, MediaProjectMediaClip, MediaProjectTransform } from '@monkeyai/protocol'
import { DEFAULT_MEDIA_PROJECT_TRANSFORM, MEDIA_PROJECT_PIP_PRESETS, mediaProjectActivePipPreset, mediaProjectPipPreset } from './media-project-adjustments'
import { MediaProjectIcon } from './MediaProjectVisuals'
import { useTranslation } from 'react-i18next'
import { MediaProjectEffectRange } from './MediaProjectEffectRange'
import { MediaProjectChromaKeyControls } from './MediaProjectChromaKeyControls'
import { MediaProjectMaskControls } from './MediaProjectMaskControls'

function EffectsSection({ title, id, children, defaultOpen = false }: { title: string; id: string; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return <section className="media-project-effects-section" data-section-id={id}><button className="media-project-effects-disclosure" type="button" aria-expanded={open} onClick={() => setOpen(!open)}><MediaProjectIcon name="chevronRight" size={12} /><span>{title}</span></button>{open && <div className="media-project-effects-section-body">{children}</div>}</section>
}

interface Props {
  clip: MediaProjectMediaClip
  disabled: boolean
  videoEffects: ReactNode
  onChange(update: (clip: MediaProjectClip) => MediaProjectClip): void
}

function PictureInPicture({ clip, disabled, onChange }: Omit<Props, 'videoEffects'>) {
  const { t } = useTranslation()
  const pip = (key: string) => t('mediaInspector.fx.pip.' + key)
  const accessibleLabel = (label: string) => t('mediaInspector.fx.pip.control', { label })
  const [advanced, setAdvanced] = useState(false)
  const transform = clip.transform ?? DEFAULT_MEDIA_PROJECT_TRANSFORM
  const active = mediaProjectActivePipPreset(transform)
  const change = (patch: Partial<MediaProjectTransform>) => onChange(current => current.kind === 'video' || current.kind === 'image' ? { ...current, transform: { ...DEFAULT_MEDIA_PROJECT_TRANSFORM, ...current.transform, ...patch } } : current)
  const apply = (id: string) => onChange(current => current.kind === 'video' || current.kind === 'image'
    ? { ...current, transform: mediaProjectPipPreset(current.transform ?? DEFAULT_MEDIA_PROJECT_TRANSFORM, id) } : current)
  return <>
    {(['corners', 'split', 'center'] as const).map(group => <div className="media-project-pip-group" key={group}>
      <span>{pip(group)}</span>
      <div className={`media-project-pip-presets${group === 'center' ? ' is-center' : ''}`}>
        {MEDIA_PROJECT_PIP_PRESETS.filter(item => item.group === group).map(preset => <button key={preset.id} type="button" title={pip(preset.id)} aria-label={accessibleLabel(pip(preset.id))} aria-pressed={active === preset.id} disabled={disabled} onClick={() => apply(preset.id)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            {group === 'corners' ? <rect x="4" y="4" width="16" height="16" rx="1" /> : group === 'split' ? <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" /> : <path d="M14 3h7v7M21 3l-7 7M3 14v7h7M3 21l7-7" />}
          </svg><span>{pip(preset.id)}</span>
        </button>)}
      </div>
    </div>)}
    <button type="button" className="media-project-effects-action is-muted" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>{pip(advanced ? 'hide' : 'show')}</button>
    {advanced && <div className="media-project-pip-advanced">
      <span>{pip('position')}</span>
      {(['x', 'y'] as const).map(axis => <MediaProjectEffectRange key={axis} label={t('mediaInspector.' + axis)} accessibleLabel={accessibleLabel(t('mediaInspector.' + axis))} min={-1} max={1} value={transform[axis] - .5} disabled={disabled} onChange={value => change({ [axis]: .5 + value })} />)}
      <span>{pip('scale')}</span>
      <MediaProjectEffectRange label={pip('uniform')} accessibleLabel={accessibleLabel(pip('uniform'))} min={.1} max={2} value={transform.scaleX} disabled={disabled} onChange={value => change({ scaleX: value, scaleY: value })} />
      {(['scaleX', 'scaleY'] as const).map(axis => <MediaProjectEffectRange key={axis} label={t('mediaInspector.' + axis)} accessibleLabel={accessibleLabel(t('mediaInspector.' + axis))} min={.1} max={2} value={transform[axis]} disabled={disabled} onChange={value => change({ [axis]: value })} />)}
      <span>{pip('appearance')}</span>
      <MediaProjectEffectRange label={t('mediaInspector.radius')} accessibleLabel={accessibleLabel(t('mediaInspector.radius'))} min={0} max={50} unit="px" value={transform.borderRadius ?? 0} disabled={disabled} onChange={borderRadius => change({ borderRadius })} />
      <MediaProjectEffectRange label={t('mediaInspector.opacity')} accessibleLabel={accessibleLabel(t('mediaInspector.opacity'))} min={0} max={1} value={transform.opacity} disabled={disabled} onChange={opacity => change({ opacity })} />
    </div>}
    <button type="button" className="media-project-effects-action is-muted" disabled={disabled} onClick={() => change({ x: .5, y: .5, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, borderRadius: 0 })}><MediaProjectIcon name="undo" size={12} />{pip('reset')}</button>
  </>
}

export function MediaProjectInspectorEffects({ clip, disabled, onChange, videoEffects }: Props) {
  const { t } = useTranslation()
  const effects = clip.effects ?? []
  const remove = (kind: string) => onChange(current => current.kind === 'text' || current.kind === 'audio' ? current : { ...current, effects: (current.effects ?? []).filter(effect => effect.kind !== kind) })
  return <div className="media-project-effects-panel">
    {effects.length > 0 && <EffectsSection title={t('mediaInspector.fx.applied', { total: effects.length })} id="applied-effects" defaultOpen>
      {effects.map(effect => {
        const name = t('mediaInspector.fx.names.' + effect.kind)
        return <div key={effect.kind} className="media-project-effects-applied">
          <span>{name}</span><span>{t(effect.enabled !== false ? 'mediaInspector.fx.on' : 'mediaInspector.fx.off')}</span>
          <button type="button" disabled={disabled} aria-label={t('mediaInspector.fx.remove', { name })} onClick={() => remove(effect.kind)}><MediaProjectIcon name="close" size={12} /></button>
        </div>
      })}
    </EffectsSection>}
    <EffectsSection title={t('mediaInspector.fx.title')} id="video-effects"><div className="media-project-video-effects">{videoEffects}</div></EffectsSection>
    <EffectsSection title={t('mediaInspector.fx.chroma.title')} id="green-screen"><MediaProjectChromaKeyControls clip={clip} disabled={disabled} onChange={onChange} /></EffectsSection>
    <EffectsSection title={t('mediaInspector.fx.pip.title')} id="pip"><PictureInPicture clip={clip} disabled={disabled} onChange={onChange} /></EffectsSection>
    <EffectsSection title={t('mediaInspector.fx.mask.title')} id="masking"><MediaProjectMaskControls clip={clip} disabled={disabled} onChange={onChange} /></EffectsSection>
  </div>
}

/**
 * [INPUT]: 读取片段蒙版、几何规则、数量上限与当前界面语言。
 * [OUTPUT]: 提供蒙版的添加、复制、删除、反转和几何参数编辑。
 * [POS]: 效果检查器的蒙版设置。控制点相对于原素材，扩展和羽化以像素计。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { MediaProjectEffectRange } from './MediaProjectEffectRange'
import { useState } from 'react'
import { MAX_MEDIA_PROJECT_MASKS, type MediaProjectClip, type MediaProjectMask, type MediaProjectMediaClip } from '@monkeyai/protocol'
import { createMediaProjectMask, MEDIA_PROJECT_MASK_SHAPES } from './media-project-masks'

interface Props { clip: MediaProjectMediaClip; disabled: boolean; onChange(update: (clip: MediaProjectClip) => MediaProjectClip): void }
function MaskControls({ mask, index, disabled, limit, onUpdate, onDelete, onDuplicate }: { mask: MediaProjectMask; index: number; disabled: boolean; limit: boolean; onUpdate(patch: Partial<MediaProjectMask>): void; onDelete(): void; onDuplicate(): void }) {
  const [geometry, setGeometry] = useState(false)
  const { t } = useTranslation()
  const label = (key: string) => t('mediaInspector.fx.mask.' + key, { index: index + 1 })
  const shape = label(mask.shape)
  const hint = { rectangle: 'rectHint', ellipse: 'ellipseHint', polygon: 'polyHint' }[mask.shape]
  return <section className="media-project-adjust-section" data-mask-id={mask.id}>
    <div className="media-project-adjust-section-title"><h4>{t('mediaInspector.fx.mask.heading', { index: index + 1, shape })}</h4><button type="button" disabled={disabled} aria-label={label('remove')} onClick={onDelete}>{label('deleteButton')}</button></div>
    <div className="media-project-adjust-align">
      <button type="button" disabled={disabled} aria-label={label('invert')} aria-pressed={mask.inverted} onClick={() => onUpdate({ inverted: !mask.inverted })}>{label(mask.inverted ? 'inverted' : 'invertButton')}</button>
      <button type="button" disabled={disabled || limit} aria-label={label('duplicate')} onClick={onDuplicate}>{label('duplicateButton')}</button>
    </div>
    <MediaProjectEffectRange label={label('feather')} value={mask.feathering} min={0} max={100} step={1} unit="px" disabled={disabled} onChange={feathering => onUpdate({ feathering })} />
    <MediaProjectEffectRange label={label('expand')} value={mask.expansion} min={-100} max={100} step={1} unit="px" disabled={disabled} onChange={expansion => onUpdate({ expansion })} />
    <MediaProjectEffectRange label={label('opacity')} value={mask.opacity * 100} min={0} max={100} step={1} unit="%" disabled={disabled} onChange={opacity => onUpdate({ opacity: opacity / 100 })} />
    <button type="button" className="media-project-effects-action is-muted" aria-expanded={geometry} onClick={() => setGeometry(!geometry)}>{label(geometry ? 'close' : 'open')}</button>
    {geometry && <>
      <p className="media-project-adjust-empty">{label('coordinates')} {label(hint)}</p>
      {mask.points.map((point, i) => <div key={i}>
        {(['x', 'y'] as const).map(axis => <MediaProjectEffectRange key={axis} label={t('mediaInspector.fx.mask.point', { index: index + 1, point: i + 1, axis: axis.toUpperCase() })}
          value={point[axis]} min={0} max={1} disabled={disabled} onChange={value => onUpdate({ points: mask.points.map((item, j) => j === i ? { ...item, [axis]: value } : item) })} />)}
      </div>)}
    </>}
  </section>
}

export function MediaProjectMaskControls({ clip, disabled, onChange }: Props) {
  const { t } = useTranslation()
  const masks = clip.masks ?? []
  const mutate = (update: (masks: MediaProjectMask[]) => MediaProjectMask[]) => onChange(current => current.kind !== 'image' && current.kind !== 'video' ? current : { ...current, masks: update(current.masks ?? []) })
  return <>
    <div className="media-project-adjust-align" role="group" aria-label={t('mediaInspector.fx.mask.add')}>
      {MEDIA_PROJECT_MASK_SHAPES.map(shape => <button key={shape} type="button" aria-label={t('mediaInspector.fx.mask.add_' + shape)} disabled={disabled || masks.length >= MAX_MEDIA_PROJECT_MASKS}
        onClick={() => mutate(current => current.length >= MAX_MEDIA_PROJECT_MASKS ? current : [...current, createMediaProjectMask(shape)])}>{t('mediaInspector.fx.mask.' + shape)}</button>)}
    </div>
    <p className="media-project-adjust-empty">{t('mediaInspector.fx.mask.hint', { limit: MAX_MEDIA_PROJECT_MASKS })}</p>
    {masks.map((mask, index) => <MaskControls key={mask.id} mask={mask} index={index} disabled={disabled} limit={masks.length >= MAX_MEDIA_PROJECT_MASKS}
      onUpdate={patch => mutate(current => current.map(item => item.id === mask.id ? { ...item, ...patch } : item))}
      onDelete={() => mutate(current => current.filter(item => item.id !== mask.id))}
      onDuplicate={() => mutate(current => { const source = current.find(item => item.id === mask.id); return !source || current.length >= MAX_MEDIA_PROJECT_MASKS ? current : [...current, { ...source, id: crypto.randomUUID(), points: source.points.map(point => ({ ...point })) }] })} />)}
    {masks.length > 0 && <button type="button" className="media-project-effects-action is-muted" disabled={disabled} onClick={() => mutate(() => [])}>{t('mediaInspector.fx.mask.clear')}</button>}
  </>
}

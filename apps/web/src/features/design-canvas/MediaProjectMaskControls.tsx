import { useState } from 'react'
import { MAX_MEDIA_PROJECT_MASKS, type MediaProjectClip, type MediaProjectMask, type MediaProjectMediaClip } from '@monkeyai/protocol'
import { createMediaProjectMask, MEDIA_PROJECT_MASK_SHAPES } from './media-project-masks'

interface Props { clip: MediaProjectMediaClip; disabled: boolean; onChange(update: (clip: MediaProjectClip) => MediaProjectClip): void }
function MaskRange({ label, value, min, max, step = 1, unit = '', disabled, onChange }: { label: string; value: number; min: number; max: number; step?: number; unit?: string; disabled: boolean; onChange(value: number): void }) {
  return <label className="media-project-pip-range"><span><span>{label}</span><output>{Number(value.toFixed(2))}{unit}</output></span><input type="range" aria-label={label} min={min} max={max} step={step} value={value} disabled={disabled} onChange={event => onChange(Number(event.target.value))} /></label>
}
function MaskControls({ mask, index, disabled, limit, onUpdate, onDelete, onDuplicate }: { mask: MediaProjectMask; index: number; disabled: boolean; limit: boolean; onUpdate(patch: Partial<MediaProjectMask>): void; onDelete(): void; onDuplicate(): void }) {
  const [geometry, setGeometry] = useState(false)
  const name = `蒙版${index + 1}`
  return <section className="media-project-adjust-section" data-mask-id={mask.id}>
    <div className="media-project-adjust-section-title"><h4>{name} · {MEDIA_PROJECT_MASK_SHAPES.find(item => item.value === mask.shape)?.label}</h4><button type="button" disabled={disabled} aria-label={`删除${name}`} onClick={onDelete}>删除</button></div>
    <div className="media-project-adjust-align"><button type="button" disabled={disabled} aria-label={`反转${name}`} aria-pressed={mask.inverted} onClick={() => onUpdate({ inverted: !mask.inverted })}>{mask.inverted ? '已反转' : '反转'}</button><button type="button" disabled={disabled || limit} aria-label={`复制${name}`} onClick={onDuplicate}>复制</button></div>
    <MaskRange label={`${name}羽化`} value={mask.feathering} min={0} max={100} unit="px" disabled={disabled} onChange={feathering => onUpdate({ feathering })} />
    <MaskRange label={`${name}扩展`} value={mask.expansion} min={-100} max={100} unit="px" disabled={disabled} onChange={expansion => onUpdate({ expansion })} />
    <MaskRange label={`${name}不透明度`} value={mask.opacity * 100} min={0} max={100} unit="%" disabled={disabled} onChange={opacity => onUpdate({ opacity: opacity / 100 })} />
    <button type="button" className="media-project-effects-action is-muted" aria-expanded={geometry} onClick={() => setGeometry(!geometry)}>{geometry ? '收起' : '编辑'}{name}形状</button>
    {geometry && <><p className="media-project-adjust-empty">坐标相对于原素材，范围 0–1；{mask.shape === 'rectangle' ? '两个点为矩形两角。' : mask.shape === 'ellipse' ? '第一个点为中心，第二个点决定横纵半径。' : '按顺序连接顶点。'}</p>{mask.points.map((point, pointIndex) => <div key={pointIndex}>{(['x', 'y'] as const).map(axis => <MaskRange key={axis} label={`${name}点${pointIndex + 1} ${axis.toUpperCase()}`} value={point[axis]} min={0} max={1} step={.01} disabled={disabled} onChange={value => onUpdate({ points: mask.points.map((item, i) => i === pointIndex ? { ...item, [axis]: value } : item) })} />)}</div>)}</>}
  </section>
}

export function MediaProjectMaskControls({ clip, disabled, onChange }: Props) {
  const masks = clip.masks ?? []
  const mutate = (update: (masks: MediaProjectMask[]) => MediaProjectMask[]) => onChange(current => current.kind !== 'image' && current.kind !== 'video' ? current : { ...current, masks: update(current.masks ?? []) })
  return <>
    <div className="media-project-adjust-align" role="group" aria-label="添加基础蒙版">{MEDIA_PROJECT_MASK_SHAPES.map(shape => <button key={shape.value} type="button" aria-label={`添加${shape.label}蒙版`} disabled={disabled || masks.length >= MAX_MEDIA_PROJECT_MASKS} onClick={() => mutate(current => current.length >= MAX_MEDIA_PROJECT_MASKS ? current : [...current, createMediaProjectMask(shape.value)])}>{shape.label}</button>)}</div>
    <p className="media-project-adjust-empty">保留形状内的画面，多蒙版取交集，最多 {MAX_MEDIA_PROJECT_MASKS} 个；羽化和扩展使用原素材像素。</p>
    {masks.map((mask, index) => <MaskControls key={mask.id} mask={mask} index={index} disabled={disabled} limit={masks.length >= MAX_MEDIA_PROJECT_MASKS}
      onUpdate={patch => mutate(current => current.map(item => item.id === mask.id ? { ...item, ...patch } : item))}
      onDelete={() => mutate(current => current.filter(item => item.id !== mask.id))}
      onDuplicate={() => mutate(current => { const source = current.find(item => item.id === mask.id); return !source || current.length >= MAX_MEDIA_PROJECT_MASKS ? current : [...current, { ...source, id: crypto.randomUUID(), points: source.points.map(point => ({ ...point })) }] })} />)}
    {masks.length > 0 && <button type="button" className="media-project-effects-action is-muted" disabled={disabled} onClick={() => mutate(() => [])}>清空蒙版</button>}
  </>
}

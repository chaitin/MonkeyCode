/**
 * [INPUT]: 读取视频的水印配置和桌面词表。文字、颜色与字体以草稿形式传给预览。
 * [OUTPUT]: 提供水印编辑面板、画布叠加层和视频工具共用的选项控件。
 * [POS]: 位置网格沿画面的物理坐标排列。确认时提交配置，已保存的文字随原工程展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import type { VideoCanvasNode, VideoWatermark } from '@monkeyai/protocol'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon } from '@hugeicons/core-free-icons'
import { SlidingTrack } from '@monkeyai/ui/components/sliding-indicator'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { ColorField } from '@/shared/ui/ColorField'

const WATERMARK_WEIGHT: Record<VideoWatermark['fontWeight'], number> = { regular: 400, medium: 500, semibold: 600, bold: 700 }
const WATERMARK_POSITIONS = [
  { value: 'top-left', column: 0, row: 0 },
  { value: 'top-center', column: 1, row: 0 },
  { value: 'top-right', column: 2, row: 0 },
  { value: 'middle-left', column: 0, row: 1 },
  { value: 'center', column: 1, row: 1 },
  { value: 'middle-right', column: 2, row: 1 },
  { value: 'bottom-left', column: 0, row: 2 },
  { value: 'bottom-center', column: 1, row: 2 },
  { value: 'bottom-right', column: 2, row: 2 },
] as const satisfies ReadonlyArray<{ value: NonNullable<VideoWatermark['position']>; column: number; row: number }>
export const DEFAULT_VIDEO_WATERMARK: VideoWatermark = { text: 'Watermark', fontFamily: 'Arial', fontWeight: 'regular', fontSize: 48, color: '#ffffff', opacity: 0.72, rotation: -30, layout: 'tiled', spacing: 72, shadow: false }

function TiledVideoWatermark({ watermark }: { watermark: VideoWatermark }) {
  const patternId = `video-watermark-${useId()}`
  const textRef = useRef<SVGTextElement>(null)
  const [bounds, setBounds] = useState<{ x: number; y: number; width: number; height: number } | null>(null)
  useLayoutEffect(() => {
    let active = true
    const measure = () => {
      const next = textRef.current?.getBBox?.()
      if (active && next) setBounds(current => current && current.x === next.x && current.y === next.y && current.width === next.width && current.height === next.height ? current : { x: next.x, y: next.y, width: next.width, height: next.height })
    }
    measure()
    void document.fonts?.ready.then(measure)
    document.fonts?.addEventListener('loadingdone', measure)
    return () => { active = false; document.fonts?.removeEventListener('loadingdone', measure) }
  }, [watermark.text, watermark.fontFamily, watermark.fontWeight, watermark.fontSize])
  const radians = watermark.rotation * Math.PI / 180
  const width = bounds?.width ?? 0, height = bounds?.height ?? 0
  const gap = watermark.spacing + (watermark.shadow ? 10 : 0)
  // CSS transforms do not reserve layout space; each tile must contain the rotated text bounds.
  const tileWidth = Math.max(1, Math.ceil(Math.abs(width * Math.cos(radians)) + Math.abs(height * Math.sin(radians)) + gap))
  const tileHeight = Math.max(1, Math.ceil(Math.abs(width * Math.sin(radians)) + Math.abs(height * Math.cos(radians)) + gap))
  const centerX = (bounds?.x ?? 0) + width / 2, centerY = (bounds?.y ?? 0) + height / 2
  return <svg className="design-video-watermark-tiles" width="100%" height="100%" aria-hidden="true">
    <defs><pattern id={patternId} patternUnits="userSpaceOnUse" width={tileWidth} height={tileHeight}>
      <g visibility={bounds ? undefined : 'hidden'} transform={`translate(${tileWidth / 2} ${tileHeight / 2}) rotate(${watermark.rotation}) translate(${-centerX} ${-centerY})`}><text ref={textRef} fill="currentColor">{watermark.text}</text></g>
    </pattern></defs>
    {bounds && <rect width="100%" height="100%" fill={`url(#${patternId})`} />}
  </svg>
}

export function VideoWatermarkOverlay({ watermark }: { watermark: VideoWatermark }) {
  const style = { color: watermark.color, opacity: watermark.opacity, fontFamily: watermark.fontFamily, fontSize: `${watermark.fontSize}px`, fontWeight: WATERMARK_WEIGHT[watermark.fontWeight], textShadow: watermark.shadow ? '0 2px 5px rgba(0,0,0,.55)' : 'none' } as CSSProperties
  if (watermark.layout === 'single') {
    const position = WATERMARK_POSITIONS.find(item => item.value === (watermark.position ?? 'center'))!
    return <div className="design-video-watermark is-single" style={style}><span dir="auto" style={{ left: `${position.column / 3 * 100}%`, top: `${position.row / 3 * 100}%`, transform: `rotate(${watermark.rotation}deg)` }}>{watermark.text}</span></div>
  }
  return <div className="design-video-watermark is-tiled" style={style}><TiledVideoWatermark watermark={watermark} /></div>
}

const WATERMARK_FONTS = ['Inter', 'Arial', 'Song', 'Helvetica', 'Georgia', 'Courier New']
const WATERMARK_WEIGHTS = ['regular', 'medium', 'semibold', 'bold'] as const
const WATERMARK_SIZES = [24, 32, 40, 48, 64, 80]

export function VideoToolSelect({ value, label, options, onChange, disabled, positionerClassName }: { value: string; label: string; options: Array<{ value: string; label: string }>; onChange(value: string): void; disabled?: boolean; positionerClassName?: string }) {
  return <Select value={value} items={options} disabled={disabled} onValueChange={next => { if (next !== null) onChange(next) }}>
    <SelectTrigger className="video-watermark-select-trigger" size="sm" aria-label={label}><SelectValue /></SelectTrigger>
    <SelectContent className="video-watermark-select-menu" positionerClassName={positionerClassName} align="start" alignItemWithTrigger={false} sideOffset={5} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
      {options.map(option => <SelectItem className="video-watermark-select-item" key={option.value} value={option.value}>{option.label}</SelectItem>)}
    </SelectContent>
  </Select>
}

export function VideoWatermarkDialog({ node, style, onClose, onPreview, onConfirm, onRemove }: { node: VideoCanvasNode; style?: CSSProperties; onClose(): void; onPreview(watermark: VideoWatermark): void; onConfirm(watermark: VideoWatermark): void; onRemove(): void }) {
  const { t, i18n } = useTranslation()
  const [draft, setDraft] = useState<VideoWatermark>(() => node.watermark ?? { ...DEFAULT_VIDEO_WATERMARK, text: t('videoEdit.watermark.name') })
  const rotation = useMemo(() => new Intl.NumberFormat(i18n.language, { style: 'unit', unit: 'degree', unitDisplay: 'narrow' }), [i18n.language])
  const percentSign = useMemo(() => new Intl.NumberFormat(i18n.language, { style: 'percent' }).formatToParts(1).find(part => part.type === 'percentSign')?.value, [i18n.language])
  const [opacityDraft, setOpacityDraft] = useState<string>()
  const textInput = useRef<HTMLInputElement>(null)
  useEffect(() => { textInput.current?.focus({ preventScroll: true }) }, [])
  const update = <K extends keyof VideoWatermark>(key: K, value: VideoWatermark[K]) => setDraft(current => ({ ...current, [key]: value }))
  useEffect(() => { onPreview(draft) }, [draft, onPreview])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return <div className="video-watermark-backdrop" role="presentation">
    <section className="video-watermark-dialog" lang={i18n.language} style={style} role="dialog" aria-modal="false" aria-labelledby="video-watermark-title" onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
      <header><div><h2 id="video-watermark-title">{t(node.watermark ? 'videoEdit.watermark.edit' : 'videoEdit.watermark.add')}</h2><p>{t('videoEdit.watermark.live')}</p></div><button type="button" aria-label={t('videoEdit.watermark.close')} onClick={onClose}><HugeiconsIcon icon={Cancel01Icon} size={15} strokeWidth={1.8} /></button></header>
      <div className="video-watermark-form">
        <label className="is-wide"><span>{t('videoEdit.watermark.text')}</span><input dir="auto" ref={textInput} value={draft.text} maxLength={200} placeholder={t('videoEdit.watermark.placeholder')} onChange={event => update('text', event.target.value)} /></label>
        <div className="video-watermark-style is-wide" role="group" aria-labelledby="video-watermark-style-title">
          <h3 id="video-watermark-style-title">{t('videoEdit.watermark.style')}</h3>
          <div className="video-watermark-font is-wide"><VideoToolSelect value={draft.fontFamily} label={t('videoEdit.watermark.font')} options={WATERMARK_FONTS.map(font => ({ value: font, label: font }))} onChange={value => update('fontFamily', value)} /></div>
          <VideoToolSelect value={draft.fontWeight} label={t('videoEdit.watermark.weight')} options={WATERMARK_WEIGHTS.map(value => ({ value, label: t(value === 'medium' ? 'videoEdit.watermark.medium' : `subtitleEditor.${value}`) }))} onChange={value => update('fontWeight', value as VideoWatermark['fontWeight'])} />
          <VideoToolSelect value={String(draft.fontSize)} label={t('videoEdit.watermark.size')} options={WATERMARK_SIZES.map(size => ({ value: String(size), label: t('videoEdit.watermark.pixels', { size }) }))} onChange={value => update('fontSize', Number(value))} />
          <div className="video-watermark-color is-wide" role="group" aria-label={t('videoEdit.watermark.paint')}>
            <ColorField label={t('videoEdit.watermark.color')} value={draft.color} onChange={color => update('color', color)} />
            <label className="video-watermark-opacity"><input aria-label={t('videoEdit.watermark.opacity')} type="number" min="0" max="100" step="1" value={opacityDraft ?? Math.round(draft.opacity * 100)} onChange={event => { const value = event.target.value; setOpacityDraft(value); const percent = Number(value); if (value !== '' && Number.isInteger(percent) && percent >= 0 && percent <= 100) update('opacity', percent / 100) }} onBlur={() => setOpacityDraft(undefined)} /><span aria-hidden="true">{percentSign}</span></label>
          </div>
          <label className="video-watermark-rotation is-wide"><span>{t('mediaInspector.rotation')} <b>{rotation.format(draft.rotation)}</b></span><input className="video-watermark-slider" aria-label={t('videoEdit.watermark.angle')} aria-valuetext={rotation.format(draft.rotation)} type="range" min="-180" max="180" step="1" value={draft.rotation} onChange={event => update('rotation', Number(event.target.value))} /></label>
        </div>
        <div className="video-watermark-layout is-wide">
          <div className="video-watermark-row"><span>{t('videoEdit.watermark.layout')}</span><SlidingTrack className="video-watermark-segment video-watermark-layout-segment" role="group" aria-label={t('videoEdit.watermark.layoutGroup')}><button type="button" aria-pressed={draft.layout === 'single'} onClick={() => update('layout', 'single')}>{t('videoEdit.watermark.single')}</button><button type="button" aria-pressed={draft.layout === 'tiled'} onClick={() => update('layout', 'tiled')}>{t('videoEdit.watermark.tiled')}</button></SlidingTrack></div>
          {draft.layout === 'single' ? <div dir="ltr" className="video-watermark-position-grid" role="group" aria-label={t('videoEdit.watermark.position')}>
            {WATERMARK_POSITIONS.map(position => <button key={position.value} type="button" aria-label={t(`videoEdit.watermark.${position.value}`)} title={t(`videoEdit.watermark.${position.value}`)} aria-pressed={(draft.position ?? 'center') === position.value} onClick={() => update('position', position.value)}><span aria-hidden="true" /></button>)}
          </div> : <label className="video-watermark-spacing"><span>{t('videoEdit.watermark.spacing')}</span><input className="video-watermark-slider" aria-label={t('videoEdit.watermark.spacing')} aria-valuetext={t('videoEdit.watermark.pixels', { size: draft.spacing })} type="range" min="0" max="240" step="4" value={draft.spacing} onChange={event => update('spacing', Number(event.target.value))} /></label>}
        </div>
        <div className="video-watermark-row is-wide"><span>{t('mediaInspector.textStyle.shadow')}</span><SlidingTrack className="video-watermark-segment"><button type="button" aria-pressed={!draft.shadow} onClick={() => update('shadow', false)}>{t('videoEdit.watermark.off')}</button><button type="button" aria-pressed={draft.shadow} onClick={() => update('shadow', true)}>{t('videoEdit.watermark.on')}</button></SlidingTrack></div>
      </div>
      <footer>{node.watermark && <button type="button" className="is-remove" onClick={onRemove}>{t('videoEdit.watermark.remove')}</button>}<span /><button type="button" onClick={onClose}>{t('common.cancel')}</button><button type="button" className="is-primary" disabled={!draft.text.trim()} onClick={() => onConfirm({ ...draft, text: draft.text.trim() })}>{t('subtitleEditor.apply')}</button></footer>
    </section>
  </div>
}

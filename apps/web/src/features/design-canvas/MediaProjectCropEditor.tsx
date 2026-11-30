/**
 * [INPUT]: 读取工程片段、当前帧、源文件尺寸与物理裁剪规则，从当前窗口词表读取控件文案。
 * [OUTPUT]: 展示裁剪草稿；应用时向工程提交归一化区域及原始像素尺寸。
 * [POS]: 媒体工程预览区的裁剪模式。取消丢弃草稿，切换界面语言保留手势和选区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { CanvasCrop, MediaProjectMediaClip } from '@monkeyai/protocol'
import { MediaProjectPreviewError } from './MediaProjectPlayback'
import { useWorkspaceMediaUrl } from './MediaProjectVisuals'
import { useMediaProjectProcessedSource } from './use-media-project-processed-source'
import { mediaProjectPreparedSourceTime } from './media-project-local-media'
import { mediaProjectClipSourceTime } from './media-project-transitions'
import { FULL_MEDIA_PROJECT_CROP, MEDIA_PROJECT_CROP_RATIOS, mediaProjectCropRatio, moveMediaProjectCrop, type MediaProjectCropHandle } from './media-project-crop'

interface Props {
  sessionId: string
  designPath: string
  clip: MediaProjectMediaClip
  currentMs: number
  onCancel(): void
  onApply(crop: CanvasCrop, source: { width: number; height: number }): void
}
const percentCss = (fraction: number) => String(fraction * 100) + '%'
const handles = ['nw', 'ne', 'sw', 'se', 'n', 's', 'w', 'e'] as const

/** zy 裁剪模式：显示原始画面、暗部遮罩和八手柄；草稿只在应用时写入工程。 */
export function MediaProjectCropEditor({ sessionId, designPath, clip, currentMs, onCancel, onApply }: Props) {
  const { t, i18n } = useTranslation()
  const percent = useMemo(() => new Intl.NumberFormat(i18n.language, { style: 'percent' }).format, [i18n.language])
  const sourceUrl = useWorkspaceMediaUrl(sessionId, `${designPath}/${clip.source}`)
  const prepared = useMediaProjectProcessedSource(clip, sourceUrl)
  const video = useRef<HTMLVideoElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const area = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const [crop, setCrop] = useState<CanvasCrop>(() => ({ ...clip.transform?.crop ?? FULL_MEDIA_PROJECT_CROP }))
  const [ratio, setRatio] = useState<number | null>(null)
  const [source, setSource] = useState<{ width: number; height: number }>()
  const [available, setAvailable] = useState({ width: 640, height: 360 })
  const [readyUrl, setReadyUrl] = useState<string>()
  const [error, setError] = useState<'imageFailed' | 'videoFailed'>()
  const mask = useId()
  const gesture = useRef<{ pointer: number; handle: MediaProjectCropHandle; x: number; y: number; width: number; height: number; crop: CanvasCrop } | undefined>(undefined)
  const time = mediaProjectPreparedSourceTime(clip, mediaProjectClipSourceTime(clip, currentMs) / 1000, prepared)
  const ready = Boolean(source && prepared.url && readyUrl === prepared.url && !error && !prepared.error)
  useEffect(() => { dialog.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const measure = () => { if (element.clientWidth > 32 && element.clientHeight > 32) setAvailable({ width: element.clientWidth - 32, height: element.clientHeight - 32 }) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure); observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const element = video.current
    if (!element || !prepared.url || element.readyState < 1) return
    if (Math.abs(element.currentTime - time) > .001) { setReadyUrl(undefined); element.currentTime = time }
  }, [prepared.url, time])
  const videoReady = (element: HTMLVideoElement) => {
    if (element.videoWidth > 0 && element.videoHeight > 0) setSource({ width: element.videoWidth, height: element.videoHeight })
    if (!element.seeking && Math.abs(element.currentTime - time) <= .05 && element.readyState >= 2) setReadyUrl(prepared.url)
  }
  const begin = (event: PointerEvent<HTMLElement>, handle: MediaProjectCropHandle) => {
    if (!ready || event.button !== 0) return
    const rect = area.current?.getBoundingClientRect()
    if (!rect?.width || !rect.height) return
    event.preventDefault(); event.stopPropagation(); event.currentTarget.setPointerCapture?.(event.pointerId)
    gesture.current = { pointer: event.pointerId, handle, x: event.clientX, y: event.clientY, width: rect.width, height: rect.height, crop }
  }
  const move = (event: PointerEvent<HTMLElement>) => {
    const start = gesture.current
    if (!start || start.pointer !== event.pointerId) return
    const normalizedRatio = ratio && source ? ratio * source.height / source.width : undefined
    setCrop(moveMediaProjectCrop(start.crop, start.handle, (event.clientX - start.x) / start.width, (event.clientY - start.y) / start.height, normalizedRatio))
  }
  const end = (event: PointerEvent<HTMLElement>) => { if (gesture.current?.pointer === event.pointerId) gesture.current = undefined }
  const scale = source ? Math.min(available.width / source.width, available.height / source.height) : 1
  const width = source ? source.width * scale : available.width, height = source ? source.height * scale : available.height
  return <div ref={dialog} className="media-project-crop-editor" role="dialog" aria-label={t('mediaInspector.crop')} tabIndex={-1} onKeyDown={event => {
    event.stopPropagation()
    if (event.key === 'Escape') { event.preventDefault(); onCancel() }
    else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') event.preventDefault()
  }}>
    <div className="media-project-crop-toolbar">
      <strong>{t('mediaInspector.crop')}</strong>
      <div className="media-project-crop-ratios" role="group" aria-label={t('mediaInspector.cropEditor.ratio')}>
        {MEDIA_PROJECT_CROP_RATIOS.map(item => {
          const next = item.value && source ? mediaProjectCropRatio(crop, item.value, source) : undefined
          const label = item.id === 'free' ? t('mediaInspector.cropEditor.free') : item.id
          return <button key={item.id} type="button" aria-label={t('mediaInspector.cropEditor.ratioOption', { ratio: label })} aria-pressed={ratio === item.value}
            disabled={!ready || Boolean(item.value && !next)} onClick={() => { setRatio(item.value); if (next) setCrop(next) }}>
            {item.id === 'free' ? label : <bdi dir="ltr">{label}</bdi>}
          </button>
        })}
      </div>
      <button type="button" disabled={!ready} onClick={() => { setCrop({ ...FULL_MEDIA_PROJECT_CROP }); setRatio(null) }}>{t('mediaInspector.cropEditor.resetArea')}</button>
      <span className="media-project-crop-spacer" />
      <button type="button" onClick={onCancel}>{t('mediaInspector.cropEditor.cancel')}</button>
      <button type="button" className="is-primary" disabled={!ready} onClick={() => { if (source) onApply(crop, source) }}>{t('mediaInspector.cropEditor.apply')}</button>
    </div>
    <div className="media-project-crop-viewport" ref={viewport}>
      {error
        ? <p role="alert">{t('mediaInspector.cropEditor.' + error)}</p>
        : prepared.error
          ? <MediaProjectPreviewError label={t('mediaInspector.cropEditor.prepareFailed')} detail={prepared.error} />
          : !ready && <p className="media-project-crop-loading" role="status">{prepared.progress
            ? t('mediaInspector.cropEditor.preparing', { percent: percent(prepared.progress.progress) })
            : t('mediaInspector.cropEditor.loading')}</p>}
      <div ref={area} className="media-project-crop-area" dir="ltr" style={{ width, height, visibility: ready ? 'visible' : 'hidden' }}>
        {clip.kind === 'image'
          ? <img src={prepared.url} alt={t('mediaInspector.cropEditor.sourceImage')} crossOrigin="anonymous" draggable={false}
              onLoad={event => { const image = event.currentTarget; if (image.naturalWidth && image.naturalHeight) { setSource({ width: image.naturalWidth, height: image.naturalHeight }); setReadyUrl(prepared.url) } }}
              onError={() => setError('imageFailed')} />
          : <video ref={video} src={prepared.url} crossOrigin="anonymous" muted playsInline preload="auto"
              onLoadedMetadata={event => { event.currentTarget.currentTime = time }} onLoadedData={event => videoReady(event.currentTarget)}
              onSeeked={event => videoReady(event.currentTarget)} onError={() => setError('videoFailed')} />}
        {ready && <>
          <svg className="media-project-crop-mask" width="100%" height="100%" aria-hidden="true">
            <defs><mask id={mask}><rect width="100%" height="100%" fill="white" /><rect x={percentCss(crop.x)} y={percentCss(crop.y)} width={percentCss(crop.width)} height={percentCss(crop.height)} fill="black" /></mask></defs>
            <rect width="100%" height="100%" fill="black" opacity=".6" mask={'url(#' + mask + ')'} />
          </svg>
          <div className="media-project-crop-selection" aria-label={t('mediaInspector.cropEditor.area')}
            style={{ left: percentCss(crop.x), top: percentCss(crop.y), width: percentCss(crop.width), height: percentCss(crop.height) }}
            onPointerDown={event => begin(event, 'center')} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
            <svg width="100%" height="100%" aria-hidden="true">{[1 / 3, 2 / 3].map(value => <g key={value}>
              <line x1={percentCss(value)} x2={percentCss(value)} y1="0" y2="100%" /><line x1="0" x2="100%" y1={percentCss(value)} y2={percentCss(value)} />
            </g>)}</svg>
            {handles.map(handle => <button key={handle} className={'media-project-crop-handle is-' + handle} type="button"
              aria-label={t('mediaInspector.cropEditor.' + handle)} onPointerDown={event => begin(event, handle)} />)}
          </div>
        </>}
      </div>
    </div>
    <p className="media-project-crop-info">{t('mediaInspector.cropEditor.hint')} · <bdi dir="ltr">{percent(crop.width)} × {percent(crop.height)} · ({percent(crop.x)}, {percent(crop.y)})</bdi></p>
  </div>
}

import { useEffect, useId, useRef, useState, type PointerEvent } from 'react'
import type { CanvasCrop, MediaProjectMediaClip } from '@monkeyai/protocol'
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
const handles: { id: MediaProjectCropHandle; label: string }[] = [
  { id: 'nw', label: '左上角' }, { id: 'ne', label: '右上角' }, { id: 'sw', label: '左下角' }, { id: 'se', label: '右下角' },
  { id: 'n', label: '上边' }, { id: 's', label: '下边' }, { id: 'w', label: '左边' }, { id: 'e', label: '右边' },
]

/** zy 裁剪模式：显示原始画面、暗部遮罩和八手柄；草稿只在应用时写入工程。 */
export function MediaProjectCropEditor({ sessionId, designPath, clip, currentMs, onCancel, onApply }: Props) {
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
  const [error, setError] = useState('')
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
  return <div ref={dialog} className="media-project-crop-editor" role="dialog" aria-label="画面裁剪" tabIndex={-1} onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); onCancel() } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') event.preventDefault() }}>
    <div className="media-project-crop-toolbar"><strong>画面裁剪</strong><div className="media-project-crop-ratios" role="group" aria-label="裁剪比例">{MEDIA_PROJECT_CROP_RATIOS.map(item => {
      const next = item.value && source ? mediaProjectCropRatio(crop, item.value, source) : undefined
      return <button key={item.label} type="button" aria-label={`裁剪比例 ${item.label}`} aria-pressed={ratio === item.value} disabled={!ready || Boolean(item.value && !next)} onClick={() => { setRatio(item.value); if (next) setCrop(next) }}>{item.label}</button>
    })}</div><button type="button" disabled={!ready} onClick={() => { setCrop({ ...FULL_MEDIA_PROJECT_CROP }); setRatio(null) }}>重置区域</button><span className="media-project-crop-spacer" /><button type="button" onClick={onCancel}>取消裁剪</button><button type="button" className="is-primary" disabled={!ready} onClick={() => { if (source) onApply(crop, source) }}>应用裁剪</button></div>
    <div className="media-project-crop-viewport" ref={viewport}>
      {(error || prepared.error) ? <p role="alert">{error || prepared.error}</p> : !ready && <p className="media-project-crop-loading" role="status">{prepared.progress ? `正在本地处理素材 ${Math.round(prepared.progress.progress * 100)}%` : '正在读取裁剪画面…'}</p>}
      <div ref={area} className="media-project-crop-area" style={{ width, height, visibility: ready ? 'visible' : 'hidden' }}>
        {clip.kind === 'image' ? <img src={prepared.url} alt="裁剪原图" crossOrigin="anonymous" draggable={false} onLoad={event => { const image = event.currentTarget; if (image.naturalWidth && image.naturalHeight) { setSource({ width: image.naturalWidth, height: image.naturalHeight }); setReadyUrl(prepared.url) } }} onError={() => setError('图片读取失败，无法裁剪')} /> : <video ref={video} src={prepared.url} crossOrigin="anonymous" muted playsInline preload="auto" onLoadedMetadata={event => { event.currentTarget.currentTime = time }} onLoadedData={event => videoReady(event.currentTarget)} onSeeked={event => videoReady(event.currentTarget)} onError={() => setError('视频读取失败，无法裁剪')} />}
        {ready && <><svg className="media-project-crop-mask" width="100%" height="100%" aria-hidden="true"><defs><mask id={mask}><rect width="100%" height="100%" fill="white" /><rect x={`${crop.x * 100}%`} y={`${crop.y * 100}%`} width={`${crop.width * 100}%`} height={`${crop.height * 100}%`} fill="black" /></mask></defs><rect width="100%" height="100%" fill="black" opacity=".6" mask={`url(#${mask})`} /></svg><div className="media-project-crop-selection" aria-label="裁剪区域" style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.width * 100}%`, height: `${crop.height * 100}%` }} onPointerDown={event => begin(event, 'center')} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}><svg width="100%" height="100%" aria-hidden="true"><path d="M0 0" />{[1 / 3, 2 / 3].map(value => <g key={value}><line x1={`${value * 100}%`} x2={`${value * 100}%`} y1="0" y2="100%" /><line x1="0" x2="100%" y1={`${value * 100}%`} y2={`${value * 100}%`} /></g>)}</svg>{handles.map(handle => <button key={handle.id} className={`media-project-crop-handle is-${handle.id}`} type="button" aria-label={`裁剪${handle.label}`} onPointerDown={event => begin(event, handle.id)} />)}</div></>}
      </div>
    </div>
    <p className="media-project-crop-info">拖动框内移动区域，拖动八个手柄调整范围 · {Math.round(crop.width * 100)}% × {Math.round(crop.height * 100)}% · ({Math.round(crop.x * 100)}%, {Math.round(crop.y * 100)}%)</p>
  </div>
}

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { MAX_VIDEO_DURATION_SECONDS, MAX_VIDEO_REFERENCES, videoParameterAllowed, videoConditionMatches, videoParameterConstraint as parameterConstraint, VIDEO_SEQUENCE_MAX_EDGE, videoSequenceCanvas, type ModelListing, type VideoCanvasNode, type VideoGenerationParameters, type VideoMode, type VideoTimelineClip, type VideoWatermark, type VideoSequenceCanvas } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowUp02Icon, Cancel01Icon, Maximize01Icon, Minimize01Icon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { SlidingTrack } from '@monkeyai/ui/components/sliding-indicator'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { connect } from '@/services/acp'
import { ColorGradedVideo } from './VideoColorTools'
import { hasColorGrading } from './color-grading'
import { VideoAudioOverlay } from './VideoAudioOverlay'
import { VideoSubtitleOverlay, type VideoSubtitleEditor } from './VideoSubtitleTools'
import { VideoPlaybackControls, autoplayPreviewMedia, videoPlaybackBounds } from '@/shared/ui/VideoPlaybackControls'
import { clamp, openFrameSource, releaseFrameSource, seekFrameSource } from './video-frame-source'
import { sequenceCanvasRatio, sequenceCanvasSize, sequencePanCrop, sequenceClips, sequenceFrameDuration, sequencePlaybackPosition } from './image-sequence'
import { scriptGenerationDuration, scriptReferenceBindings, scriptReferenceErrors, videoPromptWithTexts } from './video-script-materials'
import { submitOnEnter } from '@/shared/ui/prompt-keys'
import { ColorField } from '@/shared/ui/ColorField'
import '@/shared/ui/composer.css'

type ComposerMode = 'text' | 'reference' | 'first' | 'last' | 'first-last'
export interface VideoFrameOption { id: string; title: string; sourcePath: string }
export interface VideoTextOption { id: string; title: string; content: string }
export interface VideoMediaOption extends VideoFrameOption { role: 'reference_audio' | 'reference_video' }
const MEDIA_ROLE_LABELS = { reference_audio: '参考音频', reference_video: '参考视频' }

function textMaterialLabel(option: VideoTextOption) {
  const lines = option.content.split(/\r?\n/).map(line => line
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-+*]\s+|\d+[.)]\s+)/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '').trim()).filter(line => line && !/^[-=]+$/.test(line))
  const title = option.title.trim()
  return {
    title: title && !/^(?:文本(?:容器)?|未命名(?:文本(?:容器)?)?)$/.test(title) ? title : lines[0] || '未命名文本',
    preview: lines.join(' ').slice(0, 120),
  }
}

function MaterialIcon({ image = false }: { image?: boolean }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{image ? <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8" cy="9" r="1.5" /><path d="m4 18 5-5 4 4 3-3 4 4" /></> : <><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6M8 13h8M8 17h5" /></>}</svg>
}

export interface VideoGenerationRequest { mode: VideoMode; references: Array<{ role: 'first_frame' | 'last_frame' | 'reference_image' | VideoMediaOption['role']; sourcePath: string; startSeconds?: number; requireAudio?: boolean }> }
const MODEL_ICON = <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 7v2M4 5v6M6 3.5v9M8 6v4M10 4.5v7M12 6v4M14 7v2" /></svg>
// 与会话输入框的媒体模型面板同一个对勾，尺寸写在属性上，不受各处 svg 规则影响
const MODEL_CHECK = <svg viewBox="0 0 16 16" width={13} height={13} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 8.5l3 3 6-7" /></svg>
const COMPOSER_VIDEO_MODES: Record<ComposerMode, VideoMode> = { text: 'text_to_video', reference: 'reference_image_to_video', first: 'image_to_video', last: 'last_frame_to_video', 'first-last': 'first_last_to_video' }
const COMPOSER_MODE_LABELS: Record<ComposerMode, string> = { text: '文生视频', reference: '全能参考', first: '首帧', last: '尾帧', 'first-last': '首尾帧' }
const defaultComposerMode = (model: ModelListing | undefined): ComposerMode => (Object.keys(COMPOSER_VIDEO_MODES) as ComposerMode[]).find(mode => model?.video_config?.modes.includes(COMPOSER_VIDEO_MODES[mode])) ?? 'text'

function stringChoices(values: unknown[] | undefined): string[] {
  return values?.filter((value): value is string => typeof value === 'string') ?? []
}

type VideoParameterConstraint = { choices?: unknown[]; min?: number; max?: number; step?: number }

export function videoParameterConstraint(model: ModelListing | undefined, mode: VideoMode, name: string, parameters: Record<string, unknown> = {}): VideoParameterConstraint | undefined {
  return parameterConstraint(model?.video_config, mode, name, parameters)
}

export function videoAspectRatios(model: ModelListing | undefined, mode: VideoMode): string[] {
  return stringChoices(videoParameterConstraint(model, mode, 'aspect_ratio')?.choices)
}

export const formatVideoTime = (milliseconds: number) => {
  const seconds = Math.max(0, milliseconds) / 1000
  const minutes = Math.floor(seconds / 60)
  return `${String(minutes).padStart(2, '0')}:${(seconds % 60).toFixed(1).padStart(4, '0')}`
}

function useVideoUrl(sessionId: string, path?: string) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let active = true
    setUrl(undefined)
    if (!path) return () => { active = false }
    void connect().then(agent => agent.request<{ url: string }>(M.workspaceLink.name, { sessionId, path }))
      .then(result => { if (active) setUrl(result.url) })
      .catch(() => { if (active) setUrl(undefined) })
    return () => { active = false }
  }, [path, sessionId])
  return url
}

const thumbnailUrls = new Map<string, { url: string; expiresAt: number }>()
/** 工作区限时地址默认 12 小时有效，缓存只留 1 小时，避免长时间开着的窗口拿到过期地址后缩略图再也修不好。 */
const THUMBNAIL_CACHE_MS = 60 * 60 * 1000
/** 画布素材只能靠工作区限时地址读给浏览器，缩略图按会话与路径缓存，避免列表反复开合时重复取址。 */
function useThumbnailUrl(sessionId: string, sourcePath: string | undefined) {
  const key = sessionId && sourcePath ? `${sessionId}\0${sourcePath}` : undefined
  const [url, setUrl] = useState(() => {
    const cached = key ? thumbnailUrls.get(key) : undefined
    return cached && cached.expiresAt > Date.now() ? cached.url : undefined
  })
  useEffect(() => {
    if (!key || !sourcePath) { setUrl(undefined); return }
    const cached = thumbnailUrls.get(key)
    if (cached && cached.expiresAt > Date.now()) { setUrl(cached.url); return }
    let active = true
    setUrl(undefined)
    void connect().then(agent => agent.request<{ url: string }>(M.workspaceLink.name, { sessionId, path: sourcePath }))
      .then(result => { if (result?.url) thumbnailUrls.set(key, { url: result.url, expiresAt: Date.now() + THUMBNAIL_CACHE_MS }); if (active) setUrl(result?.url) })
      .catch(() => { if (active) setUrl(undefined) })
    return () => { active = false }
  }, [key, sessionId, sourcePath])
  return url
}

function MaterialThumb({ sessionId, sourcePath }: { sessionId: string; sourcePath: string }) {
  const url = useThumbnailUrl(sessionId, sourcePath)
  return <span className="design-video-material-thumb">{url ? <img src={url} alt="" /> : <MaterialIcon image />}</span>
}

function FrameThumb({ sessionId, sourcePath }: { sessionId: string; sourcePath: string }) {
  const url = useThumbnailUrl(sessionId, sourcePath)
  return url ? <img src={url} alt="" /> : <MaterialIcon image />
}

const hoverPreviewRetries = new WeakMap<HTMLVideoElement, () => void>()
const hoverPreviewStarts = new WeakMap<HTMLVideoElement, object>()

function clearVideoHoverRetry(video: HTMLVideoElement) {
  const retry = hoverPreviewRetries.get(video)
  if (!retry) return
  video.removeEventListener('canplay', retry)
  hoverPreviewRetries.delete(video)
}

function releaseVideoHoverPreview(video: HTMLVideoElement, pause: boolean) {
  const wasMuted = video.dataset.hoverPreviewMuted
  const wasDefaultMuted = video.dataset.hoverPreviewDefaultMuted
  delete video.dataset.hoverPreviewActive
  delete video.dataset.hoverPreviewStarting
  delete video.dataset.hoverPreviewMuted
  delete video.dataset.hoverPreviewDefaultMuted
  hoverPreviewStarts.delete(video)
  clearVideoHoverRetry(video)
  if (pause) video.pause()
  if (wasMuted !== undefined) video.muted = wasMuted === 'true'
  if (wasDefaultMuted !== undefined) video.defaultMuted = wasDefaultMuted === 'true'
}

export function startVideoHoverPreview(video: HTMLVideoElement) {
  if (video.dataset.userPlayback === 'true' || video.dataset.hoverPreviewSuppressed === 'true') return
  if (video.dataset.hoverPreviewMuted === undefined) {
    video.dataset.hoverPreviewMuted = String(video.muted)
    video.dataset.hoverPreviewDefaultMuted = String(video.defaultMuted)
  }
  video.dataset.hoverPreviewActive = 'true'
  video.muted = true
  video.defaultMuted = true
  if (!video.paused || video.dataset.hoverPreviewStarting === 'true') return
  clearVideoHoverRetry(video)
  video.dataset.hoverPreviewStarting = 'true'
  const attempt = {}
  hoverPreviewStarts.set(video, attempt)
  let pending: Promise<void>
  try {
    pending = video.play()
  } catch {
    pending = Promise.reject()
  }
  void pending.catch(() => {
    if (hoverPreviewStarts.get(video) !== attempt || video.dataset.hoverPreviewActive !== 'true') return
    const retry = () => {
      hoverPreviewRetries.delete(video)
      if (video.dataset.hoverPreviewActive === 'true') startVideoHoverPreview(video)
    }
    hoverPreviewRetries.set(video, retry)
    video.addEventListener('canplay', retry, { once: true })
  }).finally(() => {
    // A rejected play from an earlier hover must not release the current request.
    if (hoverPreviewStarts.get(video) !== attempt) return
    hoverPreviewStarts.delete(video)
    delete video.dataset.hoverPreviewStarting
  })
}

export function stopVideoHoverPreview(video: HTMLVideoElement) {
  if (video.dataset.userPlayback === 'true') return
  releaseVideoHoverPreview(video, true)
}

// Release the muted hover preview before manual playback takes ownership.
export function handoffVideoHoverPreview(video: HTMLVideoElement) {
  video.dataset.userPlayback = 'true'
  if (video.dataset.hoverPreviewActive !== 'true' && video.dataset.hoverPreviewStarting !== 'true') return
  video.dataset.hoverHandoff = 'true'
  releaseVideoHoverPreview(video, true)
}

export { videoPlaybackBounds } from '@/shared/ui/VideoPlaybackControls'

const WATERMARK_WEIGHT: Record<VideoWatermark['fontWeight'], number> = { regular: 400, medium: 500, semibold: 600, bold: 700 }
const WATERMARK_POSITIONS = [
  { value: 'top-left', label: '左上', column: 0, row: 0 },
  { value: 'top-center', label: '上中', column: 1, row: 0 },
  { value: 'top-right', label: '右上', column: 2, row: 0 },
  { value: 'middle-left', label: '左中', column: 0, row: 1 },
  { value: 'center', label: '居中', column: 1, row: 1 },
  { value: 'middle-right', label: '右中', column: 2, row: 1 },
  { value: 'bottom-left', label: '左下', column: 0, row: 2 },
  { value: 'bottom-center', label: '下中', column: 1, row: 2 },
  { value: 'bottom-right', label: '右下', column: 2, row: 2 },
] as const satisfies ReadonlyArray<{ value: NonNullable<VideoWatermark['position']>; label: string; column: number; row: number }>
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

function VideoWatermarkOverlay({ watermark }: { watermark: VideoWatermark }) {
  const style = { color: watermark.color, opacity: watermark.opacity, fontFamily: watermark.fontFamily, fontSize: `${watermark.fontSize}px`, fontWeight: WATERMARK_WEIGHT[watermark.fontWeight], textShadow: watermark.shadow ? '0 2px 5px rgba(0,0,0,.55)' : 'none' } as CSSProperties
  if (watermark.layout === 'single') {
    const position = WATERMARK_POSITIONS.find(item => item.value === (watermark.position ?? 'center'))!
    return <div className="design-video-watermark is-single" style={style}><span style={{ left: `${position.column / 3 * 100}%`, top: `${position.row / 3 * 100}%`, transform: `rotate(${watermark.rotation}deg)` }}>{watermark.text}</span></div>
  }
  return <div className="design-video-watermark is-tiled" style={style}><TiledVideoWatermark watermark={watermark} /></div>
}

function TimelineImage({ sessionId, path, title, style }: { sessionId: string; path: string; title?: string; style?: CSSProperties }) {
  const url = useThumbnailUrl(sessionId, path)
  return url ? <img className="design-video-timeline-image" style={style} src={url} alt={title ?? ''} draggable={false} /> : <div className="design-canvas-video-placeholder"><strong>图片加载中…</strong></div>
}

function ImageTimelinePlayer({ sessionId, designPath, node, autoPlay = false, hoverPreview = false, controlsLayout = 'overlay', onReframe }: { sessionId: string; designPath: string; node: VideoCanvasNode; autoPlay?: boolean; hoverPreview?: boolean; controlsLayout?: 'overlay' | 'footer'; onReframe?(canvas: VideoSequenceCanvas): void }) {
  const clips = node.clips ?? []
  const end = Math.max(1, ...clips.map(clip => clip.startMs + clip.durationMs))
  const loopCount = node.loopCount ?? 0
  const sequenceKey = JSON.stringify([clips, loopCount])
  const [currentMs, setCurrentMs] = useState(0)
  const [playing, setPlaying] = useState(autoPlay)
  const elapsed = useRef(0)
  const hoverActive = useRef(false)
  const hoverSuppressed = useRef(false)
  const manualPlayback = useRef(false)
  const [hovered, setHovered] = useState(false)
  const [keyboardFocus, setKeyboardFocus] = useState(false)
  const controlsVisible = !hoverPreview || hovered || keyboardFocus
  const canvas = videoSequenceCanvas(node)
  const cropDrag = useRef<{ pointerId: number; x: number; y: number; canvas: VideoSequenceCanvas; source: { width: number; height: number }; viewport: { width: number; height: number } } | null>(null)
  const reframing = Boolean(onReframe && canvas.fit === 'cover')
  const endCrop = (event: ReactPointerEvent<HTMLDivElement>) => { cropDrag.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) }
  useEffect(() => { elapsed.current = 0; hoverActive.current = false; hoverSuppressed.current = false; manualPlayback.current = false; setCurrentMs(0); setPlaying(autoPlay) }, [sequenceKey, autoPlay])
  const startHover = () => {
    if (!hoverPreview || manualPlayback.current || hoverSuppressed.current) return
    if (currentMs >= end) { elapsed.current = 0; setCurrentMs(0) }
    hoverActive.current = true
    setPlaying(true)
  }
  const togglePlayback = () => {
    if (hoverActive.current) elapsed.current = currentMs
    hoverActive.current = false
    manualPlayback.current = !playing
    hoverSuppressed.current = playing
    if (!playing && currentMs >= end) { elapsed.current = 0; setCurrentMs(0) }
    setPlaying(value => !value)
  }
  useEffect(() => {
    if (!playing) return
    const started = performance.now(), origin = elapsed.current
    const timer = window.setInterval(() => {
      elapsed.current = origin + performance.now() - started
      // 悬浮只作循环预览；主动播放和弹窗播放遵循 GIF 的导出循环次数。
      const next = sequencePlaybackPosition(elapsed.current, end, hoverActive.current ? 0 : loopCount)
      setCurrentMs(next.positionMs)
      if (next.ended) { manualPlayback.current = false; hoverSuppressed.current = true; setPlaying(false) }
    }, 16)
    return () => window.clearInterval(timer)
  }, [end, loopCount, playing, sequenceKey])
  const at = Math.min(currentMs, end - 0.001)
  const active = [...clips].reverse().find(clip => clip.startMs <= at && clip.startMs + clip.durationMs > at)
  return <div className={`design-video-timeline-player${reframing ? ' is-reframing' : ''}${controlsLayout === 'footer' ? ' is-docked' : ''}`} style={{ '--sequence-output-aspect': canvas.width / canvas.height } as CSSProperties} tabIndex={reframing || hoverPreview ? 0 : undefined} aria-label={reframing ? '拖动画面调整裁剪位置' : hoverPreview ? '图片序列播放器' : undefined} onPointerEnter={() => { setHovered(true); startHover() }} onPointerLeave={() => {
    setHovered(false)
    if (hoverActive.current) { hoverActive.current = false; elapsed.current = currentMs; setPlaying(false) }
    hoverSuppressed.current = false
  }} onFocusCapture={event => { if (event.target.matches(':focus-visible')) setKeyboardFocus(true) }} onBlurCapture={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setKeyboardFocus(false) }} onPointerDown={event => {
    if (!reframing || event.button !== 0 || (event.target as HTMLElement).closest('.design-video-timeline-controls')) return
    const image = event.currentTarget.querySelector<HTMLImageElement>('.image-sequence-player-frame:not([hidden]) img')
    if (!image?.naturalWidth || !image.naturalHeight) return
    event.preventDefault(); event.stopPropagation(); setPlaying(false)
    const rect = event.currentTarget.querySelector('.image-sequence-player-stage')!.getBoundingClientRect()
    event.currentTarget.setPointerCapture(event.pointerId)
    cropDrag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, canvas, source: { width: image.naturalWidth, height: image.naturalHeight }, viewport: { width: rect.width, height: rect.height } }
  }} onPointerMove={event => {
    const origin = cropDrag.current
    if (reframing && origin?.pointerId === event.pointerId) onReframe?.(sequencePanCrop(origin.canvas, origin.source, origin.viewport, event.clientX - origin.x, event.clientY - origin.y))
    else if (!playing && hovered) startHover()
  }} onPointerUp={endCrop} onPointerCancel={endCrop} onLostPointerCapture={() => { cropDrag.current = null }} onKeyDown={event => {
    if (!reframing || event.target !== event.currentTarget) return
    const step = event.shiftKey ? .1 : .01
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home'].includes(event.key)) {
      event.preventDefault(); event.stopPropagation()
      onReframe?.({ ...canvas, positionX: event.key === 'Home' ? .5 : clamp(canvas.positionX + (event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0), 0, 1), positionY: event.key === 'Home' ? .5 : clamp(canvas.positionY + (event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0), 0, 1) })
    }
  }}>
    <div className="image-sequence-player-stage">{clips.map(clip => <div className="image-sequence-player-frame" key={clip.id} hidden={active?.id !== clip.id}><TimelineImage sessionId={sessionId} path={`${designPath}/${clip.source}`} title={clip.title} style={{ objectFit: canvas.fit, objectPosition: canvas.fit === 'contain' ? '50% 50%' : `${canvas.positionX * 100}% ${canvas.positionY * 100}%` }} /></div>)}
    {!active && <div className="design-canvas-video-placeholder"><strong>空白片段</strong></div>}</div>
    {controlsLayout !== 'footer' && <span className="image-sequence-player-badge">GIF · {clips.length} 帧</span>}
    <div className="design-video-timeline-controls" hidden={!controlsVisible} role="group" aria-label="图片序列播放控制" onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
      <button type="button" aria-label={playing ? '暂停图片时间轴' : '播放图片时间轴'} onClick={togglePlayback}><svg viewBox="0 0 24 24" aria-hidden="true">{playing ? <path d="M6 4h4v16H6zM14 4h4v16h-4z" /> : <path d="m7 3 14 9-14 9Z" />}</svg></button>
      <input className="video-playback-progress" aria-label="图片时间轴播放位置" type="range" min={0} max={end} step={10} value={currentMs} style={{ '--video-progress': `${currentMs / end * 100}%` } as CSSProperties} onChange={event => { hoverActive.current = false; manualPlayback.current = false; hoverSuppressed.current = true; setPlaying(false); elapsed.current = Number(event.target.value); setCurrentMs(elapsed.current) }} />
      <span>{(currentMs / 1000).toFixed(2)} / {(end / 1000).toFixed(2)}s</span>
    </div>
  </div>
}

export function VideoNodeContent({ sessionId, designPath, path, node, previewWatermark, onIntrinsicSize, subtitleEditor, viewScale, immersive = false }: { sessionId: string; designPath: string; path?: string; node: VideoCanvasNode; previewWatermark?: VideoWatermark | null; subtitleEditor?: VideoSubtitleEditor; viewScale?: number; immersive?: boolean; onIntrinsicSize?(width: number, height: number): void }) {
  const url = useVideoUrl(sessionId, path)
  const videoRef = useRef<HTMLVideoElement>(null)
  const [hovered, setHovered] = useState(false)
  const [keyboardFocus, setKeyboardFocus] = useState(false)
  // 预览弹窗常显播放条并自动播放，因此不再走悬浮静音预览那条路。
  const controlsVisible = immersive || hovered || keyboardFocus
  const hoverPreview = !subtitleEditor && !immersive
  const interaction: HTMLAttributes<HTMLDivElement> = {
    onPointerEnter: event => { setHovered(true); const video = event.currentTarget.querySelector('video'); if (video && hoverPreview) startVideoHoverPreview(video) },
    onPointerLeave: event => { setHovered(false); const video = event.currentTarget.querySelector('video'); if (video && hoverPreview) { stopVideoHoverPreview(video); delete video.dataset.hoverPreviewSuppressed } },
    onPointerDownCapture: event => { setKeyboardFocus(false); if (event.pointerType === 'touch') setHovered(true) },
    onFocusCapture: event => { if (event.target.matches(':focus-visible')) setKeyboardFocus(true) },
    onBlurCapture: event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setKeyboardFocus(false) },
  }
  const bounds = (video: { duration: number }) => videoPlaybackBounds(video, node.trimStartMs, node.trimEndMs, node.durationMs)
  const watermark = previewWatermark === undefined ? node.watermark : previewWatermark
  const subtitles = subtitleEditor?.subtitles ?? node.subtitles ?? []
  const audioOverlay = node.audioTracks?.length ? <VideoAudioOverlay sessionId={sessionId} designPath={designPath} tracks={node.audioTracks} /> : null
  const subtitleOverlay = subtitles.length || subtitleEditor ? <VideoSubtitleOverlay subtitles={subtitles} editor={subtitleEditor} viewScale={viewScale} /> : null
  if (node.clips?.length) return <ImageTimelinePlayer sessionId={sessionId} designPath={designPath} node={node} autoPlay={immersive} hoverPreview={hoverPreview} controlsLayout={immersive ? 'footer' : 'overlay'} />
  if (node.empty || !node.source) return <div className="design-canvas-video-placeholder"><span className="design-video-placeholder-icon" aria-hidden="true">▶</span><strong>空白视频容器</strong><span>输入描述生成视频，或拖入多张图片制作 GIF</span></div>
  if (!url) return <div className="design-canvas-video-placeholder"><strong>视频加载中…</strong></div>
  if (hasColorGrading(node.colorGrading)) return <><div className="design-canvas-graded-video" tabIndex={0} {...interaction}><ColorGradedVideo url={url} grading={node.colorGrading} startMs={node.trimStartMs} endMs={node.trimEndMs} durationMs={node.durationMs} controlsVisible={controlsVisible} autoPlay={immersive} onBeforePlay={handoffVideoHoverPreview}>{watermark && <VideoWatermarkOverlay watermark={watermark} />}{subtitleOverlay}{audioOverlay}</ColorGradedVideo></div></>
  return <div className="design-video-picture" {...interaction}><video
    className="design-canvas-video"
    src={url}
    ref={videoRef}
    tabIndex={0}
    playsInline
    preload="auto"
    onPointerMove={event => { if (hoverPreview && event.currentTarget.paused) startVideoHoverPreview(event.currentTarget) }}
    onLoadedMetadata={event => {
      const media = event.currentTarget
      if (media.videoWidth > 0 && media.videoHeight > 0) onIntrinsicSize?.(media.videoWidth, media.videoHeight)
      const { start } = bounds(media)
      if (media.paused && media.currentTime < start) media.currentTime = start
    }}
    onLoadedData={event => { if (hoverPreview && event.currentTarget.matches(':hover')) startVideoHoverPreview(event.currentTarget) }}
    onCanPlay={event => {
      const media = event.currentTarget
      if (immersive) { autoplayPreviewMedia(media); return }
      if (hoverPreview && media.matches(':hover') && media.paused) startVideoHoverPreview(media)
    }}
    onPlay={event => { const media = event.currentTarget; if (media.dataset.hoverPreviewActive !== 'true' && media.dataset.hoverPreviewStarting !== 'true') media.dataset.userPlayback = 'true'; const { start, end } = bounds(media); if (media.currentTime < start || end > start && media.currentTime >= end) media.currentTime = start }}
    onPause={event => { const media = event.currentTarget; if (media.dataset.hoverHandoff === 'true' || media.dataset.hoverPreviewActive === 'true') return; delete media.dataset.userPlayback }}
    onTimeUpdate={event => {
      const media = event.currentTarget, { start, end } = bounds(media)
      if (end > start && media.currentTime >= end) {
        media.currentTime = start
        if (media.dataset.hoverPreviewActive === 'true') startVideoHoverPreview(media)
        else media.pause()
      }
    }}
    onEnded={event => {
      const media = event.currentTarget
      media.currentTime = bounds(media).start
      if (media.dataset.hoverPreviewActive === 'true') startVideoHoverPreview(media)
    }}
  />{watermark && <VideoWatermarkOverlay watermark={watermark} />}{subtitleOverlay}{audioOverlay}
    <VideoPlaybackControls video={videoRef} source={url} visible={controlsVisible} startMs={node.trimStartMs} endMs={node.trimEndMs} durationMs={node.durationMs} onBeforePlay={handoffVideoHoverPreview} />
  </div>
}

const WATERMARK_FONTS = ['Inter', 'Arial', 'Song', 'Helvetica', 'Georgia', 'Courier New']
const WATERMARK_WEIGHTS: Array<{ value: VideoWatermark['fontWeight']; label: string }> = [{ value: 'regular', label: 'Regular' }, { value: 'medium', label: 'Medium' }, { value: 'semibold', label: 'Semibold' }, { value: 'bold', label: 'Bold' }]
const WATERMARK_SIZES = [24, 32, 40, 48, 64, 80]

function WatermarkSelect({ value, label, options, onChange, disabled, positionerClassName }: { value: string; label: string; options: Array<{ value: string; label: string }>; onChange(value: string): void; disabled?: boolean; positionerClassName?: string }) {
  return <Select value={value} items={options} disabled={disabled} onValueChange={next => { if (next !== null) onChange(next) }}>
    <SelectTrigger className="video-watermark-select-trigger" size="sm" aria-label={label}><SelectValue /></SelectTrigger>
    <SelectContent className="video-watermark-select-menu" positionerClassName={positionerClassName} align="start" alignItemWithTrigger={false} sideOffset={5} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
      {options.map(option => <SelectItem className="video-watermark-select-item" key={option.value} value={option.value}>{option.label}</SelectItem>)}
    </SelectContent>
  </Select>
}

export function VideoWatermarkDialog({ node, style, onClose, onPreview, onConfirm, onRemove }: { node: VideoCanvasNode; style?: CSSProperties; onClose(): void; onPreview(watermark: VideoWatermark): void; onConfirm(watermark: VideoWatermark): void; onRemove(): void }) {
  const [draft, setDraft] = useState<VideoWatermark>(node.watermark ?? DEFAULT_VIDEO_WATERMARK)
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
    <section className="video-watermark-dialog" style={style} role="dialog" aria-modal="false" aria-labelledby="video-watermark-title" onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
      <header><div><h2 id="video-watermark-title">{node.watermark ? '编辑水印' : '添加水印'}</h2><p>调整参数可实时预览</p></div><button type="button" aria-label="关闭水印设置" onClick={onClose}><HugeiconsIcon icon={Cancel01Icon} size={15} strokeWidth={1.8} /></button></header>
      <div className="video-watermark-form">
        <label className="is-wide"><span>水印文字</span><input ref={textInput} value={draft.text} maxLength={200} placeholder="输入水印内容" onChange={event => update('text', event.target.value)} /></label>
        <div className="video-watermark-style is-wide" role="group" aria-labelledby="video-watermark-style-title">
          <h3 id="video-watermark-style-title">样式设置</h3>
          <div className="video-watermark-font is-wide"><WatermarkSelect value={draft.fontFamily} label="水印字体" options={WATERMARK_FONTS.map(font => ({ value: font, label: font }))} onChange={value => update('fontFamily', value)} /></div>
          <WatermarkSelect value={draft.fontWeight} label="水印字重" options={WATERMARK_WEIGHTS} onChange={value => update('fontWeight', value as VideoWatermark['fontWeight'])} />
          <WatermarkSelect value={String(draft.fontSize)} label="水印字号" options={WATERMARK_SIZES.map(size => ({ value: String(size), label: `${size}px` }))} onChange={value => update('fontSize', Number(value))} />
          <div className="video-watermark-color is-wide" role="group" aria-label="水印颜色与透明度">
            <ColorField label="水印颜色" value={draft.color} onChange={color => update('color', color)} />
            <label className="video-watermark-opacity"><input aria-label="水印透明度" type="number" min="0" max="100" step="1" value={opacityDraft ?? Math.round(draft.opacity * 100)} onChange={event => { const value = event.target.value; setOpacityDraft(value); const percent = Number(value); if (value !== '' && Number.isInteger(percent) && percent >= 0 && percent <= 100) update('opacity', percent / 100) }} onBlur={() => setOpacityDraft(undefined)} /><span aria-hidden="true">%</span></label>
          </div>
          <label className="video-watermark-rotation is-wide"><span>旋转 <b>{draft.rotation}°</b></span><input className="video-watermark-slider" aria-label="水印旋转" aria-valuetext={`${draft.rotation}°`} type="range" min="-180" max="180" step="1" value={draft.rotation} onChange={event => update('rotation', Number(event.target.value))} /></label>
        </div>
        <div className="video-watermark-layout is-wide">
          <div className="video-watermark-row"><span>位置布局</span><SlidingTrack className="video-watermark-segment video-watermark-layout-segment" role="group" aria-label="水印布局"><button type="button" aria-pressed={draft.layout === 'single'} onClick={() => update('layout', 'single')}>单个</button><button type="button" aria-pressed={draft.layout === 'tiled'} onClick={() => update('layout', 'tiled')}>平铺</button></SlidingTrack></div>
          {draft.layout === 'single' ? <div className="video-watermark-position-grid" role="group" aria-label="水印位置">
            {WATERMARK_POSITIONS.map(position => <button key={position.value} type="button" aria-label={position.label} title={position.label} aria-pressed={(draft.position ?? 'center') === position.value} onClick={() => update('position', position.value)}><span aria-hidden="true" /></button>)}
          </div> : <label className="video-watermark-spacing"><span>平铺间距</span><input className="video-watermark-slider" aria-label="平铺间距" aria-valuetext={`${draft.spacing}px`} type="range" min="0" max="240" step="4" value={draft.spacing} onChange={event => update('spacing', Number(event.target.value))} /></label>}
        </div>
        <div className="video-watermark-row is-wide"><span>阴影</span><SlidingTrack className="video-watermark-segment"><button type="button" aria-pressed={!draft.shadow} onClick={() => update('shadow', false)}>关</button><button type="button" aria-pressed={draft.shadow} onClick={() => update('shadow', true)}>开</button></SlidingTrack></div>
      </div>
      <footer>{node.watermark && <button type="button" className="is-remove" onClick={onRemove}>移除水印</button>}<span /><button type="button" onClick={onClose}>取消</button><button type="button" className="is-primary" disabled={!draft.text.trim()} onClick={() => onConfirm({ ...draft, text: draft.text.trim() })}>应用</button></footer>
    </section>
  </div>
}

/** 截取视频在指定时间点（毫秒）的画面：与剪辑缩略图共用取帧方式，长边超过上限时等比缩小。 */
export async function captureVideoFrame(url: string, timeMs: number, maxEdge = 1920): Promise<string> {
  if (!url || typeof document === 'undefined') throw new Error('无法读取视频画面，请重试')
  const video = await openFrameSource(url)
  try {
    const requested = Math.max(0, (Number.isFinite(timeMs) ? timeMs : 0) / 1000)
    const duration = Number.isFinite(video.duration) ? video.duration : 0
    await seekFrameSource(video, duration > 0 ? clamp(requested, 0, Math.max(0, duration - 0.05)) : requested)
    const sourceWidth = video.videoWidth
    const sourceHeight = video.videoHeight
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight))
    canvas.width = Math.max(1, Math.round(sourceWidth * scale))
    canvas.height = Math.max(1, Math.round(sourceHeight * scale))
    const context = canvas.getContext('2d')
    if (!sourceWidth || !sourceHeight || !context) throw new Error('无法读取视频画面，请重试')
    context.drawImage(video, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.92)
  } finally { releaseFrameSource(video) }
}

export async function captureFrames(url: string, duration: number, count: number): Promise<string[]> {
  if (!url || !duration || typeof document === 'undefined') return []
  const video = await openFrameSource(url)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 160
    canvas.height = 90
    const context = canvas.getContext('2d')
    if (!context) return []
    const frames: string[] = []
    for (let index = 0; index < count; index++) {
      await seekFrameSource(video, clamp((index + 0.5) / count * duration, 0, Math.max(0, duration - 0.05)))
      const sourceWidth = video.videoWidth
      const sourceHeight = video.videoHeight
      const sourceAspect = sourceWidth / sourceHeight
      const targetAspect = canvas.width / canvas.height
      const cropWidth = sourceAspect > targetAspect ? sourceHeight * targetAspect : sourceWidth
      const cropHeight = sourceAspect > targetAspect ? sourceHeight : sourceWidth / targetAspect
      context.drawImage(video, (sourceWidth - cropWidth) / 2, (sourceHeight - cropHeight) / 2, cropWidth, cropHeight, 0, 0, canvas.width, canvas.height)
      frames.push(canvas.toDataURL('image/jpeg', 0.72))
    }
    return frames
  } finally { releaseFrameSource(video) }
}

export function VideoTimelineDialog({ sessionId, designPath, node, onClose, onConfirm }: {
  sessionId: string
  designPath: string
  node: VideoCanvasNode
  onClose(): void
  onConfirm(clips: VideoTimelineClip[], loopCount: number, original: VideoCanvasNode, canvas: VideoSequenceCanvas): Promise<void> | void
}) {
  const [original] = useState(node)
  const [clips, setClips] = useState(() => sequenceClips([...(node.clips ?? [])].sort((a, b) => a.startMs - b.startMs)))
  const [loopCount, setLoopCount] = useState(node.loopCount ?? 0)
  const [frameRate, setFrameRate] = useState('10')
  const [canvas, setCanvas] = useState(() => videoSequenceCanvas(node))
  const [initialCanvas] = useState(() => videoSequenceCanvas(node))
  const [ratioKey, setRatioKey] = useState('original')
  const [settingsPanel, setSettingsPanel] = useState<'canvas' | 'playback'>('canvas')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const dragId = useRef<string | undefined>(undefined)
  const dialog = useRef<HTMLElement>(null)
  const durationMs = clips.reduce((sum, clip) => sum + clip.durationMs, 0)
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    dialog.current?.focus()
    return () => { if (opener?.isConnected) opener.focus() }
  }, [])
  const reorder = (id: string, index: number) => setClips(current => {
    const from = current.findIndex(clip => clip.id === id)
    if (from < 0) return current
    const next = [...current], [clip] = next.splice(from, 1)
    next.splice(index, 0, clip!)
    return sequenceClips(next)
  })
  const save = async () => {
    setSaving(true); setError('')
    try { await onConfirm(sequenceClips(clips), loopCount, original, canvas) }
    catch (reason) { setError(reason instanceof Error ? reason.message : '保存失败，请重试') }
    finally { setSaving(false) }
  }
  return <div className="video-trim-backdrop" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget && !saving) onClose() }}>
    <section ref={dialog} tabIndex={-1} className="video-trim-dialog video-timeline-dialog image-sequence-dialog" role="dialog" aria-modal="true" aria-labelledby="video-timeline-title" onPointerDown={event => event.stopPropagation()} onKeyDown={event => timelineDialogKeyDown(event, dialog.current, () => { if (!saving) onClose() }, () => dialog.current?.querySelector<HTMLButtonElement>('.design-video-timeline-controls button')?.click())}>
      <header><div><h2 id="video-timeline-title">图片序列 · GIF</h2><p>拖动卡片调整顺序，设置每张图片的停留时间；原图始终保留</p></div><button type="button" aria-label="关闭图片时间轴" disabled={saving} onClick={onClose}>×</button></header>
      <div className="image-sequence-editor-body">
        <div className="image-sequence-preview-column">
          <div className="image-sequence-editor-preview" style={{ aspectRatio: `${canvas.width} / ${canvas.height}`, '--sequence-aspect': canvas.width / canvas.height } as CSSProperties}>
            {clips.length ? <ImageTimelinePlayer sessionId={sessionId} designPath={designPath} node={{ ...node, clips, durationMs, loopCount, sequenceCanvas: canvas }} onReframe={!saving && settingsPanel === 'canvas' ? setCanvas : undefined} /> : <div className="image-sequence-empty">序列已清空，保存后回到空容器</div>}
          </div>
          <p className="image-sequence-preview-caption">{canvas.width} × {canvas.height} px · {canvas.fit === 'cover' ? '裁剪填满，可拖动画面调整位置' : '完整显示，留白透明'} · {clips.length} 帧</p>
        </div>
        <fieldset className="image-sequence-settings" disabled={saving}>
          <legend className="sr-only">序列设置</legend>
          <SlidingTrack className="image-sequence-settings-tabs" role="group" aria-label="序列设置面板"><button type="button" aria-pressed={settingsPanel === 'canvas'} onClick={() => setSettingsPanel('canvas')}>画幅与裁剪</button><button type="button" aria-pressed={settingsPanel === 'playback'} onClick={() => setSettingsPanel('playback')}>播放设置</button></SlidingTrack>
          {settingsPanel === 'canvas' ? <>
            <div className="image-sequence-setting-field"><span>画幅比例</span><div className="image-sequence-ratios">{['original', '1:1', '4:3', '3:4', '16:9', '9:16', 'custom'].map(value => <button type="button" key={value} aria-pressed={ratioKey === value} onClick={() => {
              setRatioKey(value)
              if (value !== 'custom') { const [width, height] = value.split(':').map(Number); setCanvas(current => sequenceCanvasRatio(current, value === 'original' ? initialCanvas.width / initialCanvas.height : width! / height!)) }
            }}>{value === 'original' ? '原画幅' : value === 'custom' ? '自定义' : value}</button>)}</div></div>
            <div className="image-sequence-setting-field"><span>输出尺寸 <small>px · 长边最多 {VIDEO_SEQUENCE_MAX_EDGE}</small></span><div className="image-sequence-output-size">{(['width', 'height'] as const).map(dimension => <label key={dimension}>{dimension === 'width' ? '宽' : '高'}<input key={canvas[dimension]} aria-label={dimension === 'width' ? 'GIF 输出宽度' : 'GIF 输出高度'} type="number" min={1} max={VIDEO_SEQUENCE_MAX_EDGE} defaultValue={canvas[dimension]} onBlur={event => {
              const value = Number(event.target.value)
              if (!event.target.value || !Number.isFinite(value)) { event.target.value = String(canvas[dimension]); return }
              const [width, height] = ratioKey.split(':').map(Number)
              const ratio = ratioKey === 'custom' ? undefined : ratioKey === 'original' ? initialCanvas.width / initialCanvas.height : width! / height!
              setCanvas(current => sequenceCanvasSize(current, dimension, value, ratio))
            }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } }} /></label>)}</div></div>
            <div className="image-sequence-setting-field"><span>图片适配</span><SlidingTrack className="image-sequence-fit" role="group" aria-label="图片适配方式"><button type="button" aria-pressed={canvas.fit === 'contain'} onClick={() => setCanvas(current => ({ ...current, fit: 'contain' }))}>完整显示</button><button type="button" aria-pressed={canvas.fit === 'cover'} onClick={() => setCanvas(current => ({ ...current, fit: 'cover' }))}>裁剪填满</button></SlidingTrack></div>
            {canvas.fit === 'cover' && <div className="image-sequence-crop-controls">{(['positionX', 'positionY'] as const).map(position => <label key={position}>{position === 'positionX' ? '水平位置' : '垂直位置'}<input aria-label={position === 'positionX' ? '水平裁剪位置' : '垂直裁剪位置'} type="range" min={0} max={100} value={canvas[position] * 100} onChange={event => setCanvas(current => ({ ...current, [position]: Number(event.target.value) / 100 }))} /></label>)}<button type="button" onClick={() => setCanvas(current => ({ ...current, positionX: .5, positionY: .5 }))}>重置裁剪位置</button><p>统一应用于所有帧；仅在有溢出的方向裁剪，不改动原图。</p></div>}
          </> : <>
            <label>统一帧率<div><input aria-label="统一帧率" type="number" min={1} max={50} value={frameRate} onChange={event => setFrameRate(event.target.value)} /><span>fps</span><button type="button" disabled={!clips.length || !Number.isFinite(Number(frameRate)) || Number(frameRate) < 1 || Number(frameRate) > 50} onClick={() => setClips(current => sequenceClips(current.map(clip => ({ ...clip, durationMs: sequenceFrameDuration(1000 / Number(frameRate)) }))))}>应用全部</button></div></label>
            <div className="image-sequence-setting-field"><span>循环播放</span><WatermarkSelect label="循环播放" value={loopCount === 0 ? 'infinite' : 'finite'} options={[{ value: 'infinite', label: '无限循环' }, { value: 'finite', label: '指定播放次数' }]} disabled={saving} positionerClassName="image-sequence-select-positioner" onChange={value => setLoopCount(value === 'infinite' ? 0 : 1)} /></div>
            {loopCount > 0 && <label>播放次数<input aria-label="播放次数" type="number" min={1} max={65535} value={loopCount} onChange={event => setLoopCount(Math.max(1, Math.min(65535, Math.round(Number(event.target.value) || 1))))} /></label>}
            <p>{clips.length} 帧 · {(durationMs / 1000).toFixed(2)} 秒<br />GIF 时长精度为 10ms。</p>
          </>}
        </fieldset>
      </div>
      <div className="image-sequence-frame-list" aria-label="图片序列顺序">
        {clips.map((clip, index) => <article className="image-sequence-frame-card" key={clip.id} data-sequence-clip={clip.id} draggable={!saving} onDragStart={event => { event.stopPropagation(); dragId.current = clip.id; event.dataTransfer.setData('application/x-monkeyai-sequence-frame', clip.id); event.dataTransfer.effectAllowed = 'move' }} onDragEnd={() => { dragId.current = undefined }} onDragOver={event => { if (!saving && dragId.current) { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move' } }} onDrop={event => { event.preventDefault(); event.stopPropagation(); if (!saving && dragId.current) reorder(dragId.current, index); dragId.current = undefined }}>
          <div className="image-sequence-card-picture"><TimelineImage sessionId={sessionId} path={`${designPath}/${clip.source}`} title={clip.title} /><span>{index + 1}</span></div>
          <strong title={clip.title}>{clip.title || `图片 ${index + 1}`}</strong>
          <label>停留<input key={clip.durationMs} aria-label={`第 ${index + 1} 帧时长（毫秒）`} type="number" min={20} max={60000} step={10} defaultValue={clip.durationMs} disabled={saving} onBlur={event => {
            const value = Number(event.target.value)
            const duration = event.target.value && Number.isFinite(value) ? sequenceFrameDuration(value) : clip.durationMs
            event.target.value = String(duration)
            setClips(current => sequenceClips(current.map(item => item.id === clip.id ? { ...item, durationMs: duration } : item)))
          }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } }} /><span>ms</span></label>
          <div className="image-sequence-card-actions"><button type="button" aria-label={`前移第 ${index + 1} 帧`} disabled={saving || index === 0} onClick={() => reorder(clip.id, index - 1)}>前移</button><button type="button" aria-label={`后移第 ${index + 1} 帧`} disabled={saving || index === clips.length - 1} onClick={() => reorder(clip.id, index + 1)}>后移</button><button type="button" aria-label={`删除第 ${index + 1} 帧`} disabled={saving} onClick={() => setClips(current => sequenceClips(current.filter(item => item.id !== clip.id)))}>删除</button></div>
        </article>)}
      </div>
      {error && <p className="video-trim-error" role="alert">{error}</p>}
      <footer><span className="video-trim-footer-hint">继续添加图片可保存后拖入容器</span><button type="button" disabled={saving} onClick={onClose}>取消</button><button type="button" className="is-primary" disabled={saving} onClick={() => void save()}>{saving ? '保存中…' : clips.length ? '保存序列' : '清空序列'}</button></footer>
    </section>
  </div>
}

interface TimelineDrag { pointerId: number; x: number; value: number; width: number }

/** 两个弹窗共用的时间轴拖动：指针捕获 + 相对位移，方向键微调、Shift 精调。 */
function timelineSliderProps({ label, value, from, to, durationMs, ready, drag, onUpdate }: {
  label: string
  value: number
  from: number
  to: number
  durationMs: number
  ready: boolean
  drag: RefObject<TimelineDrag | null>
  onUpdate(milliseconds: number): void
}): HTMLAttributes<HTMLDivElement> {
  const fromPointer = (clientX: number, element: HTMLElement) => {
    const timeline = element.closest<HTMLElement>('.video-trim-timeline')
    const rect = timeline?.getBoundingClientRect()
    if (rect?.width) onUpdate(Math.round((clientX - rect.left) / rect.width * durationMs / 10) * 10)
  }
  return {
    role: 'slider', tabIndex: ready ? 0 : -1, 'aria-disabled': !ready,
    'aria-label': label,
    'aria-valuemin': from, 'aria-valuemax': to, 'aria-valuenow': Math.round(value), 'aria-valuetext': `${(value / 1000).toFixed(2)} 秒`,
    onPointerDown: event => {
      event.stopPropagation()
      if (!ready || event.button !== 0) return
      event.preventDefault(); event.currentTarget.focus({ preventScroll: true })
      event.currentTarget.setPointerCapture(event.pointerId)
      const width = event.currentTarget.closest('.video-trim-timeline')?.getBoundingClientRect().width ?? 0
      drag.current = { pointerId: event.pointerId, x: event.clientX, value, width }
      onUpdate(value)
    },
    onPointerMove: event => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
      const origin = drag.current
      if (origin?.pointerId === event.pointerId && origin.width) onUpdate(origin.value + Math.round((event.clientX - origin.x) / origin.width * durationMs / 10) * 10)
      else fromPointer(event.clientX, event.currentTarget)
    },
    onPointerUp: event => { drag.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) },
    onPointerCancel: event => { drag.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) },
    onLostPointerCapture: () => { drag.current = null },
    onKeyDown: event => {
      if (!ready) return
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); onUpdate(clamp(value + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 10 : 100), from, to)) }
      else if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); onUpdate(event.key === 'Home' ? from : to) }
    },
  }
}

/** 时间轴轨道本身也能点击/拖动定位，两个弹窗共用。 */
function timelineTrackProps({ durationMs, ready, onSeek }: { durationMs: number; ready: boolean; onSeek(milliseconds: number): void }) {
  const at = (clientX: number, element: HTMLElement) => {
    const rect = element.getBoundingClientRect()
    if (rect.width) onSeek((clientX - rect.left) / rect.width * durationMs)
  }
  return {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!ready || event.button !== 0) return
      event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId)
      at(event.clientX, event.currentTarget)
    },
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) at(event.clientX, event.currentTarget)
    },
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) },
    onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) },
  }
}

/** 两个时间轴弹窗共用的键盘约定：Escape 关闭、空格播放/暂停、Tab 在弹窗内循环。 */
function timelineDialogKeyDown(event: ReactKeyboardEvent<HTMLElement>, dialog: HTMLElement | null, onClose: () => void, onTogglePlayback: () => void) {
  if (!event.currentTarget.contains(event.target as Node)) return
  event.stopPropagation()
  if (event.key === 'Escape') { event.preventDefault(); onClose() }
  else if (event.key === ' ' && !(event.target as HTMLElement).closest('input,button,select,textarea')) { event.preventDefault(); onTogglePlayback() }
  else if (event.key === 'Tab') {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),[tabindex="0"]'))
    const first = items[0], last = items.at(-1)
    if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) { event.preventDefault(); last?.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
  }
}

function TrimTimeInput({ label, value, min, max, disabled, onCommit }: { label: string; value: number; min: number; max: number; disabled: boolean; onCommit(value: number): void }) {
  const [draft, setDraft] = useState((value / 1000).toFixed(2))
  useEffect(() => { setDraft((value / 1000).toFixed(2)) }, [value])
  return <label><span>{label}</span><div><input aria-label={label} type="number" min={min / 1000} max={max / 1000} step="0.01" value={draft} disabled={disabled}
    onChange={event => setDraft(event.target.value)} onBlur={() => {
      const next = draft.trim() ? Number(draft) * 1000 : value
      const valid = Number.isFinite(next) ? clamp(Math.round(next), min, max) : value
      setDraft((valid / 1000).toFixed(2)); if (valid !== value) onCommit(valid)
    }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } }} /><span>秒</span></div></label>
}

export function VideoTrimDialog({ sessionId, designPath, node, onClose, onConfirm }: {
  sessionId: string
  designPath: string
  node: VideoCanvasNode
  onClose(): void
  onConfirm(startMs: number, endMs: number): void
}) {
  const url = useVideoUrl(sessionId, node.source ? `${designPath}/${node.source}` : undefined)
  const preview = useRef<HTMLVideoElement>(null)
  const dialog = useRef<HTMLElement>(null)
  const drag = useRef<TimelineDrag | null>(null)
  const [durationMs, setDurationMs] = useState(node.durationMs ?? 0)
  const [startMs, setStartMs] = useState(node.trimStartMs ?? 0)
  const [endMs, setEndMs] = useState(node.trimEndMs ?? node.durationMs ?? 0)
  const [currentMs, setCurrentMs] = useState(startMs)
  const [playing, setPlaying] = useState(false)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [zoom, setZoom] = useState(1)
  const [frames, setFrames] = useState<string[]>([])
  const count = 8 * zoom
  const minimum = Math.min(100, durationMs)
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    dialog.current?.focus()
    return () => { if (previous?.isConnected) previous.focus() }
  }, [])
  useEffect(() => {
    let active = true
    if (url && ready && durationMs > 0) void captureFrames(url, durationMs / 1000, count).then(value => { if (active) setFrames(value) }).catch(() => { if (active) setFrames([]) })
    return () => { active = false }
  }, [count, durationMs, ready, url])
  const seek = (milliseconds: number) => {
    const next = clamp(milliseconds, 0, durationMs)
    setCurrentMs(next)
    if (preview.current) { preview.current.pause(); preview.current.currentTime = next / 1000 }
  }
  const updateBoundary = (edge: 'start' | 'end', milliseconds: number) => {
    const next = edge === 'start' ? clamp(Math.round(milliseconds), 0, endMs - minimum) : clamp(Math.round(milliseconds), startMs + minimum, durationMs)
    if (edge === 'start') setStartMs(next)
    else setEndMs(next)
    seek(next)
  }
  const togglePlayback = () => {
    const video = preview.current
    if (!video || !ready) return
    if (!video.paused) { video.pause(); return }
    setError('')
    video.muted = false
    video.defaultMuted = false
    video.volume = 1
    if (video.currentTime * 1000 < startMs || video.currentTime * 1000 >= endMs) { video.currentTime = startMs / 1000; setCurrentMs(startMs) }
    void video.play().catch(() => { setError('预览播放失败，请重试'); setPlaying(false) })
  }
  const range = Math.max(1, durationMs)
  const sliderProps = (mode: 'start' | 'end' | 'playhead'): HTMLAttributes<HTMLDivElement> => timelineSliderProps({
    label: mode === 'start' ? '裁剪开始边界' : mode === 'end' ? '裁剪结束边界' : '当前播放位置',
    value: mode === 'start' ? startMs : mode === 'end' ? endMs : currentMs,
    from: mode === 'end' ? startMs + minimum : 0,
    to: mode === 'start' ? endMs - minimum : durationMs,
    durationMs, ready, drag,
    onUpdate: time => { if (mode === 'playhead') seek(time); else updateBoundary(mode, time) },
  })
  return <div className="video-trim-backdrop" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section ref={dialog} tabIndex={-1} className="video-trim-dialog video-clip-dialog" role="dialog" aria-modal="true" aria-labelledby="video-trim-title" aria-describedby="video-trim-hint" onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => timelineDialogKeyDown(event, dialog.current, onClose, togglePlayback)}>
      <header><div><h2 id="video-trim-title">剪辑视频</h2><p id="video-trim-hint">拖动两端手柄保留片段，点击画面帧查看原片</p></div><button type="button" aria-label="关闭剪辑" onClick={onClose}>×</button></header>
      <div className="video-trim-preview">
        {url ? <video ref={preview} src={url} playsInline preload="metadata" onLoadedMetadata={event => {
          const actual = Math.round(event.currentTarget.duration * 1000)
          if (!Number.isFinite(actual) || actual <= 0) { setError('无法读取视频时长'); return }
          const end = node.trimEndMs === undefined || node.trimEndMs === node.durationMs ? actual : clamp(node.trimEndMs, Math.min(100, actual), actual)
          const start = clamp(node.trimStartMs ?? 0, 0, end - Math.min(100, actual))
          setDurationMs(actual); setStartMs(start); setEndMs(end); setCurrentMs(start); setReady(true); setError('')
          event.currentTarget.currentTime = start / 1000
        }} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} onError={() => { setReady(false); setPlaying(false); setError('视频加载失败，请关闭后重试') }} onTimeUpdate={event => {
          const video = event.currentTarget, time = video.currentTime * 1000
          if (!video.paused && time >= endMs) { video.pause(); video.currentTime = endMs / 1000; setCurrentMs(endMs) }
          else setCurrentMs(time)
        }} /> : <div className="video-trim-unavailable">正在加载视频…</div>}
      </div>
      <div className="video-trim-controls">
        <button type="button" className="video-trim-play" aria-label={playing ? '暂停选中片段' : '播放选中片段'} title={playing ? '暂停' : '播放'} disabled={!ready} onClick={togglePlayback}><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">{playing ? <><rect x="6" y="4" width="4" height="16" rx="1" /><rect x="14" y="4" width="4" height="16" rx="1" /></> : <path d="M8 4.5v15l12-7.5z" />}</svg></button>
        <span className="video-trim-time">{formatVideoTime(currentMs)} / {formatVideoTime(durationMs)}</span>
        <div className="video-trim-zoom"><button type="button" aria-label="缩小时间轴" disabled={zoom === 1} onClick={() => setZoom(value => Math.max(1, value - 1))}>−</button><span>{zoom}×</span><button type="button" aria-label="放大时间轴" disabled={zoom === 4} onClick={() => setZoom(value => Math.min(4, value + 1))}>＋</button></div>
      </div>
      <div className="video-trim-scroll">
        <div className="video-trim-timeline" style={{ width: `${zoom * 100}%` }} {...timelineTrackProps({ durationMs, ready, onSeek: seek })}>
          <div className="video-trim-ruler" aria-hidden="true">{Array.from({ length: 5 * zoom + 1 }, (_, index) => <span key={index} style={{ left: `${index / (5 * zoom) * 100}%` }}>{formatVideoTime(durationMs * index / (5 * zoom))}</span>)}</div>
          <div className="video-trim-frames">{Array.from({ length: count }, (_, index) => frames[index] ? <img key={index} src={frames[index]} alt="" draggable={false} /> : <span key={index} />)}</div>
          <div className="video-trim-mask is-start" style={{ width: `${startMs / range * 100}%` }} aria-hidden="true" />
          <div className="video-trim-mask is-end" style={{ left: `${endMs / range * 100}%` }} aria-hidden="true" />
          <div className="video-trim-selection" style={{ left: `${startMs / range * 100}%`, right: `${100 - endMs / range * 100}%` }} aria-hidden="true" />
          <div className="video-trim-handle is-start" style={{ left: `clamp(10px, ${startMs / range * 100}%, calc(100% - 10px))` }} title="拖动设置起点；方向键微调，Shift 精调" {...sliderProps('start')}><span aria-hidden="true">Ⅱ</span></div>
          <div className="video-trim-handle is-end" style={{ left: `clamp(10px, ${endMs / range * 100}%, calc(100% - 10px))` }} title="拖动设置终点；方向键微调，Shift 精调" {...sliderProps('end')}><span aria-hidden="true">Ⅱ</span></div>
          <div className="video-trim-playhead" style={{ left: `${currentMs / range * 100}%` }} {...sliderProps('playhead')} />
        </div>
      </div>
      <div className="video-trim-range-fields">
        <TrimTimeInput label="开始时间" value={startMs} min={0} max={Math.max(0, endMs - minimum)} disabled={!ready} onCommit={value => updateBoundary('start', value)} />
        <TrimTimeInput label="结束时间" value={endMs} min={startMs + minimum} max={durationMs} disabled={!ready} onCommit={value => updateBoundary('end', value)} />
        <div className="video-trim-duration"><span>保留时长</span><strong>{((endMs - startMs) / 1000).toFixed(2)} 秒</strong></div>
      </div>
      {error && <p className="video-trim-error" role="alert">{error}</p>}
      <footer><span className="video-trim-footer-hint">空格播放 / 暂停 · 原视频保留不变</span><button type="button" onClick={onClose}>取消</button><button type="button" className="is-primary" disabled={!ready || durationMs <= 0 || endMs - startMs < minimum} onClick={() => onConfirm(Math.round(startMs), Math.round(endMs))}>确认剪辑</button></footer>
    </section>
  </div>
}

/** 截帧弹窗：按播放头选一个时间点，确认后把它存成图片容器，不改动原视频。 */
export function VideoFrameDialog({ sessionId, designPath, node, busy = false, onClose, onConfirm }: {
  sessionId: string
  designPath: string
  node: VideoCanvasNode
  busy?: boolean
  onClose(): void
  onConfirm(timeMs: number): void
}) {
  const url = useVideoUrl(sessionId, node.source ? `${designPath}/${node.source}` : undefined)
  const preview = useRef<HTMLVideoElement>(null)
  const dialog = useRef<HTMLElement>(null)
  const drag = useRef<TimelineDrag | null>(null)
  const [durationMs, setDurationMs] = useState(node.durationMs ?? 0)
  const [currentMs, setCurrentMs] = useState(node.trimStartMs ?? 0)
  const [playing, setPlaying] = useState(false)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [zoom, setZoom] = useState(1)
  const [frames, setFrames] = useState<string[]>([])
  const count = 8 * zoom
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    dialog.current?.focus()
    return () => { if (previous?.isConnected) previous.focus() }
  }, [])
  useEffect(() => {
    let active = true
    if (url && ready && durationMs > 0) void captureFrames(url, durationMs / 1000, count).then(value => { if (active) setFrames(value) }).catch(() => { if (active) setFrames([]) })
    return () => { active = false }
  }, [count, durationMs, ready, url])
  const seek = (milliseconds: number) => {
    const next = clamp(milliseconds, 0, durationMs)
    setCurrentMs(next)
    if (preview.current) { preview.current.pause(); preview.current.currentTime = next / 1000 }
  }
  const togglePlayback = () => {
    const video = preview.current
    if (!video || !ready) return
    if (!video.paused) { video.pause(); return }
    setError('')
    video.muted = false
    video.defaultMuted = false
    video.volume = 1
    if (video.currentTime * 1000 >= durationMs) { video.currentTime = 0; setCurrentMs(0) }
    void video.play().catch(() => { setError('预览播放失败，请重试'); setPlaying(false) })
  }
  const range = Math.max(1, durationMs)
  return <div className="video-trim-backdrop" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section ref={dialog} tabIndex={-1} className="video-trim-dialog video-clip-dialog" role="dialog" aria-modal="true" aria-labelledby="video-frame-title" aria-describedby="video-frame-hint" onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => timelineDialogKeyDown(event, dialog.current, onClose, togglePlayback)}>
      <header><div><h2 id="video-frame-title">截帧</h2><p id="video-frame-hint">拖动时间轴选择画面，确认后存为图片容器</p></div><button type="button" aria-label="关闭截帧" onClick={onClose}>×</button></header>
      <div className="video-trim-preview">
        {url ? <video ref={preview} src={url} playsInline preload="metadata" onLoadedMetadata={event => {
          const actual = Math.round(event.currentTarget.duration * 1000)
          if (!Number.isFinite(actual) || actual <= 0) { setError('无法读取视频时长'); return }
          const start = clamp(node.trimStartMs ?? 0, 0, Math.max(0, actual - 50))
          setDurationMs(actual); setCurrentMs(start); setReady(true); setError('')
          event.currentTarget.currentTime = start / 1000
        }} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} onError={() => { setReady(false); setPlaying(false); setError('视频加载失败，请关闭后重试') }} onTimeUpdate={event => {
          const video = event.currentTarget, time = video.currentTime * 1000
          if (!video.paused && time >= durationMs) { video.pause(); video.currentTime = durationMs / 1000; setCurrentMs(durationMs) }
          else setCurrentMs(time)
        }} /> : <div className="video-trim-unavailable">正在加载视频…</div>}
      </div>
      <div className="video-trim-controls">
        <button type="button" className="video-trim-play" aria-label={playing ? '暂停视频' : '播放视频'} title={playing ? '暂停' : '播放'} disabled={!ready} onClick={togglePlayback}><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">{playing ? <><rect x="6" y="4" width="4" height="16" rx="1" /><rect x="14" y="4" width="4" height="16" rx="1" /></> : <path d="M8 4.5v15l12-7.5z" />}</svg></button>
        <span className="video-trim-time">{formatVideoTime(currentMs)} / {formatVideoTime(durationMs)}</span>
        <div className="video-trim-zoom"><button type="button" aria-label="缩小时间轴" disabled={zoom === 1} onClick={() => setZoom(value => Math.max(1, value - 1))}>−</button><span>{zoom}×</span><button type="button" aria-label="放大时间轴" disabled={zoom === 4} onClick={() => setZoom(value => Math.min(4, value + 1))}>＋</button></div>
      </div>
      <div className="video-trim-scroll">
        <div className="video-trim-timeline" style={{ width: `${zoom * 100}%` }} {...timelineTrackProps({ durationMs, ready, onSeek: seek })}>
          <div className="video-trim-ruler" aria-hidden="true">{Array.from({ length: 5 * zoom + 1 }, (_, index) => <span key={index} style={{ left: `${index / (5 * zoom) * 100}%` }}>{formatVideoTime(durationMs * index / (5 * zoom))}</span>)}</div>
          <div className="video-trim-frames">{Array.from({ length: count }, (_, index) => frames[index] ? <img key={index} src={frames[index]} alt="" draggable={false} /> : <span key={index} />)}</div>
          <div className="video-trim-playhead" style={{ left: `${currentMs / range * 100}%` }} {...timelineSliderProps({ label: '截图时间', value: currentMs, from: 0, to: durationMs, durationMs, ready, drag, onUpdate: seek })} />
        </div>
      </div>
      {error && <p className="video-trim-error" role="alert">{error}</p>}
      <footer><span className="video-trim-footer-hint">空格播放 / 暂停 · 只新增图片，原视频保留不变</span><button type="button" onClick={onClose}>取消</button><button type="button" className="is-primary" disabled={!ready || durationMs <= 0 || busy} onClick={() => onConfirm(Math.round(currentMs))}>{busy ? '截帧中…' : '截帧'}</button></footer>
    </section>
  </div>
}

/** 视频预览弹窗：按容器当前的时间轴、裁剪、调色、水印和字幕播放，只读展示，不改动节点。 */
export function VideoPreviewDialog({ sessionId, designPath, node, onClose }: {
  sessionId: string
  designPath: string
  node: VideoCanvasNode
  onClose(): void
}) {
  const dialog = useRef<HTMLElement>(null)
  const imageSequence = Boolean(node.clips?.length)
  const canvas = imageSequence ? videoSequenceCanvas(node) : node
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    dialog.current?.focus()
    return () => { if (previous?.isConnected) previous.focus() }
  }, [])
  const togglePlayback = () => {
    const video = dialog.current?.querySelector('video')
    if (video) {
      if (video.paused) void video.play().catch(() => {})
      else video.pause()
      return
    }
    dialog.current?.querySelector<HTMLButtonElement>('.design-video-timeline-controls button')?.click()
  }
  return <div className="video-trim-backdrop" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section ref={dialog} tabIndex={-1} className={`video-trim-dialog video-preview-dialog${imageSequence ? ' is-image-sequence' : ''}`} role="dialog" aria-modal="true" aria-labelledby="video-preview-title" aria-describedby="video-preview-hint" style={{ '--preview-aspect': String(canvas.width / canvas.height || 16 / 9), '--control-border-width': '1px' } as CSSProperties} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => timelineDialogKeyDown(event, dialog.current, onClose, togglePlayback)}>
      <header><div><h2 id="video-preview-title">{imageSequence ? '预览 GIF' : '预览视频'}</h2><p id="video-preview-hint">{imageSequence ? `${node.clips!.length} 帧 · ${canvas.width} × ${canvas.height} px · 按导出画幅播放，原图不变` : '按容器当前效果播放，不修改原视频'}</p></div><button type="button" aria-label="关闭预览" onClick={onClose}>×</button></header>
      <div className={`video-preview-stage${imageSequence ? ' is-image-sequence' : ''}`}>
        <VideoNodeContent sessionId={sessionId} designPath={designPath} path={node.source ? `${designPath}/${node.source}` : undefined} node={node} immersive />
      </div>
    </section>
  </div>
}

export function VideoPromptComposer({ sessionId, node, models = [], disabled, frameOptions = [], textOptions = [], mediaOptions = [], onSubmit, onAspectRatioChange }: { sessionId: string; node: VideoCanvasNode; models?: ModelListing[]; disabled?: boolean; frameOptions?: VideoFrameOption[]; textOptions?: VideoTextOption[]; mediaOptions?: VideoMediaOption[]; onSubmit?(prompt: string, parameters: VideoGenerationParameters, generation?: VideoGenerationRequest): Promise<void> | void; onAspectRatioChange?(aspectRatio: string): Promise<void> | void }) {
  const [prompt, setPrompt] = useState('')
  const [selectedTexts, setSelectedTexts] = useState<VideoTextOption[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [framePicker, setFramePicker] = useState<'material' | 'first_frame' | 'last_frame'>()
  const [materialError, setMaterialError] = useState('')
  const promptInput = useRef<HTMLTextAreaElement>(null)
  const focusPromptAfterPicker = useRef(false)
  const [firstFrameId, setFirstFrameId] = useState('')
  const [lastFrameId, setLastFrameId] = useState('')
  const [referenceIds, setReferenceIds] = useState<string[]>([])
  const [mediaIds, setMediaIds] = useState<string[]>([])
  const [videoReferenceId, setVideoReferenceId] = useState<string>()
  const [videoReferenceOptions, setVideoReferenceOptions] = useState<Record<string, { startSeconds?: string; invalidStart?: boolean; requireAudio?: boolean }>>({})
  const [seed, setSeed] = useState<string>()
  const [inheritParameters, setInheritParameters] = useState(true)
  const settingsPanel = useRef<HTMLElement>(null)
  const settingsTrigger = useRef<HTMLButtonElement>(null)
  const modelPanel = useRef<HTMLElement>(null)
  const modelTrigger = useRef<HTMLButtonElement>(null)
  const [preferredGenerationMode, setGenerationMode] = useState<ComposerMode>('text')
  const [aspectRatio, setAspectRatio] = useState('')
  const [resolution, setResolution] = useState('')
  const [duration, setDuration] = useState('')
  const [generateAudio, setGenerateAudio] = useState<boolean>()
  const [modelId, setModelId] = useState(node.parameters?.model ?? '')
  const videoModels = useMemo(() => models.filter(model => model.kind === 'video' && model.ready), [models])
  const videoModel = useMemo(() => videoModels.find(model => model.id === modelId || model.model === modelId) ?? (modelId ? undefined : videoModels[0]), [modelId, videoModels])
  const canChooseModel = videoModels.length > 1 || (!videoModel && videoModels.length > 0)
  // 配了什么就说什么：目录里一个视频模型都没有时不摆模型入口，也不写「默认视频模型」占位
  const videoModelName = videoModel?.display_name ?? node.parameters?.model ?? ''
  const availableModes = useMemo(() => new Set(videoModel?.video_config?.modes ?? []), [videoModel])
  const preferredMode = availableModes.has(COMPOSER_VIDEO_MODES[preferredGenerationMode]) ? preferredGenerationMode : defaultComposerMode(videoModel)
  const isKeyframeMode = preferredMode === 'first' || preferredMode === 'last' || preferredMode === 'first-last'
  const generationMode = isKeyframeMode && firstFrameId && !lastFrameId && availableModes.has('image_to_video') ? 'first' : isKeyframeMode && lastFrameId && !firstFrameId && availableModes.has('last_frame_to_video') ? 'last' : isKeyframeMode && firstFrameId && lastFrameId && availableModes.has('first_last_to_video') ? 'first-last' : preferredMode
  const videoMode = COMPOSER_VIDEO_MODES[generationMode]
  const imageComposerMode = (['reference', 'first', 'last', 'first-last'] as const).find(mode => {
    const spec = videoModel?.video_config?.reference_modes?.find(spec => spec.mode === COMPOSER_VIDEO_MODES[mode])
    return availableModes.has(COMPOSER_VIDEO_MODES[mode]) && (mode !== 'reference' || !spec || [...spec.required_roles, ...spec.optional_roles].includes('reference_image'))
  })
  const frameTabMode = (['first-last', 'first', 'last'] as const).find(mode => availableModes.has(COMPOSER_VIDEO_MODES[mode]))
  const tabModes: ComposerMode[] = [...availableModes.has('reference_image_to_video') ? ['reference' as const] : [], ...frameTabMode ? [frameTabMode] : []]
  const modeDefaults = videoModel?.video_config?.defaults?.[videoMode]
  const isAgnes = /^agnes-video-2\.5(?:-flash)?(?:@|$)/.test(videoModel?.model ?? '')
  const parameterContext = { ...modeDefaults, ...(inheritParameters && node.parameters?.resolution ? { resolution: node.parameters.resolution } : {}), ...(inheritParameters && node.parameters?.aspectRatio ? { aspect_ratio: node.parameters.aspectRatio } : {}), ...(resolution ? { resolution } : {}), ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}) }
  const ratioValues = stringChoices(videoParameterConstraint(videoModel, videoMode, 'aspect_ratio', parameterContext)?.choices)
  const resolutionValues = stringChoices(videoParameterConstraint(videoModel, videoMode, 'resolution', parameterContext)?.choices)
  const inherited = useMemo(() => ({
    aspectRatio: inheritParameters ? node.parameters?.aspectRatio ?? '' : '',
    resolution: inheritParameters ? node.parameters?.resolution ?? '' : '',
    duration: inheritParameters && (!node.empty || node.parameters?.model) ? node.parameters?.durationSeconds ?? (node.durationMs ? node.durationMs / 1000 : undefined) : undefined,
  }), [inheritParameters, node.durationMs, node.empty, node.parameters])
  const supportsAudio = videoModel?.video_config?.params.some(parameter => parameter.name === 'generate_audio' && parameter.type === 'boolean') ?? false
  const selectedAudio = generateAudio ?? (inheritParameters ? node.parameters?.generateAudio : undefined) ?? (modeDefaults?.generate_audio === true)
  const defaultAspectRatio = isAgnes ? '16:9' : typeof modeDefaults?.aspect_ratio === 'string' ? modeDefaults.aspect_ratio : ''
  const selectedAspectRatioValue = ratioValues.includes(aspectRatio) ? aspectRatio : ratioValues.includes(inherited.aspectRatio) ? inherited.aspectRatio : ratioValues.includes(defaultAspectRatio) ? defaultAspectRatio : ratioValues[0] ?? ''
  const selectedAspectRatio = selectedAspectRatioValue === 'adaptive' ? '自适应' : selectedAspectRatioValue || '不可用'
  const defaultResolution = typeof modeDefaults?.resolution === 'string' ? modeDefaults.resolution : ''
  const selectedResolution = resolutionValues.includes(resolution) ? resolution : resolutionValues.includes(inherited.resolution) ? inherited.resolution : resolutionValues.includes(defaultResolution) ? defaultResolution : resolutionValues[0] ?? ''
  useEffect(() => {
    if (!settingsOpen) return
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target || settingsPanel.current?.contains(target) || settingsTrigger.current?.contains(target) || target instanceof Element && target.closest('.design-video-model')) return
      setSettingsOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside, true)
    return () => document.removeEventListener('pointerdown', closeOutside, true)
  }, [settingsOpen])
  useEffect(() => {
    if (!modelOpen) return
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target || modelPanel.current?.contains(target) || modelTrigger.current?.contains(target)) return
      setModelOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside, true)
    return () => document.removeEventListener('pointerdown', closeOutside, true)
  }, [modelOpen])
  const selectedContext = { ...parameterContext, aspect_ratio: selectedAspectRatioValue, resolution: selectedResolution, ...(supportsAudio ? { generate_audio: selectedAudio } : {}) }
  const durationConstraint = videoParameterConstraint(videoModel, videoMode, 'duration_seconds', selectedContext)
  const seedDefinition = videoModel?.video_config?.params.find(parameter => parameter.name === 'seed' && parameter.type === 'integer')
  const seedConstraint = videoParameterConstraint(videoModel, videoMode, 'seed', selectedContext)
  const seedValue = seed ?? (inheritParameters && node.parameters?.seed !== undefined ? String(node.parameters.seed) : typeof modeDefaults?.seed === 'number' ? String(modeDefaults.seed) : '')
  const seedNumber = seedValue.trim() ? Number(seedValue) : undefined
  const seedError = seedDefinition && seedNumber !== undefined && (!seedConstraint || !videoParameterAllowed(seedNumber, seedDefinition, seedConstraint)) ? '随机种子必须符合当前模型的整数范围。' : ''
  const durationValues = durationConstraint ? Array.from({ length: MAX_VIDEO_DURATION_SECONDS }, (_, index) => index + 1).filter(value => videoParameterAllowed(value, { type: 'integer' }, durationConstraint)) : [1]
  const durationMin = durationValues[0] ?? 1
  const durationMax = durationValues.at(-1) ?? durationMin
  const durationStep = durationConstraint?.step ?? 1
  const configuredDuration = isAgnes && durationValues.includes(5) ? 5 : typeof modeDefaults?.duration_seconds === 'number' ? modeDefaults.duration_seconds : durationMin
  const inheritedDuration = Number(inherited.duration)
  const defaultDuration = Number.isFinite(inheritedDuration) && inheritedDuration > 0 ? inheritedDuration : configuredDuration
  const requestedDuration = clamp(Number(duration || defaultDuration), durationMin, durationMax)
  const selectedDuration = durationValues.reduce((nearest, value) => Math.abs(value - requestedDuration) < Math.abs(nearest - requestedDuration) ? value : nearest, durationMin)
  const durationIndex = durationValues.indexOf(selectedDuration)
  const promptMaxCharacters = videoModel?.video_config?.prompt_max_characters ?? 2000
  const generationPrompt = videoPromptWithTexts(prompt, selectedTexts)
  const promptTooLong = generationPrompt.length > promptMaxCharacters
  const promptRules = videoModel?.video_config?.prompt_required_when
  const promptRequired = promptRules ? promptRules.some(condition => videoConditionMatches(condition, videoMode, { aspect_ratio: selectedAspectRatioValue, resolution: selectedResolution, duration_seconds: selectedDuration, ...(supportsAudio ? { generate_audio: selectedAudio } : {}) })) : true
  const promptReady = Boolean(generationPrompt) || !promptRequired
  const referenceSpec = videoModel?.video_config?.reference_modes?.find(spec => spec.mode === videoMode)
  const supportsReferenceRole = (role: string) => !referenceSpec || [...referenceSpec.required_roles, ...referenceSpec.optional_roles].includes(role)
  const isAgnesFlash = /^agnes-video-2\.5-flash(?:@|$)/.test(videoModel?.model ?? '')
  const maxReferences = supportsReferenceRole('reference_image') ? Math.min(isAgnesFlash ? 5 : MAX_VIDEO_REFERENCES, videoModel?.video_config?.references?.find(reference => reference.role === 'reference_image')?.max_count ?? 9) : 0
  const mediaSpecs = (videoModel?.video_config?.references ?? []).filter(spec => (spec.role === 'reference_audio' || spec.role === 'reference_video') && spec.max_count > 0 && supportsReferenceRole(spec.role) && !(isAgnesFlash && spec.role === 'reference_video')).map(spec => isAgnesFlash && spec.role === 'reference_audio' ? { ...spec, max_count: Math.min(3, spec.max_count) } : spec)
  const supportsVideoReferenceOptions = isAgnes && mediaSpecs.some(spec => spec.role === 'reference_video')
  const selectedMedia = mediaIds.flatMap(id => mediaOptions.find(option => option.id === id) ?? [])
  const referenceCount = referenceIds.filter(id => frameOptions.some(option => option.id === id)).length + selectedMedia.length
  const mediaAllowed = selectedMedia.every(option => mediaSpecs.some(spec => spec.role === option.role && selectedMedia.filter(item => item.role === option.role).length <= spec.max_count))
  const firstFrame = frameOptions.find(option => option.id === firstFrameId)
  const lastFrame = frameOptions.find(option => option.id === lastFrameId)
  const referenceFrames = referenceIds.flatMap(id => frameOptions.find(option => option.id === id) ?? [])
  const requiredFrameSlots = generationMode === 'first-last' ? ['first_frame', 'last_frame'] as const : generationMode === 'first' ? ['first_frame'] as const : generationMode === 'last' ? ['last_frame'] as const : []
  const frameSlots = isKeyframeMode && availableModes.has('first_last_to_video') ? ['first_frame', 'last_frame'] as const : requiredFrameSlots
  const referenceRoles = [...referenceFrames.map(() => 'reference_image'), ...selectedMedia.map(option => option.role)]
  const referencesReady = referenceCount > 0 && referenceCount <= MAX_VIDEO_REFERENCES && referenceFrames.length <= maxReferences && mediaAllowed && (referenceSpec?.required_roles.every(role => referenceRoles.includes(role)) ?? true)
  const framesReady = availableModes.has(videoMode) && (!durationConstraint || durationValues.length > 0) && (requiredFrameSlots.length ? requiredFrameSlots.every(role => role === 'first_frame' ? firstFrame : lastFrame) : generationMode === 'reference' ? referencesReady : true)
  const generation: VideoGenerationRequest = { mode: videoMode, references: generationMode === 'reference' ? [...referenceFrames.map(frame => ({ role: 'reference_image' as const, sourcePath: frame.sourcePath })), ...selectedMedia.map(option => {
    const options = supportsVideoReferenceOptions && option.role === 'reference_video' ? videoReferenceOptions[option.id] : undefined
    return { role: option.role, sourcePath: option.sourcePath, ...(options?.startSeconds?.trim() ? { startSeconds: Number(options.startSeconds) } : {}), ...(options?.requireAudio === undefined ? {} : { requireAudio: options.requireAudio }) }
  })] : requiredFrameSlots.flatMap(role => {
    const frame = role === 'first_frame' ? firstFrame : lastFrame
    return frame ? [{ role, sourcePath: frame.sourcePath }] : []
  }) }
  const scriptReferences = scriptReferenceBindings(selectedTexts, frameOptions)
  const scriptTiming = scriptGenerationDuration(selectedTexts)
  const timingError = scriptTiming.error ?? (scriptTiming.duration !== undefined && !durationConstraint ? '当前模型未公开可确认的时长参数，无法按脚本时长提交。' : scriptTiming.duration !== undefined && scriptTiming.duration !== selectedDuration ? `脚本要求 ${scriptTiming.duration} 秒，当前请求为 ${selectedDuration} 秒；请选择匹配的合法时长或先修订任务计划。` : '')
  const referenceErrors = scriptReferenceErrors(scriptReferences, videoMode, generation.references)
  const mediaError = generationMode === 'reference' && !mediaAllowed ? '所选音视频参考不符合当前模型的类型或数量限制，请移除不兼容素材或切换模型。' : ''
  const videoReferenceErrors = supportsVideoReferenceOptions && generationMode === 'reference' ? selectedMedia.flatMap(option => {
    const value = option.role === 'reference_video' ? videoReferenceOptions[option.id]?.startSeconds?.trim() : undefined
    return videoReferenceOptions[option.id]?.invalidStart || value && (!Number.isFinite(Number(value)) || Number(value) < 0) ? [`参考视频「${option.title}」的起点必须为非负秒数。`] : []
  }) : []
  const scriptErrors = [...referenceErrors, ...(timingError ? [timingError] : []), ...(seedError ? [seedError] : []), ...(mediaError ? [mediaError] : []), ...videoReferenceErrors]
  const matchScriptReferences = () => {
    if (scriptReferences.errors.length) { setMaterialError(scriptReferences.errors.join('；')); return }
    const bindings = scriptReferences.bindings
    const starts = bindings.filter(binding => binding.role === 'first_frame')
    const ends = bindings.filter(binding => binding.role === 'last_frame')
    const assets = bindings.filter(binding => binding.role === 'reference_image')
    let mode: ComposerMode | undefined
    if (!assets.length && starts.length === 1 && ends.length === 1 && availableModes.has('first_last_to_video')) mode = 'first-last'
    else if (!assets.length && starts.length === 1 && !ends.length && availableModes.has('image_to_video')) mode = 'first'
    else if (!assets.length && !starts.length && ends.length === 1 && availableModes.has('last_frame_to_video')) mode = 'last'
    else if (bindings.length && availableModes.has('reference_image_to_video')) mode = 'reference'
    const ids = [...new Set(bindings.map(binding => binding.image.id))]
    if (!mode || mode === 'reference' && ids.length > maxReferences) { setMaterialError('当前模型无法完整挂载脚本要求的参考图，请调整模型或明确修订脚本绑定。'); return }
    if (scriptTiming.duration !== undefined) {
      const constraint = videoParameterConstraint(videoModel, COMPOSER_VIDEO_MODES[mode], 'duration_seconds', selectedContext)
      if (!constraint || !videoParameterAllowed(scriptTiming.duration, { type: 'integer' }, constraint)) { setMaterialError('当前模型或生成方式不支持脚本要求的时长，请先修订任务计划。'); return }
      setDuration(String(scriptTiming.duration))
    }
    setGenerationMode(mode)
    setReferenceIds(mode === 'reference' ? ids : [])
    setFirstFrameId(mode === 'first' || mode === 'first-last' ? starts[0]!.image.id : '')
    setLastFrameId(mode === 'last' || mode === 'first-last' ? ends[0]!.image.id : '')
    setAspectRatio('')
    setMaterialError('')
  }
  const copyNodeId = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) void navigator.clipboard.writeText(node.id).catch(() => {})
  }
  const changePicker = (picker: NonNullable<typeof framePicker>, open: boolean) => {
    setFramePicker(current => open ? picker : current === picker ? undefined : current)
    if (open) {
      focusPromptAfterPicker.current = false
      setMaterialError('')
      setSettingsOpen(false)
      setModelOpen(false)
      setVideoReferenceId(undefined)
    }
  }
  const removeMedia = (id: string) => {
    setMediaIds(ids => ids.filter(value => value !== id))
    setVideoReferenceOptions(options => { const next = { ...options }; delete next[id]; return next })
    setVideoReferenceId(current => current === id ? undefined : current)
  }
  const pickerImageMode = generationMode === 'text' ? imageComposerMode : generationMode
  // 已经选好画面素材时换模型保留当前生成方式和素材（否则用户得重挑一遍）；没有素材时回到新模型的默认方式。
  const selectVideoModel = (model: ModelListing) => {
    const keepFrames = Boolean(firstFrameId || lastFrameId || referenceIds.length || mediaIds.length) && (model.video_config?.modes ?? []).includes(videoMode)
    setModelId(model.id)
    setInheritParameters(model.id === node.parameters?.model || model.model === node.parameters?.model)
    setSeed(undefined)
    setVideoReferenceId(undefined)
    if (!keepFrames) {
      setGenerationMode(defaultComposerMode(model))
      setFirstFrameId('')
      setLastFrameId('')
      setReferenceIds([])
      setMediaIds([])
      setVideoReferenceOptions({})
    }
    setAspectRatio('')
    setResolution('')
    setDuration('')
    setGenerateAudio(undefined)
    setFramePicker(undefined)
    setModelOpen(false)
  }
  const selectImage = (option: VideoFrameOption) => {
    if (!pickerImageMode) return
    if (generationMode !== pickerImageMode) { setGenerationMode(pickerImageMode); setAspectRatio('') }
    if (framePicker === 'first_frame') setFirstFrameId(id => id === option.id ? '' : option.id)
    else if (framePicker === 'last_frame') setLastFrameId(id => id === option.id ? '' : option.id)
    else if (pickerImageMode === 'first' || pickerImageMode === 'first-last' && !firstFrame) setFirstFrameId(option.id)
    else if (pickerImageMode === 'last' || pickerImageMode === 'first-last') setLastFrameId(option.id)
    else setReferenceIds(ids => ids.includes(option.id) ? ids.filter(id => id !== option.id) : ids.length < maxReferences ? [...ids, option.id] : ids)
    setFramePicker(undefined)
  }
  const selectMode = (mode: ComposerMode) => {
    setGenerationMode(mode)
    setAspectRatio('')
    setFramePicker(undefined)
    setMaterialError('')
  }
  const materialPicker = <PopoverContent align="start" sideOffset={8} collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }} className="design-video-frame-picker" finalFocus={() => focusPromptAfterPicker.current ? promptInput.current : true} aria-label={framePicker === 'material' ? '添加画布素材' : framePicker === 'first_frame' ? '选择首帧' : '选择尾帧'} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)')]
    const index = options.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : event.key === 'ArrowDown' ? (index + 1) % options.length : (index - 1 + options.length) % options.length
    options[next]?.focus()
  }}>
    <header className="design-video-material-header"><strong>{framePicker === 'material' ? '添加画布素材' : framePicker === 'first_frame' ? '选择首帧' : '选择尾帧'}</strong><span>{framePicker === 'material' ? '文本作为脚本附件，图片用作参考' : '选择一张图片作为画面'}</span></header>
    {materialError && <p className="design-video-material-error" role="alert">{materialError}</p>}
    <div className="design-video-material-list" role="listbox" aria-label={framePicker === 'material' ? '选择文本或图片容器' : '选择图片容器'} aria-multiselectable={framePicker === 'material' || undefined}>
      {framePicker === 'material' && <div role="group" aria-label="文本容器">
        <div className="design-video-material-heading"><span>文本</span><small>添加为脚本附件 · {textOptions.length}</small></div>
        {textOptions.length ? textOptions.map(option => {
          const label = textMaterialLabel(option)
          const selected = selectedTexts.some(text => text.id === option.id)
          return <button type="button" role="option" aria-label={label.title} aria-selected={selected} key={option.id} disabled={disabled || submitting || !option.content.trim()} title={`${label.title}\n${option.content}`} onClick={() => {
            const next = selected ? selectedTexts.filter(text => text.id !== option.id) : [...selectedTexts, { ...option }]
            const length = videoPromptWithTexts(prompt, next).length
            if (!selected && length > promptMaxCharacters) { setMaterialError(`添加后共 ${length} 字，超过当前模型 ${promptMaxCharacters} 字上限，请先精简脚本或补充说明。`); return }
            focusPromptAfterPicker.current = true
            setSelectedTexts(next)
            const timing = scriptGenerationDuration(next)
            if (timing.duration !== undefined && durationValues.includes(timing.duration)) setDuration(String(timing.duration))
            setMaterialError('')
            setFramePicker(undefined)
            promptInput.current?.focus({ preventScroll: true })
          }}><span className="design-video-material-thumb"><MaterialIcon /></span><span className="design-video-material-copy"><strong>{label.title}</strong><small>{label.preview}</small></span><svg className="design-video-material-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 8 3 3 7-7" /></svg></button>
        }) : <p className="design-video-material-empty">画布中暂无可用文本</p>}
      </div>}
      <div role="group" aria-label="图片容器">
        <div className="design-video-material-heading"><span>图片</span><small>作为画面参考 · {frameOptions.length}</small></div>
        {framePicker === 'material' && !imageComposerMode && <p className="design-video-material-empty">当前模型不支持图片生成视频</p>}
        {frameOptions.length ? frameOptions.map(option => <button type="button" role="option" aria-label={option.title} title={option.title} aria-selected={framePicker === 'first_frame' ? firstFrameId === option.id : framePicker === 'last_frame' ? lastFrameId === option.id : generationMode === 'reference' ? referenceIds.includes(option.id) : firstFrameId === option.id || lastFrameId === option.id} key={option.id} disabled={disabled || submitting || !pickerImageMode || pickerImageMode === 'reference' && (referenceFrames.length >= maxReferences || referenceCount >= MAX_VIDEO_REFERENCES) && !referenceIds.includes(option.id)} onClick={() => selectImage(option)}><MaterialThumb sessionId={sessionId} sourcePath={option.sourcePath} /><span className="design-video-material-copy"><strong>{option.title}</strong></span><svg className="design-video-material-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 8 3 3 7-7" /></svg></button>) : <p className="design-video-material-empty">画布中暂无可用图片</p>}
      </div>
      {(generationMode === 'reference' ? mediaSpecs : []).map(spec => {
        const role = spec.role as VideoMediaOption['role']
        const options = mediaOptions.filter(option => option.role === role)
        const count = selectedMedia.filter(option => option.role === role).length
        return <div role="group" aria-label={MEDIA_ROLE_LABELS[role]} key={role}>
          <div className="design-video-material-heading"><span>{MEDIA_ROLE_LABELS[role]}</span><small>{count} / {spec.max_count}</small></div>
          {options.length ? options.map(option => <button type="button" role="option" key={option.id} aria-label={option.title} aria-selected={mediaIds.includes(option.id)} disabled={disabled || submitting || !mediaIds.includes(option.id) && (count >= spec.max_count || referenceCount >= MAX_VIDEO_REFERENCES)} onClick={() => { if (mediaIds.includes(option.id)) removeMedia(option.id); else setMediaIds(ids => [...ids, option.id]); setFramePicker(undefined) }}><span className="design-video-material-thumb">{role === 'reference_audio' ? '音频' : '视频'}</span><span className="design-video-material-copy"><strong>{option.title}</strong></span></button>) : <p className="design-video-material-empty">画布中暂无可用{role === 'reference_audio' ? '音频' : '视频'}</p>}
        </div>
      })}
    </div>
  </PopoverContent>
  const addMaterial = <Popover open={framePicker === 'material'} onOpenChange={open => changePicker('material', open)}>
    <PopoverTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="design-video-add composer-tool composer-attachment" aria-label="添加参考素材" title={mediaSpecs.length && generationMode === 'reference' ? '选择画布中的文本、图片、音频或视频容器' : '选择画布中的文本或图片容器'} disabled={disabled || submitting} />}><HugeiconsIcon icon={PlusSignIcon} size={14} strokeWidth={1.8} className="composer-attachment-icon" aria-hidden="true" /></PopoverTrigger>
    {framePicker === 'material' && materialPicker}
  </Popover>
  return <div className="conversation-composer" data-canvas-layout><form className={'composer-frame design-video-composer' + (expanded ? ' is-expanded' : '')} aria-label="重新生成视频" onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => {
    if (event.key === 'Escape' && framePicker) { event.preventDefault(); event.stopPropagation(); setFramePicker(undefined) }
  }} onSubmit={event => {
    event.preventDefault()
    if (!promptReady || promptTooLong || scriptErrors.length || !onSubmit || submitting || disabled || !videoModel || !framesReady) return
    setSubmitting(true)
    const parameters: VideoGenerationParameters = {
      ...(videoModel ? { model: videoModel.id } : {}),
      ...(selectedAspectRatioValue ? { aspectRatio: selectedAspectRatioValue } : {}),
      ...(selectedResolution ? { resolution: selectedResolution } : {}),
      ...(durationConstraint ? { durationSeconds: selectedDuration } : {}),
      ...(supportsAudio ? { generateAudio: selectedAudio } : {}),
      ...(seedDefinition && seedNumber !== undefined ? { seed: seedNumber } : {}),
    }
    void Promise.resolve().then(() => onSubmit(generationPrompt, parameters, generation)).then(() => { setPrompt(''); setSelectedTexts([]) }).catch(() => {}).finally(() => setSubmitting(false))
  }}>
    <div className="design-video-composer-body">
      <div className={'design-video-frame-slots' + (generationMode === 'text' ? ' is-text-mode' : '')}>
        {addMaterial}
        {frameSlots.map(role => {
          const label = role === 'first_frame' ? '首帧' : '尾帧'
          const selected = role === 'first_frame' ? firstFrame : lastFrame
          return <Popover key={role} open={framePicker === role} onOpenChange={open => changePicker(role, open)}><PopoverTrigger render={<button type="button" className={'design-video-frame-slot' + (selected ? ' has-frame' : '')} aria-label={`配置${label}`} title={selected?.title} disabled={disabled || submitting} />}>{selected ? <FrameThumb sessionId={sessionId} sourcePath={selected.sourcePath} /> : <span>＋</span>}<small>{label}</small></PopoverTrigger>{framePicker === role && materialPicker}</Popover>
        })}
        {generationMode === 'reference' && selectedMedia.map(option => {
          const options = videoReferenceOptions[option.id]
          return <span className="design-video-text-attachment" key={option.id}>
            {supportsVideoReferenceOptions && option.role === 'reference_video' ? <Popover open={videoReferenceId === option.id} onOpenChange={open => { setVideoReferenceId(open ? option.id : undefined); if (open) { setSettingsOpen(false); setModelOpen(false); setFramePicker(undefined) } }}>
              <PopoverTrigger render={<button type="button" className="design-video-reference-trigger" aria-label={`配置参考视频 ${option.title}`} title="设置参考起点与声音" disabled={disabled || submitting} />}><span>参考视频 · {option.title}</span><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true"><path d="m5 6 3 3 3-3" /></svg></PopoverTrigger>
              {videoReferenceId === option.id && <PopoverContent align="start" sideOffset={8} className="design-video-reference-settings" aria-label={`参考视频设置 ${option.title}`} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation() }}>
                <label><span>起点（秒）</span><input type="number" min={0} step="any" placeholder="默认" aria-label={`参考起点 ${option.title}`} value={options?.startSeconds ?? ''} aria-invalid={Boolean(options?.invalidStart || options?.startSeconds?.trim() && (!Number.isFinite(Number(options.startSeconds)) || Number(options.startSeconds) < 0))} disabled={disabled || submitting} onChange={event => setVideoReferenceOptions(values => ({ ...values, [option.id]: { ...values[option.id], startSeconds: event.target.value, invalidStart: event.target.validity.badInput } }))} /></label>
                <div><span>参考声音</span><Select value={options?.requireAudio === undefined ? 'default' : String(options.requireAudio)} disabled={disabled || submitting} onValueChange={value => { if (value !== null) setVideoReferenceOptions(values => ({ ...values, [option.id]: { ...values[option.id], requireAudio: value === 'default' ? undefined : value === 'true' } })) }}>
                  <SelectTrigger className="canvas-select-trigger" size="sm" aria-label={`参考声音 ${option.title}`}><SelectValue>{options?.requireAudio === undefined ? '默认' : options.requireAudio ? '使用' : '不使用'}</SelectValue></SelectTrigger>
                  <SelectContent className="canvas-select-menu design-video-reference-menu" positionerClassName="canvas-select-positioner" align="start" alignItemWithTrigger={false} sideOffset={5} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}><SelectItem className="canvas-select-item" value="default">默认</SelectItem><SelectItem className="canvas-select-item" value="true">使用</SelectItem><SelectItem className="canvas-select-item" value="false">不使用</SelectItem></SelectContent>
                </Select></div>
              </PopoverContent>}
            </Popover> : <span>{MEDIA_ROLE_LABELS[option.role]} · {option.title}</span>}
            <button type="button" aria-label={`移除${MEDIA_ROLE_LABELS[option.role]} ${option.title}`} disabled={disabled || submitting} onClick={() => removeMedia(option.id)}>×</button>
          </span>
        })}
        {generationMode === 'reference' && referenceFrames.map(frame => <button type="button" className="design-video-frame-slot has-frame" aria-label={`移除参考图 ${frame.title}`} title={frame.title} key={frame.id} disabled={disabled || submitting} onClick={() => setReferenceIds(ids => ids.filter(id => id !== frame.id))}><FrameThumb sessionId={sessionId} sourcePath={frame.sourcePath} /></button>)}
        {selectedTexts.map(text => {
          const label = textMaterialLabel(text)
          return <span className="design-video-text-attachment" key={text.id} title={`${label.title}\n${text.content}`}>
            <MaterialIcon /><span>{label.title}</span>
            <button type="button" aria-label={`移除文本附件 ${label.title}`} disabled={disabled || submitting} onClick={() => { setSelectedTexts(texts => texts.filter(item => item.id !== text.id)); setMaterialError('') }}><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg></button>
          </span>
        })}
      </div>
      <Button type="button" variant="ghost" size="icon-sm" className="design-video-expand" aria-label={expanded ? '收起输入框' : '展开输入框'} title={expanded ? '收起输入框' : '展开输入框'} onClick={() => setExpanded(value => !value)}>
        <HugeiconsIcon icon={expanded ? Minimize01Icon : Maximize01Icon} size={14} strokeWidth={1.6} aria-hidden="true" />
      </Button>
      <textarea ref={promptInput} aria-label="视频生成描述" maxLength={promptMaxCharacters} rows={6} placeholder={selectedTexts.length ? '补充说明（可选），如画面风格、镜头运动…' : '描述视频内容，或通过＋添加脚本附件和图片…'} value={prompt} disabled={disabled || submitting} onChange={event => setPrompt(event.target.value)} onKeyDown={submitOnEnter} />
      <div className="design-video-composer-meta">
        <button type="button" onClick={copyNodeId}>复制ID</button>
        <span className="design-video-copy-icon" aria-hidden="true" />
        <span className="design-video-text-icon" aria-hidden="true">T</span>
        <span title="脚本附件与补充说明的总字数">{generationPrompt.length} / {promptMaxCharacters}</span>
      </div>
    </div>
    {scriptReferences.declared && <div className="design-video-reference-summary"><button type="button" disabled={disabled || submitting} onClick={matchScriptReferences}>按脚本匹配参考图</button><span>{referenceErrors.length ? '参考绑定待补齐' : `已核对 ${scriptReferences.bindings.length} 项参考绑定`}</span></div>}
    {(scriptErrors.length > 0 || materialError) && !framePicker && <p className="design-video-material-error" role="alert">{materialError || scriptErrors.join('；')}</p>}
    {promptTooLong && <p className="design-video-material-error" role="alert">脚本附件与补充说明共 {generationPrompt.length} 字，超过当前模型 {promptMaxCharacters} 字上限，请精简内容或移除附件。</p>}
    {modelOpen && canChooseModel && <section ref={modelPanel} className="design-video-model-picker-popover" role="dialog" aria-label="选择视频模型"><div className="design-video-model-options">{videoModels.map(model => {
      const active = videoModel?.id === model.id
      return <button type="button" key={model.id} className={active ? 'is-selected' : undefined} aria-pressed={active} onClick={() => selectVideoModel(model)}>{model.display_name}{active && MODEL_CHECK}</button>
    })}</div></section>}
    {settingsOpen && <section ref={settingsPanel} className="design-video-settings" role="dialog" aria-label="视频生成设置">
      {tabModes.length > 0 && <span className="design-video-settings-label">生成方式</span>}
      {tabModes.length > 0 && <SlidingTrack className="design-video-mode-tabs" role="tablist" aria-label="生成方式">
        {tabModes.map(mode => <button type="button" role="tab" aria-selected={generationMode === mode || mode === frameTabMode && isKeyframeMode} key={mode} disabled={disabled || submitting} onClick={() => selectMode(mode)}>{COMPOSER_MODE_LABELS[mode]}</button>)}
      </SlidingTrack>}
      {generationMode === 'reference' && <div className="design-video-reference-limits" aria-label="参考素材数量"><span>图片 {referenceFrames.length}/{maxReferences}</span>{mediaSpecs.map(spec => <span key={spec.role}>{spec.role === 'reference_audio' ? '音频' : '视频'} {selectedMedia.filter(option => option.role === spec.role).length}/{spec.max_count}</span>)}</div>}
      <span className="design-video-settings-label">比例</span>
      <div className="design-video-ratio-grid">
        {ratioValues.map(value => <button type="button" key={value} className={selectedAspectRatioValue === value ? 'is-selected' : undefined} aria-pressed={selectedAspectRatioValue === value} onClick={() => { setAspectRatio(value); void onAspectRatioChange?.(value) }}>
          <span className="design-video-ratio-preview" data-ratio={value === 'adaptive' ? '自适应' : value} aria-hidden="true" />
          <span>{value === 'adaptive' ? '自适应' : value}</span>
        </button>)}
        {!ratioValues.length && <span role="status">当前模型不支持此生成方式</span>}
      </div>
      {supportsAudio && <div className="design-video-resolution-options"><button type="button" role="switch" aria-label="生成音频" aria-checked={selectedAudio} className={selectedAudio ? 'is-selected' : undefined} onClick={() => setGenerateAudio(!selectedAudio)}>生成音频：{selectedAudio ? '开启' : '关闭'}</button></div>}
      <span className="design-video-settings-label">清晰度</span>
      <div className="design-video-resolution-options">
        {resolutionValues.map(value => <button type="button" key={value} className={selectedResolution === value ? 'is-selected' : undefined} aria-pressed={selectedResolution === value} onClick={() => setResolution(value)}>{value}</button>)}
      </div>
      <div className="design-video-duration-heading"><span className="design-video-settings-label">时长</span><div><button type="button" aria-label="减少视频时长" disabled={selectedDuration <= durationMin} onClick={() => setDuration(String(durationValues[Math.max(0, durationIndex - 1)] ?? durationMin))}>−</button><strong>{selectedDuration}</strong><small>s</small><button type="button" aria-label="增加视频时长" disabled={selectedDuration >= durationMax} onClick={() => setDuration(String(durationValues[Math.min(durationValues.length - 1, durationIndex + 1)] ?? durationMax))}>＋</button></div></div>
      <input className="design-video-duration-range" aria-label="视频时长" type="range" min={durationMin} max={durationMax} step={durationStep} value={selectedDuration} onChange={event => setDuration(event.target.value)} style={{ '--video-duration-progress': `${durationMax === durationMin ? 100 : (selectedDuration - durationMin) / (durationMax - durationMin) * 100}%` } as CSSProperties} />
      <div className="design-video-duration-scale" aria-hidden="true"><span>{durationMin}s</span><span>{Math.round((durationMin + durationMax) / 2)}s</span><span>{durationMax}s</span></div>
      {seedDefinition && <details className="design-video-seed"><summary>随机种子</summary><input aria-label="随机种子" type="number" step={seedConstraint?.step ?? 1} min={seedConstraint?.min} max={seedConstraint?.max} placeholder="随机" title="留空使用模型默认值，未设置时随机" value={seedValue} disabled={disabled || submitting} onChange={event => setSeed(event.target.value)} /></details>}
    </section>}
    <div className="design-video-composer-controls">
      {videoModels.length > 0 && <>
        {canChooseModel ? <button ref={modelTrigger} type="button" className="design-video-model" title={`视频模型：${videoModelName} · 点击切换`} aria-label={`选择视频模型，当前为${videoModelName}`} aria-expanded={modelOpen} onClick={() => { setModelOpen(value => !value); setSettingsOpen(false); setFramePicker(undefined); setVideoReferenceId(undefined) }}>
          {MODEL_ICON}
          <span>{videoModelName}</span>
        </button> : <span className="design-video-model" title={videoModelName}>
          {MODEL_ICON}
          <span>{videoModelName}</span>
        </span>}
        <span className="design-video-divider" aria-hidden="true" />
      </>}
      <button ref={settingsTrigger} type="button" className="design-video-settings-trigger" aria-label={`视频生成参数：${COMPOSER_MODE_LABELS[generationMode]}，${selectedAspectRatio}，${selectedResolution}，${selectedDuration}秒`} aria-expanded={settingsOpen} onClick={() => { setSettingsOpen(value => !value); setModelOpen(false); setFramePicker(undefined); setVideoReferenceId(undefined) }}>
        <span>{COMPOSER_MODE_LABELS[generationMode]}</span>
        <span className="is-ratio"><span className="design-video-ratio-icon" aria-hidden="true" />{selectedAspectRatio}</span>
        <span>{selectedResolution}</span>
        <span className="is-duration"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.2" /><path d="M8 4.8V8l2.2 1.3" /></svg>{selectedDuration}s</span>
      </button>
      <span className="design-video-control-spacer" />
      {submitting && <span className="design-video-submit-status" role="status">正在创建视频…</span>}
      <Button type="submit" size="icon-sm" className="composer-send" aria-label="开始重新生成视频" disabled={disabled || submitting || !promptReady || promptTooLong || scriptErrors.length > 0 || !onSubmit || !videoModel || !framesReady}>{submitting ? '…' : <HugeiconsIcon icon={ArrowUp02Icon} size={19} strokeWidth={2} aria-hidden="true" />}</Button>
    </div>
  </form></div>
}

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { ModelListing, VideoCanvasNode, VideoGenerationParameters, VideoMode, VideoTimelineClip, VideoWatermark } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon, Maximize01Icon, Minimize01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { connect } from '@/services/acp'

type ComposerMode = 'reference' | 'first-last'
export interface VideoFrameOption { id: string; title: string; sourcePath: string; preview?: string }
export interface VideoGenerationRequest { mode: VideoMode; references: Array<{ role: 'first_frame' | 'last_frame' | 'reference_image'; sourcePath: string }> }
const COMPOSER_VIDEO_MODES: Record<ComposerMode, VideoMode> = { reference: 'reference_image_to_video', 'first-last': 'first_last_to_video' }

function stringChoices(values: unknown[] | undefined): string[] {
  return values?.filter((value): value is string => typeof value === 'string') ?? []
}

type VideoParameterConstraint = { choices?: unknown[]; min?: number; max?: number; step?: number }

export function videoParameterConstraint(model: ModelListing | undefined, mode: VideoMode, name: string): VideoParameterConstraint | undefined {
  const config = model?.video_config
  if (!config || !config.modes.includes(mode)) return undefined
  const parameter = config.params.find(item => item.name === name)
  if (!parameter) return undefined
  let constraint: VideoParameterConstraint = { choices: parameter.choices, min: parameter.min, max: parameter.max, step: parameter.step }
  const restrict = (next: VideoParameterConstraint | undefined) => {
    if (!next) return
    if (next.choices?.length) {
      const allowed = new Set(next.choices)
      constraint.choices = constraint.choices?.filter(value => allowed.has(value)) ?? next.choices
    }
    if (next.min !== undefined) constraint.min = constraint.min === undefined ? next.min : Math.max(constraint.min, next.min)
    if (next.max !== undefined) constraint.max = constraint.max === undefined ? next.max : Math.min(constraint.max, next.max)
    if (next.step !== undefined) constraint.step = next.step
  }
  restrict(config.limits?.[mode]?.[name])
  for (const rule of config.param_rules ?? []) {
    if (rule.name !== name || rule.when.modes && !rule.when.modes.includes(mode) || rule.when.param_equals && Object.keys(rule.when.param_equals).length) continue
    restrict(rule)
  }
  return constraint
}

export function videoAspectRatios(model: ModelListing | undefined, mode: VideoMode): string[] {
  return stringChoices(videoParameterConstraint(model, mode, 'aspect_ratio')?.choices)
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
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

const hoverPreviewRetries = new WeakMap<HTMLVideoElement, () => void>()

function clearVideoHoverRetry(video: HTMLVideoElement) {
  const retry = hoverPreviewRetries.get(video)
  if (!retry) return
  video.removeEventListener('canplay', retry)
  hoverPreviewRetries.delete(video)
}

export function startVideoHoverPreview(video: HTMLVideoElement) {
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
  let pending: Promise<void>
  try {
    pending = video.play()
  } catch {
    pending = Promise.reject()
  }
  void pending.catch(() => {
    if (video.dataset.hoverPreviewActive !== 'true') return
    const retry = () => {
      hoverPreviewRetries.delete(video)
      if (video.dataset.hoverPreviewActive === 'true') startVideoHoverPreview(video)
    }
    hoverPreviewRetries.set(video, retry)
    video.addEventListener('canplay', retry, { once: true })
  }).finally(() => { delete video.dataset.hoverPreviewStarting })
}

export function stopVideoHoverPreview(video: HTMLVideoElement) {
  const wasMuted = video.dataset.hoverPreviewMuted
  const wasDefaultMuted = video.dataset.hoverPreviewDefaultMuted
  delete video.dataset.hoverPreviewActive
  delete video.dataset.hoverPreviewStarting
  delete video.dataset.hoverPreviewMuted
  delete video.dataset.hoverPreviewDefaultMuted
  clearVideoHoverRetry(video)
  video.pause()
  if (wasMuted !== undefined) video.muted = wasMuted === 'true'
  if (wasDefaultMuted !== undefined) video.defaultMuted = wasDefaultMuted === 'true'
}

const WATERMARK_WEIGHT: Record<VideoWatermark['fontWeight'], number> = { regular: 400, medium: 500, semibold: 600, bold: 700 }
export const DEFAULT_VIDEO_WATERMARK: VideoWatermark = { text: 'Watermark', fontFamily: 'Arial', fontWeight: 'regular', fontSize: 48, color: '#ffffff', opacity: 0.72, rotation: -30, layout: 'tiled', spacing: 72, shadow: false }

function VideoWatermarkOverlay({ watermark }: { watermark: VideoWatermark }) {
  const style = { '--watermark-gap': `${watermark.spacing}px`, color: watermark.color, opacity: watermark.opacity, fontFamily: watermark.fontFamily, fontSize: `${watermark.fontSize}px`, fontWeight: WATERMARK_WEIGHT[watermark.fontWeight], textShadow: watermark.shadow ? '0 2px 5px rgba(0,0,0,.55)' : 'none' } as CSSProperties
  if (watermark.layout === 'single') return <div className="design-video-watermark is-single" style={style}><span style={{ transform: `rotate(${watermark.rotation}deg)` }}>{watermark.text}</span></div>
  return <div className="design-video-watermark is-tiled" style={style}>{Array.from({ length: 24 }, (_, index) => <span key={index} style={{ transform: `rotate(${watermark.rotation}deg)` }}>{watermark.text}</span>)}</div>
}

function TimelineImage({ sessionId, path, title }: { sessionId: string; path: string; title?: string }) {
  const url = useVideoUrl(sessionId, path)
  return url ? <img className="design-video-timeline-image" src={url} alt={title ?? ''} draggable={false} /> : <div className="design-canvas-video-placeholder"><strong>图片加载中…</strong></div>
}

function ImageTimelinePlayer({ sessionId, designPath, node }: { sessionId: string; designPath: string; node: VideoCanvasNode }) {
  const clips = node.clips ?? []
  const start = Math.min(...clips.map(clip => clip.startMs))
  const end = Math.max(...clips.map(clip => clip.startMs + clip.durationMs))
  const [currentMs, setCurrentMs] = useState(start)
  const [playing, setPlaying] = useState(false)
  useEffect(() => {
    if (!playing) return
    const started = performance.now(), origin = currentMs
    const timer = window.setInterval(() => {
      const next = origin + performance.now() - started
      if (next >= end) { setCurrentMs(start); setPlaying(false) } else setCurrentMs(next)
    }, 40)
    return () => window.clearInterval(timer)
  }, [currentMs, end, playing, start])
  const active = [...clips].reverse().find(clip => clip.startMs <= currentMs && clip.startMs + clip.durationMs > currentMs)
  return <div className="design-video-timeline-player">
    {active ? <TimelineImage sessionId={sessionId} path={`${designPath}/${active.source}`} title={active.title} /> : <div className="design-canvas-video-placeholder"><strong>空白片段</strong></div>}
    <div className="design-video-timeline-controls" onPointerDown={event => event.stopPropagation()}>
      <button type="button" aria-label={playing ? '暂停图片时间轴' : '播放图片时间轴'} onClick={() => setPlaying(value => !value)}>{playing ? '❚❚' : '▶'}</button>
      <input aria-label="图片时间轴播放位置" type="range" min={start} max={end} value={currentMs} onChange={event => { setPlaying(false); setCurrentMs(Number(event.target.value)) }} />
      <span>{formatVideoTime(currentMs - start)}</span>
    </div>
  </div>
}

export function VideoNodeContent({ sessionId, designPath, path, node, previewWatermark }: { sessionId: string; designPath: string; path?: string; node: VideoCanvasNode; previewWatermark?: VideoWatermark | null }) {
  const url = useVideoUrl(sessionId, path)
  const start = (node.trimStartMs ?? 0) / 1000
  const end = (node.trimEndMs ?? node.durationMs ?? 0) / 1000
  const watermark = previewWatermark === undefined ? node.watermark : previewWatermark
  if (node.clips?.length) return <ImageTimelinePlayer sessionId={sessionId} designPath={designPath} node={node} />
  if (node.empty || !node.source) return <div className="design-canvas-video-placeholder"><span className="design-video-placeholder-icon" aria-hidden="true">▶</span><strong>空白视频容器</strong><span>可拖入多张图片创建时间轴</span></div>
  if (!url) return <div className="design-canvas-video-placeholder"><strong>视频加载中…</strong></div>
  return <><video
    className="design-canvas-video"
    src={url}
    controls
    playsInline
    preload="metadata"
    onPointerEnter={event => startVideoHoverPreview(event.currentTarget)}
    onPointerMove={event => { if (event.currentTarget.paused) startVideoHoverPreview(event.currentTarget) }}
    onPointerLeave={event => stopVideoHoverPreview(event.currentTarget)}
    onLoadedData={event => { if (event.currentTarget.matches(':hover')) startVideoHoverPreview(event.currentTarget) }}
    onCanPlay={event => { if (event.currentTarget.matches(':hover') && event.currentTarget.paused) startVideoHoverPreview(event.currentTarget) }}
    onPointerDown={event => event.stopPropagation()}
    onPlay={event => { if (event.currentTarget.currentTime < start || end > 0 && event.currentTarget.currentTime >= end) event.currentTarget.currentTime = start }}
    onTimeUpdate={event => { if (end > start && event.currentTarget.currentTime >= end) { event.currentTarget.currentTime = start; if (event.currentTarget.dataset.hoverPreviewActive !== 'true') event.currentTarget.pause() } }}
  />{watermark && <VideoWatermarkOverlay watermark={watermark} />}</>
}

const WATERMARK_FONTS = ['Arial', 'Song', 'Helvetica', 'Georgia', 'Courier New']
const WATERMARK_WEIGHTS: Array<{ value: VideoWatermark['fontWeight']; label: string }> = [{ value: 'regular', label: 'Regular' }, { value: 'medium', label: 'Medium' }, { value: 'semibold', label: 'Semibold' }, { value: 'bold', label: 'Bold' }]
const WATERMARK_SIZES = [24, 32, 40, 48, 64, 80]

function WatermarkSelect({ value, label, options, onChange }: { value: string; label: string; options: Array<{ value: string; label: string }>; onChange(value: string): void }) {
  return <Select value={value} onValueChange={next => { if (next !== null) onChange(next) }}>
    <SelectTrigger className="video-watermark-select-trigger" size="sm" aria-label={label}><SelectValue /></SelectTrigger>
    <SelectContent className="video-watermark-select-menu" align="start" alignItemWithTrigger={false} sideOffset={5} onWheel={event => event.stopPropagation()}>
      {options.map(option => <SelectItem className="video-watermark-select-item" key={option.value} value={option.value}>{option.label}</SelectItem>)}
    </SelectContent>
  </Select>
}

export function VideoWatermarkDialog({ node, style, onClose, onPreview, onConfirm, onRemove }: { node: VideoCanvasNode; style?: CSSProperties; onClose(): void; onPreview(watermark: VideoWatermark): void; onConfirm(watermark: VideoWatermark): void; onRemove(): void }) {
  const [draft, setDraft] = useState<VideoWatermark>(node.watermark ?? DEFAULT_VIDEO_WATERMARK)
  const update = <K extends keyof VideoWatermark>(key: K, value: VideoWatermark[K]) => setDraft(current => ({ ...current, [key]: value }))
  useEffect(() => { onPreview(draft) }, [draft, onPreview])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return <div className="video-watermark-backdrop" role="presentation">
    <section className="video-watermark-dialog" style={style} role="dialog" aria-modal="false" aria-labelledby="video-watermark-title" onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
      <header><div><h2 id="video-watermark-title">{node.watermark ? '编辑水印' : '添加水印'}</h2><p>调整参数可实时预览</p></div><button type="button" aria-label="关闭水印设置" onClick={onClose}><HugeiconsIcon icon={Cancel01Icon} size={15} strokeWidth={1.8} /></button></header>
      <div className="video-watermark-form">
        <label className="is-wide"><span>水印文字</span><input value={draft.text} maxLength={200} autoFocus placeholder="输入水印内容" onChange={event => update('text', event.target.value)} /></label>
        <h3>文字样式</h3>
        <label className="is-wide"><span>字体</span><WatermarkSelect value={draft.fontFamily} label="水印字体" options={WATERMARK_FONTS.map(font => ({ value: font, label: font }))} onChange={value => update('fontFamily', value)} /></label>
        <label><span>字重</span><WatermarkSelect value={draft.fontWeight} label="水印字重" options={WATERMARK_WEIGHTS} onChange={value => update('fontWeight', value as VideoWatermark['fontWeight'])} /></label>
        <label><span>字号</span><WatermarkSelect value={String(draft.fontSize)} label="水印字号" options={WATERMARK_SIZES.map(size => ({ value: String(size), label: `${size}px` }))} onChange={value => update('fontSize', Number(value))} /></label>
        <label className="video-watermark-color"><span>颜色</span><span><input type="color" aria-label="水印颜色" value={draft.color} onChange={event => update('color', event.target.value)} /><i>#</i><input aria-label="水印颜色十六进制值" value={draft.color.slice(1).toUpperCase()} maxLength={6} onChange={event => { if (/^[0-9a-fA-F]{6}$/.test(event.target.value)) update('color', `#${event.target.value}`) }} /></span></label>
        <label className="is-wide"><span>透明度 <b>{Math.round(draft.opacity * 100)}%</b></span><input type="range" min="0" max="1" step="0.01" value={draft.opacity} onChange={event => update('opacity', Number(event.target.value))} /></label>
        <h3>布局</h3>
        <label className="is-wide"><span>旋转 <b>{draft.rotation}°</b></span><input type="range" min="-180" max="180" step="1" value={draft.rotation} onChange={event => update('rotation', Number(event.target.value))} /></label>
        <div className="video-watermark-row is-wide"><span>位置布局</span><div className="video-watermark-segment"><button type="button" aria-pressed={draft.layout === 'single'} onClick={() => update('layout', 'single')}>单个</button><button type="button" aria-pressed={draft.layout === 'tiled'} onClick={() => update('layout', 'tiled')}>平铺</button></div></div>
        {draft.layout === 'tiled' && <label className="is-wide"><span>平铺间距 <b>{draft.spacing}px</b></span><input type="range" min="0" max="240" step="4" value={draft.spacing} onChange={event => update('spacing', Number(event.target.value))} /></label>}
        <div className="video-watermark-row is-wide"><span>阴影</span><div className="video-watermark-segment"><button type="button" aria-pressed={!draft.shadow} onClick={() => update('shadow', false)}>关</button><button type="button" aria-pressed={draft.shadow} onClick={() => update('shadow', true)}>开</button></div></div>
      </div>
      <footer>{node.watermark && <button type="button" className="is-remove" onClick={onRemove}>移除水印</button>}<span /><button type="button" onClick={onClose}>取消</button><button type="button" className="is-primary" disabled={!draft.text.trim()} onClick={() => onConfirm({ ...draft, text: draft.text.trim() })}>应用</button></footer>
    </section>
  </div>
}

export async function captureFrames(url: string, duration: number, count: number): Promise<string[]> {
  if (!url || !duration || typeof document === 'undefined') return []
  const video = document.createElement('video')
  video.crossOrigin = 'anonymous'
  video.muted = true
  video.preload = 'auto'
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve()
      video.onerror = () => reject(new Error('video_thumbnail_load_failed'))
      video.src = url
    })
    const canvas = document.createElement('canvas')
    canvas.width = 160
    canvas.height = 90
    const context = canvas.getContext('2d')
    if (!context) return []
    const frames: string[] = []
    for (let index = 0; index < count; index++) {
      await new Promise<void>((resolve, reject) => {
        video.onseeked = () => resolve()
        video.onerror = () => reject(new Error('video_thumbnail_seek_failed'))
        video.currentTime = clamp((index + 0.5) / count * duration, 0, Math.max(0, duration - 0.05))
      })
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
  } finally {
    video.removeAttribute('src')
    video.load()
  }
}

export function VideoTimelineDialog({ sessionId, designPath, node, onClose, onConfirm }: {
  sessionId: string
  designPath: string
  node: VideoCanvasNode
  onClose(): void
  onConfirm(clips: VideoTimelineClip[]): void
}) {
  const [clips, setClips] = useState(() => node.clips ?? [])
  const durationMs = Math.max(1, ...clips.map(clip => clip.startMs + clip.durationMs))
  const moveClip = (id: string, startMs: number) => setClips(current => current.map(clip => clip.id === id ? { ...clip, startMs: Math.round(Math.max(0, startMs) / 100) * 100 } : clip))
  return <div className="video-trim-backdrop" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section className="video-trim-dialog video-timeline-dialog" role="dialog" aria-modal="true" aria-labelledby="video-timeline-title" onPointerDown={event => event.stopPropagation()}>
      <header><div><h2 id="video-timeline-title">图片时间轴</h2><p>水平拖动图片，调整它在视频中的开始时间</p></div><button type="button" aria-label="关闭图片时间轴" onClick={onClose}>×</button></header>
      <div className="video-timeline-ruler">{Array.from({ length: Math.ceil(durationMs / 1000) + 1 }, (_, index) => <span key={index} style={{ left: `${index * 1000 / durationMs * 100}%` }}>{index}s</span>)}</div>
      <div className="video-timeline-track" aria-label="图片片段时间轴">
        {clips.map(clip => <div key={clip.id} className="video-timeline-clip" style={{ left: `${clip.startMs / durationMs * 100}%`, width: `${Math.max(4, clip.durationMs / durationMs * 100)}%` }} onPointerDown={event => {
          event.preventDefault()
          const track = event.currentTarget.parentElement
          if (!track) return
          const rect = track.getBoundingClientRect(), originX = event.clientX, originStart = clip.startMs
          const move = (next: PointerEvent) => moveClip(clip.id, Math.min(durationMs - clip.durationMs, originStart + (next.clientX - originX) / rect.width * durationMs))
          const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
          window.addEventListener('pointermove', move)
          window.addEventListener('pointerup', up, { once: true })
        }}>
          <TimelineImage sessionId={sessionId} path={`${designPath}/${clip.source}`} title={clip.title} />
          <span>{clip.title || '图片'} · {(clip.durationMs / 1000).toFixed(1)}s</span>
        </div>)}
      </div>
      <footer><button type="button" onClick={onClose}>取消</button><button type="button" className="is-primary" disabled={!clips.length} onClick={() => onConfirm(clips)}>保存时间轴</button></footer>
    </section>
  </div>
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
  const [durationMs, setDurationMs] = useState(node.durationMs ?? 0)
  const [startMs, setStartMs] = useState(node.trimStartMs ?? 0)
  const [endMs, setEndMs] = useState(node.trimEndMs ?? node.durationMs ?? 0)
  const [currentMs, setCurrentMs] = useState(startMs)
  const [zoom, setZoom] = useState(1)
  const [frames, setFrames] = useState<string[]>([])
  const count = 8 * zoom
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  useEffect(() => {
    let active = true
    if (url && durationMs > 0) void captureFrames(url, durationMs / 1000, count).then(value => { if (active) setFrames(value) }).catch(() => { if (active) setFrames([]) })
    return () => { active = false }
  }, [count, durationMs, url])
  const seek = (milliseconds: number) => {
    const next = clamp(milliseconds, startMs, endMs || durationMs)
    setCurrentMs(next)
    if (preview.current) preview.current.currentTime = next / 1000
  }
  const range = Math.max(1, durationMs)
  const selectionStyle = { left: `${startMs / range * 100}%`, right: `${100 - endMs / range * 100}%` }
  const playheadStyle = { left: `clamp(14px, ${currentMs / range * 100}%, calc(100% - 14px))` }
  const seekFromPointer = (clientX: number, timeline: HTMLElement) => {
    const rect = timeline.getBoundingClientRect()
    seek((clientX - rect.left) / rect.width * durationMs)
  }
  return <div className="video-trim-backdrop" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section className="video-trim-dialog" role="dialog" aria-modal="true" aria-labelledby="video-trim-title" onPointerDown={event => event.stopPropagation()}>
      <header><h2 id="video-trim-title">剪辑</h2><button type="button" aria-label="关闭剪辑" onClick={onClose}>×</button></header>
      <div className="video-trim-preview">
        {url ? <video ref={preview} src={url} playsInline onLoadedMetadata={event => {
          const actual = Math.round(event.currentTarget.duration * 1000)
          if (Number.isFinite(actual) && actual > 0) {
            setDurationMs(actual)
            setEndMs(current => current > 0 ? Math.min(current, actual) : actual)
          }
          event.currentTarget.currentTime = startMs / 1000
        }} onTimeUpdate={event => {
          const time = event.currentTarget.currentTime * 1000
          setCurrentMs(time)
          if (endMs > startMs && time >= endMs) { event.currentTarget.pause(); event.currentTarget.currentTime = startMs / 1000; setCurrentMs(startMs) }
        }} /> : <div className="video-trim-unavailable">视频暂不可用</div>}
      </div>
      <div className="video-trim-controls">
        <button type="button" className="video-trim-play" aria-label="播放或暂停" disabled={!url} onClick={() => { const video = preview.current; if (!video) return; if (video.paused) { if (video.currentTime < startMs / 1000 || video.currentTime >= endMs / 1000) video.currentTime = startMs / 1000; void video.play() } else video.pause() }}>{preview.current?.paused === false ? '❚❚' : '▶'}</button>
        <span className="video-trim-time">{formatVideoTime(currentMs)} / {formatVideoTime(durationMs)}</span>
        <span className="video-trim-selection-summary">保留 {formatVideoTime(startMs)} — {formatVideoTime(endMs)} · {formatVideoTime(endMs - startMs)}</span>
        <div className="video-trim-zoom"><button type="button" aria-label="缩小时间轴" disabled={zoom === 1} onClick={() => setZoom(value => Math.max(1, value - 1))}>−</button><span>{zoom}×</span><button type="button" aria-label="放大时间轴" disabled={zoom === 4} onClick={() => setZoom(value => Math.min(4, value + 1))}>＋</button></div>
      </div>
      <div className="video-trim-scroll">
        <div className="video-trim-timeline" style={{ width: `${zoom * 100}%` }} onPointerDown={event => {
          if ((event.target as HTMLElement).closest('input')) return
          const rect = event.currentTarget.getBoundingClientRect()
          seek((event.clientX - rect.left) / rect.width * durationMs)
        }}>
          <div className="video-trim-ruler">{Array.from({ length: Math.max(2, Math.ceil(durationMs / 1000) + 1) }, (_, index) => <span key={index} style={{ left: `${index * 1000 / range * 100}%` }}>{index}s</span>)}</div>
          <div className="video-trim-frames">{Array.from({ length: count }, (_, index) => frames[index] ? <img key={index} src={frames[index]} alt="" /> : <span key={index} />)}</div>
          <div className="video-trim-selection" style={selectionStyle} aria-hidden="true" />
          <div
            className="video-trim-playhead"
            style={playheadStyle}
            role="slider"
            tabIndex={0}
            aria-label="当前播放位置"
            aria-valuemin={0}
            aria-valuemax={durationMs}
            aria-valuenow={Math.round(currentMs)}
            onPointerDown={event => {
              event.preventDefault()
              event.stopPropagation()
              preview.current?.pause()
              event.currentTarget.setPointerCapture(event.pointerId)
              const timeline = event.currentTarget.parentElement
              if (timeline) seekFromPointer(event.clientX, timeline)
            }}
            onPointerMove={event => {
              if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
              const timeline = event.currentTarget.parentElement
              if (timeline) seekFromPointer(event.clientX, timeline)
            }}
            onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) }}
            onPointerCancel={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) }}
            onKeyDown={event => {
              if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); seek(currentMs + (event.key === 'ArrowLeft' ? -100 : 100)) }
              else if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); seek(event.key === 'Home' ? startMs : endMs) }
            }}
          />
          <input className="is-start" aria-label="裁剪开始时间" type="range" min="0" max={durationMs} step="100" value={startMs} onChange={event => { const next = Math.min(Number(event.target.value), endMs - 100); setStartMs(next); seek(next) }} />
          <input className="is-end" aria-label="裁剪结束时间" type="range" min="0" max={durationMs} step="100" value={endMs} onChange={event => { const next = Math.max(Number(event.target.value), startMs + 100); setEndMs(next); seek(next) }} />
        </div>
      </div>
      <footer><button type="button" onClick={onClose}>取消</button><button type="button" className="is-primary" disabled={!url || durationMs <= 0 || endMs - startMs < 100} onClick={() => onConfirm(Math.round(startMs), Math.round(endMs))}>确认剪辑</button></footer>
    </section>
  </div>
}

export function VideoPromptComposer({ node, models = [], disabled, frameOptions = [], onSubmit, onAspectRatioChange }: { node: VideoCanvasNode; models?: ModelListing[]; disabled?: boolean; frameOptions?: VideoFrameOption[]; onSubmit?(prompt: string, parameters: VideoGenerationParameters, generation?: VideoGenerationRequest): Promise<void> | void; onAspectRatioChange?(aspectRatio: string): Promise<void> | void }) {
  const [prompt, setPrompt] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [framePicker, setFramePicker] = useState<'first_frame' | 'last_frame'>()
  const [firstFrameId, setFirstFrameId] = useState('')
  const [lastFrameId, setLastFrameId] = useState('')
  const settingsPanel = useRef<HTMLElement>(null)
  const settingsTrigger = useRef<HTMLButtonElement>(null)
  const modelPanel = useRef<HTMLElement>(null)
  const modelTrigger = useRef<HTMLButtonElement>(null)
  const [generationMode, setGenerationMode] = useState<ComposerMode>('reference')
  const [aspectRatio, setAspectRatio] = useState('')
  const [resolution, setResolution] = useState('')
  const [duration, setDuration] = useState('')
  const [modelId, setModelId] = useState(node.parameters?.model ?? '')
  const videoModels = useMemo(() => models.filter(model => model.kind === 'video' && model.ready), [models])
  const videoModel = useMemo(() => videoModels.find(model => model.id === modelId || model.model === modelId) ?? videoModels[0], [modelId, videoModels])
  const availableModes = useMemo(() => new Set(videoModel?.video_config?.modes ?? []), [videoModel])
  const videoMode = COMPOSER_VIDEO_MODES[generationMode]
  const ratioValues = useMemo(() => videoAspectRatios(videoModel, videoMode), [videoMode, videoModel])
  const resolutionValues = useMemo(() => stringChoices(videoParameterConstraint(videoModel, videoMode, 'resolution')?.choices), [videoMode, videoModel])
  const durationConstraint = useMemo(() => videoParameterConstraint(videoModel, videoMode, 'duration_seconds'), [videoMode, videoModel])
  const inherited = useMemo(() => ({
    aspectRatio: node.parameters?.aspectRatio ?? '',
    resolution: node.parameters?.resolution ?? '',
    duration: node.parameters?.durationSeconds ?? (node.durationMs ? node.durationMs / 1000 : 6),
  }), [node.durationMs, node.parameters])
  const modeDefaults = videoModel?.video_config?.defaults?.[videoMode]
  const defaultAspectRatio = typeof modeDefaults?.aspect_ratio === 'string' ? modeDefaults.aspect_ratio : ''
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
  const durationMin = durationConstraint?.min ?? 1
  const durationMax = durationConstraint?.max ?? durationMin
  const durationStep = durationConstraint?.step ?? 1
  const configuredDuration = typeof modeDefaults?.duration_seconds === 'number' ? modeDefaults.duration_seconds : durationMin
  const inheritedDuration = Number(inherited.duration)
  const defaultDuration = inheritedDuration >= durationMin && inheritedDuration <= durationMax ? inheritedDuration : configuredDuration
  const selectedDuration = clamp(Number(duration || defaultDuration), durationMin, durationMax)
  const promptMaxCharacters = videoModel?.video_config?.prompt_max_characters ?? 2000
  const firstFrame = frameOptions.find(option => option.id === firstFrameId)
  const lastFrame = frameOptions.find(option => option.id === lastFrameId)
  const framesReady = generationMode !== 'first-last' || Boolean(firstFrame && lastFrame)
  const copyNodeId = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) void navigator.clipboard.writeText(node.id).catch(() => {})
  }
  return <form className={'design-video-composer' + (expanded ? ' is-expanded' : '')} aria-label="重新生成视频" onPointerDown={event => event.stopPropagation()} onSubmit={event => {
    event.preventDefault()
    if (!prompt.trim() || !onSubmit || submitting || disabled || !videoModel || !framesReady) return
    setSubmitting(true)
    const parameters: VideoGenerationParameters = {
      ...(videoModel ? { model: videoModel.id } : {}),
      ...(selectedAspectRatioValue ? { aspectRatio: selectedAspectRatioValue } : {}),
      ...(selectedResolution ? { resolution: selectedResolution } : {}),
      ...(durationConstraint ? { durationSeconds: selectedDuration } : {}),
    }
    const generation: VideoGenerationRequest | undefined = generationMode === 'first-last' && firstFrame && lastFrame ? { mode: 'first_last_to_video', references: [{ role: 'first_frame', sourcePath: firstFrame.sourcePath }, { role: 'last_frame', sourcePath: lastFrame.sourcePath }] } : undefined
    void Promise.resolve().then(() => onSubmit(prompt.trim(), parameters, generation)).then(() => setPrompt('')).catch(() => {}).finally(() => setSubmitting(false))
  }}>
    <div className="design-video-composer-body">
      {generationMode === 'first-last' ? <div className="design-video-frame-slots">
        {([['first_frame', '首帧', firstFrame], ['last_frame', '尾帧', lastFrame]] as const).map(([role, label, selected]) => <button type="button" key={role} className={'design-video-frame-slot' + (selected ? ' has-frame' : '')} aria-label={`配置${label}`} onClick={() => setFramePicker(current => current === role ? undefined : role)}>{selected?.preview && <img src={selected.preview} alt="" />}<span>{selected ? selected.title : '＋'}</span><small>{label}</small></button>)}
        {framePicker && <div className="design-video-frame-picker" role="listbox" aria-label={framePicker === 'first_frame' ? '选择首帧' : '选择尾帧'}>
          {frameOptions.length ? frameOptions.map(option => <button type="button" role="option" aria-selected={(framePicker === 'first_frame' ? firstFrameId : lastFrameId) === option.id} key={option.id} onClick={() => { if (framePicker === 'first_frame') setFirstFrameId(option.id); else setLastFrameId(option.id); setFramePicker(undefined) }}>{option.preview && <img src={option.preview} alt="" />}<span>{option.title}</span></button>) : <span>画布中暂无可用图片</span>}
        </div>}
      </div> : <button type="button" className="design-video-add" aria-label="添加参考素材" title="资源库将在后续版本开放" disabled>＋</button>}
      <Button type="button" variant="ghost" size="icon-sm" className="design-video-expand" aria-label={expanded ? '收起输入框' : '展开输入框'} title={expanded ? '收起输入框' : '展开输入框'} onClick={() => setExpanded(value => !value)}>
        <HugeiconsIcon icon={expanded ? Minimize01Icon : Maximize01Icon} size={14} strokeWidth={1.6} aria-hidden="true" />
      </Button>
      <textarea aria-label="视频生成描述" maxLength={promptMaxCharacters} rows={6} placeholder="描述希望重新生成的视频内容…" value={prompt} disabled={disabled || submitting} onChange={event => setPrompt(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit() } }} />
      <div className="design-video-composer-meta">
        <button type="button" onClick={copyNodeId}>复制ID</button>
        <span className="design-video-copy-icon" aria-hidden="true" />
        <span className="design-video-text-icon" aria-hidden="true">T</span>
        <span>{prompt.length} / {promptMaxCharacters}</span>
      </div>
    </div>
    {modelOpen && videoModels.length > 1 && <section ref={modelPanel} className="design-video-model-picker-popover" role="dialog" aria-label="选择视频模型"><div className="design-video-model-options">{videoModels.map(model => <button type="button" key={model.id} className={videoModel?.id === model.id ? 'is-selected' : undefined} aria-pressed={videoModel?.id === model.id} onClick={() => { setModelId(model.id); setGenerationMode('reference'); setAspectRatio(''); setResolution(''); setDuration(''); setFirstFrameId(''); setLastFrameId(''); setModelOpen(false) }}>{model.display_name}</button>)}</div></section>}
    {settingsOpen && <section ref={settingsPanel} className="design-video-settings" role="dialog" aria-label="视频生成设置">
      <span className="design-video-settings-label">生成方式</span>
      <div className="design-video-mode-tabs" role="tablist" aria-label="生成方式">
        {availableModes.has('reference_image_to_video') && <button type="button" role="tab" aria-selected={generationMode === 'reference'} onClick={() => { setGenerationMode('reference'); setAspectRatio('') }}>全能参考</button>}
        {availableModes.has('first_last_to_video') && <button type="button" role="tab" aria-selected={generationMode === 'first-last'} onClick={() => { setGenerationMode('first-last'); setAspectRatio('') }}>首尾帧</button>}
      </div>
      <span className="design-video-settings-label">比例</span>
      <div className="design-video-ratio-grid">
        {ratioValues.map(value => <button type="button" key={value} className={selectedAspectRatioValue === value ? 'is-selected' : undefined} aria-pressed={selectedAspectRatioValue === value} onClick={() => { setAspectRatio(value); void onAspectRatioChange?.(value) }}>
          <span className="design-video-ratio-preview" data-ratio={value === 'adaptive' ? '自适应' : value} aria-hidden="true" />
          <span>{value === 'adaptive' ? '自适应' : value}</span>
        </button>)}
        {!ratioValues.length && <span role="status">当前模型不支持此生成方式</span>}
      </div>
      <span className="design-video-settings-label">清晰度</span>
      <div className="design-video-resolution-options">
        {resolutionValues.map(value => <button type="button" key={value} className={selectedResolution === value ? 'is-selected' : undefined} aria-pressed={selectedResolution === value} onClick={() => setResolution(value)}>{value}</button>)}
      </div>
      <div className="design-video-duration-heading"><span className="design-video-settings-label">时长</span><div><button type="button" aria-label="减少视频时长" disabled={selectedDuration <= durationMin} onClick={() => setDuration(String(Math.max(durationMin, selectedDuration - durationStep)))}>−</button><strong>{selectedDuration}</strong><small>s</small><button type="button" aria-label="增加视频时长" disabled={selectedDuration >= durationMax} onClick={() => setDuration(String(Math.min(durationMax, selectedDuration + durationStep)))}>＋</button></div></div>
      <input className="design-video-duration-range" aria-label="视频时长" type="range" min={durationMin} max={durationMax} step={durationStep} value={selectedDuration} onChange={event => setDuration(event.target.value)} style={{ '--video-duration-progress': `${durationMax === durationMin ? 100 : (selectedDuration - durationMin) / (durationMax - durationMin) * 100}%` } as CSSProperties} />
      <div className="design-video-duration-scale" aria-hidden="true"><span>{durationMin}s</span><span>{Math.round((durationMin + durationMax) / 2)}s</span><span>{durationMax}s</span></div>
    </section>}
    <div className="design-video-composer-controls">
      {videoModels.length > 1 ? <button ref={modelTrigger} type="button" className="design-video-model" title="选择视频模型" aria-label={`选择视频模型，当前为${videoModel?.display_name ?? '默认视频模型'}`} aria-expanded={modelOpen} onClick={() => { setModelOpen(value => !value); setSettingsOpen(false) }}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 7v2M4 5v6M6 3.5v9M8 6v4M10 4.5v7M12 6v4M14 7v2" /></svg>
        <span>{videoModel?.display_name ?? node.parameters?.model ?? '默认视频模型'}</span>
      </button> : <span className="design-video-model" title={videoModel?.display_name ?? '默认视频模型'}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 7v2M4 5v6M6 3.5v9M8 6v4M10 4.5v7M12 6v4M14 7v2" /></svg>
        <span>{videoModel?.display_name ?? node.parameters?.model ?? '默认视频模型'}</span>
      </span>}
      <span className="design-video-divider" aria-hidden="true" />
      <button ref={settingsTrigger} type="button" className="design-video-settings-trigger" aria-label={`视频生成参数：${generationMode === 'reference' ? '全能参考' : '首尾帧'}，${selectedAspectRatio}，${selectedResolution}，${selectedDuration}秒`} aria-expanded={settingsOpen} onClick={() => { setSettingsOpen(value => !value); setModelOpen(false) }}>
        <span>{generationMode === 'reference' ? '全能参考' : '首尾帧'}</span>
        <span className="is-ratio"><span className="design-video-ratio-icon" aria-hidden="true" />{selectedAspectRatio}</span>
        <span>{selectedResolution}</span>
        <span className="is-duration"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.2" /><path d="M8 4.8V8l2.2 1.3" /></svg>{selectedDuration}s</span>
      </button>
      <span className="design-video-control-spacer" />
      {submitting && <span className="design-video-submit-status" role="status">正在创建视频…</span>}
      <button type="submit" aria-label="开始重新生成视频" disabled={disabled || submitting || !prompt.trim() || !onSubmit || !videoModel || !framesReady}>{submitting ? '…' : <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 12.5V3.5M4.5 7 8 3.5 11.5 7" /></svg>}</button>
    </div>
  </form>
}

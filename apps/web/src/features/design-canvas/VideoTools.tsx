import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes } from 'react'
import type { ModelListing, VideoCanvasNode, VideoGenerationParameters, VideoMode, VideoTimelineClip, VideoWatermark } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon, Maximize01Icon, Minimize01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { connect } from '@/services/acp'
import { ColorGradedVideo } from './VideoColorTools'
import { hasColorGrading } from './color-grading'
import { VideoSubtitleOverlay, type VideoSubtitleEditor } from './VideoSubtitleTools'
import { VideoPlaybackControls, videoPlaybackBounds } from './VideoPlaybackControls'

type ComposerMode = 'text' | 'reference' | 'first' | 'last' | 'first-last'
export interface VideoFrameOption { id: string; title: string; sourcePath: string; preview?: string }
export interface VideoTextOption { id: string; title: string; content: string }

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
function videoPromptWithTexts(prompt: string, texts: VideoTextOption[]) {
  return [prompt, ...texts.map(text => text.content)].map(content => content.trim()).filter(Boolean).join('\n\n')
}

function MaterialIcon({ image = false }: { image?: boolean }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{image ? <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8" cy="9" r="1.5" /><path d="m4 18 5-5 4 4 3-3 4 4" /></> : <><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6M8 13h8M8 17h5" /></>}</svg>
}

export interface VideoGenerationRequest { mode: VideoMode; references: Array<{ role: 'first_frame' | 'last_frame' | 'reference_image'; sourcePath: string }> }
const COMPOSER_VIDEO_MODES: Record<ComposerMode, VideoMode> = { text: 'text_to_video', reference: 'reference_image_to_video', first: 'image_to_video', last: 'last_frame_to_video', 'first-last': 'first_last_to_video' }
const COMPOSER_MODE_LABELS: Record<ComposerMode, string> = { text: '文生视频', reference: '全能参考', first: '首帧', last: '尾帧', 'first-last': '首尾帧' }
const COMPOSER_TAB_MODES: ComposerMode[] = ['reference', 'first-last']
const defaultComposerMode = (model: ModelListing | undefined): ComposerMode => (Object.keys(COMPOSER_VIDEO_MODES) as ComposerMode[]).find(mode => model?.video_config?.modes.includes(COMPOSER_VIDEO_MODES[mode])) ?? 'text'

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

export { videoPlaybackBounds } from './VideoPlaybackControls'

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

export function VideoNodeContent({ sessionId, designPath, path, node, previewWatermark, onIntrinsicSize, subtitleEditor, viewScale }: { sessionId: string; designPath: string; path?: string; node: VideoCanvasNode; previewWatermark?: VideoWatermark | null; subtitleEditor?: VideoSubtitleEditor; viewScale?: number; onIntrinsicSize?(width: number, height: number): void }) {
  const url = useVideoUrl(sessionId, path)
  const videoRef = useRef<HTMLVideoElement>(null)
  const [hovered, setHovered] = useState(false)
  const [keyboardFocus, setKeyboardFocus] = useState(false)
  const controlsVisible = hovered || keyboardFocus
  const interaction: HTMLAttributes<HTMLDivElement> = {
    onPointerEnter: event => { setHovered(true); const video = event.currentTarget.querySelector('video'); if (video && !subtitleEditor) startVideoHoverPreview(video) },
    onPointerLeave: event => { setHovered(false); const video = event.currentTarget.querySelector('video'); if (video && !subtitleEditor) { stopVideoHoverPreview(video); delete video.dataset.hoverPreviewSuppressed } },
    onPointerDownCapture: event => { setKeyboardFocus(false); if (event.pointerType === 'touch') setHovered(true) },
    onFocusCapture: event => { if (event.target.matches(':focus-visible')) setKeyboardFocus(true) },
    onBlurCapture: event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setKeyboardFocus(false) },
  }
  const bounds = (video: { duration: number }) => videoPlaybackBounds(video, node.trimStartMs, node.trimEndMs, node.durationMs)
  const watermark = previewWatermark === undefined ? node.watermark : previewWatermark
  const subtitles = subtitleEditor?.subtitles ?? node.subtitles ?? []
  const subtitleOverlay = subtitles.length || subtitleEditor ? <VideoSubtitleOverlay subtitles={subtitles} editor={subtitleEditor} viewScale={viewScale} /> : null
  if (node.clips?.length) return <ImageTimelinePlayer sessionId={sessionId} designPath={designPath} node={node} />
  if (node.empty || !node.source) return <div className="design-canvas-video-placeholder"><span className="design-video-placeholder-icon" aria-hidden="true">▶</span><strong>空白视频容器</strong><span>可拖入多张图片创建时间轴</span></div>
  if (!url) return <div className="design-canvas-video-placeholder"><strong>视频加载中…</strong></div>
  if (hasColorGrading(node.colorGrading)) return <><div className="design-canvas-graded-video" tabIndex={0} {...interaction}><ColorGradedVideo url={url} grading={node.colorGrading} startMs={node.trimStartMs} endMs={node.trimEndMs} durationMs={node.durationMs} controlsVisible={controlsVisible} onBeforePlay={handoffVideoHoverPreview}>{watermark && <VideoWatermarkOverlay watermark={watermark} />}{subtitleOverlay}</ColorGradedVideo></div></>
  return <div className="design-video-picture" {...interaction}><video
    className="design-canvas-video"
    src={url}
    ref={videoRef}
    tabIndex={0}
    playsInline
    preload="auto"
    onPointerMove={event => { if (!subtitleEditor && event.currentTarget.paused) startVideoHoverPreview(event.currentTarget) }}
    onLoadedMetadata={event => {
      const media = event.currentTarget
      if (media.videoWidth > 0 && media.videoHeight > 0) onIntrinsicSize?.(media.videoWidth, media.videoHeight)
      const { start } = bounds(media)
      if (media.paused && media.currentTime < start) media.currentTime = start
    }}
    onLoadedData={event => { if (!subtitleEditor && event.currentTarget.matches(':hover')) startVideoHoverPreview(event.currentTarget) }}
    onCanPlay={event => { if (!subtitleEditor && event.currentTarget.matches(':hover') && event.currentTarget.paused) startVideoHoverPreview(event.currentTarget) }}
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
  />{watermark && <VideoWatermarkOverlay watermark={watermark} />}{subtitleOverlay}
    <VideoPlaybackControls video={videoRef} source={url} visible={controlsVisible} startMs={node.trimStartMs} endMs={node.trimEndMs} durationMs={node.durationMs} onBeforePlay={handoffVideoHoverPreview} />
  </div>
}

const WATERMARK_FONTS = ['Inter', 'Arial', 'Song', 'Helvetica', 'Georgia', 'Courier New']
const WATERMARK_WEIGHTS: Array<{ value: VideoWatermark['fontWeight']; label: string }> = [{ value: 'regular', label: 'Regular' }, { value: 'medium', label: 'Medium' }, { value: 'semibold', label: 'Semibold' }, { value: 'bold', label: 'Bold' }]
const WATERMARK_SIZES = [24, 32, 40, 48, 64, 80]

function WatermarkSelect({ value, label, options, onChange }: { value: string; label: string; options: Array<{ value: string; label: string }>; onChange(value: string): void }) {
  return <Select value={value} items={options} onValueChange={next => { if (next !== null) onChange(next) }}>
    <SelectTrigger className="video-watermark-select-trigger" size="sm" aria-label={label}><SelectValue /></SelectTrigger>
    <SelectContent className="video-watermark-select-menu" align="start" alignItemWithTrigger={false} sideOffset={5} onWheel={event => event.stopPropagation()}>
      {options.map(option => <SelectItem className="video-watermark-select-item" key={option.value} value={option.value}>{option.label}</SelectItem>)}
    </SelectContent>
  </Select>
}

export function VideoWatermarkDialog({ node, style, onClose, onPreview, onConfirm, onRemove }: { node: VideoCanvasNode; style?: CSSProperties; onClose(): void; onPreview(watermark: VideoWatermark): void; onConfirm(watermark: VideoWatermark): void; onRemove(): void }) {
  const [draft, setDraft] = useState<VideoWatermark>(node.watermark ?? DEFAULT_VIDEO_WATERMARK)
  const [hexDraft, setHexDraft] = useState<string>()
  const [opacityDraft, setOpacityDraft] = useState<string>()
  const textInput = useRef<HTMLInputElement>(null)
  useEffect(() => { textInput.current?.focus({ preventScroll: true }) }, [])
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
        <label className="is-wide"><span>水印文字</span><input ref={textInput} value={draft.text} maxLength={200} placeholder="输入水印内容" onChange={event => update('text', event.target.value)} /></label>
        <div className="video-watermark-style is-wide" role="group" aria-labelledby="video-watermark-style-title">
          <h3 id="video-watermark-style-title">样式设置</h3>
          <div className="video-watermark-font is-wide"><WatermarkSelect value={draft.fontFamily} label="水印字体" options={WATERMARK_FONTS.map(font => ({ value: font, label: font }))} onChange={value => update('fontFamily', value)} /></div>
          <WatermarkSelect value={draft.fontWeight} label="水印字重" options={WATERMARK_WEIGHTS} onChange={value => update('fontWeight', value as VideoWatermark['fontWeight'])} />
          <WatermarkSelect value={String(draft.fontSize)} label="水印字号" options={WATERMARK_SIZES.map(size => ({ value: String(size), label: `${size}px` }))} onChange={value => update('fontSize', Number(value))} />
          <div className="video-watermark-color is-wide" role="group" aria-label="水印颜色与透明度">
            <input type="color" aria-label="水印颜色" value={draft.color} onChange={event => { setHexDraft(undefined); update('color', event.target.value) }} />
            <input aria-label="水印颜色十六进制值" value={hexDraft ?? draft.color.slice(1).toUpperCase()} maxLength={6} spellCheck={false} onChange={event => { setHexDraft(event.target.value); if (/^[0-9a-fA-F]{6}$/.test(event.target.value)) update('color', `#${event.target.value}`) }} onBlur={() => setHexDraft(undefined)} />
            <label className="video-watermark-opacity"><input aria-label="水印透明度" type="number" min="0" max="100" step="1" value={opacityDraft ?? Math.round(draft.opacity * 100)} onChange={event => { const value = event.target.value; setOpacityDraft(value); const percent = Number(value); if (value !== '' && Number.isInteger(percent) && percent >= 0 && percent <= 100) update('opacity', percent / 100) }} onBlur={() => setOpacityDraft(undefined)} /><span aria-hidden="true">%</span></label>
          </div>
          <label className="video-watermark-rotation is-wide"><span>旋转 <b>{draft.rotation}°</b></span><input className="video-watermark-slider" aria-label="水印旋转" aria-valuetext={`${draft.rotation}°`} type="range" min="-180" max="180" step="1" value={draft.rotation} onChange={event => update('rotation', Number(event.target.value))} /></label>
        </div>
        <div className="video-watermark-layout is-wide">
          <div className="video-watermark-row"><span>位置布局</span><div className="video-watermark-segment video-watermark-layout-segment" role="group" aria-label="水印布局"><button type="button" aria-pressed={draft.layout === 'single'} onClick={() => update('layout', 'single')}>单个</button><button type="button" aria-pressed={draft.layout === 'tiled'} onClick={() => update('layout', 'tiled')}>平铺</button></div></div>
          {draft.layout === 'single' ? <div className="video-watermark-position-grid" role="group" aria-label="水印位置">
            {WATERMARK_POSITIONS.map(position => <button key={position.value} type="button" aria-label={position.label} title={position.label} aria-pressed={(draft.position ?? 'center') === position.value} onClick={() => update('position', position.value)}><span aria-hidden="true" /></button>)}
          </div> : <label className="video-watermark-spacing"><span>平铺间距</span><input className="video-watermark-slider" aria-label="平铺间距" aria-valuetext={`${draft.spacing}px`} type="range" min="0" max="240" step="4" value={draft.spacing} onChange={event => update('spacing', Number(event.target.value))} /></label>}
        </div>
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
  const drag = useRef<{ pointerId: number; x: number; value: number; width: number } | null>(null)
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
  const sliderProps = (mode: 'start' | 'end' | 'playhead'): HTMLAttributes<HTMLDivElement> => {
    const from = mode === 'end' ? startMs + minimum : 0
    const to = mode === 'start' ? endMs - minimum : durationMs
    const value = mode === 'start' ? startMs : mode === 'end' ? endMs : currentMs
    const update = (time: number) => { if (mode === 'playhead') seek(time); else updateBoundary(mode, time) }
    const fromPointer = (clientX: number, element: HTMLElement) => {
      const timeline = element.closest<HTMLElement>('.video-trim-timeline')
      const rect = timeline?.getBoundingClientRect()
      if (rect?.width) update(Math.round((clientX - rect.left) / rect.width * durationMs / 10) * 10)
    }
    return {
      role: 'slider', tabIndex: ready ? 0 : -1, 'aria-disabled': !ready,
      'aria-label': mode === 'start' ? '裁剪开始边界' : mode === 'end' ? '裁剪结束边界' : '当前播放位置',
      'aria-valuemin': from, 'aria-valuemax': to, 'aria-valuenow': Math.round(value), 'aria-valuetext': `${(value / 1000).toFixed(2)} 秒`,
      onPointerDown: event => {
        event.stopPropagation()
        if (!ready || event.button !== 0) return
        event.preventDefault(); event.currentTarget.focus({ preventScroll: true })
        event.currentTarget.setPointerCapture(event.pointerId)
        const width = event.currentTarget.closest('.video-trim-timeline')?.getBoundingClientRect().width ?? 0
        drag.current = { pointerId: event.pointerId, x: event.clientX, value, width }
        seek(value)
      },
      onPointerMove: event => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
        const origin = drag.current
        if (origin?.pointerId === event.pointerId && origin.width) update(origin.value + Math.round((event.clientX - origin.x) / origin.width * durationMs / 10) * 10)
        else fromPointer(event.clientX, event.currentTarget)
      },
      onPointerUp: event => { drag.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) },
      onPointerCancel: event => { drag.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) },
      onLostPointerCapture: () => { drag.current = null },
      onKeyDown: event => {
        if (!ready) return
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); update(clamp(value + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 10 : 100), from, to)) }
        else if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); update(event.key === 'Home' ? from : to) }
      },
    }
  }
  return <div className="video-trim-backdrop" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section ref={dialog} tabIndex={-1} className="video-trim-dialog video-clip-dialog" role="dialog" aria-modal="true" aria-labelledby="video-trim-title" aria-describedby="video-trim-hint" onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape') { event.preventDefault(); onClose() }
      else if (event.key === ' ' && !(event.target as HTMLElement).closest('input,button')) { event.preventDefault(); togglePlayback() }
      else if (event.key === 'Tab') {
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),[tabindex="0"]'))
        const first = items[0], last = items.at(-1)
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { event.preventDefault(); last?.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
      }
    }}>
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
        <div className="video-trim-timeline" style={{ width: `${zoom * 100}%` }} onPointerDown={event => {
          if (!ready || event.button !== 0) return
          event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId)
          const rect = event.currentTarget.getBoundingClientRect()
          if (rect.width) seek((event.clientX - rect.left) / rect.width * durationMs)
        }} onPointerMove={event => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
          const rect = event.currentTarget.getBoundingClientRect()
          if (rect.width) seek((event.clientX - rect.left) / rect.width * durationMs)
        }} onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) }} onPointerCancel={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) }}>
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

export function VideoPromptComposer({ node, models = [], disabled, frameOptions = [], textOptions = [], onSubmit, onAspectRatioChange }: { node: VideoCanvasNode; models?: ModelListing[]; disabled?: boolean; frameOptions?: VideoFrameOption[]; textOptions?: VideoTextOption[]; onSubmit?(prompt: string, parameters: VideoGenerationParameters, generation?: VideoGenerationRequest): Promise<void> | void; onAspectRatioChange?(aspectRatio: string): Promise<void> | void }) {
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
  const settingsPanel = useRef<HTMLElement>(null)
  const settingsTrigger = useRef<HTMLButtonElement>(null)
  const modelPanel = useRef<HTMLElement>(null)
  const modelTrigger = useRef<HTMLButtonElement>(null)
  const [preferredGenerationMode, setGenerationMode] = useState<ComposerMode>('text')
  const [aspectRatio, setAspectRatio] = useState('')
  const [resolution, setResolution] = useState('')
  const [duration, setDuration] = useState('')
  const [modelId, setModelId] = useState(node.parameters?.model ?? '')
  const videoModels = useMemo(() => models.filter(model => model.kind === 'video' && model.ready), [models])
  const videoModel = useMemo(() => videoModels.find(model => model.id === modelId || model.model === modelId) ?? (modelId ? undefined : videoModels[0]), [modelId, videoModels])
  const canChooseModel = videoModels.length > 1 || (!videoModel && videoModels.length > 0)
  const availableModes = useMemo(() => new Set(videoModel?.video_config?.modes ?? []), [videoModel])
  const generationMode = availableModes.has(COMPOSER_VIDEO_MODES[preferredGenerationMode]) ? preferredGenerationMode : defaultComposerMode(videoModel)
  const videoMode = COMPOSER_VIDEO_MODES[generationMode]
  const imageComposerMode = (['reference', 'first', 'last', 'first-last'] as const).find(mode => availableModes.has(COMPOSER_VIDEO_MODES[mode]))
  const tabModes = COMPOSER_TAB_MODES.filter(mode => availableModes.has(COMPOSER_VIDEO_MODES[mode]))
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
  const generationPrompt = videoPromptWithTexts(prompt, selectedTexts)
  const promptTooLong = generationPrompt.length > promptMaxCharacters
  const firstFrame = frameOptions.find(option => option.id === firstFrameId)
  const lastFrame = frameOptions.find(option => option.id === lastFrameId)
  const referenceFrames = frameOptions.filter(option => referenceIds.includes(option.id))
  const frameSlots = generationMode === 'first-last' ? ['first_frame', 'last_frame'] as const : generationMode === 'first' ? ['first_frame'] as const : generationMode === 'last' ? ['last_frame'] as const : []
  const framesReady = availableModes.has(videoMode) && (frameSlots.length ? frameSlots.every(role => role === 'first_frame' ? firstFrame : lastFrame) : generationMode === 'reference' ? referenceFrames.length > 0 : true)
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
    }
  }
  const pickerImageMode = generationMode === 'text' ? imageComposerMode : generationMode
  const selectImage = (option: VideoFrameOption) => {
    if (!pickerImageMode) return
    if (generationMode !== pickerImageMode) { setGenerationMode(pickerImageMode); setAspectRatio('') }
    if (framePicker === 'first_frame') setFirstFrameId(option.id)
    else if (framePicker === 'last_frame') setLastFrameId(option.id)
    else if (pickerImageMode === 'first' || pickerImageMode === 'first-last' && !firstFrame) setFirstFrameId(option.id)
    else if (pickerImageMode === 'last' || pickerImageMode === 'first-last') setLastFrameId(option.id)
    else setReferenceIds(ids => ids.includes(option.id) ? ids.filter(id => id !== option.id) : ids.length < 9 ? [...ids, option.id] : ids)
    setFramePicker(undefined)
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
            setMaterialError('')
            setFramePicker(undefined)
            promptInput.current?.focus({ preventScroll: true })
          }}><span className="design-video-material-thumb"><MaterialIcon /></span><span className="design-video-material-copy"><strong>{label.title}</strong><small>{label.preview}</small></span><svg className="design-video-material-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 8 3 3 7-7" /></svg></button>
        }) : <p className="design-video-material-empty">画布中暂无可用文本</p>}
      </div>}
      <div role="group" aria-label="图片容器">
        <div className="design-video-material-heading"><span>图片</span><small>作为画面参考 · {frameOptions.length}</small></div>
        {framePicker === 'material' && !imageComposerMode && <p className="design-video-material-empty">当前模型不支持图片生成视频</p>}
        {frameOptions.length ? frameOptions.map(option => <button type="button" role="option" aria-label={option.title} title={option.title} aria-selected={framePicker === 'first_frame' ? firstFrameId === option.id : framePicker === 'last_frame' ? lastFrameId === option.id : generationMode === 'reference' ? referenceIds.includes(option.id) : firstFrameId === option.id || lastFrameId === option.id} key={option.id} disabled={disabled || submitting || !pickerImageMode || pickerImageMode === 'reference' && referenceFrames.length >= 9 && !referenceIds.includes(option.id)} onClick={() => selectImage(option)}><span className="design-video-material-thumb">{option.preview ? <img src={option.preview} alt="" /> : <MaterialIcon image />}</span><span className="design-video-material-copy"><strong>{option.title}</strong></span><svg className="design-video-material-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 8 3 3 7-7" /></svg></button>) : <p className="design-video-material-empty">画布中暂无可用图片</p>}
      </div>
    </div>
  </PopoverContent>
  const addMaterial = <Popover open={framePicker === 'material'} onOpenChange={open => changePicker('material', open)}>
    <PopoverTrigger render={<button type="button" className="design-video-add" aria-label="添加参考素材" title="选择画布中的文本或图片容器" disabled={disabled || submitting} />}>＋</PopoverTrigger>
    {framePicker === 'material' && materialPicker}
  </Popover>
  return <form className={'design-video-composer' + (expanded ? ' is-expanded' : '')} aria-label="重新生成视频" onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => {
    if (event.key === 'Escape' && framePicker) { event.preventDefault(); event.stopPropagation(); setFramePicker(undefined) }
  }} onSubmit={event => {
    event.preventDefault()
    if (!generationPrompt || promptTooLong || !onSubmit || submitting || disabled || !videoModel || !framesReady) return
    setSubmitting(true)
    const parameters: VideoGenerationParameters = {
      ...(videoModel ? { model: videoModel.id } : {}),
      ...(selectedAspectRatioValue ? { aspectRatio: selectedAspectRatioValue } : {}),
      ...(selectedResolution ? { resolution: selectedResolution } : {}),
      ...(durationConstraint ? { durationSeconds: selectedDuration } : {}),
    }
    const generation: VideoGenerationRequest = { mode: videoMode, references: generationMode === 'reference' ? referenceFrames.map(frame => ({ role: 'reference_image', sourcePath: frame.sourcePath })) : frameSlots.flatMap(role => {
      const frame = role === 'first_frame' ? firstFrame : lastFrame
      return frame ? [{ role, sourcePath: frame.sourcePath }] : []
    }) }
    void Promise.resolve().then(() => onSubmit(generationPrompt, parameters, generation)).then(() => { setPrompt(''); setSelectedTexts([]) }).catch(() => {}).finally(() => setSubmitting(false))
  }}>
    <div className="design-video-composer-body">
      <div className={'design-video-frame-slots' + (generationMode === 'text' ? ' is-text-mode' : '')}>
        {frameSlots.map(role => {
          const label = role === 'first_frame' ? '首帧' : '尾帧'
          const selected = role === 'first_frame' ? firstFrame : lastFrame
          return <Popover key={role} open={framePicker === role} onOpenChange={open => changePicker(role, open)}><PopoverTrigger render={<button type="button" className={'design-video-frame-slot' + (selected ? ' has-frame' : '')} aria-label={`配置${label}`} disabled={disabled || submitting} />}>{selected?.preview && <img src={selected.preview} alt="" />}<span>{selected ? selected.title : '＋'}</span><small>{label}</small></PopoverTrigger>{framePicker === role && materialPicker}</Popover>
        })}
        {generationMode === 'reference' && referenceFrames.map(frame => <button type="button" className="design-video-frame-slot has-frame" aria-label={`移除参考图 ${frame.title}`} key={frame.id} disabled={disabled || submitting} onClick={() => setReferenceIds(ids => ids.filter(id => id !== frame.id))}>{frame.preview && <img src={frame.preview} alt="" />}<small>{frame.title}</small></button>)}
        {selectedTexts.map(text => {
          const label = textMaterialLabel(text)
          return <span className="design-video-text-attachment" key={text.id} title={`${label.title}\n${text.content}`}>
            <MaterialIcon /><span>{label.title}</span>
            <button type="button" aria-label={`移除文本附件 ${label.title}`} disabled={disabled || submitting} onClick={() => setSelectedTexts(texts => texts.filter(item => item.id !== text.id))}><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg></button>
          </span>
        })}
        {addMaterial}
      </div>
      <Button type="button" variant="ghost" size="icon-sm" className="design-video-expand" aria-label={expanded ? '收起输入框' : '展开输入框'} title={expanded ? '收起输入框' : '展开输入框'} onClick={() => setExpanded(value => !value)}>
        <HugeiconsIcon icon={expanded ? Minimize01Icon : Maximize01Icon} size={14} strokeWidth={1.6} aria-hidden="true" />
      </Button>
      <textarea ref={promptInput} aria-label="视频生成描述" maxLength={promptMaxCharacters} rows={6} placeholder={selectedTexts.length ? '补充说明（可选），如画面风格、镜头运动…' : '描述视频内容，或通过＋添加脚本附件和图片…'} value={prompt} disabled={disabled || submitting} onChange={event => setPrompt(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit() } }} />
      <div className="design-video-composer-meta">
        <button type="button" onClick={copyNodeId}>复制ID</button>
        <span className="design-video-copy-icon" aria-hidden="true" />
        <span className="design-video-text-icon" aria-hidden="true">T</span>
        <span title="脚本附件与补充说明的总字数">{generationPrompt.length} / {promptMaxCharacters}</span>
      </div>
    </div>
    {promptTooLong && <p className="design-video-material-error" role="alert">脚本附件与补充说明共 {generationPrompt.length} 字，超过当前模型 {promptMaxCharacters} 字上限，请精简内容或移除附件。</p>}
    {modelOpen && canChooseModel && <section ref={modelPanel} className="design-video-model-picker-popover" role="dialog" aria-label="选择视频模型"><div className="design-video-model-options">{videoModels.map(model => <button type="button" key={model.id} className={videoModel?.id === model.id ? 'is-selected' : undefined} aria-pressed={videoModel?.id === model.id} onClick={() => { setModelId(model.id); setGenerationMode(defaultComposerMode(model)); setAspectRatio(''); setResolution(''); setDuration(''); setFirstFrameId(''); setLastFrameId(''); setReferenceIds([]); setFramePicker(undefined); setModelOpen(false) }}>{model.display_name}</button>)}</div></section>}
    {settingsOpen && <section ref={settingsPanel} className="design-video-settings" role="dialog" aria-label="视频生成设置">
      {tabModes.length > 0 && <span className="design-video-settings-label">生成方式</span>}
      {tabModes.length > 0 && <div className="design-video-mode-tabs" role="tablist" aria-label="生成方式">
        {tabModes.map(mode => <button type="button" role="tab" aria-selected={generationMode === mode} key={mode} onClick={() => { setGenerationMode(mode); setAspectRatio(''); setFramePicker(undefined) }}>{COMPOSER_MODE_LABELS[mode]}</button>)}
      </div>}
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
      {canChooseModel ? <button ref={modelTrigger} type="button" className="design-video-model" title="选择视频模型" aria-label={`选择视频模型，当前为${videoModel?.display_name ?? '默认视频模型'}`} aria-expanded={modelOpen} onClick={() => { setModelOpen(value => !value); setSettingsOpen(false); setFramePicker(undefined) }}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 7v2M4 5v6M6 3.5v9M8 6v4M10 4.5v7M12 6v4M14 7v2" /></svg>
        <span>{videoModel?.display_name ?? node.parameters?.model ?? '默认视频模型'}</span>
      </button> : <span className="design-video-model" title={videoModel?.display_name ?? '默认视频模型'}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 7v2M4 5v6M6 3.5v9M8 6v4M10 4.5v7M12 6v4M14 7v2" /></svg>
        <span>{videoModel?.display_name ?? node.parameters?.model ?? '默认视频模型'}</span>
      </span>}
      <span className="design-video-divider" aria-hidden="true" />
      <button ref={settingsTrigger} type="button" className="design-video-settings-trigger" aria-label={`视频生成参数：${COMPOSER_MODE_LABELS[generationMode]}，${selectedAspectRatio}，${selectedResolution}，${selectedDuration}秒`} aria-expanded={settingsOpen} onClick={() => { setSettingsOpen(value => !value); setModelOpen(false); setFramePicker(undefined) }}>
        <span>{COMPOSER_MODE_LABELS[generationMode]}</span>
        <span className="is-ratio"><span className="design-video-ratio-icon" aria-hidden="true" />{selectedAspectRatio}</span>
        <span>{selectedResolution}</span>
        <span className="is-duration"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.2" /><path d="M8 4.8V8l2.2 1.3" /></svg>{selectedDuration}s</span>
      </button>
      <span className="design-video-control-spacer" />
      {submitting && <span className="design-video-submit-status" role="status">正在创建视频…</span>}
      <button type="submit" aria-label="开始重新生成视频" disabled={disabled || submitting || !generationPrompt || promptTooLong || !onSubmit || !videoModel || !framesReady}>{submitting ? '…' : <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 12.5V3.5M4.5 7 8 3.5 11.5 7" /></svg>}</button>
    </div>
  </form>
}

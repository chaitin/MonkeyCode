/**
 * [INPUT]: 媒体工程草稿、预览时钟、共享导出任务和公共菜单。
 * [OUTPUT]: 多轨工程编辑与播放，图片页支持画布图片与 SVG；容器字幕随视频片段预览，音频分离原子静音原片，音频条可点音量线，锁定时保留只读预览和导出。轨道高度切换的选中底板滑动。
 * [POS]: 画布媒体工程内容与独立工程编辑器；修改先进入草稿，保存与导出分离。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { MEDIA_PROJECT_VOLUME_KEYFRAME_LIMIT, type CanvasNode, type MediaProjectTextStyle, type MediaProjectCanvasNode, type MediaProjectClip, type MediaProjectMediaClip, type MediaProjectTrack, type MediaProjectTrackKind, type MediaProjectVolumeKeyframe } from '@monkeyai/protocol'
import { SlidingTrack } from '@monkeyai/ui/components/sliding-indicator'
import { SelectField } from '@/shared/ui/SelectField'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { AudioClipWaveform } from './AudioNodeContent'
import { downloadMediaProject, serializeMediaProjectFcpxml } from './media-project-export'
import { cancelMediaProjectExport, mediaProjectExportKey, startMediaProjectExport, useMediaProjectExportJobs, type MediaProjectCanvasExport } from './media-project-export-jobs'
import { MediaProjectExportDialog, mediaProjectExportPresets, type MediaProjectExportChoice, type MediaProjectExportDestination } from './MediaProjectExportDialog'
import { MEDIA_PROJECT_MAX_TRACKS, MEDIA_PROJECT_SOURCE_DRAG_TYPE, appendProjectSource, mediaProjectDuration, projectSourceAccepted, projectSourceFromNode, type MediaProjectSource } from './media-project-sources'
import { readProjectFileMetadata, type ProjectFileMetadata } from './media-project-files'
import { mediaProjectTrimRange, trimMediaProjectClip, type MediaProjectTrimEdge } from './media-project-trim'
import { closeMediaProjectClipGap, mediaProjectClipGapStart, moveMediaProjectClipToTrack } from './media-project-arrange'
import { MediaProjectSourcePicker } from './MediaProjectSourcePicker'
import { MediaProjectEffectsPanel } from './MediaProjectEffectsPanel'
import { MediaProjectAdjustPanel } from './MediaProjectAdjustPanel'
import { mediaProjectPlaybackRate, updateMediaProjectSpeed } from './media-project-speed'
import { mediaProjectPreparedSourceTime, needsPreparedSpeed } from './media-project-local-media'
import { useMediaProjectProcessedSource } from './use-media-project-processed-source'
import { sliceMediaProjectSpeedClip } from './media-project-speed-slice'
import { applyMediaProjectVolumeSlice, mediaProjectVolumeAt, mediaProjectVolumeLine, normalizeMediaProjectVolumeKeyframes } from './media-project-volume'
import { DEFAULT_MEDIA_PROJECT_TRANSFORM, mediaProjectTextAppearance, mediaProjectVisualLayout, mediaProjectVisualTransform } from './media-project-adjustments'
import { prepareMediaProjectFont } from './media-project-fonts'
import { MediaProjectCropEditor } from './MediaProjectCropEditor'
import { hasMediaProjectBlend, mediaProjectBlend } from './media-project-blending'
import { MediaProjectTransitionPanel } from './MediaProjectTransitionPanel'
import { MediaProjectTransitionBoundary } from './MediaProjectTransitionBoundary'
import { MEDIA_PROJECT_TRANSITION_DRAG_TYPE, mediaProjectClipSourceTime, applyMediaProjectTransitionAtBoundary, isMediaProjectTransitionKind, mediaProjectTransitionBoundary, mediaProjectTransitionDropTarget, mediaProjectTransitionPreviewPair, mediaProjectTransitionRender, previousAdjacentClip, updateMediaProjectTransition } from './media-project-transitions'
import { MEDIA_PROJECT_EFFECT_DRAG_TYPE, applyMediaProjectEffectToClip, hasMediaProjectEffects, isMediaProjectEffectKind, mediaProjectEffectDropTarget, mediaProjectEffectGrading, mediaProjectEffectPreviewClip } from './media-project-effects'
import { ColorGradingRenderer } from './color-grading-renderer'
import { MediaProjectClock, useMediaProjectRevision, useMediaProjectValue } from './media-project-clock'
import { MediaProjectIcon, MediaProjectThumbnail, useWorkspaceMediaUrl } from './MediaProjectVisuals'
import { MediaProjectFilmstrip } from './MediaProjectFilmstrip'
import { MediaProjectVideoSubtitles } from './MediaProjectVideoSubtitles'
import { useVideoControlsIdle } from '@/shared/ui/VideoPlaybackControls'

const label = (kind: MediaProjectTrackKind) => kind === 'video' ? '视频' : kind === 'audio' ? '音频' : kind === 'text' ? '文本' : '字幕'
const format = (value: number) => `${Math.floor(value / 60_000).toString().padStart(2, '0')}:${Math.floor(value % 60_000 / 1000).toString().padStart(2, '0')}.${Math.floor(value % 1000 / 100)}`
/** 标尺刻度只显示到秒，避免小数让整行读数显得杂乱。 */
const stamp = (value: number) => `${Math.floor(value / 60_000).toString().padStart(2, '0')}:${Math.floor(value % 60_000 / 1000).toString().padStart(2, '0')}`

export interface MediaProjectSubtitleCue { startMs: number; durationMs: number; text: string }
interface MediaProjectClipContextMenu { left: number; top: number; trackId: string; clipId: string }
interface MediaProjectSourceTrackChoice { source: MediaProjectSource; tracks: MediaProjectTrack[] }

const parseSrtTime = (value: string) => {
  const match = value.trim().match(/^(\d+):(\d{2}):(\d{2})[,.](\d{3})$/)
  return match ? Number(match[1]) * 3_600_000 + Number(match[2]) * 60_000 + Number(match[3]) * 1_000 + Number(match[4]) : undefined
}

export function parseMediaProjectSrt(input: string): MediaProjectSubtitleCue[] {
  return input.replace(/^\uFEFF/, '').split(/\r?\n\s*\r?\n/).flatMap(block => {
    const lines = block.split(/\r?\n/).map(line => line.trimEnd())
    const timingIndex = lines.findIndex(line => line.includes('-->'))
    if (timingIndex < 0) return []
    const [start, end] = lines[timingIndex]!.split('-->').map(parseSrtTime)
    if (start === undefined || end === undefined || end <= start) return []
    const text = lines.slice(timingIndex + 1).join('\n').trim()
    return text ? [{ startMs: start, durationMs: end - start, text }] : []
  })
}

export function serializeMediaProjectSrt(tracks: MediaProjectTrack[]) {
  return tracks.filter(track => track.kind === 'subtitle').flatMap(track => track.clips.filter((clip): clip is Extract<MediaProjectClip, { kind: 'text' }> => clip.kind === 'text')).sort((left, right) => left.startMs - right.startMs).map((clip, index) => {
    const endMs = clip.startMs + clip.durationMs
    const time = (value: number) => `${Math.floor(value / 3_600_000).toString().padStart(2, '0')}:${Math.floor(value % 3_600_000 / 60_000).toString().padStart(2, '0')}:${Math.floor(value % 60_000 / 1000).toString().padStart(2, '0')},${Math.floor(value % 1000).toString().padStart(3, '0')}`
    return `${index + 1}\n${time(clip.startMs)} --> ${time(endMs)}\n${clip.text}`
  }).join('\n\n')
}

/** 素材库页签：音频素材并在「媒体」里列出，末尾提供当前片段的属性调整。 */
type MediaProjectLibraryTab = 'media' | 'graphic' | 'text' | 'effect' | 'transition' | 'adjust'
interface MediaProjectLibraryTabItem { id: MediaProjectLibraryTab; icon: 'video' | 'image' | 'text' | 'snap' | 'transition' | 'sliders'; title: string }
function libraryTabs(projectKind: MediaProjectCanvasNode['projectKind']): MediaProjectLibraryTabItem[] {
  const tabs: MediaProjectLibraryTabItem[] = [{ id: 'media', icon: 'video', title: '媒体' }]
  if (projectKind === 'video') tabs.push({ id: 'text', icon: 'text', title: '文字' })
  tabs.push({ id: 'graphic', icon: 'image', title: '图片' })
  if (projectKind === 'video') tabs.push({ id: 'effect', icon: 'snap', title: '效果' }, { id: 'transition', icon: 'transition', title: '转场' })
  tabs.push({ id: 'adjust', icon: 'sliders', title: '调整' })
  return tabs
}

export function activeProjectClips(tracks: MediaProjectTrack[], currentMs: number) {
  return tracks.filter(track => !track.hidden).flatMap(track => track.clips.filter(clip => currentMs >= clip.startMs && currentMs < clip.startMs + clip.durationMs).map(clip => ({ track, clip })))
}

/** 播放头前后各预留一段：相邻片段的媒体元素提前挂载并缓冲，切点不再重新请求地址、重新填缓冲。 */
export const MEDIA_PROJECT_PRELOAD_MS = 3_000
/** 拖动片段本体的最小位移：不足就还是点击，选中片段并把播放头停在片段开头。 */
const MEDIA_PROJECT_CLIP_DRAG_THRESHOLD_PX = 4
/** 拖动片段时的吸附距离（像素）：按时间轴宽度换算成毫秒，缩放后手感一致。 */
const MEDIA_PROJECT_CLIP_SNAP_PX = 8
/** 拖动片段靠近时间轴边缘时开始自动横向滚动。 */
const MEDIA_PROJECT_TIMELINE_EDGE_PX = 56
/** 与播放时钟的偏差超过这个值才跳帧纠偏；更小的偏差改用播放速率平滑追赶，不打断解码。 */
export const MEDIA_PROJECT_SYNC_TOLERANCE_MS = 500

/** 工程里所有非文字片段：转场、挂载窗口和播放共用同一份清单。 */
export function projectMediaClips(tracks: MediaProjectTrack[]) {
  return tracks.flatMap((track, trackIndex) => track.clips.filter((clip): clip is MediaProjectMediaClip => clip.kind !== 'text').sort((left, right) => left.startMs - right.startMs).map(clip => ({ track, trackIndex, clip })))
}

export function withinPreloadWindow(clip: MediaProjectMediaClip, currentMs: number, windowMs = MEDIA_PROJECT_PRELOAD_MS) {
  return currentMs >= clip.startMs - windowMs && currentMs <= clip.startMs + clip.durationMs + windowMs
}

/** 只给真正要动的帧赋值：播放时元素本身在走，重复 seek 会不停打断解码。 */
function seekMedia(element: HTMLMediaElement, seconds: number, tolerance: number) {
  if (Math.abs(element.currentTime - seconds) > tolerance) element.currentTime = Math.max(0, seconds)
}

export function splitMediaProjectClip(tracks: MediaProjectTrack[], trackId: string, clipId: string, atMs: number, createId = () => crypto.randomUUID()): MediaProjectTrack[] {
  return tracks.map(track => {
    if (track.id !== trackId || track.locked) return track
    const source = track.clips.find(clip => clip.id === clipId)
    if (!source || atMs <= source.startMs || atMs >= source.startMs + source.durationMs) return track
    const elapsed = atMs - source.startMs
    if (source.kind !== 'text' && (source.speed !== undefined || source.reversed || source.speedRamp)) {
      const left = sliceMediaProjectSpeedClip(source, 0, elapsed)
      const right = sliceMediaProjectSpeedClip(source, elapsed, source.durationMs, createId())
      return { ...track, clips: track.clips.flatMap(clip => clip.id === clipId ? [left, right] : [clip]) }
    }
    const left = source.kind === 'text' ? { ...source, durationMs: elapsed } : applyMediaProjectVolumeSlice({ ...source, durationMs: elapsed }, source, 0, elapsed, createId)
    const right = source.kind === 'text' ? { ...source, id: createId(), startMs: atMs, durationMs: source.durationMs - elapsed } : applyMediaProjectVolumeSlice({ ...source, id: createId(), startMs: atMs, durationMs: source.durationMs - elapsed }, source, elapsed, source.durationMs, createId)
    if (source.kind !== 'text') {
      const sourceStart = source.sourceStartMs ?? 0
      ;(left as MediaProjectMediaClip).sourceEndMs = sourceStart + elapsed
      ;(right as MediaProjectMediaClip).sourceStartMs = sourceStart + elapsed
    }
    return { ...track, clips: track.clips.flatMap(clip => clip.id === clipId ? [left, right] : [clip]) }
  })
}

function ProjectMedia({ sessionId, designPath, clip, currentMs, playing, muted, volume, visible, visual, maxPixels, size, displayScale, onPreparingChange }: { sessionId: string; designPath: string; clip: MediaProjectMediaClip; currentMs: number; playing: boolean; muted: boolean; volume: number; visible: boolean; visual: boolean; maxPixels: number; size: { width: number; height: number }; displayScale: number; onPreparingChange?(clipId: string, preparing: boolean): void }) {
  const sourceUrl = useWorkspaceMediaUrl(sessionId, `${designPath}/${clip.source}`)
  const prepared = useMediaProjectProcessedSource(clip, sourceUrl)
  const url = prepared.url
  const [naturalSize, setNaturalSize] = useState<{ url: string; width: number; height: number }>()
  const natural = naturalSize && naturalSize.url === url ? naturalSize : size
  const layout = mediaProjectVisualLayout(natural.width, natural.height, size.width, size.height, clip.transform)
  const crop = clip.transform?.crop ?? { x: 0, y: 0, width: 1, height: 1 }
  const windowStyle: CSSProperties = { width: `${layout.width / size.width * 100}%`, height: `${layout.height / size.height * 100}%`, left: '50%', top: '50%', transform: 'translate(-50%, -50%)', borderRadius: (clip.transform?.borderRadius ?? 0) * displayScale }
  const layerStyle: CSSProperties = { width: `${100 / crop.width}%`, height: `${100 / crop.height}%`, left: `${-crop.x / crop.width * 100}%`, top: `${-crop.y / crop.height * 100}%`, right: 'auto', bottom: 'auto', objectFit: 'fill', maxWidth: 'none', maxHeight: 'none' }
  const media = useRef<HTMLMediaElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const output = useRef<HTMLCanvasElement>(null)
  const renderer = useRef<ColorGradingRenderer | undefined>(undefined)
  const active = currentMs >= clip.startMs && currentMs < clip.startMs + clip.durationMs
  const [readyUrl, setReadyUrl] = useState<string>()
  const preparing = clip.kind !== 'image' && Boolean(clip.reversed || needsPreparedSpeed(clip)) && (active || visible) && (!url || readyUrl !== url)
  useEffect(() => {
    onPreparingChange?.(clip.id, preparing)
    return () => onPreparingChange?.(clip.id, false)
  }, [clip.id, preparing, onPreparingChange])
  const sourceTime = mediaProjectPreparedSourceTime(clip, mediaProjectClipSourceTime(clip, currentMs) / 1000, prepared)
  const { grading, extras } = useMemo(() => mediaProjectEffectGrading(clip.effects, clip.colorGrading, clip.chromaKey), [clip.effects, clip.colorGrading, clip.chromaKey])
  const [renderError, setRenderError] = useState('')
  // 有效果时真实元素隐藏，画面由 GPU 着色器输出，保证预览与导出走同一个着色器。
  const graded = visual && hasMediaProjectEffects(clip.effects, clip.colorGrading, clip.chromaKey, clip.masks)
  useEffect(() => {
    const element = media.current
    if (!element || !url) return
    // 这一段每帧都会跑（画面要跟着时钟走），所以属性只在真的不同时才写。
    // 片段音量与预览音量相乘：调预览音量不动片段自身的属性，导出仍用片段音量线。
    const targetVolume = Math.min(1, mediaProjectVolumeAt(clip, currentMs - clip.startMs) * volume)
    if (element.volume !== targetVolume) element.volume = targetVolume
    if (element.muted !== muted) element.muted = muted
    element.preservesPitch = clip.speedRamp?.pitchCorrection ?? true
    if (!active) {
      if (!element.paused) element.pause()
      if (element.playbackRate !== 1) element.playbackRate = 1
      // 离散定位到转场后半段时也要读取尾帧，不能依赖之前恰好播放到这里。
      if (visible && visual) seekMedia(element, sourceTime, .05)
      else if (currentMs < clip.startMs) seekMedia(element, sourceTime, .2)
      return
    }
    const drift = sourceTime - element.currentTime
    // 播放中几百毫秒以内的偏差用变速追平，超过阈值才跳帧；暂停时画面必须跟当前位置一致，所以按帧对齐。
    const speed = mediaProjectPlaybackRate(clip, currentMs) / (prepared.retimedSpeed ?? 1)
    if (speed > 0 && speed <= 16 && Math.abs(drift) * 1000 > (playing ? MEDIA_PROJECT_SYNC_TOLERANCE_MS * Math.min(1, speed) : 50)) seekMedia(element, sourceTime, Math.min(.05, speed * .05))
    const frameDriven = speed === 0 || speed > 16
    if (frameDriven) {
      if (!element.paused) element.pause()
      if (!element.seeking) seekMedia(element, sourceTime, .001)
    } else {
      const rate = playing ? Math.max(.0625, Math.min(16, speed * Math.max(.9, Math.min(1.1, 1 + drift / speed * .5)))) : speed
      if (Math.abs(element.playbackRate - rate) > .01) element.playbackRate = rate
      if (playing && element.paused) void element.play().catch(() => {})
      if (!playing && !element.paused) element.pause()
    }
  }, [active, clip, currentMs, muted, playing, prepared.retimedSpeed, sourceTime, url, visible, visual, volume])
  // 素材地址异步到达后画布才挂载；初始化也要跟随地址，避免重新打开带效果的片段时漏建上下文。
  useEffect(() => {
    const canvas = graded ? output.current : null
    if (!canvas) return
    try {
      renderer.current = new ColorGradingRenderer(canvas, { preserveDrawingBuffer: false, preserveAlpha: true, verify: 'on-change' })
      setRenderError('')
    } catch (error) { setRenderError(error instanceof Error ? error.message : '效果预览初始化失败') }
    return () => { renderer.current?.dispose(); renderer.current = undefined }
  }, [graded, url])
  useEffect(() => {
    // 离屏片段（还在预加载或已经过去）不跑绘制循环，不占 GPU；重新可见时再起。
    if (!graded || !visible || !renderer.current) return
    setRenderError('')
    let frame = 0, disposed = false
    const draw = (now: number) => {
      const canvas = output.current
      const element: HTMLVideoElement | HTMLImageElement | null = media.current instanceof HTMLVideoElement ? media.current : image.current
      const render = renderer.current
      if (!disposed && canvas?.isConnected && element && render) {
        const width = element instanceof HTMLVideoElement ? element.videoWidth : element.naturalWidth
        const height = element instanceof HTMLVideoElement ? element.videoHeight : element.naturalHeight
        // 元数据已有尺寸不代表视频帧已解码，不能把尚未就绪的帧上传到 GPU。
        if (width && height && (element instanceof HTMLVideoElement ? element.readyState >= 2 : element.complete)) {
          try { render.render(element, width, height, grading, now / 1000, maxPixels, extras, clip.masks) }
          catch (error) { setRenderError(error instanceof Error ? error.message : '效果预览失败'); return }
        }
      }
      if (!disposed) frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => { disposed = true; cancelAnimationFrame(frame) }
  }, [clip.masks, extras, graded, grading, maxPixels, url, visible])
  if (!url) return prepared.error ? <span role="alert" className="media-project-render-error">{prepared.error}</span> : prepared.progress ? <span role="status">正在本地处理素材 {Math.round(prepared.progress.progress * 100)}%</span> : null
  if (clip.kind === 'audio') return <audio ref={media as RefObject<HTMLAudioElement>} src={url} preload="auto" onLoadedData={() => setReadyUrl(url)} />
  if (clip.kind === 'image') {
    if (!visual) return null
    return <><div className="media-project-media-window" style={windowStyle}>{graded && <canvas key="output" ref={output} className="media-project-player-layer" role="img" aria-label={`${clip.title || '图片'}效果预览`} style={layerStyle} />}<img key="source" ref={image} crossOrigin="anonymous" className={graded ? 'media-project-effect-source' : 'media-project-player-layer'} style={layerStyle} src={url} alt={clip.title ?? ''} aria-hidden={graded || undefined} draggable={false} onLoad={event => { const element = event.currentTarget; if (element.naturalWidth > 0 && element.naturalHeight > 0) setNaturalSize({ url, width: element.naturalWidth, height: element.naturalHeight }) }} /></div>{renderError && graded && <span role="alert" className="media-project-render-error">{renderError}</span>}</>
  }
  return <><div className="media-project-media-window" style={windowStyle}>{graded && <canvas key="output" ref={output} className="media-project-player-layer" role="img" aria-label={`${clip.title || '视频'}效果预览`} style={layerStyle} />}<video key="source" ref={media as RefObject<HTMLVideoElement>} className={graded ? 'media-project-effect-source' : visual ? 'media-project-player-layer' : 'media-project-audio-only'} crossOrigin="anonymous" style={layerStyle} src={url} preload="auto" playsInline onLoadedMetadata={event => { const element = event.currentTarget; if (element.videoWidth > 0 && element.videoHeight > 0) setNaturalSize({ url, width: element.videoWidth, height: element.videoHeight }) }} onLoadedData={() => setReadyUrl(url)} />{visual && Boolean(clip.subtitles?.length) && <MediaProjectVideoSubtitles clip={clip} currentMs={currentMs} width={natural.width} height={natural.height} maxPixels={maxPixels} style={layerStyle} />}</div>{renderError && graded && <span role="alert" className="media-project-render-error">{renderError}</span>}</>
}

function LazyAudioWaveform({ sessionId, path, sourceStartMs, durationMs }: { sessionId: string; path: string; sourceStartMs: number; durationMs: number }) {
  const host = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (!host.current || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect() } }, { rootMargin: '160px' })
    observer.observe(host.current)
    return () => observer.disconnect()
  }, [])
  return <span ref={host} className="media-project-waveform-host">{visible && <AudioClipWaveform sessionId={sessionId} path={path} sourceStartMs={sourceStartMs} durationMs={durationMs} />}</span>
}

/** 一次元数据探测同时提供裁剪时长和原版对齐所需的真实素材尺寸。 */
function useProjectSourceMetadata(sessionId: string, designPath: string, clip: MediaProjectClip | undefined) {
  const media = clip && clip.kind !== 'text' ? { kind: clip.kind, source: clip.source } : undefined
  const { kind, source } = media ?? {}
  const url = useWorkspaceMediaUrl(sessionId, source ? `${designPath}/${source}` : undefined)
  const key = `${kind}:${url}`
  const [metadata, setMetadata] = useState<ProjectFileMetadata & { key: string }>()
  useEffect(() => {
    if (!url || !kind || !source) return
    const controller = new AbortController()
    readProjectFileMetadata(url, kind, controller.signal).then(value => { if (!controller.signal.aborted) setMetadata({ ...value, key }) }).catch(() => {})
    return () => controller.abort()
  }, [key, kind, source, url])
  return metadata?.key === key ? metadata : undefined
}

/** 舞台只订阅播放推进：每帧重建的只有画面这几层，不再带上整条时间轴、素材库和属性面板。 */
/** 预览舞台按工程尺寸等比装进可视区，读数与导出同一比例；尺寸还没量到或不可用时返回 undefined，舞台照旧铺满。 */
export function fittedMediaProjectStage(size: { width: number; height: number }, available: { width: number; height: number }) {
  if (!(size.width > 0) || !(size.height > 0) || !(available.width > 0) || !(available.height > 0)) return undefined
  const scale = Math.min(available.width / size.width, available.height / size.height)
  return { width: Math.max(1, Math.floor(size.width * scale)), height: Math.max(1, Math.floor(size.height * scale)) }
}

type MediaProjectTextOverlayProps = {
  clip: Extract<MediaProjectClip, { kind: 'text' }>
  style: CSSProperties
  editable: boolean
  selected: boolean
  editing: boolean
  onSelect?(): void
  onBeginEdit?(): void
  onChange?(value: string): void
  onBeginTransform?(): void
  onTransform?(change: { x?: number; y?: number; fontSize?: number; rotation?: number }): void
  onEndTransform?(): void
  onEndEdit?(): void
  onCancelEdit?(): void
}

type TextTransform = { pointerId: number; kind: 'move' | 'resize' | 'rotate'; x: number; y: number; startX: number; startY: number; startFontSize: number; startRotation: number; startAngle: number; handle?: string }

function MediaProjectTextOverlay({ clip, style, editable, selected, editing, onSelect, onBeginEdit, onChange, onBeginTransform, onTransform, onEndTransform, onEndEdit, onCancelEdit }: MediaProjectTextOverlayProps) {
  const element = useRef<HTMLDivElement>(null)
  const transform = useRef<TextTransform | null>(null)
  const [transforming, setTransforming] = useState(false)
  useEffect(() => {
    if (!editing || !element.current) return
    element.current.textContent = clip.text
    element.current.focus({ preventScroll: true })
    const selection = window.getSelection()
    const range = document.createRange()
    range.selectNodeContents(element.current)
    range.collapse(false)
    selection?.removeAllRanges()
    selection?.addRange(range)
  }, [clip.id, editing])
  const beginTransform = (event: ReactPointerEvent<HTMLElement>, kind: TextTransform['kind'], handle?: string) => {
    if (!editable || editing || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    onSelect?.()
    onBeginTransform?.()
    setTransforming(true)
    const stage = element.current?.closest<HTMLElement>('.media-project-player-stage')?.getBoundingClientRect()
    const bounds = element.current?.getBoundingClientRect()
    const centerX = (bounds?.left ?? event.clientX) + (bounds?.width ?? 0) / 2
    const centerY = (bounds?.top ?? event.clientY) + (bounds?.height ?? 0) / 2
    const startAngle = Math.atan2(event.clientY - centerY, event.clientX - centerX) * 180 / Math.PI
    transform.current = { pointerId: event.pointerId, kind, handle, x: clip.style.x ?? .5, y: clip.style.y ?? .5, startX: event.clientX, startY: event.clientY, startFontSize: clip.style.fontSize, startRotation: clip.style.rotation ?? 0, startAngle }
    event.currentTarget.setPointerCapture(event.pointerId)
    if (stage) transform.current.x = clip.style.x ?? (centerX - stage.left) / stage.width
  }
  const moveTransform = (event: ReactPointerEvent<HTMLElement>) => {
    const current = transform.current
    if (!current || current.pointerId !== event.pointerId || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    event.preventDefault()
    event.stopPropagation()
    const dx = event.clientX - current.startX, dy = event.clientY - current.startY
    if (current.kind === 'move') {
      const stage = element.current?.closest<HTMLElement>('.media-project-player-stage')?.getBoundingClientRect()
      if (!stage?.width || !stage.height) return
      onTransform?.({ x: Math.min(1, Math.max(0, current.x + dx / stage.width)), y: Math.min(1, Math.max(0, current.y + dy / stage.height)) })
    } else if (current.kind === 'resize') {
      const direction = current.handle?.includes('w') || current.handle?.includes('n') ? -1 : 1
      const stage = element.current?.closest<HTMLElement>('.media-project-player-stage')
      const scale = stage?.getBoundingClientRect().width && stage.dataset.projectWidth ? stage.getBoundingClientRect().width / Number(stage.dataset.projectWidth) : 1
      onTransform?.({ fontSize: Math.min(500, Math.max(12, current.startFontSize + direction * (dx + dy) * .18 / scale)) })
    } else {
      const bounds = element.current?.getBoundingClientRect()
      if (!bounds) return
      const angle = Math.atan2(event.clientY - (bounds.top + bounds.height / 2), event.clientX - (bounds.left + bounds.width / 2)) * 180 / Math.PI
      onTransform?.({ rotation: current.startRotation + angle - current.startAngle })
    }
  }
  const endTransform = (event: ReactPointerEvent<HTMLElement>) => {
    if (!transform.current || transform.current.pointerId !== event.pointerId) return
    event.stopPropagation()
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    transform.current = null
    setTransforming(false)
    onEndTransform?.()
  }
  const handle = (name: string, label: string) => <button type="button" tabIndex={-1} aria-label={label} className={`media-project-text-handle handle-${name}`} onPointerDown={event => beginTransform(event, 'resize', name)} onPointerMove={moveTransform} onPointerUp={endTransform} onPointerCancel={endTransform} />
  return <div key={`${clip.id}:${editing ? 'editing' : 'view'}`} ref={element} data-clip-id={clip.id} className={`media-project-player-subtitle${editable ? ' is-text-editable' : ''}${selected ? ' is-text-selected' : ''}${editing ? ' is-text-editing' : ''}${transforming ? ' is-text-dragging' : ''}`} style={style} role={editable ? 'textbox' : undefined} aria-label={editable ? '编辑文本内容' : undefined} tabIndex={editable ? 0 : undefined} contentEditable={editable && editing} suppressContentEditableWarning onPointerDown={event => { if (!editable) return; if (event.target instanceof HTMLButtonElement) return; beginTransform(event, 'move') }} onPointerMove={moveTransform} onPointerUp={endTransform} onPointerCancel={endTransform} onClick={event => { if (!editable) return; event.stopPropagation(); onSelect?.() }} onDoubleClick={event => { if (!editable) return; event.stopPropagation(); onBeginEdit?.() }} onInput={event => onChange?.(event.currentTarget.textContent ?? '')} onBlur={() => editing && onEndEdit?.()} onKeyDown={event => { if (!editing) return; event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); onCancelEdit?.() } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); onEndEdit?.() } }}>{!editing ? clip.text : null}{editable && selected && !editing ? <><span className="media-project-text-selection-box" aria-hidden="true" />{handle('nw', '缩小文本左上角')}{handle('ne', '调整文本右上角')}{handle('sw', '调整文本左下角')}{handle('se', '放大文本右下角')}<button type="button" tabIndex={-1} aria-label="旋转文本" className="media-project-text-rotate" onPointerDown={event => beginTransform(event, 'rotate')} onPointerMove={moveTransform} onPointerUp={endTransform} onPointerCancel={endTransform}><span aria-hidden="true" /></button></> : null}</div>
}

function MediaProjectStage({ sessionId, designPath, node, tracks, compact, size, volume, muted, zoom, clock, playing, durationMs, onPreparingChange, selectedClipId, editingTextClipId, onSelectTextClip, onClearTextSelection, onBeginTextEdit, onTextChange, onBeginTextTransform, onTextTransform, onEndTextTransform, onEndTextEdit, onCancelTextEdit }: { sessionId: string; designPath: string; node: MediaProjectCanvasNode; tracks: MediaProjectTrack[]; compact: boolean; size: { width: number; height: number }; volume: number; muted: boolean; zoom: number; clock: MediaProjectClock; playing: boolean; durationMs: number; onPreparingChange?(clipId: string, preparing: boolean): void; selectedClipId?: string; editingTextClipId?: string; onSelectTextClip?: (clipId: string) => void; onClearTextSelection?: () => void; onBeginTextEdit?: (clipId: string) => void; onTextChange?: (clipId: string, value: string) => void; onBeginTextTransform?: () => void; onTextTransform?: (clipId: string, change: { x?: number; y?: number; fontSize?: number; rotation?: number }) => void; onEndTextTransform?: () => void; onEndTextEdit?: () => void; onCancelTextEdit?: () => void }) {
  const currentMs = useMediaProjectValue(clock)
  const viewport = useRef<HTMLDivElement>(null)
  const [stage, setStage] = useState<{ width: number; height: number }>()
  const [textScale, setTextScale] = useState(1)
  const [maxPixels, setMaxPixels] = useState(1280)
  const [fontError, setFontError] = useState('')
  useEffect(() => {
    let disposed = false
    setFontError('')
    void Promise.all(tracks.filter(track => !track.hidden).flatMap(track => track.clips.filter(clip => clip.kind === 'text').map(clip => prepareMediaProjectFont(clip.style, clip.text)))).catch(error => { if (!disposed) setFontError(error instanceof Error ? error.message : '文字字体加载失败') })
    return () => { disposed = true }
  }, [tracks])
  // 舞台尺寸跟着可视区与工程比例算，同时给出纹理上传尺寸：紧凑播放器只有几百像素宽，不必再跑满 1280。
  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const measure = () => {
      const style = getComputedStyle(element)
      const available = {
        width: element.clientWidth - parseFloat(style.paddingLeft || '0') - parseFloat(style.paddingRight || '0'),
        height: element.clientHeight - parseFloat(style.paddingTop || '0') - parseFloat(style.paddingBottom || '0'),
      }
      // 画布上的紧凑播放器就长在容器里，容器尺寸即工程尺寸，不再第二次等比缩放。
      const fitted = compact ? undefined : fittedMediaProjectStage(size, available)
      setStage(fitted)
      setTextScale((fitted?.width || element.clientWidth || size.width) / size.width)
      setMaxPixels(Math.max(320, Math.min(1280, Math.round((fitted?.width || element.clientWidth || 1280) * Math.min(2, window.devicePixelRatio || 1)))))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [compact, size.height, size.width])
  const active = activeProjectClips(tracks, currentMs)
  const media = projectMediaClips(tracks)
  const blending = tracks.some(track => !track.hidden && track.clips.some(clip => clip.kind !== 'audio' && (hasMediaProjectBlend(clip) || clip.kind !== 'text' && (clip.chromaKey?.enabled || clip.masks?.length))))
  // 转场期间前一片段要延长显示，所以可见性由转场状态决定，而不是只看是否落在片段区间内。
  const transitions = mediaProjectTransitionRender(media.filter(item => item.track.kind === 'video').map(item => item.clip), currentMs, tracks)
  // 挂载窗口比可见范围大一圈：相邻片段提前缓冲，切点只切可见性，不重建元素、不重新取地址。
  return <div ref={viewport} className="media-project-player-viewport">
    {/* 放大看局部：舞台按比例缩放的，可视区负责裁掉溢出，播放条不会被画面压住 */}
    <div className="media-project-player-stage" data-project-width={size.width} style={{ ...stage, background: blending ? '#000000' : undefined, transform: zoom === 1 ? undefined : `scale(${zoom})` }} onPointerDown={event => { if (!(event.target as Element).closest('.media-project-player-subtitle')) onClearTextSelection?.() }}>
      <div className="media-project-composition">
      {media.filter(({ clip }) => withinPreloadWindow(clip, currentMs)).map(({ track, trackIndex, clip }) => {
        const visible = track.kind !== 'video' || transitions.visible(clip)
        const enter = visible && track.kind === 'video' ? transitions.enter(clip) : undefined
        const exitOpacity = visible && track.kind === 'video' ? transitions.exit(clip) : undefined
        const exitTransform = visible && track.kind === 'video' ? transitions.exitTransform(clip) : undefined
        const blend = mediaProjectBlend(clip)
        const style: CSSProperties = { zIndex: trackIndex + 1, mixBlendMode: blend.mode }
        if (enter) Object.assign(style, { opacity: enter.opacity, transform: `translateX(${enter.translateX}%) scale(${enter.scale})`, clipPath: enter.wipe < 100 ? `inset(0 ${100 - enter.wipe}% 0 0)` : undefined })
        else if (exitOpacity !== undefined || exitTransform) {
          if (exitOpacity !== undefined) style.opacity = 1 - exitOpacity
          if (exitTransform) style.transform = `translateX(${exitTransform.translateX}%) scale(${exitTransform.scale})`
        }
        else if (!visible) style.visibility = 'hidden'
        style.opacity = Number(style.opacity ?? 1) * blend.opacity
        return <div className="media-project-player-layer-wrap" style={style} key={clip.id}><div className="media-project-visual-transform" style={{ transform: mediaProjectVisualTransform(clip.transform), opacity: (clip.transform ?? DEFAULT_MEDIA_PROJECT_TRANSFORM).opacity }}><ProjectMedia sessionId={sessionId} designPath={designPath} clip={clip} currentMs={currentMs} playing={playing} muted={muted || Boolean(track.muted)} volume={volume} visible={visible} visual={!track.hidden && track.kind === 'video'} maxPixels={maxPixels} size={size} displayScale={textScale} onPreparingChange={onPreparingChange} /></div></div>
      })}
      {transitions.fade && <div className="media-project-player-fade" style={{ background: transitions.fade.color, opacity: transitions.fade.opacity }} aria-hidden="true" />}
      {node.projectKind === 'audio' && <div className="media-project-audio-overview" aria-hidden="true">{Array.from({ length: 52 }, (_, index) => <i key={index} style={{ height: `${18 + Math.abs(Math.sin(index * 1.37)) * 68}%` }} />)}</div>}
      {active.filter(item => item.clip.kind === 'text').map(({ track, clip }) => clip.kind === 'text' && <MediaProjectTextOverlay key={`${track.id}:${clip.id}`} clip={clip} editable={!compact && track.kind === 'text' && !track.locked && !node.locked} selected={selectedClipId === clip.id} editing={editingTextClipId === clip.id} style={{ ...mediaProjectTextAppearance(clip.style, textScale), mixBlendMode: mediaProjectBlend(clip).mode, fontFamily: clip.style.fontFamily, fontSize: clip.style.fontSize * textScale, fontWeight: clip.style.fontWeight, color: clip.style.color, textAlign: clip.style.textAlign, lineHeight: clip.style.lineHeight, letterSpacing: clip.style.letterSpacing * textScale, padding: `${3 * textScale}px ${8 * textScale}px`, borderRadius: 4 * textScale, boxSizing: 'border-box', overflowWrap: 'anywhere', backgroundColor: clip.style.backgroundColor, opacity: (clip.style.opacity ?? 1) * mediaProjectBlend(clip).opacity, ...(clip.style.x === undefined && clip.style.y === undefined && clip.style.rotation === undefined ? {} : { right: 'auto', bottom: 'auto', left: `${(clip.style.x ?? .5) * 100}%`, top: `${(clip.style.y ?? .87) * 100}%`, margin: 0, transform: `translate(-50%, -50%) rotate(${clip.style.rotation ?? 0}deg) scale(${clip.style.scaleX ?? 1}, ${clip.style.scaleY ?? 1})` }) }} onSelect={() => onSelectTextClip?.(clip.id)} onBeginEdit={() => onBeginTextEdit?.(clip.id)} onChange={value => onTextChange?.(clip.id, value)} onBeginTransform={onBeginTextTransform} onTransform={change => onTextTransform?.(clip.id, change)} onEndTransform={onEndTextTransform} onEndEdit={onEndTextEdit} onCancelEdit={onCancelTextEdit} />)}
      {fontError && <span className="media-project-render-error" role="alert">{fontError}</span>}
      {!durationMs && <span className="media-project-player-empty">点击「添加素材」，从画布或资源文件导入</span>}
      </div>
    </div>
  </div>
}

/** 播放位置只订阅播放推进：时间读数与进度条不再带着整个工作台一起重渲染。 */
function MediaProjectProgress({ clock, durationMs, onSeek }: { clock: MediaProjectClock; durationMs: number; onSeek(value: number): void }) {
  const currentMs = useMediaProjectValue(clock)
  return <input aria-label="媒体工程播放位置" type="range" min="0" max={Math.max(1, durationMs)} step="10" value={currentMs} onChange={event => onSeek(Number(event.target.value))} />
}

/** 读数与进度条分开订阅：设计稿把读数放在播放条左侧，进度条独占一行铺满。 */
function MediaProjectTime({ clock, durationMs }: { clock: MediaProjectClock; durationMs: number }) {
  const currentMs = useMediaProjectValue(clock)
  return <span className="media-project-player-time">{format(currentMs)} / {format(durationMs)}</span>
}

/** 工程分辨率菜单的比例档位；实际尺寸仍写入工程，当前尺寸不在档位里时显示为自定义读数。 */
const MEDIA_PROJECT_RATIO_PRESETS = [
  { value: '16:9', label: '16:9', width: 1920, height: 1080 },
  { value: '4:3', label: '4:3', width: 1440, height: 1080 },
  { value: '2.35:1', label: '2.35:1', width: 1920, height: 817 },
  { value: '2:1', label: '2:1', width: 1920, height: 960 },
  { value: '1.85:1', label: '1.85:1', width: 1920, height: 1038 },
  { value: '9:16', label: '9:16', width: 1080, height: 1920 },
  { value: '3:4', label: '3:4', width: 1080, height: 1440 },
  { value: '5.8-inch', label: '5.8寸', width: 1080, height: 2160 },
  { value: '1:1', label: '1:1', width: 1080, height: 1080 },
  { value: '1:2', label: '1:2', width: 1080, height: 2160 },
] as const
/** 预览缩放档位：100% 是画面刚好装进可视区的大小，再放大就是局部查看。 */
const MEDIA_PROJECT_ZOOMS = [.5, 1, 1.5, 2] as const
const sizeKey = (value: { width: number; height: number }) => `${value.width}:${value.height}`

export function mediaProjectRatioMarkSize(width: number, height: number, maxWidth = 28, maxHeight = 26) {
  const safeWidth = Math.max(1, width)
  const safeHeight = Math.max(1, height)
  const scale = Math.min(maxWidth / safeWidth, maxHeight / safeHeight)
  return { width: safeWidth * scale, height: safeHeight * scale }
}

function MediaProjectRatioMark({ width, height, maxWidth = 28, maxHeight = 26 }: { width: number; height: number; maxWidth?: number; maxHeight?: number }) {
  // 示例框按选项的真实宽高比等比缩放，1:1、横屏和竖屏都与文字一致。
  const mark = mediaProjectRatioMarkSize(width, height, maxWidth, maxHeight)
  return <span className="media-project-ratio-mark" style={mark} aria-hidden="true" />
}

function MediaProjectRatioMenu({ node, size, onSizeChange }: { node: MediaProjectCanvasNode; size: { width: number; height: number }; onSizeChange?(value: { width: number; height: number }): void }) {
  const selected = MEDIA_PROJECT_RATIO_PRESETS.find(preset => preset.width === size.width && preset.height === size.height)
  const apply = (width: number, height: number) => onSizeChange?.({ width, height })
  return <DropdownMenu>
    <DropdownMenuTrigger className="media-project-ratio-trigger" aria-label="工程分辨率" title="工程分辨率" disabled={node.locked || !onSizeChange}>
      <MediaProjectRatioMark width={size.width} height={size.height} maxWidth={13} maxHeight={9} />
      <span>{sizeKey(size)}</span>
    </DropdownMenuTrigger>
    <DropdownMenuContent className="media-project-ratio-menu" align="end" side="top" sideOffset={8} onPointerDown={event => event.stopPropagation()}>
      <DropdownMenuItem onClick={() => apply(projectSize(node).width, projectSize(node).height)}>适应（原始）</DropdownMenuItem>
      <DropdownMenuItem onClick={() => apply(size.width, size.height)}>自定义</DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuRadioGroup value={selected?.value ?? ''} onValueChange={value => {
        const preset = MEDIA_PROJECT_RATIO_PRESETS.find(item => item.value === value)
        if (preset) apply(preset.width, preset.height)
      }}>
        {MEDIA_PROJECT_RATIO_PRESETS.map((preset, index) => <Fragment key={preset.value}>
          {index === 5 && <DropdownMenuSeparator />}
          <DropdownMenuRadioItem value={preset.value} className={`media-project-ratio-option${selected?.value === preset.value ? ' is-selected' : ''}`}>
            <span>{preset.label}</span>
            <MediaProjectRatioMark width={preset.width} height={preset.height} />
          </DropdownMenuRadioItem>
        </Fragment>)}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>
}

function MediaProjectVideoControls({ clock, durationMs, playing, muted, visible, onSeek, onToggle, onMute }: { clock: MediaProjectClock; durationMs: number; playing: boolean; muted: boolean; visible: boolean; onSeek(value: number): void; onToggle(): void; onMute(): void }) {
  const controls = useRef<HTMLDivElement>(null)
  const currentMs = useMediaProjectValue(clock)
  const [fullscreen, setFullscreen] = useState(false)
  const [error, setError] = useState('')
  const idle = useVideoControlsIdle(controls, playing, visible, fullscreen)
  useEffect(() => {
    const sync = () => setFullscreen(Boolean(document.fullscreenElement?.contains(controls.current)))
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])
  return <div ref={controls} className="video-playback-controls" hidden={idle || !visible && !fullscreen} role="group" aria-label="视频播放控制" onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()} onKeyUp={event => event.stopPropagation()}>
    <div className="video-playback-row">
      <button type="button" aria-label={playing ? '暂停媒体工程' : '播放媒体工程'} disabled={!durationMs} onClick={onToggle}><svg viewBox="0 0 24 24" aria-hidden="true"><path className="video-playback-solid" d={playing ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'm7 3 14 9-14 9Z'} /></svg></button>
      <span className="video-playback-time">{stamp(currentMs)} / {stamp(durationMs)}</span>
      <span className="video-playback-spacer" />
      <button type="button" aria-label={muted ? '开启声音' : '静音'} aria-pressed={muted} disabled={!durationMs} onClick={onMute}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m11 3-6 5H2v8h3l6 5Z" />{muted ? <path d="m16 8 6 8m0-8-6 8" /> : <path d="M15 7a7 7 0 0 1 0 10m4-13a11 11 0 0 1 0 16" />}</svg></button>
      <button type="button" aria-label={fullscreen ? '退出全屏' : '全屏播放'} onClick={async () => {
        setError('')
        try {
          if (fullscreen) await document.exitFullscreen()
          else await controls.current?.closest<HTMLElement>('.media-project-player')?.requestFullscreen()
        } catch { setError('无法进入全屏，请重试') }
      }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={fullscreen ? 'M9 2v7H2m13-7v7h7M2 15h7v7m6 0v-7h7' : 'M8 2H2v6m14-6h6v6M2 16v6h6m14-6v6h-6'} /></svg></button>
    </div>
    <input className="video-playback-progress" aria-label="媒体工程播放位置" type="range" min="0" max={Math.max(1, durationMs)} step="10" value={currentMs} disabled={!durationMs} style={{ '--video-progress': `${durationMs ? currentMs / durationMs * 100 : 0}%` } as CSSProperties} onChange={event => onSeek(Number(event.target.value))} />
    {error && <span className="video-playback-error" role="alert">{error}</span>}
  </div>
}

/** 工程画布尺寸就是容器尺寸；老数据或测试桩没给尺寸时按 1080p 兜底，读数与画面比例才不会空掉。 */
function projectSize(node: MediaProjectCanvasNode) {
  return { width: Math.round(node.width) > 0 ? Math.round(node.width) : 1920, height: Math.round(node.height) > 0 ? Math.round(node.height) : 1080 }
}

function MediaProjectPlayer({ sessionId, designPath, node, compact = false, tracks = node.tracks, size: controlledSize, onSizeChange, clock: controlledClock, playing: controlledPlaying, onPlayingChange, selectedClipId, editingTextClipId, onSelectTextClip, onClearTextSelection, onBeginTextEdit, onTextChange, onBeginTextTransform, onTextTransform, onEndTextTransform, onEndTextEdit, onCancelTextEdit }: { sessionId: string; designPath: string; node: MediaProjectCanvasNode; compact?: boolean; tracks?: MediaProjectTrack[]; size?: { width: number; height: number }; onSizeChange?(value: { width: number; height: number }): void; clock?: MediaProjectClock; playing?: boolean; onPlayingChange?(value: boolean): void; selectedClipId?: string; editingTextClipId?: string; onSelectTextClip?(clipId: string): void; onClearTextSelection?: () => void; onBeginTextEdit?(clipId: string): void; onTextChange?(clipId: string, value: string): void; onBeginTextTransform?(): void; onTextTransform?(clipId: string, change: { x?: number; y?: number; fontSize?: number; rotation?: number }): void; onEndTextTransform?(): void; onEndTextEdit?(): void; onCancelTextEdit?(): void }) {
  const durationMs = mediaProjectDuration(tracks)
  const size = controlledSize ?? projectSize(node)
  // 画布上的紧凑播放器自带时钟；工作台把时钟传进来，播放位置才能同时喂给播放头、读数和画面。
  const [ownClock] = useState(() => new MediaProjectClock())
  const clock = controlledClock ?? ownClock
  const [localPlaying, setLocalPlaying] = useState(false)
  const [hoverPlaying, setHoverPlaying] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [keyboardFocus, setKeyboardFocus] = useState(false)
  const hoverPreview = compact && node.projectKind === 'video'
  // 悬浮与主动播放分开：移开只暂停悬浮预览，不打断用户主动播放。
  const previewing = hoverPreview && hoverPlaying && durationMs > 0
  // 工具栏快捷键需要接管播放状态，所以播放中可由外部控制。
  const playing = controlledPlaying ?? (localPlaying || previewing)
  const setPlaying = (value: boolean) => { if (onPlayingChange) onPlayingChange(value); else setLocalPlaying(value) }
  // 音量、缩放与全屏只是这次预览的看法：片段音量与工程尺寸都不因此改变，导出也不受影响。
  const [volume, setVolume] = useState(1)
  const [muted, setMuted] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [fullscreen, setFullscreen] = useState(false)
  const [preparingClips, setPreparingClips] = useState(() => new Set<string>())
  const onPreparingChange = useCallback((clipId: string, preparing: boolean) => {
    setPreparingClips(current => {
      if (current.has(clipId) === preparing) return current
      const next = new Set(current)
      if (preparing) next.add(clipId); else next.delete(clipId)
      return next
    })
  }, [])
  const startedAt = useRef(0)
  const seekTo = (value: number) => { setHoverPlaying(false); clock.commit(Math.max(0, Math.min(durationMs, value))) }
  const togglePlaying = () => { setHoverPlaying(false); setPlaying(!playing) }
  useEffect(() => {
    const sync = () => setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])
  // 暂停和定位是离散变化，要让编辑器一起重渲染：分割可用性、插入位置都读当前时间。
  useEffect(() => { if (!playing) clock.commit(clock.value) }, [clock, playing])
  useEffect(() => {
    if (!playing) return
    startedAt.current = performance.now() - clock.value
    // 定位不一定改变播放状态；进度条和时间轴的离散定位都要重置计时基准。
    const unsubscribeSeek = clock.subscribeCommit(() => { startedAt.current = performance.now() - clock.value })
    let frame = 0
    const tick = (now: number) => {
      if (preparingClips.size) { startedAt.current = now - clock.value; frame = requestAnimationFrame(tick); return }
      let next = now - startedAt.current
      if (next >= durationMs) {
        if (!previewing) { setPlaying(false); clock.commit(0); return }
        next %= durationMs
        startedAt.current = now - next
      }
      clock.tick(next)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => { cancelAnimationFrame(frame); unsubscribeSeek() }
  }, [clock, durationMs, playing, previewing, preparingClips])
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen?.()
    else void document.querySelector<HTMLElement>('.media-project-preview')?.requestFullscreen?.().catch(() => {})
  }
  return <div className={`media-project-player${compact ? ' is-compact' : ''}${node.projectKind === 'audio' ? ' is-audio' : ''}`} tabIndex={hoverPreview ? 0 : undefined} onPointerEnter={event => { setHovered(true); if (hoverPreview && durationMs && !playing && event.pointerType !== 'touch') setHoverPlaying(true) }} onPointerLeave={() => { setHovered(false); setHoverPlaying(false) }} onPointerDownCapture={event => { setKeyboardFocus(false); if (event.pointerType === 'touch') setHovered(true) }} onFocusCapture={event => { if (event.target.matches(':focus-visible')) setKeyboardFocus(true) }} onBlurCapture={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setKeyboardFocus(false) }}>
    <MediaProjectStage sessionId={sessionId} designPath={designPath} node={node} tracks={tracks} compact={compact} size={size} volume={volume} muted={muted || previewing} zoom={zoom} clock={clock} playing={playing} durationMs={durationMs} onPreparingChange={onPreparingChange} selectedClipId={selectedClipId} editingTextClipId={editingTextClipId} onSelectTextClip={onSelectTextClip} onClearTextSelection={onClearTextSelection} onBeginTextEdit={onBeginTextEdit} onTextChange={onTextChange} onBeginTextTransform={onBeginTextTransform} onTextTransform={onTextTransform} onEndTextTransform={onEndTextTransform} onEndTextEdit={onEndTextEdit} onCancelTextEdit={onCancelTextEdit} />
    {hoverPreview ? <MediaProjectVideoControls clock={clock} durationMs={durationMs} playing={playing} muted={muted || previewing} visible={hovered || keyboardFocus} onSeek={seekTo} onToggle={togglePlaying} onMute={() => { if (previewing) { setHoverPlaying(false); setPlaying(true) }; setMuted(!(muted || previewing)) }} /> : <div className={`media-project-player-controls${compact ? '' : ' is-detailed'}`} onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
      {compact ? <>
        <button type="button" aria-label="跳至工程开头" title="跳至工程开头" disabled={!durationMs} onClick={() => seekTo(0)}><MediaProjectIcon name="start" size={14} /></button>
        <button type="button" aria-label={playing ? '暂停媒体工程' : '播放媒体工程'} title={playing ? '暂停媒体工程' : '播放媒体工程'} disabled={!durationMs} onClick={togglePlaying}><MediaProjectIcon name={playing ? 'pause' : 'play'} size={16} /></button>
        <MediaProjectProgress clock={clock} durationMs={durationMs} onSeek={seekTo} />
      </> : <>
        {/* 进度条独占一行铺满，下面一行才是左读数、中播放、右音量与画面设置 */}
        <div className="media-project-player-progress"><MediaProjectProgress clock={clock} durationMs={durationMs} onSeek={seekTo} /></div>
        <div className="media-project-player-bar">
          <MediaProjectTime clock={clock} durationMs={durationMs} />
          <div className="media-project-player-transport">
            <button type="button" aria-label="跳至工程开头" title="跳至工程开头" disabled={!durationMs} onClick={() => seekTo(0)}><MediaProjectIcon name="start" size={20} /></button>
            <button type="button" className="media-project-player-play" aria-label={playing ? '暂停媒体工程' : '播放媒体工程'} title={playing ? '暂停' : '播放'} disabled={!durationMs} onClick={togglePlaying}><MediaProjectIcon name={playing ? 'pause' : 'play'} size={24} /></button>
            <button type="button" aria-label="跳至工程结尾" title="跳至工程结尾" disabled={!durationMs} onClick={() => seekTo(durationMs)}><MediaProjectIcon name="end" size={20} /></button>
          </div>
          <div className="media-project-player-extras">
            <div className="media-project-player-volume">
              <button type="button" aria-label={muted ? '取消静音预览' : '静音预览'} aria-pressed={muted} title={muted ? '取消静音预览' : '静音预览'} onClick={() => setMuted(value => !value)}><MediaProjectIcon name={muted || volume === 0 ? 'muted' : 'volume'} size={20} /></button>
              <div className="media-project-player-volume-reveal">
                <div className="media-project-player-volume-panel">
                  <input aria-label="预览音量" aria-valuetext={`${Math.round((muted ? 0 : volume) * 100)}%`} style={{ '--media-volume-progress': `${Math.round((muted ? 0 : volume) * 100)}%` } as CSSProperties} type="range" min="0" max="1" step="0.05" value={muted ? 0 : volume} onChange={event => { const next = Number(event.target.value); setVolume(next); if (next > 0) setMuted(false) }} />
                  <span>{Math.round((muted ? 0 : volume) * 100)}%</span>
                </div>
              </div>
            </div>
            {node.projectKind === 'video' && <MediaProjectRatioMenu node={node} size={size} onSizeChange={onSizeChange} />}
            <SelectField label="预览缩放" side="top" value={String(zoom)} options={MEDIA_PROJECT_ZOOMS.map(value => ({ value: String(value), label: `${Math.round(value * 100)}%` }))} onChange={next => setZoom(Number(next))} />
            <button type="button" className="media-project-player-fullscreen" aria-label={fullscreen ? '退出全屏预览' : '全屏预览'} title={fullscreen ? '退出全屏预览' : '全屏预览'} onClick={toggleFullscreen}><MediaProjectIcon name={fullscreen ? 'fullscreenExit' : 'fullscreen'} size={24} /></button>
          </div>
        </div>
      </>}
    </div>}
  </div>
}

export function MediaProjectNodeContent({ sessionId, designPath, node }: { sessionId: string; designPath: string; node: MediaProjectCanvasNode }) {
  return <MediaProjectPlayer sessionId={sessionId} designPath={designPath} node={node} compact />
}

type MediaProjectScrubProps = {
  clock: MediaProjectClock
  durationMs: number
  timelineEnd: number
  onPause(): void
  onAutoScroll(clientX: number, update: () => void, leftInset: number): void
  onStopAutoScroll(): void
}

/** 播放头、标尺与时长读数各自订阅播放推进：播放中每帧只重建这几个小节点，不带上时间轴和素材库。 */
function useMediaProjectScrub({ clock, durationMs, timelineEnd, onPause, onAutoScroll, onStopAutoScroll }: MediaProjectScrubProps) {
  const scrubPointer = useRef<number | undefined>(undefined)
  const range = useRef({ durationMs, timelineEnd })
  range.current = { durationMs, timelineEnd }
  const updateScrub = (target: HTMLElement, clientX: number) => {
    const track = target.closest<HTMLElement>('.media-project-track-lane, .media-project-ruler-track')
    const viewport = target.closest<HTMLElement>('.media-project-tracks')
    const header = viewport?.querySelector('.media-project-ruler-label')
    const update = () => {
      const rect = track?.getBoundingClientRect()
      if (!rect?.width) return
      const viewportRect = viewport?.getBoundingClientRect()
      const left = Math.max(rect.left, header?.getBoundingClientRect().right ?? viewportRect?.left ?? rect.left)
      const right = Math.min(rect.right, viewportRect?.right ?? rect.right)
      // 指针越界只驱动滚动，播放头始终留在可见内容区；滚动后重新按轨道坐标换算。
      const x = viewportRect?.width && right > left ? Math.max(left, Math.min(right, clientX)) : clientX
      clock.tick(Math.max(0, Math.min(range.current.durationMs, (x - rect.left) / rect.width * range.current.timelineEnd)))
    }
    onAutoScroll(clientX, update, header?.getBoundingClientRect().width ?? 0)
    update()
  }
  const beginScrub = (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    onPause()
    scrubPointer.current = event.pointerId
    event.currentTarget.setPointerCapture(event.pointerId)
    updateScrub(event.currentTarget, event.clientX)
  }
  const moveScrub = (event: React.PointerEvent<HTMLElement>) => {
    if (scrubPointer.current !== event.pointerId || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    event.preventDefault()
    event.stopPropagation()
    updateScrub(event.currentTarget, event.clientX)
  }
  const endScrub = (event: React.PointerEvent<HTMLElement>) => {
    if (scrubPointer.current !== event.pointerId) return
    event.preventDefault()
    event.stopPropagation()
    scrubPointer.current = undefined
    onStopAutoScroll()
    clock.commit(clock.value)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }
  return { onPointerDown: beginScrub, onPointerMove: moveScrub, onPointerUp: endScrub, onPointerCancel: endScrub, onLostPointerCapture: endScrub }
}

function MediaProjectPlayhead(props: MediaProjectScrubProps) {
  const currentMs = useMediaProjectValue(props.clock)
  const scrub = useMediaProjectScrub(props)
  return <i className="media-project-playhead" style={{ left: `${currentMs / props.timelineEnd * 100}%` }} {...scrub} />
}

function MediaProjectTimelineDuration({ clock, durationMs }: { clock: MediaProjectClock; durationMs: number }) {
  const currentMs = useMediaProjectValue(clock)
  return <span className="media-project-timeline-duration">{format(currentMs)} / {format(durationMs)}</span>
}

function MediaProjectRulerTrack(props: MediaProjectScrubProps & { onSeek(clientX: number, element: HTMLElement): void }) {
  const { clock, durationMs, timelineEnd, onSeek } = props
  const currentMs = useMediaProjectValue(clock)
  const scrub = useMediaProjectScrub(props)
  return <div className="media-project-ruler-track" role="slider" tabIndex={0} aria-label="时间轴播放头" aria-valuemin={0} aria-valuemax={durationMs} aria-valuenow={Math.round(currentMs)} aria-valuetext={format(currentMs)} onClick={event => onSeek(event.clientX, event.currentTarget)} onKeyDown={event => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { event.preventDefault(); clock.commit(event.key === 'Home' ? 0 : event.key === 'End' ? durationMs : Math.max(0, Math.min(durationMs, clock.value + (event.key === 'ArrowLeft' ? -100 : 100)))) }
  }}>{Array.from({ length: 11 }, (_, index) => <span key={index} style={{ left: `${index * 10}%` }}>{stamp(index * timelineEnd / 10)}</span>)}<i className="media-project-playhead-flag" style={{ left: `${currentMs / timelineEnd * 100}%` }} {...scrub}>{stamp(currentMs)}</i></div>
}

export function MediaProjectEditor({ sessionId, designPath, node, nodes, onClose, onConfirm, onDirtyChange, onExportToCanvas }: { sessionId: string; designPath: string; node: MediaProjectCanvasNode; nodes: CanvasNode[]; onClose(): void; onConfirm(tracks: MediaProjectTrack[], durationMs: number, size: { width: number; height: number }): void | Promise<void>; onDirtyChange?(dirty: boolean): void; onExportToCanvas?: MediaProjectCanvasExport }) {
  // 裁剪可能同时改变画幅；区域和工程尺寸必须作为一个快照撤销。
  type Snapshot = { tracks: MediaProjectTrack[]; size: { width: number; height: number } }
  const snapshot = (value: Snapshot): Snapshot => ({ tracks: value.tracks, size: value.size })
  const [state, setState] = useState(() => ({ tracks: structuredClone(node.tracks), size: projectSize(node), past: [] as Snapshot[], future: [] as Snapshot[] }))
  const { tracks, size } = state
  const currentNode = useRef(node)
  currentNode.current = node
  const applyTracks = (updater: (current: MediaProjectTrack[]) => MediaProjectTrack[], options?: { history?: boolean }) => setState(current => {
    if (currentNode.current.locked) return current
    const next = updater(current.tracks)
    if (next === current.tracks) return current
    return options?.history === false ? { ...current, tracks: next } : { ...current, tracks: next, past: [...current.past.slice(-49), snapshot(current)], future: [] }
  })
  const undo = () => setState(current => !currentNode.current.locked && current.past.length ? { ...current.past[current.past.length - 1]!, past: current.past.slice(0, -1), future: [snapshot(current), ...current.future].slice(0, 50) } : current)
  const redo = () => setState(current => !currentNode.current.locked && current.future.length ? { ...current.future[0]!, past: [...current.past, snapshot(current)].slice(-50), future: current.future.slice(1) } : current)
  const setSize = (next: { width: number; height: number }) => setState(current => currentNode.current.locked || sizeKey(next) === sizeKey(current.size) ? current : { ...current, size: next, past: [...current.past.slice(-49), snapshot(current)], future: [] })
  // 播放时钟不放进 React state：播放中每帧只通知播放头、读数和画面，编辑器只在离散定位时重渲染。
  const [clock] = useState(() => new MediaProjectClock())
  useMediaProjectRevision(clock)
  const currentMs = clock.value
  const [libraryTab, setLibraryTab] = useState<MediaProjectLibraryTab>('media')
  const [selectedClipId, selectClipId] = useState<string>()
  const [selectedVolumePointId, setSelectedVolumePointId] = useState<string>()
  const [selectedTransition, setSelectedTransition] = useState<{ trackId: string; clipId: string }>()
  const libraryTabBeforeSelection = useRef<MediaProjectLibraryTab | undefined>(undefined)
  // 效果与转场库本身就是按选中片段操作的：选中片段时留在原页签，用户点卡片就能应用到它，
  // 其余页签（媒体/文字/图形/调整）选中片段后自动打开属性调整，取消选择时回到原页签。
  const selectionLibraryTab = (tab: MediaProjectLibraryTab) => tab === 'effect' || tab === 'transition'
  const setSelectedClipId = (id: string | undefined) => {
    if (id) {
      if (!selectedClipId) libraryTabBeforeSelection.current = libraryTab === 'adjust' || selectionLibraryTab(libraryTab) ? undefined : libraryTab
      if (!selectionLibraryTab(libraryTab)) setLibraryTab('adjust')
    } else {
      if (selectedClipId && libraryTabBeforeSelection.current) setLibraryTab(libraryTabBeforeSelection.current)
      libraryTabBeforeSelection.current = undefined
    }
    selectClipId(id)
    setSelectedTransition(undefined)
  }
  const [sourceTrackChoice, setSourceTrackChoice] = useState<MediaProjectSourceTrackChoice>()
  const [editingTextClipId, setEditingTextClipId] = useState<string>()
  const [cropClipId, setCropClipId] = useState<string>()
  const textEditBase = useRef<MediaProjectTrack[] | null>(null)
  const textTransformBase = useRef<MediaProjectTrack[] | null>(null)
  const adjustBase = useRef<MediaProjectTrack[] | null>(null)
  const [draggingClipId, setDraggingClipId] = useState<string>()
  const [dragPreview, setDragPreview] = useState<{ trackId: string; clipId: string; startMs: number }>()
  const [draggingTransition, setDraggingTransition] = useState(false)
  const [transitionDropTarget, setTransitionDropTarget] = useState<string>()
  const [transitionDropHalf, setTransitionDropHalf] = useState<{ clipId: string; side: 'start' | 'end' }>()
  const [transitionNotice, setTransitionNotice] = useState('')
  const [effectDropTarget, setEffectDropTarget] = useState<string>()
  const [timelineZoom, setTimelineZoom] = useState(1)
  // 时间轴始终在工程末尾保留一段可继续落片段的空白，滚到尾部时再按需追加。
  const [timelineTailMs, setTimelineTailMs] = useState(10_000)
  const [playing, setPlaying] = useState(false)
  const [snap, setSnap] = useState(true)
  const [trackDensity, setTrackDensity] = useState<'large' | 'compact'>('large')
  const [trackMenu, setTrackMenu] = useState(false)
  const [layerMenu, setLayerMenu] = useState(false)
  const [subtitleMenu, setSubtitleMenu] = useState(false)
  const [clipContextMenu, setClipContextMenu] = useState<MediaProjectClipContextMenu>()
  const subtitleFile = useRef<HTMLInputElement>(null)
  const editor = useRef<HTMLElement>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  // 工程尺寸也是草稿：改分辨率跟改片段一样要保存才落盘，未保存提示与离开拦截一起算上。
  const [savedTracks, setSavedTracks] = useState(() => JSON.stringify(node.tracks))
  const [savedSize, setSavedSize] = useState(() => sizeKey(projectSize(node)))
  const dirty = JSON.stringify(tracks) !== savedTracks || sizeKey(size) !== savedSize
  const incomingTracks = JSON.stringify(node.tracks)
  const incomingSize = sizeKey(projectSize(node))
  const observed = useRef({ tracks: incomingTracks, size: incomingSize })
  const sourceChanged = incomingTracks !== observed.current.tracks || incomingSize !== observed.current.size
  const matchesSaved = incomingTracks === savedTracks && incomingSize === savedSize
  const saveConflict = !saving && dirty && sourceChanged && !matchesSaved
  // 空闲草稿跟随持久化版本；有本地改动时保留草稿并阻止覆盖。自己的保存回传只更新基线，不清掉撤销栈。
  useEffect(() => {
    if (saving || !sourceChanged || dirty && !matchesSaved) return
    observed.current = { tracks: incomingTracks, size: incomingSize }
    if (matchesSaved) return
    setState({ tracks: structuredClone(node.tracks), size: projectSize(node), past: [], future: [] })
    setSavedTracks(incomingTracks)
    setSavedSize(incomingSize)
  }, [saving, sourceChanged, dirty, matchesSaved, incomingTracks, incomingSize, node.tracks, node.width, node.height])
  const [exportMenu, setExportMenu] = useState(false)
  const [customExport, setCustomExport] = useState<MediaProjectExportDestination>()
  const exportJob = useMediaProjectExportJobs(state => state.jobs[mediaProjectExportKey(sessionId, node.id)])
  const exportProgress = exportJob?.status === 'running' ? exportJob.progress : undefined
  const exportWriting = exportJob?.status === 'running' ? exportJob.writing : undefined
  const exportJobError = exportJob?.status === 'failed' ? exportJob.error : undefined
  useEffect(() => { onDirtyChange?.(dirty || saving) }, [dirty, saving, onDirtyChange])
  const [exportError, setExportError] = useState('')
  const durationMs = useMemo(() => mediaProjectDuration(tracks), [tracks])
  // 画布容器只作为「添加媒体」弹窗里的候选来源：素材库默认不铺开画布素材，用户选中的才落成片段，片段复用容器已写入工作区的源文件，不需要重新上传字节。
  const sources = useMemo(() => nodes.filter(candidate => candidate.id !== node.id).map(projectSourceFromNode).filter((source): source is MediaProjectSource => Boolean(source)), [node.id, nodes])
  const sourceTracks = (source: MediaProjectSource, current: MediaProjectTrack[] = tracks) => current.filter(track => !track.locked && track.kind === (source.kind === 'audio' ? 'audio' : 'video'))
  const appendSource = (source: MediaProjectSource, targetTrackId?: string, startMs?: number) => {
    const next = appendProjectSource(tracks, source, undefined, { targetTrackId, startMs })
    if (next === tracks) { setSaveError('没有足够的可用轨道，视频及其附加音轨均未添加；请解锁轨道或减少轨道数量（最多 16 条）'); return }
    setSaveError('')
    applyTracks(() => next)
  }
  const addSource = (source: MediaProjectSource) => {
    if (currentNode.current.locked || !projectSourceAccepted(node.projectKind, source)) return
    const matching = sourceTracks(source)
    if (matching.length > 1) { setSourceTrackChoice({ source, tracks: matching }); return }
    appendSource(source, matching[0]?.id)
  }
  const selectedTrack = tracks.find(track => track.clips.some(clip => clip.id === selectedClipId))
  const selectedClip = selectedTrack?.clips.find(clip => clip.id === selectedClipId)
  // 裁剪右边界要拿素材真实时长当上限，选中片段时先读一次源文件元数据。
  const sourceMetadata = useProjectSourceMetadata(sessionId, designPath, selectedClip)
  const cropClip = selectedClip && selectedClip.id === cropClipId && (selectedClip.kind === 'video' || selectedClip.kind === 'image') && !selectedTrack?.locked && !node.locked ? selectedClip : undefined
  useEffect(() => { if (cropClipId && !cropClip) setCropClipId(undefined) }, [cropClipId, cropClip])
  const applyCrop = (crop: import('@monkeyai/protocol').CanvasCrop, source: { width: number; height: number }) => {
    if (!cropClip || currentNode.current.locked || currentNode.current.id !== node.id) return
    const id = cropClip.id
    setState(current => {
      let applied = false
      const next = current.tracks.map(track => track.locked ? track : { ...track, clips: track.clips.map(clip => {
        if (clip.id !== id || clip.kind !== 'video' && clip.kind !== 'image') return clip
        applied = true
        return { ...clip, transform: { ...DEFAULT_MEDIA_PROJECT_TRANSFORM, ...clip.transform, crop } }
      }) })
      if (!applied) return current
      const nextSize = Math.abs(current.size.width / current.size.height - source.width / source.height) < .002 ? { width: Math.max(1, Math.round(source.width * crop.width)), height: Math.max(1, Math.round(source.height * crop.height)) } : current.size
      if (JSON.stringify(next) === JSON.stringify(current.tracks) && sizeKey(nextSize) === sizeKey(current.size)) return current
      return { tracks: next, size: nextSize, past: [...current.past.slice(-49), snapshot(current)], future: [] }
    })
    setCropClipId(undefined)
  }
  const sourceDurationMs = sourceMetadata?.durationMs
  const sourceSize = sourceMetadata?.width && sourceMetadata.height ? { width: sourceMetadata.width, height: sourceMetadata.height } : undefined
  const timelineBaseEnd = Math.max(10_000, Math.ceil(durationMs / 1000) * 1000)
  const timelineEnd = timelineBaseEnd + timelineTailMs
  const timelineEndRef = useRef(timelineEnd)
  timelineEndRef.current = timelineEnd
  const canSplitAt = (value: number) => Boolean(!node.locked && selectedTrack && !selectedTrack.locked && selectedClip && value > selectedClip.startMs && value < selectedClip.startMs + selectedClip.durationMs)
  const canSplit = canSplitAt(currentMs)
  const transitionTrack = tracks.find(track => track.id === selectedTransition?.trackId)
  const transitionClip = transitionTrack?.clips.find((clip): clip is MediaProjectMediaClip => clip.id === selectedTransition?.clipId && clip.kind !== 'text' && Boolean(clip.transition) && mediaProjectTransitionBoundary(transitionTrack, clip))
  const totalClips = tracks.reduce((count, track) => count + track.clips.length, 0)
  const draggingClip = draggingClipId ? tracks.flatMap(track => track.clips).find(clip => clip.id === draggingClipId) : undefined
  const canUndo = !node.locked && state.past.length > 0 && !cropClipId
  const canRedo = !node.locked && state.future.length > 0 && !cropClipId
  const trackBlocked = (kind: MediaProjectTrackKind) => Boolean(node.locked) || tracks.length >= MEDIA_PROJECT_MAX_TRACKS && !tracks.some(track => track.kind === kind && !track.locked)
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    editor.current?.querySelector<HTMLButtonElement>('button')?.focus()
    return () => { if (previous?.isConnected) previous.focus() }
  }, [])
  const invalidSubtitle = tracks.some(track => track.clips.some(clip => clip.kind === 'text' && !clip.text.trim()))
  const addTrack = (kind: MediaProjectTrackKind) => applyTracks(current => current.length >= MEDIA_PROJECT_MAX_TRACKS ? current : [...current, { id: crypto.randomUUID(), kind, name: `${label(kind)}轨道 ${current.filter(track => track.kind === kind).length + 1}`, clips: [] }])
  const updateTrack = (trackId: string, update: (track: MediaProjectTrack) => MediaProjectTrack, options?: { history?: boolean }) => applyTracks(current => current.map(track => track.id === trackId ? update(track) : track), options)
  const removeTrack = (trackId: string) => {
    const track = tracks.find(item => item.id === trackId)
    if (currentNode.current.locked || !track || track.locked) return
    if (selectedTrack?.id === trackId) setSelectedClipId(undefined)
    applyTracks(current => current.filter(item => item.id !== trackId))
  }
  // 文本和字幕是两种轨道：文本由文字面板创建，字幕只通过导入字幕文件进入工程。
  const addTextClip = () => {
    if (currentNode.current.locked) return
    let target = tracks.find(track => track.kind === 'text' && !track.locked)
    if (!target && trackBlocked('text')) return
    target ??= { id: crypto.randomUUID(), kind: 'text', name: '文本轨道', clips: [] }
    const style: MediaProjectTextStyle = { fontFamily: 'Inter', fontSize: 48, fontWeight: 700, color: '#ffffff', textAlign: 'center', lineHeight: 1.2, letterSpacing: 0, opacity: 1, x: .5, y: .5, rotation: 0 }
    const clip: MediaProjectClip = { id: crypto.randomUUID(), kind: 'text', text: '输入文本', startMs: clock.value, durationMs: 3_000, style }
    const track = target
    applyTracks(current => (current.some(item => item.id === track.id) ? current : [...current, track]).map(item => item.id === track.id ? { ...item, clips: [...item.clips, clip] } : item))
    setSelectedClipId(clip.id)
  }
  const importSubtitles = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || currentNode.current.locked) return
    const cues = parseMediaProjectSrt(await file.text())
    if (currentNode.current.locked || currentNode.current.id !== node.id) return
    let target = tracks.find(track => track.kind === 'subtitle' && !track.locked)
    if (!target && trackBlocked('subtitle')) return
    target ??= { id: crypto.randomUUID(), kind: 'subtitle', name: '字幕轨道', clips: [] }
    const style: MediaProjectTextStyle = { fontFamily: 'Arial', fontSize: 48, fontWeight: 600, color: '#ffffff', textAlign: 'center', lineHeight: 1.3, letterSpacing: 0, backgroundColor: '#000000', opacity: 1 }
    const clips = cues.map(cue => ({ id: crypto.randomUUID(), kind: 'text' as const, text: cue.text, startMs: cue.startMs, durationMs: cue.durationMs, style }))
    if (!clips.length) return
    const track = target
    applyTracks(current => (current.some(item => item.id === track.id) ? current : [...current, track]).map(item => item.id === track.id ? { ...item, clips: [...item.clips, ...clips] } : item))
    setSelectedClipId(clips[0]!.id)
  }
  const exportSubtitles = () => {
    const content = serializeMediaProjectSrt(tracks)
    if (!content) return
    void downloadMediaProject(new Blob([content], { type: 'application/x-subrip;charset=utf-8' }), node.title || '视频工程字幕', 'srt').catch(error => setExportError(error instanceof Error ? error.message : '导出失败'))
  }
  const updateSelectedClip = (update: (clip: MediaProjectClip) => MediaProjectClip, options?: { history?: boolean }) => {
    if (selectedTrack && currentNode.current.id === node.id && !currentNode.current.locked) updateTrack(selectedTrack.id, track => track.locked ? track : ({ ...track, clips: track.clips.map(clip => clip.id === selectedClipId ? update(clip) : clip) }), options)
  }
  const updateSelectedSpeed = (patch: { speed?: number; reversed?: boolean }, applyToAudio: boolean) => {
    if (!selectedClip || selectedClip.kind === 'text' || node.locked || selectedTrack?.locked) return
    applyTracks(current => {
      const linked = applyToAudio ? current.filter(track => track.kind === 'audio' && !track.locked).flatMap(track => track.clips).find(clip => clip.kind !== 'text' && clip.source === selectedClip.source && clip.id !== selectedClip.id) : undefined
      return current.map(track => track.locked ? track : { ...track, clips: track.clips.map(clip => clip.kind !== 'text' && (clip.id === selectedClip.id || clip.id === linked?.id) ? updateMediaProjectSpeed(clip, patch) : clip) })
    }, { history: !adjustBase.current })
  }
  const beginAdjust = () => { adjustBase.current ??= tracks }
  const endAdjust = () => {
    const base = adjustBase.current
    adjustBase.current = null
    commitDrag(base)
  }
  const transitionTargetAt = (event: ReactDragEvent<HTMLDivElement>, track: MediaProjectTrack) => {
    if (node.locked) return undefined
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width) return undefined
    return mediaProjectTransitionDropTarget(track, (event.clientX - rect.left) / rect.width * timelineEnd)
  }
  const effectTargetAt = (event: ReactDragEvent<HTMLDivElement>, track: MediaProjectTrack) => {
    if (node.locked) return undefined
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width) return undefined
    return mediaProjectEffectDropTarget(track, (event.clientX - rect.left) / rect.width * timelineEnd)
  }
  const dragOverTrack = (event: ReactDragEvent<HTMLDivElement>, track: MediaProjectTrack) => {
    if (event.dataTransfer.types.includes(MEDIA_PROJECT_EFFECT_DRAG_TYPE)) {
      event.preventDefault()
      const target = effectTargetAt(event, track)
      event.dataTransfer.dropEffect = target ? 'copy' : 'none'
      setEffectDropTarget(target?.id)
    } else if (event.dataTransfer.types.includes(MEDIA_PROJECT_TRANSITION_DRAG_TYPE)) {
      event.preventDefault()
      const target = transitionTargetAt(event, track)
      event.dataTransfer.dropEffect = target ? 'copy' : 'none'
      setTransitionDropTarget(target?.id)
      const rect = event.currentTarget.getBoundingClientRect()
      const timeMs = rect.width ? (event.clientX - rect.left) / rect.width * timelineEnd : -1
      const hit = track.clips.find(clip => timeMs >= clip.startMs && timeMs < clip.startMs + clip.durationMs)
      setTransitionDropHalf(target && hit ? { clipId: hit.id, side: timeMs < hit.startMs + hit.durationMs / 2 ? 'start' : 'end' } : undefined)
    } else if (event.dataTransfer.types.includes(MEDIA_PROJECT_SOURCE_DRAG_TYPE)) {
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    }
  }
  const dropOnTrack = (event: ReactDragEvent<HTMLDivElement>, track: MediaProjectTrack) => {
    if (event.dataTransfer.types.includes(MEDIA_PROJECT_EFFECT_DRAG_TYPE)) {
      event.preventDefault()
      event.stopPropagation()
      const kind = event.dataTransfer.getData(MEDIA_PROJECT_EFFECT_DRAG_TYPE)
      const target = effectTargetAt(event, track)
      setEffectDropTarget(undefined)
      if (!target || !isMediaProjectEffectKind(kind)) return
      applyTracks(current => applyMediaProjectEffectToClip(current, track.id, target.id, kind))
      setSelectedClipId(target.id)
      clock.commit(target.startMs)
      return
    }
    if (!event.dataTransfer.types.includes(MEDIA_PROJECT_TRANSITION_DRAG_TYPE)) { dropSourceOnTrack(event, track); return }
    event.preventDefault()
    event.stopPropagation()
    const kind = event.dataTransfer.getData(MEDIA_PROJECT_TRANSITION_DRAG_TYPE)
    const target = transitionTargetAt(event, track)
    setDraggingTransition(false)
    setTransitionDropTarget(undefined)
    setTransitionDropHalf(undefined)
    if (!isMediaProjectTransitionKind(kind)) return
    if (!target) { setTransitionNotice(node.locked || track.locked ? '工程或轨道已锁定，无法添加转场' : '此处没有相邻片段，请拖到同轨相邻片段的左半区或右半区'); return }
    setTransitionNotice('')
    applyTracks(current => applyMediaProjectTransitionAtBoundary(current, track.id, target.id, kind))
    selectClipId(undefined)
    setSelectedTransition({ trackId: track.id, clipId: target.id })
    clock.commit(target.startMs)
  }
  const selectTextClip = (clipId: string) => {
    const match = tracks.flatMap(track => track.clips.map(clip => ({ track, clip }))).find(item => item.clip.id === clipId && item.clip.kind === 'text')
    if (!match) return
    setSelectedClipId(clipId)
    clock.commit(match.clip.startMs)
  }
  const clearTextSelection = () => {
    if (selectedClip?.kind === 'text') setSelectedClipId(undefined)
  }
  const beginTextEdit = (clipId: string) => {
    const match = tracks.find(track => track.kind === 'text' && !track.locked && track.clips.some(clip => clip.id === clipId))
    if (!match || currentNode.current.locked) return
    setPlaying(false)
    textEditBase.current ??= tracks
    setSelectedClipId(clipId)
    setEditingTextClipId(clipId)
  }
  const updateText = (clipId: string, value: string) => applyTracks(current => current.map(track => track.kind !== 'text' ? track : { ...track, clips: track.clips.map(clip => clip.id === clipId && clip.kind === 'text' ? { ...clip, text: value } : clip) }), { history: false })
  const beginTextTransform = () => {
    setPlaying(false)
    textTransformBase.current ??= tracks
  }
  const updateTextTransform = (clipId: string, change: { x?: number; y?: number; fontSize?: number; rotation?: number }) => applyTracks(current => current.map(track => track.kind !== 'text' ? track : { ...track, clips: track.clips.map(clip => clip.id === clipId && clip.kind === 'text' ? { ...clip, style: { ...clip.style, ...change } } : clip) }), { history: false })
  const endTextTransform = () => {
    const base = textTransformBase.current
    textTransformBase.current = null
    commitDrag(base)
  }
  const endTextEdit = () => {
    const base = textEditBase.current
    textEditBase.current = null
    setEditingTextClipId(undefined)
    commitDrag(base)
  }
  const cancelTextEdit = () => {
    const base = textEditBase.current
    textEditBase.current = null
    setEditingTextClipId(undefined)
    if (base) applyTracks(() => base, { history: false })
  }
  const separateVideoAudio = (trackId: string, clipId: string) => {
    const sourceTrack = tracks.find(track => track.id === trackId)
    const video = sourceTrack?.clips.find(clip => clip.id === clipId)
    if (currentNode.current.locked || !sourceTrack || sourceTrack.locked || video?.kind !== 'video') return
    const target = tracks.find(track => track.kind === 'audio' && !track.locked && track.clips.length === 0)
    if (!target && tracks.length >= MEDIA_PROJECT_MAX_TRACKS) return
    const audioClip: MediaProjectMediaClip = { id: crypto.randomUUID(), kind: 'audio', source: video.source, title: `${video.title?.trim() || '视频'}（音频）`, startMs: video.startMs, durationMs: video.durationMs, sourceStartMs: video.sourceStartMs, sourceEndMs: video.sourceEndMs, volume: video.volume ?? 1, speed: video.speed, reversed: video.reversed, speedRamp: video.speedRamp ? structuredClone(video.speedRamp) : undefined }
    const audioTrack = target ?? { id: crypto.randomUUID(), kind: 'audio' as const, name: `音频轨道 ${tracks.filter(track => track.kind === 'audio').length + 1}`, clips: [] }
    applyTracks(current => {
      const next = current.some(track => track.id === audioTrack.id) ? current : [...current, audioTrack]
      return next.map(track => track.id === audioTrack.id ? { ...track, clips: [...track.clips, audioClip] }
        : track.id === sourceTrack.id ? { ...track, clips: track.clips.map(clip => clip.id === clipId ? { ...clip, volume: 0 } : clip) }
          : track)
    })
    setSelectedClipId(audioClip.id)
    clock.commit(audioClip.startMs)
    setClipContextMenu(undefined)
  }
  const closeClipGap = (trackId: string, clipId: string) => {
    if (node.locked) return
    const track = tracks.find(item => item.id === trackId)
    const startMs = track && mediaProjectClipGapStart(track, clipId)
    if (startMs === undefined) return
    applyTracks(current => closeMediaProjectClipGap(current, { trackId, clipId }))
    setSelectedClipId(clipId)
    clock.commit(startMs)
    setClipContextMenu(undefined)
  }
  const removeClip = (trackId: string, clipId: string) => {
    const track = tracks.find(item => item.id === trackId)
    if (currentNode.current.locked || !track || track.locked || !track.clips.some(clip => clip.id === clipId)) return
    updateTrack(trackId, current => ({ ...current, clips: current.clips.filter(clip => clip.id !== clipId) }))
    if (selectedClipId === clipId) setSelectedClipId(undefined)
    setClipContextMenu(undefined)
  }
  const changeTransition = (trackId: string, clipId: string, update: Parameters<typeof updateMediaProjectTransition>[3]) => {
    if (!node.locked) applyTracks(current => updateMediaProjectTransition(current, trackId, clipId, update))
  }
  const removeSelectedClip = () => {
    if (transitionTrack && transitionClip) { changeTransition(transitionTrack.id, transitionClip.id, undefined); return }
    if (selectedTrack && selectedClipId && !node.locked) removeClip(selectedTrack.id, selectedClipId)
  }
  const exportProject = (destination: MediaProjectExportDestination, choice: MediaProjectExportChoice) => {
    if (exportProgress) return
    setExportMenu(false)
    setCustomExport(undefined)
    setPlaying(false)
    setExportError('')
    void startMediaProjectExport({ sessionId, designPath, node: { ...node, ...size, tracks, durationMs }, destination, choice, onExportToCanvas })
  }
  const exportFcpxml = () => {
    const content = serializeMediaProjectFcpxml(tracks, { title: node.title || '视频工程', width: size.width, height: size.height, designPath })
    void downloadMediaProject(new Blob([content], { type: 'application/xml;charset=utf-8' }), node.title || '视频工程', 'fcpxml').catch(error => setExportError(error instanceof Error ? error.message : '导出失败'))
    setExportMenu(false)
  }
  const closeEditor = () => { if (!saving) onClose() }
  const save = async () => {
    if (saving || saveConflict || invalidSubtitle || node.locked) return false
    setSaving(true)
    setSaveError('')
    try { await onConfirm(tracks, durationMs, size); setSavedTracks(JSON.stringify(tracks)); setSavedSize(sizeKey(size)); return true }
    catch (error) { setSaveError(error instanceof Error ? error.message : '保存媒体工程失败，请重试。'); return false }
    finally { setSaving(false) }
  }
  const seek = (clientX: number, element: HTMLElement) => {
    const rect = element.getBoundingClientRect()
    if (rect.width) clock.commit(Math.max(0, Math.min(durationMs, (clientX - rect.left) / rect.width * timelineEnd)))
  }
  const dropSourceOnTrack = (event: ReactDragEvent<HTMLElement>, track: MediaProjectTrack) => {
    const raw = event.dataTransfer.getData(MEDIA_PROJECT_SOURCE_DRAG_TYPE)
    if (!raw || currentNode.current.locked || track.locked) return
    event.preventDefault()
    event.stopPropagation()
    try {
      const source = JSON.parse(raw) as MediaProjectSource
      const validSource = Boolean(source && typeof source.source === 'string' && typeof source.title === 'string' && typeof source.durationMs === 'number' && ['audio', 'video', 'image'].includes(source.kind))
      const compatible = validSource && projectSourceAccepted(node.projectKind, source) && (source.kind === 'audio' ? track.kind === 'audio' : track.kind === 'video')
      if (!compatible) return
      const rect = event.currentTarget.getBoundingClientRect()
      const startMs = rect.width ? (event.clientX - rect.left) / rect.width * timelineEnd : durationMs
      appendSource(source, track.id, startMs)
    } catch {
      // 忽略不是本编辑器发出的拖拽数据。
    }
  }
  // 调整开始时间时吸附到其他片段边界和播放头，避免留下几毫秒的空隙。
  // 数值输入按 80ms 吸附；拖动本体时按像素换算后传入更大的阈值，缩放后也能对齐相邻片段。
  // 拖动中的锚点取按下时的排布（source）：邻居正被推着让位，拿实时排布当锚点会让片段被吸住来回抖。
  const snapStart = (startMs: number, ignoreClipId?: string, fromMs?: number, distanceMs = 80, source: MediaProjectTrack[] = tracks) => {
    const clamped = Math.max(0, Math.round(startMs))
    if (!snap) return clamped
    // 拖动边界时排掉边界原位：播放头或相邻片段边界正好压在边界上，方向键微调会被自身位置吸住。
    const anchors = [clock.value, ...source.flatMap(track => track.clips.flatMap(clip => clip.id === ignoreClipId ? [] : [clip.startMs, clip.startMs + clip.durationMs]))].filter(anchor => fromMs === undefined || Math.abs(anchor - fromMs) > 1)
    let best = clamped, distance = distanceMs
    for (const anchor of anchors) {
      const gap = Math.abs(anchor - clamped)
      if (Math.round(anchor) >= 0 && gap <= distance) { best = Math.round(anchor); distance = gap }
    }
    return Math.max(0, best)
  }
  useEffect(() => {
    if (!trackMenu && !layerMenu && !subtitleMenu && !clipContextMenu && !exportMenu) return
    const dismiss = (event: PointerEvent) => {
      if ((event.target as Element | null)?.closest?.('.media-project-track-add,.media-project-layer-menu,.media-project-subtitle-menu,.media-project-clip-context-menu,.media-project-export-menu-wrap')) return
      setTrackMenu(false)
      setLayerMenu(false)
      setSubtitleMenu(false)
      setClipContextMenu(undefined)
      setExportMenu(false)
      }
    const dismissWithEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setTrackMenu(false)
      setLayerMenu(false)
      setSubtitleMenu(false)
      setClipContextMenu(undefined)
      setExportMenu(false)
      }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', dismissWithEscape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', dismissWithEscape)
    }
  }, [clipContextMenu, exportMenu, layerMenu, subtitleMenu, trackMenu])
  // 拖动边界或片段本体期间只改草稿，松手才落一条历史，撤销一次就回到拖动前。
  const timelineViewport = useRef<HTMLDivElement>(null)
  const timelineTailExtensionPending = useRef(false)
  const extendTimelineTail = () => {
    if (timelineTailExtensionPending.current) return
    timelineTailExtensionPending.current = true
    setTimelineTailMs(value => value + 10_000)
    requestAnimationFrame(() => { timelineTailExtensionPending.current = false })
  }
  const maybeExtendTimelineTail = () => {
    const viewport = timelineViewport.current
    if (viewport && viewport.scrollLeft + viewport.clientWidth >= viewport.scrollWidth - MEDIA_PROJECT_TIMELINE_EDGE_PX) extendTimelineTail()
  }
  const timelineAutoScroll = useRef<{ clientX: number; leftInset: number; update(): void } | null>(null)
  const timelineAutoScrollFrame = useRef<number | undefined>(undefined)
  const stopTimelineAutoScroll = () => {
    timelineAutoScroll.current = null
    if (timelineAutoScrollFrame.current !== undefined) cancelAnimationFrame(timelineAutoScrollFrame.current)
    timelineAutoScrollFrame.current = undefined
  }
  useEffect(() => stopTimelineAutoScroll, [])
  // 指针停在边缘时也持续滚动，而不是必须继续抖动鼠标才触发下一次 pointermove。
  const updateTimelineAutoScroll = (clientX: number, update: () => void, leftInset = 0) => {
    const viewport = timelineViewport.current
    if (!viewport) return
    timelineAutoScroll.current = { clientX, update, leftInset }
    if (timelineAutoScrollFrame.current !== undefined) return
    const tick = () => {
      const current = timelineAutoScroll.current
      const element = timelineViewport.current
      if (!current || !element) { timelineAutoScrollFrame.current = undefined; return }
      const rect = element.getBoundingClientRect()
      const edge = Math.min(MEDIA_PROJECT_TIMELINE_EDGE_PX, Math.max(32, rect.width * .12))
      const distance = current.clientX > rect.right - edge
        ? current.clientX - (rect.right - edge)
        : current.clientX < rect.left + current.leftInset + edge
          ? current.clientX - (rect.left + current.leftInset + edge)
          : 0
      if (!distance) { timelineAutoScrollFrame.current = undefined; return }
      const before = element.scrollLeft
      const step = Math.sign(distance) * Math.min(28, Math.max(4, Math.abs(distance) * .35))
      element.scrollLeft = Math.max(0, Math.min(element.scrollWidth - element.clientWidth, before + step))
      if (element.scrollLeft === before) {
        if (distance > 0) { extendTimelineTail(); timelineAutoScrollFrame.current = requestAnimationFrame(tick) }
        else timelineAutoScrollFrame.current = undefined
        return
      }
      maybeExtendTimelineTail()
      current.update()
      timelineAutoScrollFrame.current = requestAnimationFrame(tick)
    }
    timelineAutoScrollFrame.current = requestAnimationFrame(tick)
  }
  const trimDrag = useRef<{ pointerId: number; x: number; clientX: number; boundaryMs: number; width: number; span: number; scrollLeft: number } | null>(null)
  const trimBase = useRef<MediaProjectTrack[] | null>(null)
  const volumeGesture = useRef(false)
  const volumeBase = useRef<MediaProjectTrack[] | null>(null)
  const volumeDrag = useRef<{ pointerId: number; trackId: string; clipId: string; pointId: string; rect: DOMRect } | null>(null)
  const commitDrag = (base: MediaProjectTrack[] | null) => {
    if (!base) return
    // 一次拖动只留一条历史；没有真正改动时不要污染撤销栈。
    setState(current => JSON.stringify(current.tracks) === JSON.stringify(base) ? current : { ...current, past: [...current.past.slice(-49), { tracks: base, size: current.size }], future: [] })
  }
  const trimTo = (boundaryMs: number, trackId: string, clipId: string, edge: MediaProjectTrimEdge) => applyTracks(current => trimMediaProjectClip(current, { trackId, clipId, edge, boundaryMs, sourceDurationMs }), { history: false })
  const updateTrimDrag = (trackId: string, clipId: string, edge: MediaProjectTrimEdge) => {
    const drag = trimDrag.current
    const viewport = timelineViewport.current
    if (!drag || !drag.width) return
    const scrollDelta = viewport ? viewport.scrollLeft - drag.scrollLeft : 0
    trimTo(snapStart(drag.boundaryMs + ((drag.clientX - drag.x) + scrollDelta) / drag.width * drag.span, clipId, drag.boundaryMs), trackId, clipId, edge)
  }
  const beginTrim = (event: ReactPointerEvent<HTMLElement>, track: MediaProjectTrack, clip: MediaProjectClip, edge: MediaProjectTrimEdge, boundaryMs: number) => {
    if (currentNode.current.locked || track.locked || event.button !== 0) return
    event.preventDefault(); event.stopPropagation()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    const rect = event.currentTarget.closest('.media-project-track-lane')?.getBoundingClientRect()
    // 拖动期间标尺跨度取按下瞬间的值：总时长被拖长时，指针位移不会被重新换算。
    trimBase.current = tracks
    trimDrag.current = { pointerId: event.pointerId, x: event.clientX, clientX: event.clientX, boundaryMs, width: rect?.width ?? 0, span: timelineEnd, scrollLeft: timelineViewport.current?.scrollLeft ?? 0 }
  }
  const moveTrim = (event: ReactPointerEvent<HTMLElement>, track: MediaProjectTrack, clip: MediaProjectClip, edge: MediaProjectTrimEdge) => {
    const drag = trimDrag.current
    if (!drag || drag.pointerId !== event.pointerId || !drag.width || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    drag.clientX = event.clientX
    updateTimelineAutoScroll(event.clientX, () => updateTrimDrag(track.id, clip.id, edge))
    updateTrimDrag(track.id, clip.id, edge)
  }
  const endTrim = () => {
    const base = trimBase.current
    trimBase.current = null
    trimDrag.current = null
    stopTimelineAutoScroll()
    commitDrag(base)
  }
  const releaseTrim = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    endTrim()
  }
  const keyTrim = (event: ReactKeyboardEvent<HTMLElement>, track: MediaProjectTrack, clip: MediaProjectClip, edge: MediaProjectTrimEdge, boundaryMs: number) => {
    if (currentNode.current.locked || track.locked) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      const step = event.shiftKey ? 10 : 100
      const next = snapStart(boundaryMs + (event.key === 'ArrowLeft' ? -step : step), clip.id, boundaryMs)
      applyTracks(current => trimMediaProjectClip(current, { trackId: track.id, clipId: clip.id, edge, boundaryMs: next, sourceDurationMs }))
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      const range = mediaProjectTrimRange(clip, edge, sourceDurationMs)
      const next = event.key === 'Home' ? range.min : Number.isFinite(range.max) ? range.max : timelineEnd
      applyTracks(current => trimMediaProjectClip(current, { trackId: track.id, clipId: clip.id, edge, boundaryMs: next, sourceDurationMs }))
    }
  }
  // 选中片段的两端手柄：拖动能裁剪长度，方向键 100ms / Shift 10ms 微调，Home/End 到素材首尾。
  const trimHandle = (track: MediaProjectTrack, clip: MediaProjectClip, edge: MediaProjectTrimEdge) => {
    const range = mediaProjectTrimRange(clip, edge, sourceDurationMs)
    const boundaryMs = edge === 'start' ? clip.startMs : clip.startMs + clip.durationMs
    const name = clip.kind === 'text' ? clip.text : clip.title || label(track.kind)
    const edgeLabel = edge === 'start' ? '开始' : '结束'
    return <span key={edge} role="slider" tabIndex={0} className={`media-project-trim-handle is-${edge}`} style={{ left: `${boundaryMs / timelineEnd * 100}%` }} title={`拖动调整${edgeLabel}时间`}
      aria-label={`调整 ${name} 的${edgeLabel}时间`} aria-valuemin={Math.round(range.min)} aria-valuemax={Math.round(Number.isFinite(range.max) ? range.max : timelineEnd)} aria-valuenow={Math.round(boundaryMs)} aria-valuetext={format(boundaryMs)}
      onClick={event => event.stopPropagation()}
      onPointerDown={event => beginTrim(event, track, clip, edge, boundaryMs)} onPointerMove={event => moveTrim(event, track, clip, edge)}
      onPointerUp={releaseTrim} onPointerCancel={releaseTrim} onLostPointerCapture={endTrim} onKeyDown={event => keyTrim(event, track, clip, edge, boundaryMs)} />
  }
  const updateAudioClip = (trackId: string, clipId: string, update: (clip: MediaProjectMediaClip) => MediaProjectMediaClip, history = true) => {
    applyTracks(current => current.map(item => item.id === trackId ? { ...item, clips: item.clips.map(clip => clip.id === clipId && clip.kind !== 'text' ? update(clip) : clip) } : item), { history })
  }
  const focusVolumePoint = (id: string) => requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-volume-point="' + id + '"]')?.focus())
  const addVolumePoint = (trackId: string, clip: MediaProjectMediaClip, rect: DOMRect, clientX: number) => {
    const width = rect.width || 1
    const offset = clientX - rect.left
    const timeMs = Math.round(Math.max(0, Math.min(1, offset / width)) * clip.durationMs)
    const near = clip.volumeKeyframes?.find(point => Math.abs(point.timeMs / Math.max(1, clip.durationMs) * width - offset) < 8)
    setSelectedClipId(clip.id)
    if (near) { setSelectedVolumePointId(near.id); focusVolumePoint(near.id); return }
    if ((clip.volumeKeyframes?.length ?? 0) >= MEDIA_PROJECT_VOLUME_KEYFRAME_LIMIT) return
    const id = crypto.randomUUID()
    updateAudioClip(trackId, clip.id, current => ({ ...current, volumeKeyframes: normalizeMediaProjectVolumeKeyframes([...(current.volumeKeyframes ?? []), { id, timeMs, volume: mediaProjectVolumeAt(current, timeMs) }], current.durationMs) }))
    setSelectedVolumePointId(id)
    focusVolumePoint(id)
  }
  const removeVolumePoint = (trackId: string, clip: MediaProjectMediaClip, pointId: string) => {
    const removed = clip.volumeKeyframes?.find(point => point.id === pointId)
    updateAudioClip(trackId, clip.id, current => {
      const points = (current.volumeKeyframes ?? []).filter(point => point.id !== pointId)
      const next = { ...current, volume: points.length ? current.volume ?? 1 : removed?.volume ?? current.volume ?? 1 }
      if (points.length) next.volumeKeyframes = points
      else delete next.volumeKeyframes
      return next
    })
    setSelectedVolumePointId(current => current === pointId ? undefined : current)
  }
  const moveVolumePoint = (trackId: string, clip: MediaProjectMediaClip, pointId: string, timeMs: number, volume: number, history = true) => {
    updateAudioClip(trackId, clip.id, current => ({ ...current, volumeKeyframes: normalizeMediaProjectVolumeKeyframes((current.volumeKeyframes ?? []).map(point => point.id === pointId ? { ...point, timeMs, volume } : point), current.durationMs) }), history)
  }
  const beginVolumeDrag = (event: ReactPointerEvent<HTMLElement>, track: MediaProjectTrack, clip: MediaProjectMediaClip, point: MediaProjectVolumeKeyframe) => {
    if (node.locked || track.locked || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const rect = document.querySelector<HTMLElement>('[data-media-clip="' + clip.id + '"]')?.getBoundingClientRect()
    if (!rect?.width) return
    volumeBase.current ??= tracks
    volumeDrag.current = { pointerId: event.pointerId, trackId: track.id, clipId: clip.id, pointId: point.id, rect }
    setSelectedVolumePointId(point.id)
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const dragVolumePoint = (event: ReactPointerEvent<HTMLElement>, clip: MediaProjectMediaClip) => {
    const drag = volumeDrag.current
    if (!drag || drag.pointerId !== event.pointerId || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    const timeMs = Math.round(Math.max(0, Math.min(1, (event.clientX - drag.rect.left) / drag.rect.width)) * clip.durationMs)
    const volume = Math.round(Math.max(0, Math.min(1, 1 - (event.clientY - drag.rect.top) / (drag.rect.height || 1))) * 100) / 100
    moveVolumePoint(drag.trackId, clip, drag.pointId, timeMs, volume, false)
  }
  const endVolumeDrag = () => {
    const base = volumeBase.current
    volumeBase.current = null
    volumeDrag.current = null
    commitDrag(base)
  }
  const releaseVolumeDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    endVolumeDrag()
  }
  const keyVolumePoint = (event: ReactKeyboardEvent<HTMLElement>, track: MediaProjectTrack, clip: MediaProjectMediaClip, point: MediaProjectVolumeKeyframe) => {
    event.stopPropagation()
    if (node.locked || track.locked) return
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); removeVolumePoint(track.id, clip, point.id); return }
    const timeStep = event.shiftKey ? 10 : 100
    const volumeStep = event.shiftKey ? .01 : .05
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      moveVolumePoint(track.id, clip, point.id, Math.max(0, Math.min(clip.durationMs, point.timeMs + (event.key === 'ArrowLeft' ? -timeStep : timeStep))), point.volume)
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      moveVolumePoint(track.id, clip, point.id, point.timeMs, Math.max(0, Math.min(1, Math.round((point.volume + (event.key === 'ArrowUp' ? volumeStep : -volumeStep)) * 100) / 100)))
    }
  }
  // 拖动片段本体：只移动当前片段的视觉层，原位置显示占位，邻居在松手前不重排；
  // 吸附预览基于按下时的轨道快照，松手时才把片段落位并让被压住的邻居顺延；
  // 一次拖动只落一条历史，位移不足阈值的当点击处理。
  const clipDrag = useRef<{ pointerId: number; trackId: string; clipId: string; x: number; y: number; clientX: number; clientY: number; startMs: number; previewTrackId: string; previewStartMs: number; width: number; span: number; scrollLeft: number; moved: boolean } | null>(null)
  const dragged = useRef(false)
  const beginClipDrag = (event: ReactPointerEvent<HTMLElement>, track: MediaProjectTrack, clip: MediaProjectClip) => {
    dragged.current = false
    if (currentNode.current.locked || track.locked || event.button !== 0) return
    const rect = event.currentTarget.closest('.media-project-track-lane')?.getBoundingClientRect()
    if (!rect?.width) return
    event.currentTarget.setPointerCapture(event.pointerId)
    setDragPreview(undefined)
    clipDrag.current = { pointerId: event.pointerId, trackId: track.id, clipId: clip.id, x: event.clientX, y: event.clientY, clientX: event.clientX, clientY: event.clientY, startMs: clip.startMs, previewTrackId: track.id, previewStartMs: clip.startMs, width: rect.width, span: timelineEnd, scrollLeft: timelineViewport.current?.scrollLeft ?? 0, moved: false }
  }
  const contextTrack = clipContextMenu ? tracks.find(track => track.id === clipContextMenu.trackId) : undefined
  const contextClip = contextTrack && clipContextMenu ? contextTrack.clips.find(clip => clip.id === clipContextMenu.clipId) : undefined
  const canCloseClipGap = !node.locked && Boolean(contextTrack && contextClip && mediaProjectClipGapStart(contextTrack, contextClip.id) !== undefined)
  const canSeparateAudio = !node.locked && contextTrack?.kind === 'video' && !contextTrack.locked && contextClip?.kind === 'video' && (tracks.length < MEDIA_PROJECT_MAX_TRACKS || tracks.some(track => track.kind === 'audio' && !track.locked && track.clips.length === 0))
  const timelineLaneAt = (clientX: number, clientY: number) => {
    if (typeof document.elementFromPoint !== 'function') return undefined
    const element = document.elementFromPoint(clientX, clientY)
    const lane = element?.closest<HTMLElement>('.media-project-track-lane')
    const trackId = lane?.dataset.trackId
    const track = trackId ? tracks.find(item => item.id === trackId) : undefined
    return track && !track.locked ? { track, lane } : undefined
  }
  const updateClipDrag = (track: MediaProjectTrack, clip: MediaProjectClip) => {
    const drag = clipDrag.current
    const viewport = timelineViewport.current
    if (!drag || !drag.moved) return
    const target = timelineLaneAt(drag.clientX, drag.clientY)
    const targetTrack = target?.track?.kind === track.kind ? target.track : track
    const lane = target?.track?.kind === track.kind ? target.lane : document.querySelector<HTMLElement>(`.media-project-track-lane[data-track-id="${track.id}"]`)
    const width = lane?.getBoundingClientRect().width || drag.width
    if (!width) return
    const scrollDelta = viewport ? viewport.scrollLeft - drag.scrollLeft : 0
    const distanceMs = Math.max(80, Math.round(MEDIA_PROJECT_CLIP_SNAP_PX / width * drag.span))
    const currentTimelineEnd = timelineEndRef.current
    const maxStart = Math.max(0, currentTimelineEnd - clip.durationMs)
    const laneRect = lane?.getBoundingClientRect()
    const pointerStart = laneRect?.width ? (drag.clientX - laneRect.left + scrollDelta) / laneRect.width * drag.span : drag.startMs + (drag.clientX - drag.x) / width * drag.span
    const rawStart = Math.max(0, Math.min(maxStart, targetTrack.id === track.id ? drag.startMs + ((drag.clientX - drag.x) + scrollDelta) / width * drag.span : pointerStart))
    if (rawStart + clip.durationMs >= currentTimelineEnd - 1_000) extendTimelineTail()
    const startMs = Math.max(0, Math.min(maxStart, snapStart(rawStart, clip.id, targetTrack.id === track.id ? drag.startMs : undefined, distanceMs, tracks)))
    drag.previewTrackId = targetTrack.id
    drag.previewStartMs = startMs
    drag.width = width
    setDragPreview({ trackId: targetTrack.id, clipId: drag.clipId, startMs })
  }
  const dragClip = (event: ReactPointerEvent<HTMLElement>, track: MediaProjectTrack, clip: MediaProjectClip) => {
    const drag = clipDrag.current
    if (!drag || drag.pointerId !== event.pointerId || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    drag.clientX = event.clientX
    drag.clientY = event.clientY
    if (!drag.moved) {
      // 手抖当点击：仍然只选中片段并把播放头停在片段开头。
      if (Math.abs(event.clientX - drag.x) < MEDIA_PROJECT_CLIP_DRAG_THRESHOLD_PX) return
      drag.moved = true
      dragged.current = true
      setSelectedClipId(clip.id)
      setDraggingClipId(clip.id)
    }
    // 拖动中只改视觉预览，不改 tracks：邻居保持稳定，松手时才一次性让位。
    updateTimelineAutoScroll(event.clientX, () => updateClipDrag(track, clip))
    updateClipDrag(track, clip)
  }
  const endClipDrag = () => {
    const drag = clipDrag.current
    clipDrag.current = null
    setDraggingClipId(undefined)
    setDragPreview(undefined)
    stopTimelineAutoScroll()
    if (!drag?.moved) return
    // 松手才写入真实轨道和历史：拖动过程中的邻居不会跳动，撤销仍只需要一步。
    applyTracks(current => moveMediaProjectClipToTrack(current, { trackId: drag.trackId, targetTrackId: drag.previewTrackId, clipId: drag.clipId, startMs: drag.previewStartMs }))
  }
  const releaseClipDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    endClipDrag()
  }
  // 快捷键只在挂载时注册一次，最新处理函数放进 ref：不再每次重渲染都拆挂一遍 document 监听。
  const shortcuts = useRef<(event: KeyboardEvent) => void>(() => {})
  useEffect(() => {
    shortcuts.current = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      if (cropClipId) { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') event.preventDefault(); if (event.key === 'Escape') setCropClipId(undefined); return }
      const element = event.target instanceof Element ? event.target : null
      if (element?.closest('[role="dialog"],[role="alertdialog"],[role="menu"]')) return
      if (event.key === ' ' && element?.closest('button,a[href],[role="button"],[role="checkbox"],[role="radio"],[role="switch"],[role="tab"]')) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void save()
        return
      }
      // 输入与浮层优先处理自己的键盘事件，不能同时触发时间轴快捷键。
      if (element && ((element as HTMLElement).isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName) || element.closest?.('[role="combobox"],[data-slot="select-content"]'))) return
      if (event.key === ' ') { event.preventDefault(); if (durationMs) setPlaying(value => !value) }
      else if (event.key === 'Delete' || event.key === 'Backspace') { if (!node.locked && (transitionClip && !transitionTrack?.locked || selectedClip && !selectedTrack?.locked)) { event.preventDefault(); removeSelectedClip() } }
      // 播放中编辑器不按帧重渲染，这里必须读时钟的实时值，分割才会落在真正的播放头上。
      else if (event.key === 's' || event.key === 'S') { if (canSplitAt(clock.value)) { event.preventDefault(); if (selectedTrack && selectedClip) applyTracks(current => splitMediaProjectClip(current, selectedTrack.id, selectedClip.id, clock.value)) } }
      else if ((event.metaKey || event.ctrlKey) && (event.key === 'z' || event.key === 'Z')) { event.preventDefault(); if (event.shiftKey) redo(); else undo() }
    }
  })
  useEffect(() => {
    const listener = (event: KeyboardEvent) => shortcuts.current(event)
    document.addEventListener('keydown', listener)
    return () => document.removeEventListener('keydown', listener)
  }, [])
  useEffect(() => {
    const element = editor.current
    if (!element) return
    const wheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return
      event.preventDefault()
      setTimelineZoom(value => Math.max(1, Math.min(4, Math.round((value + (event.deltaY < 0 ? .25 : -.25)) * 100) / 100)))
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [])
  const exportPercent = Math.round((exportProgress?.progress ?? 0) * 100)
  const exportPhase = exportWriting === 'local' ? '保存文件' : exportWriting === 'canvas' ? '写入画布' : exportProgress?.phase === 'loading' ? '加载素材' : exportProgress?.phase === 'mixing' ? '混合音频' : exportProgress?.phase === 'rendering' ? '渲染画面' : '编码文件'
  return <section ref={editor} className="media-project-editor" aria-labelledby="media-project-title">
      {customExport && <MediaProjectExportDialog destination={customExport} size={size} durationMs={durationMs} onClose={() => setCustomExport(undefined)} onExport={choice => void exportProject(customExport, choice)} />}
      <header className={`media-project-topbar${exportProgress ? ' is-exporting' : ''}`}>
        <button type="button" className="media-project-back-button" aria-label="返回画布" title="返回画布" disabled={saving} onClick={closeEditor}><MediaProjectIcon name="back" size={18} /></button>
        <div className="media-project-project-name"><h2 id="media-project-title">{node.projectKind === 'video' ? '视频剪辑' : '音频剪辑'}</h2><span className={dirty ? 'is-unsaved' : ''}>{saving ? '正在保存…' : dirty ? '有未保存的修改' : '修改已保存'}</span></div>
        <div className="media-project-topbar-actions">
          <button type="button" disabled={invalidSubtitle || saving || saveConflict || node.locked || Boolean(cropClip)} title={cropClip ? '请先应用或取消画面裁剪' : saveConflict ? '工程已在其他地方更新，请先处理冲突' : invalidSubtitle ? '字幕内容不能为空' : '保存修改，继续编辑（⌘S / Ctrl+S）'} onClick={() => void save()}><MediaProjectIcon name="save" size={14} />{saving ? '保存中…' : '保存'}</button>
          {exportProgress ? <>
            <div className="media-project-export-progress" role="progressbar" aria-label="媒体工程导出进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={exportPercent} aria-valuetext={`${exportPhase} ${exportPercent}%`}>
              <div className="media-project-export-progress-label"><span>{exportPhase}</span><strong>{exportPercent}%</strong></div>
              <div className="media-project-export-progress-track" aria-hidden="true"><i style={{ transform: `scaleX(${exportProgress.progress})` }} /></div>
            </div>
            <button type="button" disabled={Boolean(exportWriting)} onClick={() => cancelMediaProjectExport(sessionId, node.id)}>{exportWriting === 'local' ? '正在保存文件' : exportWriting === 'canvas' ? '正在写入画布' : '取消导出'}</button>
          </> : <DropdownMenu open={exportMenu} onOpenChange={setExportMenu}>
            <DropdownMenuTrigger className="is-primary media-project-export-trigger" disabled={!durationMs} aria-label="导出"><MediaProjectIcon name="export" size={14} />导出<MediaProjectIcon name="chevronRight" size={13} /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={8} className="media-project-export-menu" aria-label="导出选项" onPointerDown={event => event.stopPropagation()}>
              {(['canvas', 'local'] as const).map(destination => <DropdownMenuSub key={destination}>
                <DropdownMenuSubTrigger nativeButton render={<button type="button" />} disabled={destination === 'canvas' && !onExportToCanvas}><span className="media-project-export-menu-icon"><MediaProjectIcon name={destination === 'canvas' ? 'videoTrack' : 'download'} size={17} /></span><span><strong>导出到{destination === 'canvas' ? '画布' : '本地'}</strong><small>{destination === 'canvas' ? '合并时间线，生成新媒体容器' : '保存为视频或音频文件'}</small></span></DropdownMenuSubTrigger>
                <DropdownMenuSubContent side="left" sideOffset={8} className="media-project-export-submenu" aria-label={`${destination === 'canvas' ? '画布' : '本地'}导出预设`} onPointerDown={event => event.stopPropagation()}>
                  {mediaProjectExportPresets(size).filter(preset => node.projectKind === 'video' || preset.choice.format === 'wav').map(preset => <DropdownMenuItem nativeButton render={<button type="button" />} key={preset.id} onClick={() => void exportProject(destination, preset.choice)}><span><strong>{preset.label}</strong><small>{preset.description}</small></span>{preset.recommended && <span className="media-project-export-badge">最佳匹配</span>}</DropdownMenuItem>)}
                  {node.projectKind === 'video' && <><DropdownMenuSeparator /><DropdownMenuItem nativeButton render={<button type="button" />} onClick={() => { setCustomExport(destination); setExportMenu(false) }}><span><strong>自定义导出…</strong><small>完整导出设置</small></span><MediaProjectIcon name="sliders" size={14} /></DropdownMenuItem></>}
                </DropdownMenuSubContent>
              </DropdownMenuSub>)}
              {node.projectKind === 'video' && <>
                <DropdownMenuItem nativeButton render={<button type="button" />} disabled={!tracks.some(track => track.kind === 'subtitle' && track.clips.some(clip => clip.kind === 'text'))} onClick={exportSubtitles}><span className="media-project-export-menu-icon"><MediaProjectIcon name="caption" size={17} /></span><span><strong>导出字幕 SRT</strong><small>导出字幕文件</small></span></DropdownMenuItem>
                <DropdownMenuItem nativeButton render={<button type="button" />} onClick={exportFcpxml}><span className="media-project-export-menu-icon"><MediaProjectIcon name="file" size={17} /></span><span><strong>导出 FCPXML</strong><small>Final Cut Pro XML 时间线</small></span></DropdownMenuItem>
              </>}
            </DropdownMenuContent>
          </DropdownMenu>}
        </div>
      </header>
      {transitionNotice && <div className="media-project-transition-notice" role="status">{transitionNotice}</div>}
      {(saveConflict || exportError || exportJobError || saveError) && <div className="media-project-export-error" role="alert">{saveConflict ? '工程已在其他地方更新，当前草稿已保留，已暂停保存以免覆盖已保存的效果和转场。撤销本地修改后可读取最新工程。' : saveError || exportError || exportJobError}</div>}
      <div className="media-project-workspace">
        <aside className="media-project-library" aria-label="工程素材库">
          <nav className="media-project-library-tools" aria-label="素材类型">
            {libraryTabs(node.projectKind).map(tab => <button type="button" key={tab.id} aria-label={tab.title} aria-pressed={libraryTab === tab.id} onClick={() => setLibraryTab(tab.id)}><MediaProjectIcon name={tab.icon} size={19} /><span>{tab.title}</span></button>)}
          </nav>
          <div className="media-project-library-content">{sourceTrackChoice && <div className="media-project-source-track-choice" role="dialog" aria-label="选择目标轨道"><strong>选择添加到的轨道</strong><span>{sourceTrackChoice.source.title}</span>{sourceTrackChoice.tracks.map(track => <button type="button" key={track.id} onClick={() => { appendSource(sourceTrackChoice.source, track.id); setSourceTrackChoice(undefined) }}><MediaProjectIcon name={track.kind === 'audio' ? 'audio' : 'video'} size={14} />{track.name}</button>)}<button type="button" onClick={() => setSourceTrackChoice(undefined)}>取消</button></div>}{libraryTab === 'text' || libraryTab === 'effect' || libraryTab === 'transition' ? <div className="media-project-panel-heading"><h3>{libraryTab === 'text' ? '文字' : libraryTab === 'effect' ? '效果' : '转场'}</h3><span>{libraryTab === 'text' ? '文本与字幕' : libraryTab === 'effect' ? '画面效果' : '片段过渡'}</span></div> : null}
            {libraryTab === 'text' ? <div className="media-project-text-library"><button type="button" className="media-project-text-preset" disabled={trackBlocked('text')} onClick={() => addTextClip()}><strong>添加文本</strong></button><button type="button" className="media-project-text-preset" disabled={trackBlocked('subtitle')} onClick={() => { subtitleFile.current?.click() }}><strong>添加字幕</strong></button><p>文本用于画面排版；字幕请导入字幕文件，导入后会创建独立的字幕轨道。</p></div> : null}
            {libraryTab === 'effect'
              ? <MediaProjectEffectsPanel sessionId={sessionId} designPath={designPath} clip={mediaProjectEffectPreviewClip(tracks, selectedClip)} effects={selectedClip?.kind === 'text' || selectedClip?.kind === 'audio' ? [] : selectedClip?.effects ?? []} dragDisabled={Boolean(node.locked)} onDragStateChange={dragging => { if (!dragging) setEffectDropTarget(undefined) }} disabled={Boolean(node.locked) || !selectedClip || selectedClip.kind === 'text' || selectedClip.kind === 'audio' || Boolean(selectedTrack?.locked)} reason={node.locked ? '工程已锁定，解锁后可添加效果' : !selectedClip ? '先在时间轴选中一个视频、图片片段' : selectedClip.kind === 'audio' ? '音频片段不支持画面效果' : selectedClip.kind === 'text' ? '文本片段不支持画面效果' : '轨道已锁定，解锁后可添加效果'} onApply={kind => { if (!node.locked && selectedTrack && selectedClip) applyTracks(current => applyMediaProjectEffectToClip(current, selectedTrack.id, selectedClip.id, kind)) }} />
              : null}
            {libraryTab === 'transition'
              ? <MediaProjectTransitionPanel sessionId={sessionId} designPath={designPath} previewPair={mediaProjectTransitionPreviewPair(tracks, transitionClip ?? selectedClip)} transition={transitionClip?.transition} dragDisabled={Boolean(node.locked)} onDragStateChange={dragging => { setDraggingTransition(dragging); if (!dragging) { setTransitionDropTarget(undefined); setTransitionDropHalf(undefined) } }} />
              : null}
            {libraryTab === 'adjust' ? <MediaProjectAdjustPanel clip={selectedClip} track={selectedTrack} projectSize={size} sourceSize={sourceSize} onCrop={clip => { setPlaying(false); setCropClipId(clip.id) }} currentMs={currentMs} getCurrentMs={() => clock.value} hasLinkedAudio={selectedClip?.kind !== 'text' && tracks.some(track => track.kind === 'audio' && track.clips.some(clip => clip.kind !== 'text' && clip.id !== selectedClip?.id && clip.source === selectedClip?.source))} onSpeedChange={updateSelectedSpeed} disabled={Boolean(node.locked || selectedTrack?.locked)} onChange={update => updateSelectedClip(update, { history: !adjustBase.current })} onBeginChange={beginAdjust} onEndChange={endAdjust} /> : null}
            <div className="media-project-media-library" hidden={libraryTab === 'text' || libraryTab === 'effect' || libraryTab === 'transition' || libraryTab === 'adjust'}><MediaProjectSourcePicker sessionId={sessionId} designPath={designPath} node={{ ...node, tracks }} sources={sources} imageOnly={libraryTab === 'graphic'} onAdd={addSource} /></div>
          </div>
        </aside>
        <main className="media-project-preview" aria-label="工程预览"><div className="media-project-preview-heading"><span>工程预览</span><span>{node.projectKind === 'video' ? '视频' : '音频'} · {format(durationMs)}</span></div><MediaProjectPlayer sessionId={sessionId} designPath={designPath} node={node} tracks={tracks} size={size} onSizeChange={setSize} clock={clock} playing={playing} onPlayingChange={setPlaying} selectedClipId={selectedClipId} editingTextClipId={editingTextClipId} onSelectTextClip={selectTextClip} onClearTextSelection={clearTextSelection} onBeginTextEdit={beginTextEdit} onTextChange={updateText} onBeginTextTransform={beginTextTransform} onTextTransform={updateTextTransform} onEndTextTransform={endTextTransform} onEndTextEdit={endTextEdit} onCancelTextEdit={cancelTextEdit} />{cropClip && <MediaProjectCropEditor key={`${cropClip.id}:${cropClip.source}`} sessionId={sessionId} designPath={designPath} clip={cropClip} currentMs={currentMs} onCancel={() => setCropClipId(undefined)} onApply={applyCrop} />}</main>
      </div>
      <section className="media-project-timeline" aria-label="多轨时间轴">
        <div className="media-project-actions" role="toolbar" aria-label="时间轴工具栏" aria-orientation="horizontal">
          <button type="button" className="media-project-icon-button" aria-label="撤销" title="撤销（⌘Z）" disabled={!canUndo} onClick={undo}><MediaProjectIcon name="undo" /></button>
          <button type="button" className="media-project-icon-button" aria-label="重做" title="重做（⇧⌘Z）" disabled={!canRedo} onClick={redo}><MediaProjectIcon name="redo" /></button>
          <span className="media-project-toolbar-divider" />
          <button type="button" className="media-project-icon-button" aria-label="在播放头处分割片段" title="分割（S）" disabled={!canSplit} onClick={() => { if (selectedTrack && selectedClip) applyTracks(current => splitMediaProjectClip(current, selectedTrack.id, selectedClip.id, clock.value)) }}><MediaProjectIcon name="split" /></button>
          <button type="button" className="media-project-icon-button" aria-label={transitionClip ? '删除转场' : '删除片段'} title="删除（Delete）" disabled={Boolean(node.locked) || (transitionClip ? transitionTrack?.locked : !selectedClip || selectedTrack?.locked)} onClick={removeSelectedClip}><MediaProjectIcon name="delete" /></button>
          <span className="media-project-track-add"><button type="button" aria-label="添加轨道" title="添加轨道" disabled={node.locked} aria-expanded={trackMenu} aria-haspopup="menu" onClick={() => { setTrackMenu(value => !value); setLayerMenu(false); setSubtitleMenu(false) }}><MediaProjectIcon name="plus" /><span className="media-project-toolbar-caret" /></button>
            {trackMenu && <div className="media-project-track-menu" role="menu" aria-label="添加轨道">{node.projectKind === 'video' && <button type="button" role="menuitem" disabled={node.locked || tracks.length >= MEDIA_PROJECT_MAX_TRACKS} onClick={() => { addTrack('video'); setTrackMenu(false) }}><MediaProjectIcon name="videoTrack" size={16} />视频轨道</button>}<button type="button" role="menuitem" disabled={node.locked || tracks.length >= MEDIA_PROJECT_MAX_TRACKS} onClick={() => { addTrack('audio'); setTrackMenu(false) }}><MediaProjectIcon name="audioTrack" size={16} />音频轨道</button>{node.projectKind === 'video' && <button type="button" role="menuitem" disabled={node.locked || tracks.length >= MEDIA_PROJECT_MAX_TRACKS} onClick={() => { addTrack('text'); setTrackMenu(false) }}><MediaProjectIcon name="textTrack" size={16} />文本轨道</button>}</div>}
          </span>
          <span className="media-project-toolbar-divider" />
          <span className="media-project-layer-menu">
            <button type="button" className="media-project-icon-button" aria-label="轨道图层" title="轨道图层" aria-expanded={layerMenu} aria-haspopup="menu" onClick={() => { setLayerMenu(value => !value); setTrackMenu(false); setSubtitleMenu(false) }}><MediaProjectIcon name="layers" /></button>
            {layerMenu && <div className="media-project-popover media-project-layer-popover" role="menu" aria-label="轨道图层"><strong>轨道图层</strong>{tracks.map(track => <button key={track.id} type="button" role="menuitem" aria-pressed={selectedTrack?.id === track.id} onClick={() => { const first = track.clips[0]; if (first) { setSelectedClipId(first.id); clock.commit(first.startMs) } setLayerMenu(false) }}><MediaProjectIcon name={track.kind === 'video' ? 'video' : track.kind === 'audio' ? 'audio' : track.kind === 'subtitle' ? 'caption' : 'text'} size={14} />{track.name}</button>)}</div>}
          </span>
          {node.projectKind === 'video' && <span className="media-project-subtitle-menu">
            <button type="button" className="media-project-icon-button" aria-label="字幕工具" title="字幕工具" aria-expanded={subtitleMenu} aria-haspopup="menu" onClick={() => { setSubtitleMenu(value => !value); setTrackMenu(false); setLayerMenu(false) }}><MediaProjectIcon name="caption" /></button>
            {subtitleMenu && <div className="media-project-popover media-project-subtitle-popover" role="menu" aria-label="字幕工具"><button type="button" role="menuitem" disabled={trackBlocked('subtitle')} onClick={() => { subtitleFile.current?.click(); setSubtitleMenu(false) }}><MediaProjectIcon name="import" size={14} />导入字幕文件...</button><button type="button" role="menuitem" disabled={!tracks.some(track => track.kind === 'subtitle' && track.clips.some(clip => clip.kind === 'text'))} onClick={() => { exportSubtitles(); setSubtitleMenu(false) }}><MediaProjectIcon name="export" size={14} />导出为 SRT</button></div>}
            <input ref={subtitleFile} type="file" accept=".srt,text/plain" hidden aria-label="导入字幕文件" onChange={importSubtitles} />
          </span>}
          <span className="media-project-actions-spacer" />
          <button type="button" className="media-project-icon-button media-project-snap-toggle" aria-label={snap ? '关闭吸附' : '开启吸附'} aria-pressed={snap} title={snap ? '吸附已开启：片段会对齐其他片段边界和播放头' : '吸附已关闭'} onClick={() => setSnap(value => !value)}><MediaProjectIcon name="magnet" size={15} /></button>
          <SlidingTrack className="media-project-view-switch media-project-track-density" role="group" aria-label="轨道高度">
            <button type="button" aria-label="大轨道" title="大轨道：每条轨道更高" aria-pressed={trackDensity === 'large'} onClick={() => setTrackDensity('large')}><MediaProjectIcon name="tracksLarge" size={15} /></button>
            <button type="button" aria-label="紧凑轨道" title="紧凑轨道：一屏放下更多轨道" aria-pressed={trackDensity === 'compact'} onClick={() => setTrackDensity('compact')}><MediaProjectIcon name="tracksCompact" size={15} /></button>
          </SlidingTrack>
          <MediaProjectTimelineDuration clock={clock} durationMs={durationMs} />
          <button type="button" className="media-project-icon-button" aria-label="缩小时间轴" title="缩小时间轴" disabled={timelineZoom <= 1} onClick={() => setTimelineZoom(value => Math.max(1, value - .25))}><MediaProjectIcon name="zoomOut" size={15} /></button>
          <input className="media-project-timeline-zoom-range" aria-label="时间轴缩放" type="range" min="1" max="4" step="0.25" value={timelineZoom} onChange={event => setTimelineZoom(Number(event.target.value))} />
          <button type="button" className="media-project-icon-button" aria-label="放大时间轴" title="放大时间轴" disabled={timelineZoom >= 4} onClick={() => setTimelineZoom(value => Math.min(4, value + .25))}><MediaProjectIcon name="zoomIn" size={15} /></button>
          <span className="media-project-timeline-zoom-value">{Math.round(timelineZoom * 100)}%</span>
          <button type="button" aria-label="适应窗口" title="时间轴缩回 100%" disabled={timelineZoom <= 1} onClick={() => setTimelineZoom(1)}>适应</button>
        </div>
        <div ref={timelineViewport} onScroll={maybeExtendTimelineTail} className={`media-project-tracks${trackDensity === 'compact' ? ' is-track-compact' : ''}`}><div className="media-project-timeline-content" style={{ width: `${timelineZoom * timelineEnd / timelineBaseEnd * 100}%` }}>
          <div className="media-project-ruler"><div className="media-project-ruler-label">轨道 <span>{tracks.length}</span></div><MediaProjectRulerTrack clock={clock} durationMs={durationMs} timelineEnd={timelineEnd} onSeek={seek} onPause={() => setPlaying(false)} onAutoScroll={updateTimelineAutoScroll} onStopAutoScroll={stopTimelineAutoScroll} /></div>
          {tracks.map(track => <div className={`media-project-track${track.locked ? ' is-locked' : ''}${track.hidden ? ' is-hidden' : ''}`} key={track.id} data-kind={track.kind}>
            <div className="media-project-track-head"><div className="media-project-track-name"><MediaProjectIcon name={track.kind === 'video' ? 'video' : track.kind === 'audio' ? 'audio' : track.kind === 'subtitle' ? 'caption' : 'text'} size={15} /><strong title={track.name}>{track.name}</strong></div><div className="media-project-track-controls">
              <button type="button" aria-label={`${track.name}${track.hidden ? '显示' : '隐藏'}`} title={track.hidden ? '显示轨道' : '隐藏轨道'} disabled={node.locked} aria-pressed={!!track.hidden} onClick={() => updateTrack(track.id, current => ({ ...current, hidden: !current.hidden }))}><MediaProjectIcon name={track.hidden ? 'hidden' : 'eye'} size={15} /></button>
              {track.kind !== 'subtitle' && track.kind !== 'text' && <button type="button" aria-label={`${track.name}${track.muted ? '取消静音' : '静音'}`} title={track.muted ? '取消静音' : '静音轨道'} disabled={node.locked} aria-pressed={!!track.muted} onClick={() => updateTrack(track.id, current => ({ ...current, muted: !current.muted }))}><MediaProjectIcon name={track.muted ? 'muted' : 'volume'} size={15} /></button>}
              <button type="button" aria-label={`${track.name}${track.locked ? '解锁' : '锁定'}`} title={track.locked ? '解锁轨道' : '锁定轨道'} disabled={node.locked} aria-pressed={!!track.locked} onClick={() => updateTrack(track.id, current => ({ ...current, locked: !current.locked }))}><MediaProjectIcon name={track.locked ? 'lock' : 'unlock'} size={15} /></button>
              <button type="button" className="media-project-track-delete" aria-label={`删除${track.name}`} title="删除轨道" disabled={node.locked || track.locked} onClick={() => removeTrack(track.id)}><MediaProjectIcon name="delete" size={15} /></button>
            </div></div>
            <div className="media-project-track-lane" data-track-id={track.id} onClick={event => { if (event.target === event.currentTarget || (event.target as Element).classList.contains('media-project-empty-track')) setSelectedClipId(undefined); seek(event.clientX, event.currentTarget) }} onDragOver={event => dragOverTrack(event, track)} onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) { setTransitionDropTarget(undefined); setTransitionDropHalf(undefined); setEffectDropTarget(undefined) } }} onDrop={event => dropOnTrack(event, track)}><MediaProjectPlayhead clock={clock} durationMs={durationMs} timelineEnd={timelineEnd} onPause={() => setPlaying(false)} onAutoScroll={updateTimelineAutoScroll} onStopAutoScroll={stopTimelineAutoScroll} />
              {track.clips.length === 0 ? <span className="media-project-empty-track">{track.kind === 'text' ? '从文字面板添加文本' : track.kind === 'subtitle' ? '导入字幕文件' : '从左侧素材库添加素材'}</span> : track.clips.map(clip => <Fragment key={clip.id}>
                {draggingClipId === clip.id && <i className="media-project-clip-placeholder" aria-hidden="true" style={{ left: `${clip.startMs / timelineEnd * 100}%`, width: `${clip.durationMs / timelineEnd * 100}%` }} />}
                <button type="button" className={`media-project-clip${selectedClipId === clip.id ? ' is-selected' : ''}${draggingClipId === clip.id ? ' is-dragging' : ''}${effectDropTarget === clip.id ? ' is-effect-drop-target' : ''}${transitionDropHalf?.clipId === clip.id ? ` is-transition-drop-${transitionDropHalf.side}` : ''}`} aria-label={`选择片段 ${clip.kind === 'text' ? clip.text : clip.title || label(track.kind)}`} aria-pressed={selectedClipId === clip.id} title={`${clip.kind === 'text' ? clip.text : clip.title || label(track.kind)} · ${format(clip.durationMs)}`} style={{ left: `${((dragPreview?.trackId === track.id && dragPreview.clipId === clip.id ? dragPreview.startMs : clip.startMs) / timelineEnd) * 100}%`, width: `${clip.durationMs / timelineEnd * 100}%` }} data-media-clip={clip.id} onDragStart={event => event.preventDefault()} onPointerDown={event => { if (clip.kind === 'audio' && event.button === 0 && (event.metaKey || event.ctrlKey) && !node.locked && !track.locked) { event.preventDefault(); event.stopPropagation(); volumeGesture.current = true; addVolumePoint(track.id, clip, event.currentTarget.getBoundingClientRect(), event.clientX); return } beginClipDrag(event, track, clip) }} onPointerMove={event => dragClip(event, track, clip)} onPointerUp={releaseClipDrag} onPointerCancel={releaseClipDrag} onLostPointerCapture={endClipDrag} onContextMenu={(event: ReactMouseEvent<HTMLButtonElement>) => { event.preventDefault(); event.stopPropagation(); setTrackMenu(false); setLayerMenu(false); setSubtitleMenu(false); setSelectedClipId(clip.id); clock.commit(clip.startMs); setClipContextMenu({ left: event.clientX, top: event.clientY, trackId: track.id, clipId: clip.id }) }} onClick={event => { event.stopPropagation(); if (dragged.current || volumeGesture.current) { dragged.current = false; volumeGesture.current = false; return } setSelectedVolumePointId(undefined); setSelectedClipId(clip.id); clock.commit(clip.startMs) }}>
                {clip.kind === 'audio' && <svg className="media-project-volume-line" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d={mediaProjectVolumeLine(clip).map((point, index) => (index ? 'L' : 'M') + point.x + ' ' + point.y).join(' ')} /></svg>}{clip.kind === 'audio' ? <LazyAudioWaveform sessionId={sessionId} path={`${designPath}/${clip.source}`} sourceStartMs={clip.sourceStartMs ?? 0} durationMs={clip.durationMs} /> : clip.kind !== 'text' ? <span className="media-project-clip-visual">{clip.kind === 'video' ? <MediaProjectFilmstrip sessionId={sessionId} designPath={designPath} clip={clip} /> : <MediaProjectThumbnail sessionId={sessionId} path={`${designPath}/${clip.source}`} kind={clip.kind} />}</span> : null}
                <span className="media-project-clip-label"><MediaProjectIcon name={clip.kind === 'text' ? 'text' : clip.kind} size={11} /><strong>{clip.kind === 'text' ? clip.text : clip.title || label(track.kind)}</strong></span>
              </button>
                {selectedClipId === clip.id && !node.locked && !track.locked && (['start', 'end'] as const).map(edge => trimHandle(track, clip, edge))}{selectedClipId === clip.id && clip.kind === 'audio' && !node.locked && !track.locked && draggingClipId !== clip.id && (clip.volumeKeyframes ?? []).map(point => <span key={point.id} role="slider" tabIndex={0} data-volume-point={point.id} className={selectedVolumePointId === point.id ? 'media-project-volume-point is-selected' : 'media-project-volume-point'} style={{ left: ((dragPreview?.trackId === track.id && dragPreview.clipId === clip.id ? dragPreview.startMs : clip.startMs) + point.timeMs) / timelineEnd * 100 + '%', '--volume': String(Math.min(1, point.volume)) } as CSSProperties} aria-label={'音量点 ' + (point.timeMs / 1000).toFixed(2) + ' 秒 ' + Math.round(point.volume * 100) + '%'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(point.volume * 100)} aria-valuetext={Math.round(point.volume * 100) + '%'} title="左右拖改时刻，上下拖改响度，Delete 删除" onClick={event => event.stopPropagation()} onPointerDown={event => beginVolumeDrag(event, track, clip, point)} onPointerMove={event => dragVolumePoint(event, clip)} onPointerUp={releaseVolumeDrag} onPointerCancel={releaseVolumeDrag} onLostPointerCapture={endVolumeDrag} onKeyDown={event => keyVolumePoint(event, track, clip, point)} />)}
              </Fragment>)}
              {track.kind === 'video' && track.clips.map(clip => {
                if (clip.kind === 'text' || !mediaProjectTransitionBoundary(track, clip)) return null
                const left = `${clip.startMs / timelineEnd * 100}%`
                if (!clip.transition) return draggingTransition ? <i key={`transition-${clip.id}`} className={`media-project-transition-boundary${transitionDropTarget === clip.id ? ' is-drop-target' : ''}`} style={{ left }} aria-hidden="true"><MediaProjectIcon name="transition" size={13} /></i> : null
                const previous = previousAdjacentClip(track.clips.filter((item): item is MediaProjectMediaClip => item.kind === 'video' || item.kind === 'image'), clip)!
                return <MediaProjectTransitionBoundary key={`transition-${clip.id}`} transition={clip.transition} left={left} selected={transitionClip?.id === clip.id && transitionTrack?.id === track.id} disabled={Boolean(node.locked || track.locked)} maxDurationMs={Math.min(previous.durationMs, clip.durationMs) * 2} onSelect={() => { selectClipId(undefined); setSelectedTransition({ trackId: track.id, clipId: clip.id }); clock.commit(clip.startMs) }} onChange={update => changeTransition(track.id, clip.id, update)} onRemove={() => changeTransition(track.id, clip.id, undefined)} />
              })}
              {draggingClip && dragPreview?.trackId === track.id && clipDrag.current?.trackId !== track.id && track.kind === (draggingClip.kind === 'audio' ? 'audio' : draggingClip.kind === 'video' ? 'video' : track.kind) && <i className="media-project-clip-drag-ghost" aria-hidden="true" style={{ left: `${dragPreview.startMs / timelineEnd * 100}%`, width: `${draggingClip.durationMs / timelineEnd * 100}%` }}><span>{draggingClip.kind === 'text' ? draggingClip.text : draggingClip.title || label(track.kind)}</span></i>}
            </div>
          </div>)}
          {tracks.length === 0 && <div className="media-project-timeline-empty">从左侧选择素材，开始创建你的工程</div>}
        </div></div>
        {clipContextMenu && <div className="media-project-clip-context-menu" role="menu" aria-label="片段工具" style={{ left: clipContextMenu.left, top: clipContextMenu.top }}><button type="button" role="menuitem" aria-label="向前合并空隙" disabled={!canCloseClipGap} onClick={() => closeClipGap(clipContextMenu.trackId, clipContextMenu.clipId)}><MediaProjectIcon name="start" size={14} />向前合并空隙</button>{contextClip?.kind === 'video' && <button type="button" className="media-project-clip-separate-audio" role="menuitem" aria-label="分离音频" disabled={!canSeparateAudio} onClick={() => separateVideoAudio(clipContextMenu.trackId, clipContextMenu.clipId)}><MediaProjectIcon name="audioTrack" size={14} />音频分离</button>}<button type="button" className="media-project-clip-delete" role="menuitem" aria-label="删除片段" disabled={node.locked || !tracks.some(track => track.id === clipContextMenu.trackId && !track.locked)} onClick={() => removeClip(clipContextMenu.trackId, clipContextMenu.clipId)}><MediaProjectIcon name="delete" size={14} />删除片段</button></div>}
      </section>
  </section>
}

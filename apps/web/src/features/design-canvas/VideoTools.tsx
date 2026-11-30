/**
 * [INPUT]: 依赖共用媒体地址 hook、视频播放控件、剪辑截帧弹窗、字幕水印和视频生成输入框。
 * [OUTPUT]: 提供视频容器、预览、剪辑截帧与水印入口；保留视频生成输入框与参数查询的既有导出。
 * [POS]: 画布视频组合层。序列编辑按本地单位展示像素、时长与循环设置，保存原始帧顺序、毫秒和位置。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes, type PointerEvent as ReactPointerEvent } from 'react'
import { VIDEO_SEQUENCE_MAX_EDGE, videoSequenceCanvas, type VideoCanvasNode, type VideoTimelineClip, type VideoWatermark, type VideoSequenceCanvas } from '@monkeyai/protocol'
import { useTranslation } from 'react-i18next'
import { SlidingTrack } from '@monkeyai/ui/components/sliding-indicator'
import { useWorkspaceMediaUrl } from './MediaProjectVisuals'
import { ColorGradedVideo } from './VideoColorTools'
import { hasColorGrading } from './color-grading'
import { VideoAudioOverlay } from './VideoAudioOverlay'
import { VideoSubtitleOverlay, type VideoSubtitleEditor } from './VideoSubtitleTools'
import { VideoPlaybackControls, autoplayPreviewMedia, videoPlaybackBounds } from '@/shared/ui/VideoPlaybackControls'
import { clamp } from './video-frame-source'
import { startVideoHoverPreview, stopVideoHoverPreview, handoffVideoHoverPreview } from './video-hover-preview'
export { startVideoHoverPreview, stopVideoHoverPreview, handoffVideoHoverPreview } from './video-hover-preview'
import { timelineDialogKeyDown } from './VideoTimeDialogs'
export { VideoFrameDialog, VideoTrimDialog } from './VideoTimeDialogs'
export { captureFrames, captureVideoFrame } from './video-frame-source'
import { MediaProjectPreviewError } from './MediaProjectPlayback'
import { SequenceEditError, sequenceCanvasRatio, sequenceCanvasSize, sequencePanCrop, sequenceClips, sequenceFrameDuration, sequencePlaybackPosition } from './image-sequence'
import { VideoToolSelect, VideoWatermarkOverlay } from './VideoWatermarkTools'
export { DEFAULT_VIDEO_WATERMARK, VideoWatermarkDialog } from './VideoWatermarkTools'

export { VideoPromptComposer, videoAspectRatios, videoParameterConstraint, type VideoFrameOption, type VideoMediaOption, type VideoTextOption, type VideoGenerationRequest } from './VideoPromptComposer'

export const formatVideoTime = (milliseconds: number) => {
  const seconds = Math.max(0, milliseconds) / 1000
  const minutes = Math.floor(seconds / 60)
  return `${String(minutes).padStart(2, '0')}:${(seconds % 60).toFixed(1).padStart(4, '0')}`
}

export { videoPlaybackBounds } from '@/shared/ui/VideoPlaybackControls'

function TimelineImage({ sessionId, path, title, style }: { sessionId: string; path: string; title?: string; style?: CSSProperties }) {
  const { t } = useTranslation()
  const url = useWorkspaceMediaUrl(sessionId, path)
  return url ? <img className="design-video-timeline-image" style={style} src={url} alt={title ?? ''} draggable={false} /> : <div className="design-canvas-video-placeholder"><strong>{t('imageGeneration.loading')}</strong></div>
}

function ImageTimelinePlayer({ sessionId, designPath, node, autoPlay = false, hoverPreview = false, controlsLayout = 'overlay', onReframe }: { sessionId: string; designPath: string; node: VideoCanvasNode; autoPlay?: boolean; hoverPreview?: boolean; controlsLayout?: 'overlay' | 'footer'; onReframe?(canvas: VideoSequenceCanvas): void }) {
  const { t, i18n } = useTranslation()
  const seconds = useMemo(() => new Intl.NumberFormat(i18n.language, {
    style: 'unit', unit: 'second', minimumFractionDigits: 2, maximumFractionDigits: 2,
  }), [i18n.language])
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
  return <div className={`design-video-timeline-player${reframing ? ' is-reframing' : ''}${controlsLayout === 'footer' ? ' is-docked' : ''}`} style={{ '--sequence-output-aspect': canvas.width / canvas.height } as CSSProperties} tabIndex={reframing || hoverPreview ? 0 : undefined} aria-label={reframing ? t('videoEdit.preview.reframe') : hoverPreview ? t('videoEdit.preview.sequence') : undefined} onPointerEnter={() => { setHovered(true); startHover() }} onPointerLeave={() => {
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
    {!active && <div className="design-canvas-video-placeholder"><strong>{t('videoEdit.preview.blank')}</strong></div>}</div>
    {controlsLayout !== 'footer' && <span className="image-sequence-player-badge">GIF · {t('videoEdit.preview.frames', { total: clips.length })}</span>}
    <div className="design-video-timeline-controls" hidden={!controlsVisible} role="group" aria-label={t('videoEdit.preview.controls')} onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
      <button type="button" aria-label={t(playing ? 'videoEdit.preview.pause' : 'videoEdit.preview.play')} onClick={togglePlayback}><svg viewBox="0 0 24 24" aria-hidden="true">{playing ? <path d="M6 4h4v16H6zM14 4h4v16h-4z" /> : <path d="m7 3 14 9-14 9Z" />}</svg></button>
      <input className="video-playback-progress" dir="ltr" aria-label={t('videoEdit.preview.position')} aria-valuetext={seconds.format(currentMs / 1000)} type="range" min={0} max={end} step={10} value={currentMs} style={{ '--video-progress': `${currentMs / end * 100}%` } as CSSProperties} onChange={event => { hoverActive.current = false; manualPlayback.current = false; hoverSuppressed.current = true; setPlaying(false); elapsed.current = Number(event.target.value); setCurrentMs(elapsed.current) }} />
      <span dir="ltr">{seconds.format(currentMs / 1000)} / {seconds.format(end / 1000)}</span>
    </div>
  </div>
}

export function VideoNodeContent({ sessionId, designPath, path, node, previewWatermark, onIntrinsicSize, subtitleEditor, viewScale, immersive = false }: { sessionId: string; designPath: string; path?: string; node: VideoCanvasNode; previewWatermark?: VideoWatermark | null; subtitleEditor?: VideoSubtitleEditor; viewScale?: number; immersive?: boolean; onIntrinsicSize?(width: number, height: number): void }) {
  const { t } = useTranslation()
  const url = useWorkspaceMediaUrl(sessionId, path)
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
  if (node.empty || !node.source) return <div className="design-canvas-video-placeholder"><span className="design-video-placeholder-icon" aria-hidden="true">▶</span><strong>{t('videoEdit.preview.empty')}</strong><span>{t('videoEdit.preview.emptyHint')}</span></div>
  if (!url) return <div className="design-canvas-video-placeholder"><strong>{t('grading.ui.loading')}</strong></div>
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

export function VideoTimelineDialog({ sessionId, designPath, node, onClose, onConfirm }: {
  sessionId: string
  designPath: string
  node: VideoCanvasNode
  onClose(): void
  onConfirm(clips: VideoTimelineClip[], loopCount: number, original: VideoCanvasNode, canvas: VideoSequenceCanvas): Promise<void> | void
}) {
  const { t, i18n } = useTranslation()
  const units = useMemo(() => ({
    integer: new Intl.NumberFormat(i18n.language, { useGrouping: false }),
    seconds: new Intl.NumberFormat(i18n.language, { style: 'unit', unit: 'second', minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    milliseconds: new Intl.NumberFormat(i18n.language, { style: 'unit', unit: 'millisecond' }).formatToParts(1).find(part => part.type === 'unit')?.value,
    percent: new Intl.NumberFormat(i18n.language, { style: 'percent' }),
  }), [i18n.language])
  const [original] = useState(node)
  const [clips, setClips] = useState(() => sequenceClips([...(node.clips ?? [])].sort((a, b) => a.startMs - b.startMs)))
  const [loopCount, setLoopCount] = useState(node.loopCount ?? 0)
  const [frameRate, setFrameRate] = useState('10')
  const [canvas, setCanvas] = useState(() => videoSequenceCanvas(node))
  const [initialCanvas] = useState(() => videoSequenceCanvas(node))
  const [ratioKey, setRatioKey] = useState('original')
  const [settingsPanel, setSettingsPanel] = useState<'canvas' | 'playback'>('canvas')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<{ reason: 'failed' | 'locked' | 'changed'; detail?: string }>()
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
    setSaving(true); setError(undefined)
    try { await onConfirm(sequenceClips(clips), loopCount, original, canvas) }
    catch (reason) {
      setError(reason instanceof SequenceEditError ? { reason: reason.reason } : { reason: 'failed', detail: reason instanceof Error ? reason.message : undefined })
    }
    finally { setSaving(false) }
  }
  return <div className="video-trim-backdrop" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget && !saving) onClose() }}>
    <section ref={dialog} tabIndex={-1} className="video-trim-dialog video-timeline-dialog image-sequence-dialog" role="dialog" lang={i18n.language} aria-modal="true" aria-labelledby="video-timeline-title" onPointerDown={event => event.stopPropagation()} onKeyDown={event => timelineDialogKeyDown(event, dialog.current, () => { if (!saving) onClose() }, () => dialog.current?.querySelector<HTMLButtonElement>('.design-video-timeline-controls button')?.click())}>
      <header><div><h2 id="video-timeline-title">{t('videoEdit.gif.title')}</h2><p>{t('videoEdit.gif.hint')}</p></div><button type="button" aria-label={t('videoEdit.gif.close')} disabled={saving} onClick={onClose}>×</button></header>
      <div className="image-sequence-editor-body">
        <div className="image-sequence-preview-column">
          <div className="image-sequence-editor-preview" style={{ aspectRatio: `${canvas.width} / ${canvas.height}`, '--sequence-aspect': canvas.width / canvas.height } as CSSProperties}>
            {clips.length ? <ImageTimelinePlayer sessionId={sessionId} designPath={designPath} node={{ ...node, clips, durationMs, loopCount, sequenceCanvas: canvas }} onReframe={!saving && settingsPanel === 'canvas' ? setCanvas : undefined} /> : <div className="image-sequence-empty">{t('videoEdit.gif.empty')}</div>}
          </div>
          <p className="image-sequence-preview-caption"><bdi dir="ltr">{units.integer.format(canvas.width)} × {units.integer.format(canvas.height)} px</bdi> · {t(canvas.fit === 'cover' ? 'videoEdit.gif.cropCaption' : 'videoEdit.gif.fitCaption')} · {t('videoEdit.preview.frames', { total: clips.length })}</p>
        </div>
        <fieldset className="image-sequence-settings" disabled={saving}>
          <legend className="sr-only">{t('videoEdit.gif.settings')}</legend>
          <SlidingTrack className="image-sequence-settings-tabs" role="group" aria-label={t('videoEdit.gif.settings')}><button type="button" aria-pressed={settingsPanel === 'canvas'} onClick={() => setSettingsPanel('canvas')}>{t('videoEdit.gif.canvas')}</button><button type="button" aria-pressed={settingsPanel === 'playback'} onClick={() => setSettingsPanel('playback')}>{t('videoEdit.gif.playback')}</button></SlidingTrack>
          {settingsPanel === 'canvas' ? <>
            <div className="image-sequence-setting-field"><span>{t('videoEdit.gif.ratio')}</span><div className="image-sequence-ratios">{['original', '1:1', '4:3', '3:4', '16:9', '9:16', 'custom'].map(value => <button type="button" key={value} dir="auto" aria-pressed={ratioKey === value} onClick={() => {
              setRatioKey(value)
              if (value !== 'custom') { const [width, height] = value.split(':').map(Number); setCanvas(current => sequenceCanvasRatio(current, value === 'original' ? initialCanvas.width / initialCanvas.height : width! / height!)) }
            }}>{value === 'original' ? t('videoEdit.gif.original') : value === 'custom' ? t('videoEdit.gif.custom') : value}</button>)}</div></div>
            <div className="image-sequence-setting-field"><span>{t('videoEdit.gif.output')} <small>{t('videoEdit.gif.limit', { max: VIDEO_SEQUENCE_MAX_EDGE })}</small></span><div className="image-sequence-output-size">{(['width', 'height'] as const).map(dimension => <label key={dimension}>{t(dimension === 'width' ? 'mediaExport.width' : 'mediaExport.height')}<input key={canvas[dimension]} aria-label={t(dimension === 'width' ? 'videoEdit.gif.width' : 'videoEdit.gif.height')} type="number" min={1} max={VIDEO_SEQUENCE_MAX_EDGE} defaultValue={canvas[dimension]} onBlur={event => {
              const value = Number(event.target.value)
              if (!event.target.value || !Number.isFinite(value)) { event.target.value = String(canvas[dimension]); return }
              const [width, height] = ratioKey.split(':').map(Number)
              const ratio = ratioKey === 'custom' ? undefined : ratioKey === 'original' ? initialCanvas.width / initialCanvas.height : width! / height!
              setCanvas(current => sequenceCanvasSize(current, dimension, value, ratio))
            }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } }} /></label>)}</div></div>
            <div className="image-sequence-setting-field"><span>{t('videoEdit.gif.fit')}</span><SlidingTrack className="image-sequence-fit" role="group" aria-label={t('videoEdit.gif.fit')}><button type="button" aria-pressed={canvas.fit === 'contain'} onClick={() => setCanvas(current => ({ ...current, fit: 'contain' }))}>{t('videoEdit.gif.contain')}</button><button type="button" aria-pressed={canvas.fit === 'cover'} onClick={() => setCanvas(current => ({ ...current, fit: 'cover' }))}>{t('videoEdit.gif.cover')}</button></SlidingTrack></div>
            {canvas.fit === 'cover' && <div className="image-sequence-crop-controls">{(['positionX', 'positionY'] as const).map(position => <label key={position}>{t(position === 'positionX' ? 'videoEdit.gif.x' : 'videoEdit.gif.y')}<input aria-label={t(position === 'positionX' ? 'videoEdit.gif.cropX' : 'videoEdit.gif.cropY')} dir="ltr" type="range" min={0} max={100} aria-valuetext={units.percent.format(canvas[position])} value={canvas[position] * 100} onChange={event => setCanvas(current => ({ ...current, [position]: Number(event.target.value) / 100 }))} /></label>)}<button type="button" onClick={() => setCanvas(current => ({ ...current, positionX: .5, positionY: .5 }))}>{t('videoEdit.gif.center')}</button><p>{t('videoEdit.gif.cropHint')}</p></div>}
          </> : <>
            <label>{t('videoEdit.gif.fps')}<div><input aria-label={t('videoEdit.gif.fps')} type="number" min={1} max={50} value={frameRate} onChange={event => setFrameRate(event.target.value)} /><span>{t('videoEdit.gif.fpsUnit')}</span><button type="button" disabled={!clips.length || !Number.isFinite(Number(frameRate)) || Number(frameRate) < 1 || Number(frameRate) > 50} onClick={() => setClips(current => sequenceClips(current.map(clip => ({ ...clip, durationMs: sequenceFrameDuration(1000 / Number(frameRate)) }))))}>{t('videoEdit.gif.all')}</button></div></label>
            <div className="image-sequence-setting-field"><span>{t('videoEdit.gif.loop')}</span><VideoToolSelect label={t('videoEdit.gif.loop')} value={loopCount === 0 ? 'infinite' : 'finite'} options={[{ value: 'infinite', label: t('videoEdit.gif.forever') }, { value: 'finite', label: t('videoEdit.gif.finite') }]} disabled={saving} positionerClassName="image-sequence-select-positioner" onChange={value => setLoopCount(value === 'infinite' ? 0 : 1)} /></div>
            {loopCount > 0 && <label>{t('videoEdit.gif.times')}<input aria-label={t('videoEdit.gif.times')} type="number" min={1} max={65535} value={loopCount} onChange={event => setLoopCount(Math.max(1, Math.min(65535, Math.round(Number(event.target.value) || 1))))} /></label>}
            <p>{t('videoEdit.preview.frames', { total: clips.length })} · {units.seconds.format(durationMs / 1000)}<br />{t('videoEdit.gif.precision')}</p>
          </>}
        </fieldset>
      </div>
      <div className="image-sequence-frame-list" aria-label={t('videoEdit.gif.order')}>
        {clips.map((clip, index) => <article className="image-sequence-frame-card" key={clip.id} data-sequence-clip={clip.id} draggable={!saving} onDragStart={event => { event.stopPropagation(); dragId.current = clip.id; event.dataTransfer.setData('application/x-monkeyai-sequence-frame', clip.id); event.dataTransfer.effectAllowed = 'move' }} onDragEnd={() => { dragId.current = undefined }} onDragOver={event => { if (!saving && dragId.current) { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move' } }} onDrop={event => { event.preventDefault(); event.stopPropagation(); if (!saving && dragId.current) reorder(dragId.current, index); dragId.current = undefined }}>
          <div className="image-sequence-card-picture"><TimelineImage sessionId={sessionId} path={`${designPath}/${clip.source}`} title={clip.title} /><span>{units.integer.format(index + 1)}</span></div>
          <strong dir="auto" title={clip.title}>{clip.title || t('videoEdit.gif.image', { index: index + 1 })}</strong>
          <label>{t('videoEdit.gif.hold')}<input key={clip.durationMs} aria-label={t('videoEdit.gif.duration', { index: index + 1 })} type="number" min={20} max={60000} step={10} defaultValue={clip.durationMs} disabled={saving} onBlur={event => {
            const value = Number(event.target.value)
            const duration = event.target.value && Number.isFinite(value) ? sequenceFrameDuration(value) : clip.durationMs
            event.target.value = String(duration)
            setClips(current => sequenceClips(current.map(item => item.id === clip.id ? { ...item, durationMs: duration } : item)))
          }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } }} /><span>{units.milliseconds}</span></label>
          <div className="image-sequence-card-actions"><button type="button" aria-label={t('videoEdit.gif.moveEarlier', { index: index + 1 })} disabled={saving || index === 0} onClick={() => reorder(clip.id, index - 1)}>{t('videoEdit.gif.earlier')}</button><button type="button" aria-label={t('videoEdit.gif.moveLater', { index: index + 1 })} disabled={saving || index === clips.length - 1} onClick={() => reorder(clip.id, index + 1)}>{t('videoEdit.gif.later')}</button><button type="button" aria-label={t('videoEdit.gif.remove', { index: index + 1 })} disabled={saving} onClick={() => setClips(current => sequenceClips(current.filter(item => item.id !== clip.id)))}>{t('canvasItem.delete')}</button></div>
        </article>)}
      </div>
      {error && <MediaProjectPreviewError className="video-trim-error" label={t(`videoEdit.gif.${error.reason}`)} detail={error.detail} />}
      <footer><span className="video-trim-footer-hint">{t('videoEdit.gif.footer')}</span><button type="button" disabled={saving} onClick={onClose}>{t('common.cancel')}</button><button type="button" className="is-primary" disabled={saving} onClick={() => void save()}>{saving ? t('grading.ui.saving') : clips.length ? t('videoEdit.gif.save') : t('videoEdit.gif.clear')}</button></footer>
    </section>
  </div>
}

export function VideoPreviewDialog({ sessionId, designPath, node, onClose }: {
  sessionId: string
  designPath: string
  node: VideoCanvasNode
  onClose(): void
}) {
  const { t, i18n } = useTranslation()
  const pixels = useMemo(() => new Intl.NumberFormat(i18n.language, { useGrouping: false }), [i18n.language])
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
      <header><div><h2 id="video-preview-title">{t(imageSequence ? 'videoEdit.preview.gif' : 'videoEdit.preview.video')}</h2><p id="video-preview-hint">{imageSequence ? t('videoEdit.preview.gifHint', { total: node.clips!.length, width: pixels.format(canvas.width), height: pixels.format(canvas.height) }) : t('videoEdit.preview.hint')}</p></div><button type="button" aria-label={t('videoEdit.preview.close')} onClick={onClose}>×</button></header>
      <div className={`video-preview-stage${imageSequence ? ' is-image-sequence' : ''}`}>
        <VideoNodeContent sessionId={sessionId} designPath={designPath} path={node.source ? `${designPath}/${node.source}` : undefined} node={node} immersive />
      </div>
    </section>
  </div>
}

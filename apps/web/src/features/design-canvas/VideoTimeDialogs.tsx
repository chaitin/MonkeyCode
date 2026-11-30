/**
 * [INPUT]: 读取视频容器的源文件、原剪辑区间、真实媒体时长和当前窗口的语言。
 * [OUTPUT]: 提供剪辑、截帧弹窗，以及预览和序列编辑共用的弹窗键盘操作。
 * [POS]: 画布视频工具共用一条从左到右的时间轴。确认剪辑返回两个边界，截帧只返回播放头位置。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useRef, useState, type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { VideoCanvasNode } from '@monkeyai/protocol'
import { useWorkspaceMediaUrl } from './MediaProjectVisuals'
import { useMediaProjectTimecode } from './MediaProjectPlayback'
import { captureFrames, clamp } from './video-frame-source'

interface TimelineDrag { pointerId: number; x: number; value: number; width: number }

/** 两个弹窗共用的时间轴拖动：指针捕获 + 相对位移，方向键微调、Shift 精调。 */
function timelineSliderProps({ label, valueText, value, from, to, durationMs, ready, drag, onUpdate }: {
  label: string
  valueText: string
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
    'aria-valuemin': from, 'aria-valuemax': to, 'aria-valuenow': Math.round(value), 'aria-valuetext': valueText,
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
export function timelineDialogKeyDown(event: ReactKeyboardEvent<HTMLElement>, dialog: HTMLElement | null, onClose: () => void, onTogglePlayback: () => void) {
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

function TrimTimeInput({ label, unit, value, min, max, disabled, onCommit }: { label: string; unit: string; value: number; min: number; max: number; disabled: boolean; onCommit(value: number): void }) {
  const [draft, setDraft] = useState((value / 1000).toFixed(2))
  useEffect(() => { setDraft((value / 1000).toFixed(2)) }, [value])
  return <label><span>{label}</span><div><input aria-label={label} type="number" min={min / 1000} max={max / 1000} step="0.01" value={draft} disabled={disabled}
    onChange={event => setDraft(event.target.value)} onBlur={() => {
      const next = draft.trim() ? Number(draft) * 1000 : value
      const valid = Number.isFinite(next) ? clamp(Math.round(next), min, max) : value
      setDraft((valid / 1000).toFixed(2)); if (valid !== value) onCommit(valid)
    }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } }} /><span>{unit}</span></div></label>
}

interface VideoTimeProps {
  sessionId: string
  designPath: string
  node: VideoCanvasNode
  onClose(): void
}
type TrimProps = VideoTimeProps & { onConfirm(startMs: number, endMs: number): void }
type FrameProps = VideoTimeProps & { busy?: boolean; onConfirm(timeMs: number): void }

export function VideoTrimDialog(props: TrimProps) {
  return <VideoTimeDialog {...props} mode="trim" />
}

export function VideoFrameDialog(props: FrameProps) {
  return <VideoTimeDialog {...props} mode="frame" />
}

function VideoTimeDialog(props: (TrimProps & { mode: 'trim' }) | (FrameProps & { mode: 'frame' })) {
  const { sessionId, designPath, node, onClose } = props
  const trim = props.mode === 'trim'
  const { t, i18n } = useTranslation()
  const timecode = useMediaProjectTimecode()
  const format = (ms: number) => timecode.format(Math.round(ms / 100) * 100)
  const seconds = useMemo(() => new Intl.NumberFormat(i18n.language, {
    style: 'unit', unit: 'second', minimumFractionDigits: 2, maximumFractionDigits: 2,
  }), [i18n.language])
  const unit = seconds.formatToParts(1).find(part => part.type === 'unit')?.value
  const url = useWorkspaceMediaUrl(sessionId, node.source ? `${designPath}/${node.source}` : undefined)
  const preview = useRef<HTMLVideoElement>(null)
  const dialog = useRef<HTMLElement>(null)
  const drag = useRef<TimelineDrag | null>(null)
  const [durationMs, setDurationMs] = useState(node.durationMs ?? 0)
  const [startMs, setStartMs] = useState(node.trimStartMs ?? 0)
  const [endMs, setEndMs] = useState(node.trimEndMs ?? node.durationMs ?? 0)
  const [currentMs, setCurrentMs] = useState(startMs)
  const [playing, setPlaying] = useState(false)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<'playFailed' | 'durationFailed' | 'loadFailed'>()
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
  const playbackStart = trim ? startMs : 0
  const playbackEnd = trim ? endMs : durationMs
  const togglePlayback = () => {
    const video = preview.current
    if (!video || !ready) return
    if (!video.paused) { video.pause(); return }
    setError(undefined)
    video.muted = false
    video.defaultMuted = false
    video.volume = 1
    if (video.currentTime * 1000 < playbackStart || video.currentTime * 1000 >= playbackEnd) { video.currentTime = playbackStart / 1000; setCurrentMs(playbackStart) }
    void video.play().catch(() => { setError('playFailed'); setPlaying(false) })
  }
  const range = Math.max(1, durationMs)
  const sliderLabels = { start: 'videoEdit.startHandle', end: 'videoEdit.endHandle', playhead: trim ? 'videoEdit.playhead' : 'videoEdit.frameTime' } as const
  const playLabel = trim ? 'videoEdit.playSelection' : 'videoEdit.playVideo'
  const pauseLabel = trim ? 'videoEdit.pauseSelection' : 'videoEdit.pauseVideo'
  const sliderProps = (mode: keyof typeof sliderLabels, value: number) => timelineSliderProps({
    label: t(sliderLabels[mode]),
    value,
    valueText: seconds.format(value / 1000),
    from: mode === 'end' ? startMs + minimum : 0,
    to: mode === 'start' ? endMs - minimum : durationMs,
    durationMs, ready, drag,
    onUpdate: time => { if (mode === 'playhead') seek(time); else updateBoundary(mode, time) },
  })
  return <div className="video-trim-backdrop" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section ref={dialog} tabIndex={-1} className="video-trim-dialog video-clip-dialog" role="dialog" aria-modal="true" lang={i18n.language} aria-labelledby={`video-${props.mode}-title`} aria-describedby={`video-${props.mode}-hint`} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => timelineDialogKeyDown(event, dialog.current, onClose, togglePlayback)}>
      <header><div><h2 id={`video-${props.mode}-title`}>{t(trim ? 'videoEdit.trimTitle' : 'videoEdit.frame')}</h2><p id={`video-${props.mode}-hint`}>{t(trim ? 'videoEdit.trimHint' : 'videoEdit.frameHint')}</p></div><button type="button" aria-label={t(trim ? 'videoEdit.closeTrim' : 'videoEdit.closeFrame')} onClick={onClose}>×</button></header>
      <div className="video-trim-preview">
        {url ? <video ref={preview} src={url} playsInline preload="metadata" onLoadedMetadata={event => {
          const actual = Math.round(event.currentTarget.duration * 1000)
          if (!Number.isFinite(actual) || actual <= 0) { setReady(false); setError('durationFailed'); return }
          const end = node.trimEndMs === undefined || node.trimEndMs === node.durationMs ? actual : clamp(node.trimEndMs, Math.min(100, actual), actual)
          const latestStart = trim ? end - Math.min(100, actual) : Math.max(0, actual - 50)
          const start = clamp(node.trimStartMs ?? 0, 0, latestStart)
          setDurationMs(actual); setStartMs(start); setEndMs(end); setCurrentMs(start); setReady(true); setError(undefined)
          event.currentTarget.currentTime = start / 1000
        }} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} onError={() => { setReady(false); setPlaying(false); setError('loadFailed') }} onTimeUpdate={event => {
          const video = event.currentTarget, time = video.currentTime * 1000
          if (!video.paused && time >= playbackEnd) { video.pause(); video.currentTime = playbackEnd / 1000; setCurrentMs(playbackEnd) }
          else setCurrentMs(time)
        }} /> : <div className="video-trim-unavailable">{t('grading.ui.loading')}</div>}
      </div>
      <div className="video-trim-controls">
        <button type="button" className="video-trim-play" aria-label={t(playing ? pauseLabel : playLabel)} title={t(playing ? 'subtitleEditor.pause' : 'subtitleEditor.play')} disabled={!ready} onClick={togglePlayback}><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">{playing ? <><rect x="6" y="4" width="4" height="16" rx="1" /><rect x="14" y="4" width="4" height="16" rx="1" /></> : <path d="M8 4.5v15l12-7.5z" />}</svg></button>
        <span className="video-trim-time" dir="ltr">{format(currentMs)} / {format(durationMs)}</span>
        <div className="video-trim-zoom"><button type="button" aria-label={t('mediaTimeline.view.zoomOut')} disabled={zoom === 1} onClick={() => setZoom(value => Math.max(1, value - 1))}>−</button><span>{zoom.toLocaleString(i18n.language)}×</span><button type="button" aria-label={t('mediaTimeline.view.zoomIn')} disabled={zoom === 4} onClick={() => setZoom(value => Math.min(4, value + 1))}>＋</button></div>
      </div>
      <div className="video-trim-scroll" dir="ltr">
        <div className="video-trim-timeline" style={{ width: `${zoom * 100}%` }} {...timelineTrackProps({ durationMs, ready, onSeek: seek })}>
          <div className="video-trim-ruler" aria-hidden="true">{Array.from({ length: 5 * zoom + 1 }, (_, index) => <span key={index} style={{ left: `${index / (5 * zoom) * 100}%` }}>{format(durationMs * index / (5 * zoom))}</span>)}</div>
          <div className="video-trim-frames">{Array.from({ length: count }, (_, index) => frames[index] ? <img key={index} src={frames[index]} alt="" draggable={false} /> : <span key={index} />)}</div>
          {trim && <>
            <div className="video-trim-mask is-start" style={{ width: `${startMs / range * 100}%` }} aria-hidden="true" />
            <div className="video-trim-mask is-end" style={{ left: `${endMs / range * 100}%` }} aria-hidden="true" />
            <div className="video-trim-selection" style={{ left: `${startMs / range * 100}%`, right: `${100 - endMs / range * 100}%` }} aria-hidden="true" />
            <div className="video-trim-handle is-start" style={{ left: `clamp(10px, ${startMs / range * 100}%, calc(100% - 10px))` }} title={t('videoEdit.startHelp')} {...sliderProps('start', startMs)}><span aria-hidden="true">Ⅱ</span></div>
            <div className="video-trim-handle is-end" style={{ left: `clamp(10px, ${endMs / range * 100}%, calc(100% - 10px))` }} title={t('videoEdit.endHelp')} {...sliderProps('end', endMs)}><span aria-hidden="true">Ⅱ</span></div>
          </>}
          <div className="video-trim-playhead" style={{ left: `${currentMs / range * 100}%` }} {...sliderProps('playhead', currentMs)} />
        </div>
      </div>
      {trim && <div className="video-trim-range-fields">
        <TrimTimeInput unit={unit ?? ''} label={t('videoEdit.startTime')} value={startMs} min={0} max={Math.max(0, endMs - minimum)} disabled={!ready} onCommit={value => updateBoundary('start', value)} />
        <TrimTimeInput unit={unit ?? ''} label={t('videoEdit.endTime')} value={endMs} min={startMs + minimum} max={durationMs} disabled={!ready} onCommit={value => updateBoundary('end', value)} />
        <div className="video-trim-duration"><span>{t('videoEdit.kept')}</span><strong>{seconds.format((endMs - startMs) / 1000)}</strong></div>
      </div>}
      {error && <p className="video-trim-error" role="alert">{t(`videoEdit.${error}`)}</p>}
      <footer>
        <span className="video-trim-footer-hint">{t(trim ? 'videoEdit.trimFooter' : 'videoEdit.frameFooter')}</span>
        <button type="button" onClick={onClose}>{t('common.cancel')}</button>
        {props.mode === 'trim'
          ? <button type="button" className="is-primary" disabled={!ready || durationMs <= 0 || endMs - startMs < minimum} onClick={() => props.onConfirm(Math.round(startMs), Math.round(endMs))}>{t('videoEdit.applyTrim')}</button>
          : <button type="button" className="is-primary" disabled={!ready || durationMs <= 0 || props.busy} onClick={() => props.onConfirm(Math.round(currentMs))}>{t(props.busy ? 'videoEdit.capturing' : 'videoEdit.frame')}</button>}
      </footer>
    </section>
  </div>
}

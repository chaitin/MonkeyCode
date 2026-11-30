/**
 * [INPUT]: 依赖音频节点、文件协调器、公共模态组件与当前窗口语言。
 * [OUTPUT]: 按窗口语言展示波形播放与剪辑。确认时提交选区的起止毫秒。
 * [POS]: 桌面画布音频。切换语言时保留草稿、播放位置与从左到右的时间轴。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { AudioCanvasNode } from '@monkeyai/protocol'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Button } from '@monkeyai/ui/components/button'
import { MediaProjectIcon } from './MediaProjectVisuals'

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

function makeAudioClock(locale: string) {
  const options = { minimumIntegerDigits: 2, useGrouping: false }
  const integer = new Intl.NumberFormat(locale, options)
  const seconds = new Intl.NumberFormat(locale, { ...options, minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return (milliseconds: number, precise = false) => {
    const scale = precise ? 100 : 1
    const ticks = Math.round(Math.max(0, milliseconds) * scale / 1000)
    const minutes = Math.floor(ticks / (60 * scale))
    return integer.format(minutes) + ':' + (precise ? seconds : integer).format(ticks % (60 * scale) / scale)
  }
}

export const formatAudioTime = makeAudioClock('en-US')

function audioMime(path: string, fallback: string) {
  if (fallback.startsWith('audio/')) return fallback
  if (/\.mp3(?:$|[?#])/i.test(path)) return 'audio/mpeg'
  if (/\.wav(?:$|[?#])/i.test(path)) return 'audio/wav'
  return 'audio/mp4'
}

function useAudioUrl(sessionId: string, path?: string) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let active = true
    let objectUrl: string | undefined
    setUrl(undefined)
    if (!path) return () => { active = false }
    void connect().then(agent => clientFiles.readBlob(agent, { sessionId, path }))
      .then(source => {
        const mime = audioMime(path, source.type)
        objectUrl = URL.createObjectURL(source.type === mime ? source : new Blob([source], { type: mime }))
        if (active) setUrl(objectUrl)
        else URL.revokeObjectURL(objectUrl)
      })
      .catch(() => { if (active) setUrl(undefined) })
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [path, sessionId])
  return url
}

interface AudioSourcePeaks { peaks: number[]; durationMs: number }

const peakCache = new Map<string, Promise<AudioSourcePeaks>>()

/**
 * 解码整段素材并按桶取样，同时返回素材时长：峰值按整段最大值归一化，同一素材的不同片段振幅才可比；
 * 片段裁剪只是在这份结果上切片，不会因为拖手柄反复解码。
 */
export async function decodeAudioSourcePeaks(url: string, count: number): Promise<AudioSourcePeaks> {
  const key = `${url}:${count}`
  const cached = peakCache.get(key)
  if (cached) return cached
  const pending = (async () => {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const AudioContextClass = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioContextClass) throw new Error('当前浏览器不支持音频波形')
    const context = new AudioContextClass()
    try {
      const buffer = await context.decodeAudioData(await response.arrayBuffer())
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index))
      const blockSize = Math.max(1, Math.floor(buffer.length / count))
      const peaks = Array.from({ length: count }, (_, index) => {
        const from = index * blockSize
        const to = Math.min(buffer.length, from + blockSize)
        let peak = 0
        for (const channel of channels) for (let sample = from; sample < to; sample += Math.max(1, Math.floor(blockSize / 32))) peak = Math.max(peak, Math.abs(channel[sample] ?? 0))
        return peak
      })
      const maximum = Math.max(...peaks, 0.001)
      return { peaks: peaks.map(value => Math.max(0.025, value / maximum)), durationMs: buffer.duration * 1000 }
    } finally {
      void context.close()
    }
  })()
  peakCache.set(key, pending)
  if (peakCache.size > 64) peakCache.delete(peakCache.keys().next().value!)
  pending.catch(() => peakCache.delete(key))
  return pending
}

export async function decodeAudioPeaks(url: string, count: number): Promise<number[]> {
  return (await decodeAudioSourcePeaks(url, count)).peaks
}

/**
 * 取素材内 [fromMs, fromMs+durationMs) 的波形并重采到固定条数：
 * 片段掐头去尾后波形仍与听到的一致，视觉密度也和其他片段一样。
 */
export function audioPeaksInRange(peaks: number[], sourceDurationMs: number, fromMs: number, durationMs: number, bars: number): number[] {
  if (!peaks.length || sourceDurationMs <= 0 || bars <= 0) return []
  const start = Math.max(0, Math.min(peaks.length - 1, Math.floor(fromMs / sourceDurationMs * peaks.length)))
  const end = Math.max(start + 1, Math.min(peaks.length, Math.ceil((fromMs + Math.max(1, durationMs)) / sourceDurationMs * peaks.length)))
  const window = peaks.slice(start, end)
  return Array.from({ length: bars }, (_, index) => window[Math.min(window.length - 1, Math.floor(index * window.length / bars))]!)
}

/** 时间轴片段：整段素材解码一次（按 url 缓存），再按片段自己的区间切片显示。 */
const WAVEFORM_SOURCE_BUCKETS = 1024

function useAudioSourcePeaks(url: string | undefined) {
  const [source, setSource] = useState<AudioSourcePeaks>()
  useEffect(() => {
    let active = true
    setSource(undefined)
    if (url) void decodeAudioSourcePeaks(url, WAVEFORM_SOURCE_BUCKETS).then(value => { if (active) setSource(value) }).catch(() => { if (active) setSource(undefined) })
    return () => { active = false }
  }, [url])
  return source
}

function useAudioPeaks(url: string | undefined, count: number) {
  const [peaks, setPeaks] = useState<number[]>([])
  useEffect(() => {
    let active = true
    setPeaks([])
    if (url) void decodeAudioPeaks(url, count).then(value => { if (active) setPeaks(value) }).catch(() => { if (active) setPeaks([]) })
    return () => { active = false }
  }, [count, url])
  return peaks
}

export function AudioWaveform({ peaks, progress = 0, className = '' }: { peaks: number[]; progress?: number; className?: string }) {
  const values = peaks.length ? peaks : Array.from({ length: 72 }, (_, index) => .12 + Math.abs(Math.sin(index * 1.73)) * .22)
  return <svg className={`design-audio-waveform ${className}`} viewBox={`0 0 ${values.length * 2} 40`} preserveAspectRatio="none" aria-hidden="true">
    {values.map((peak, index) => <rect key={index} x={index * 2 + .45} y={20 - peak * 18} width="1.1" height={Math.max(1.5, peak * 36)} rx=".55" opacity={index / values.length <= progress ? 1 : .32} />)}
  </svg>
}

export function AudioClipWaveform({ sessionId, path, sourceStartMs = 0, durationMs, bars = 80 }: { sessionId: string; path: string; sourceStartMs?: number; durationMs?: number; bars?: number }) {
  const url = useAudioUrl(sessionId, path)
  const source = useAudioSourcePeaks(url)
  const peaks = useMemo(() => audioPeaksInRange(source?.peaks ?? [], source?.durationMs ?? 0, sourceStartMs, durationMs ?? Math.max(0, (source?.durationMs ?? 0) - sourceStartMs), bars), [bars, durationMs, source, sourceStartMs])
  return <AudioWaveform peaks={peaks} className="media-project-clip-waveform" />
}

export function AudioNodeContent({ sessionId, path, node }: { sessionId: string; path: string; node: AudioCanvasNode }) {
  const { t, i18n } = useTranslation()
  const clock = useMemo(() => makeAudioClock(i18n.language), [i18n.language])
  const url = useAudioUrl(sessionId, path)
  const audio = useRef<HTMLAudioElement>(null)
  const peaks = useAudioPeaks(url, 120)
  const startMs = node.trimStartMs ?? 0
  const endMs = node.trimEndMs ?? node.durationMs
  const [currentMs, setCurrentMs] = useState(startMs)
  const [playing, setPlaying] = useState(false)
  useEffect(() => { setCurrentMs(startMs); setPlaying(false) }, [startMs, endMs, url])
  const seek = (milliseconds: number) => {
    const next = clamp(milliseconds, startMs, endMs)
    setCurrentMs(next)
    if (audio.current) audio.current.currentTime = next / 1000
  }
  const progress = (currentMs - startMs) / Math.max(1, endMs - startMs)
  const visiblePeaks = useMemo(() => {
    if (!peaks.length || node.durationMs <= 0) return peaks
    const from = Math.floor(startMs / node.durationMs * peaks.length)
    const to = Math.max(from + 1, Math.ceil(endMs / node.durationMs * peaks.length))
    return peaks.slice(from, to)
  }, [endMs, node.durationMs, peaks, startMs])
  return <div className="design-canvas-audio">
    <button type="button" className="design-canvas-audio-play" aria-label={t(playing ? 'audioTrim.pause' : 'audioTrim.play')} disabled={!url} onPointerDown={event => event.stopPropagation()} onClick={() => {
      const element = audio.current
      if (!element) return
      if (element.paused) { if (element.currentTime * 1000 < startMs || element.currentTime * 1000 >= endMs) seek(startMs); void element.play().catch(() => setPlaying(false)) } else element.pause()
    }}><MediaProjectIcon name={playing ? 'pause' : 'play'} size={16} /></button>
    <button type="button" className="design-canvas-audio-wave" aria-label={t('audioTrim.seek')} disabled={!url} onPointerDown={event => event.stopPropagation()} onClick={event => {
      const rect = event.currentTarget.getBoundingClientRect()
      seek(startMs + (event.clientX - rect.left) / rect.width * (endMs - startMs))
    }}><AudioWaveform peaks={visiblePeaks} progress={progress} /></button>
    <span className="design-canvas-audio-duration" dir="ltr">{clock(endMs - startMs)}</span>
    {url && <audio ref={audio} src={url} preload="metadata" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onLoadedMetadata={event => { event.currentTarget.currentTime = startMs / 1000 }} onTimeUpdate={event => {
      const time = event.currentTarget.currentTime * 1000
      setCurrentMs(time)
      if (time >= endMs) { event.currentTarget.pause(); event.currentTarget.currentTime = startMs / 1000; setCurrentMs(startMs) }
    }} />}
  </div>
}

function AudioTrimTimeInput({ label, unit, value, min, max, disabled, onCommit }: { label: string; unit: string | undefined; value: number; min: number; max: number; disabled: boolean; onCommit(value: number): void }) {
  const [draft, setDraft] = useState((value / 1000).toFixed(2))
  useEffect(() => { setDraft((value / 1000).toFixed(2)) }, [value])
  return <label><span>{label}</span><div><input aria-label={label} dir="ltr" type="number" min={min / 1000} max={max / 1000} step="0.01" value={draft} disabled={disabled} onChange={event => setDraft(event.target.value)} onBlur={() => {
    const next = draft.trim() ? Number(draft) * 1000 : value
    const valid = Number.isFinite(next) ? clamp(Math.round(next), min, max) : value
    setDraft((valid / 1000).toFixed(2))
    if (valid !== value) onCommit(valid)
  }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } }} /><span>{unit}</span></div></label>
}

export function AudioTrimDialog({ sessionId, designPath, node, onClose, onConfirm }: {
  sessionId: string
  designPath: string
  node: AudioCanvasNode
  onClose(): void
  onConfirm(startMs: number, endMs: number): void
}) {
  const { t, i18n } = useTranslation()
  const { clock, seconds, tick, unit, number } = useMemo(() => {
    const seconds = new Intl.NumberFormat(i18n.language, { style: 'unit', unit: 'second', minimumFractionDigits: 2, maximumFractionDigits: 2 })
    return {
      clock: makeAudioClock(i18n.language), seconds,
      tick: new Intl.NumberFormat(i18n.language, { style: 'unit', unit: 'second', minimumFractionDigits: 1, maximumFractionDigits: 1 }),
      unit: seconds.formatToParts(1).find(part => part.type === 'unit')?.value,
      number: new Intl.NumberFormat(i18n.language),
    }
  }, [i18n.language])
  const url = useAudioUrl(sessionId, `${designPath}/${node.source}`)
  const audio = useRef<HTMLAudioElement>(null)
  const drag = useRef<{ pointerId: number; x: number; value: number; width: number } | null>(null)
  const [durationMs, setDurationMs] = useState(node.durationMs)
  const [startMs, setStartMs] = useState(node.trimStartMs ?? 0)
  const [endMs, setEndMs] = useState(node.trimEndMs ?? node.durationMs)
  const [currentMs, setCurrentMs] = useState(startMs)
  const [playing, setPlaying] = useState(false)
  const [zoom, setZoom] = useState(1)
  const peaks = useAudioPeaks(url, 480 * zoom)
  const minimum = Math.min(100, Math.max(1, durationMs))
  const seek = (milliseconds: number) => {
    const next = clamp(milliseconds, 0, durationMs)
    setCurrentMs(next)
    if (audio.current) { audio.current.pause(); audio.current.currentTime = next / 1000 }
  }
  const updateBoundary = (edge: 'start' | 'end', milliseconds: number) => {
    const next = edge === 'start' ? clamp(Math.round(milliseconds), 0, endMs - minimum) : clamp(Math.round(milliseconds), startMs + minimum, durationMs)
    if (edge === 'start') setStartMs(next)
    else setEndMs(next)
    seek(next)
  }
  const togglePlayback = () => {
    const element = audio.current
    if (!element) return
    if (!element.paused) { element.pause(); return }
    if (element.currentTime * 1000 < startMs || element.currentTime * 1000 >= endMs) { element.currentTime = startMs / 1000; setCurrentMs(startMs) }
    void element.play().catch(() => setPlaying(false))
  }
  const range = Math.max(1, durationMs)
  const ticks = Array.from({ length: 5 * zoom + 1 }, (_, index) => durationMs * index / (5 * zoom))
  const slider = (mode: 'start' | 'end' | 'playhead') => {
    const from = mode === 'end' ? startMs + minimum : 0
    const to = mode === 'start' ? endMs - minimum : durationMs
    const value = mode === 'start' ? startMs : mode === 'end' ? endMs : currentMs
    const update = (time: number) => { if (mode === 'playhead') seek(time); else updateBoundary(mode, time) }
    return {
      role: 'slider' as const, tabIndex: url ? 0 : -1, 'aria-disabled': !url,
      'aria-label': t(mode === 'start' ? 'videoEdit.startHandle' : mode === 'end' ? 'videoEdit.endHandle' : 'videoEdit.playhead'),
      'aria-valuemin': from, 'aria-valuemax': to, 'aria-valuenow': Math.round(value), 'aria-valuetext': seconds.format(value / 1000),
      onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
        event.stopPropagation()
        if (!url || event.button !== 0) return
        event.preventDefault()
        event.currentTarget.focus({ preventScroll: true })
        event.currentTarget.setPointerCapture(event.pointerId)
        const width = event.currentTarget.closest('.audio-trim-timeline')?.getBoundingClientRect().width ?? 0
        drag.current = { pointerId: event.pointerId, x: event.clientX, value, width }
        seek(value)
      },
      onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
        const origin = drag.current
        if (origin?.pointerId === event.pointerId && origin.width) update(origin.value + Math.round((event.clientX - origin.x) / origin.width * durationMs / 10) * 10)
      },
      onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => { drag.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) },
      onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => { drag.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) },
      onLostPointerCapture: () => { drag.current = null },
      onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (!url) return
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); update(clamp(value + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 10 : 100), from, to)) }
        else if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); update(event.key === 'Home' ? from : to) }
      },
    }
  }
  const selectionWidth = Math.max(0, endMs - startMs)
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent showCloseButton={false} className="audio-trim-dialog" aria-labelledby="audio-trim-title" aria-describedby="audio-trim-hint" onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => {
      if (event.key === 'Tab' || event.key === 'Escape') return
      event.stopPropagation()
      if (event.key === ' ' && !(event.target as HTMLElement).closest('input,button')) { event.preventDefault(); togglePlayback() }
    }}>
      <header><div><DialogTitle id="audio-trim-title">{t('audioTrim.title')}</DialogTitle><DialogDescription id="audio-trim-hint">{node.title?.trim() && <><bdi>{node.title.trim()}</bdi>{' · '}</>}{t('audioTrim.hint')}</DialogDescription></div><DialogClose render={<Button type="button" variant="ghost" size="icon-sm" aria-label={t('common.close')} />}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8" /></svg></DialogClose></header>
      <div className="audio-trim-scroll" dir="ltr">
        <div className="audio-trim-timeline" style={{ width: `${zoom * 100}%` }} onPointerDown={event => {
          if (!url || event.button !== 0 || (event.target as HTMLElement).closest('.audio-trim-handle,.audio-trim-playhead')) return
          const rect = event.currentTarget.getBoundingClientRect()
          if (rect.width) seek((event.clientX - rect.left) / rect.width * durationMs)
        }}>
          <div className="audio-trim-ruler" aria-hidden="true">{ticks.map(value => <span key={value} style={{ left: `${value / range * 100}%` }}>{durationMs < 15000 ? tick.format(value / 1000) : clock(value)}</span>)}</div>
          <div className="audio-trim-wave">
            <AudioWaveform peaks={peaks} progress={1} />
            <div className="audio-trim-wave-selected" style={{ left: `${startMs / range * 100}%`, width: `${selectionWidth / range * 100}%` }}>
              <div style={{ width: `${range / Math.max(1, selectionWidth) * 100}%`, left: `${-startMs / Math.max(1, selectionWidth) * 100}%` }}><AudioWaveform peaks={peaks} progress={1} /></div>
            </div>
          </div>
          <div className="audio-trim-mask is-start" style={{ width: `${startMs / range * 100}%` }} aria-hidden="true" />
          <div className="audio-trim-mask is-end" style={{ left: `${endMs / range * 100}%` }} aria-hidden="true" />
          <div className="audio-trim-handle is-start" style={{ left: `clamp(10px, ${startMs / range * 100}%, calc(100% - 10px))` }} title={t('videoEdit.startHelp')} {...slider('start')}><span aria-hidden="true">Ⅱ</span></div>
          <div className="audio-trim-handle is-end" style={{ left: `clamp(10px, ${endMs / range * 100}%, calc(100% - 10px))` }} title={t('videoEdit.endHelp')} {...slider('end')}><span aria-hidden="true">Ⅱ</span></div>
          <div className="audio-trim-playhead" style={{ left: `${currentMs / range * 100}%` }} title={t('audioTrim.dragPlayhead')} {...slider('playhead')} />
        </div>
      </div>
      <div className="audio-trim-controls">
        <button type="button" className="audio-trim-play" aria-label={t(playing ? 'videoEdit.pauseSelection' : 'videoEdit.playSelection')} title={t(playing ? 'videoEdit.pauseSelection' : 'videoEdit.playSelection')} disabled={!url} onClick={togglePlayback}><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">{playing ? <><rect x="6" y="4" width="4" height="16" rx="1" /><rect x="14" y="4" width="4" height="16" rx="1" /></> : <path d="M8 4.5v15l12-7.5z" />}</svg></button>
        <span className="audio-trim-time" dir="ltr">{clock(currentMs, true)} / {clock(durationMs, true)}</span>
        <div className="audio-trim-zoom"><button type="button" aria-label={t('audioTrim.zoomOut')} disabled={zoom === 1} onClick={() => setZoom(value => Math.max(1, value - 1))}>−</button><span dir="ltr">{number.format(zoom)}×</span><button type="button" aria-label={t('audioTrim.zoomIn')} disabled={zoom === 4} onClick={() => setZoom(value => Math.min(4, value + 1))}>＋</button></div>
      </div>
      <div className="audio-trim-fields">
        <AudioTrimTimeInput label={t('videoEdit.startTime')} unit={unit} value={startMs} min={0} max={Math.max(0, endMs - minimum)} disabled={!url} onCommit={value => updateBoundary('start', value)} />
        <AudioTrimTimeInput label={t('videoEdit.endTime')} unit={unit} value={endMs} min={startMs + minimum} max={durationMs} disabled={!url} onCommit={value => updateBoundary('end', value)} />
        <div className="audio-trim-duration"><span>{t('videoEdit.kept')}</span><strong>{seconds.format((endMs - startMs) / 1000)}</strong></div>
      </div>
      <footer><span className="audio-trim-footer-hint">{t('audioTrim.footer')}</span><button type="button" onClick={onClose}>{t('common.cancel')}</button><button type="button" className="is-primary" disabled={!url || endMs - startMs < minimum} onClick={() => onConfirm(Math.round(startMs), Math.round(endMs))}>{t('videoEdit.applyTrim')}</button></footer>
      {url && <audio ref={audio} src={url} preload="metadata" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onLoadedMetadata={event => {
        const actual = Math.round(event.currentTarget.duration * 1000)
        if (Number.isFinite(actual) && actual > 0) { setDurationMs(actual); setEndMs(current => Math.min(current, actual)) }
        event.currentTarget.currentTime = startMs / 1000
      }} onTimeUpdate={event => {
        const time = event.currentTarget.currentTime * 1000
        setCurrentMs(time)
        if (time >= endMs) { event.currentTarget.pause(); event.currentTarget.currentTime = startMs / 1000; setCurrentMs(startMs) }
      }} />}
    </DialogContent>
  </Dialog>
}

import { useEffect, useMemo, useRef, useState } from 'react'
import type { AudioCanvasNode } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { connect } from '@/services/acp'

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

export const formatAudioTime = (milliseconds: number, precise = false) => {
  if (precise) {
    const centiseconds = Math.round(Math.max(0, milliseconds) / 10)
    return `${String(Math.floor(centiseconds / 6000)).padStart(2, '0')}:${(centiseconds % 6000 / 100).toFixed(2).padStart(5, '0')}`
  }
  const seconds = Math.round(Math.max(0, milliseconds) / 1000)
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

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
    void connect().then(agent => agent.request<{ url: string }>(M.workspaceLink.name, { sessionId, path }))
      .then(async result => {
        const response = await fetch(result.url)
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const source = await response.blob()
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

const peakCache = new Map<string, Promise<number[]>>()

export async function decodeAudioPeaks(url: string, count: number): Promise<number[]> {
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
      return peaks.map(value => Math.max(0.025, value / maximum))
    } finally {
      void context.close()
    }
  })()
  peakCache.set(key, pending)
  if (peakCache.size > 64) peakCache.delete(peakCache.keys().next().value!)
  pending.catch(() => peakCache.delete(key))
  return pending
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

export function AudioClipWaveform({ sessionId, path, count = 80 }: { sessionId: string; path: string; count?: number }) {
  const url = useAudioUrl(sessionId, path)
  const peaks = useAudioPeaks(url, count)
  return <AudioWaveform peaks={peaks} className="media-project-clip-waveform" />
}

export function AudioNodeContent({ sessionId, path, node }: { sessionId: string; path: string; node: AudioCanvasNode }) {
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
    <button type="button" className="design-canvas-audio-play" aria-label={playing ? '暂停音频' : '播放音频'} disabled={!url} onPointerDown={event => event.stopPropagation()} onClick={() => {
      const element = audio.current
      if (!element) return
      if (element.paused) { if (element.currentTime * 1000 < startMs || element.currentTime * 1000 >= endMs) seek(startMs); void element.play().catch(() => setPlaying(false)) } else element.pause()
    }}>{playing ? '❚❚' : '▶'}</button>
    <button type="button" className="design-canvas-audio-wave" aria-label="调整音频播放位置" disabled={!url} onPointerDown={event => event.stopPropagation()} onClick={event => {
      const rect = event.currentTarget.getBoundingClientRect()
      seek(startMs + (event.clientX - rect.left) / rect.width * (endMs - startMs))
    }}><AudioWaveform peaks={visiblePeaks} progress={progress} /></button>
    <span className="design-canvas-audio-duration">{formatAudioTime(endMs - startMs)}</span>
    {url && <audio ref={audio} src={url} preload="metadata" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onLoadedMetadata={event => { event.currentTarget.currentTime = startMs / 1000 }} onTimeUpdate={event => {
      const time = event.currentTarget.currentTime * 1000
      setCurrentMs(time)
      if (time >= endMs) { event.currentTarget.pause(); event.currentTarget.currentTime = startMs / 1000; setCurrentMs(startMs) }
    }} />}
  </div>
}

export function AudioTrimDialog({ sessionId, designPath, node, onClose, onConfirm }: {
  sessionId: string
  designPath: string
  node: AudioCanvasNode
  onClose(): void
  onConfirm(startMs: number, endMs: number): void
}) {
  const url = useAudioUrl(sessionId, `${designPath}/${node.source}`)
  const audio = useRef<HTMLAudioElement>(null)
  const [durationMs, setDurationMs] = useState(node.durationMs)
  const [startMs, setStartMs] = useState(node.trimStartMs ?? 0)
  const [endMs, setEndMs] = useState(node.trimEndMs ?? node.durationMs)
  const [currentMs, setCurrentMs] = useState(startMs)
  const [playing, setPlaying] = useState(false)
  const [zoom, setZoom] = useState(1)
  const peaks = useAudioPeaks(url, 360 * zoom)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const seek = (milliseconds: number) => {
    const next = clamp(milliseconds, startMs, endMs)
    setCurrentMs(next)
    if (audio.current) audio.current.currentTime = next / 1000
  }
  const range = Math.max(1, durationMs)
  const tickStep = Math.max(1, Math.ceil(durationMs / 1000 / 8))
  const ticks = Array.from({ length: Math.floor(durationMs / 1000 / tickStep) + 1 }, (_, index) => index * tickStep)
  return <div className="audio-trim-backdrop" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section className="audio-trim-dialog" role="dialog" aria-modal="true" aria-labelledby="audio-trim-title" onPointerDown={event => event.stopPropagation()}>
      <header><h2 id="audio-trim-title">剪辑</h2><button type="button" aria-label="关闭音频剪辑" onClick={onClose}>×</button></header>
      <div className="audio-trim-preview"><span aria-hidden="true">♪</span></div>
      <div className="audio-trim-controls">
        <button type="button" className="audio-trim-play" aria-label="播放或暂停" disabled={!url} onClick={() => {
          const element = audio.current
          if (!element) return
          if (element.paused) { if (element.currentTime * 1000 < startMs || element.currentTime * 1000 >= endMs) seek(startMs); void element.play().catch(() => setPlaying(false)) } else element.pause()
        }}>{playing ? '❚❚' : '▶'}</button>
        <span className="audio-trim-time">{formatAudioTime(currentMs, true)} / {formatAudioTime(durationMs, true)}</span>
        <span className="audio-trim-selection-summary">[{formatAudioTime(startMs)} — {formatAudioTime(endMs)}] ({((endMs - startMs) / 1000).toFixed(1)}s)</span>
        <div className="audio-trim-zoom"><button type="button" aria-label="缩小波形" disabled={zoom === 1} onClick={() => setZoom(value => Math.max(1, value - 1))}>−</button><button type="button" aria-label="放大波形" disabled={zoom === 4} onClick={() => setZoom(value => Math.min(4, value + 1))}>＋</button></div>
      </div>
      <div className="audio-trim-scroll">
        <div className="audio-trim-timeline" style={{ width: `${zoom * 100}%` }} onPointerDown={event => {
          if ((event.target as HTMLElement).closest('input')) return
          const rect = event.currentTarget.getBoundingClientRect()
          seek((event.clientX - rect.left) / rect.width * durationMs)
        }}>
          <div className="audio-trim-ruler">{ticks.map(value => <span key={value} style={{ left: `${value * 1000 / range * 100}%` }}>{value}s</span>)}</div>
          <div className="audio-trim-wave"><AudioWaveform peaks={peaks} progress={currentMs / range} /></div>
          <div className="audio-trim-selection" style={{ left: `${startMs / range * 100}%`, right: `${100 - endMs / range * 100}%` }} aria-hidden="true" />
          <div className="audio-trim-playhead" style={{ left: `${currentMs / range * 100}%` }} aria-hidden="true" />
          <input className="is-playhead" aria-label="当前播放位置" type="range" min="0" max={durationMs} step="10" value={currentMs} onChange={event => { audio.current?.pause(); seek(Number(event.target.value)) }} />
          <input className="is-start" aria-label="裁剪开始时间" type="range" min="0" max={durationMs} step="50" value={startMs} onChange={event => { const next = Math.min(Number(event.target.value), endMs - 100); setStartMs(next); seek(next) }} />
          <input className="is-end" aria-label="裁剪结束时间" type="range" min="0" max={durationMs} step="50" value={endMs} onChange={event => { const next = Math.max(Number(event.target.value), startMs + 100); setEndMs(next); seek(next) }} />
        </div>
      </div>
      <footer><button type="button" className="is-primary" disabled={!url || endMs - startMs < 100} onClick={() => onConfirm(Math.round(startMs), Math.round(endMs))}>确认剪辑</button></footer>
      {url && <audio ref={audio} src={url} preload="metadata" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onLoadedMetadata={event => {
        const actual = Math.round(event.currentTarget.duration * 1000)
        if (Number.isFinite(actual) && actual > 0) { setDurationMs(actual); setEndMs(current => Math.min(current, actual)) }
        event.currentTarget.currentTime = startMs / 1000
      }} onTimeUpdate={event => {
        const time = event.currentTarget.currentTime * 1000
        setCurrentMs(time)
        if (time >= endMs) { event.currentTarget.pause(); event.currentTarget.currentTime = startMs / 1000; setCurrentMs(startMs) }
      }} />}
    </section>
  </div>
}

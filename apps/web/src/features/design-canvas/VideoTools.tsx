import { useEffect, useMemo, useRef, useState } from 'react'
import type { VideoCanvasNode, VideoGenerationParameters } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { connect } from '@/services/acp'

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

export function VideoNodeContent({ sessionId, path, node }: { sessionId: string; path?: string; node: VideoCanvasNode }) {
  const url = useVideoUrl(sessionId, path)
  const start = (node.trimStartMs ?? 0) / 1000
  const end = (node.trimEndMs ?? node.durationMs ?? 0) / 1000
  if (node.empty || !node.source) return <div className="design-canvas-video-placeholder"><span className="design-video-placeholder-icon" aria-hidden="true">▶</span><strong>空白视频容器</strong><span>选中后，输入描述生成视频</span></div>
  if (!url) return <div className="design-canvas-video-placeholder"><strong>视频加载中…</strong></div>
  return <video
    className="design-canvas-video"
    src={url}
    controls
    playsInline
    preload="metadata"
    onPointerDown={event => event.stopPropagation()}
    onPlay={event => { if (event.currentTarget.currentTime < start || end > 0 && event.currentTarget.currentTime >= end) event.currentTarget.currentTime = start }}
    onTimeUpdate={event => { if (end > start && event.currentTarget.currentTime >= end) { event.currentTarget.pause(); event.currentTarget.currentTime = start } }}
  />
}

async function captureFrames(url: string, duration: number, count: number): Promise<string[]> {
  if (!url || !duration || typeof document === 'undefined') return []
  const video = document.createElement('video')
  video.muted = true
  video.preload = 'auto'
  video.src = url
  await new Promise<void>((resolve, reject) => {
    video.onloadedmetadata = () => resolve()
    video.onerror = () => reject(new Error('video_thumbnail_load_failed'))
  })
  const canvas = document.createElement('canvas')
  canvas.width = 160
  canvas.height = 90
  const context = canvas.getContext('2d')
  if (!context) return []
  const frames: string[] = []
  for (let index = 0; index < count; index++) {
    video.currentTime = clamp((index + 0.5) / count * duration, 0, Math.max(0, duration - 0.05))
    await new Promise<void>(resolve => { video.onseeked = () => resolve() })
    context.drawImage(video, 0, 0, canvas.width, canvas.height)
    frames.push(canvas.toDataURL('image/jpeg', 0.72))
  }
  video.removeAttribute('src')
  video.load()
  return frames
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
  const playheadStyle = { left: `${currentMs / range * 100}%` }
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
        <button type="button" className="video-trim-play" aria-label="播放或暂停" disabled={!url} onClick={() => { const video = preview.current; if (!video) return; if (video.paused) { if (video.currentTime < startMs / 1000 || video.currentTime >= endMs / 1000) video.currentTime = startMs / 1000; void video.play() } else video.pause() }}>{preview.current?.paused === false ? '❚❚' : '▶'}</button>
        <span className="video-trim-time">{formatVideoTime(currentMs)} / {formatVideoTime(durationMs)}</span>
      </div>
      <div className="video-trim-selection-summary"><strong>保留片段</strong><span>{formatVideoTime(startMs)} — {formatVideoTime(endMs)}</span><span>时长 {formatVideoTime(endMs - startMs)}</span></div>
      <div className="video-trim-zoom"><button type="button" aria-label="缩小时间轴" disabled={zoom === 1} onClick={() => setZoom(value => Math.max(1, value - 1))}>−</button><span>{zoom}×</span><button type="button" aria-label="放大时间轴" disabled={zoom === 4} onClick={() => setZoom(value => Math.min(4, value + 1))}>＋</button></div>
      <div className="video-trim-scroll">
        <div className="video-trim-timeline" style={{ width: `${zoom * 100}%` }} onPointerDown={event => {
          if ((event.target as HTMLElement).closest('input')) return
          const rect = event.currentTarget.getBoundingClientRect()
          seek((event.clientX - rect.left) / rect.width * durationMs)
        }}>
          <div className="video-trim-ruler">{Array.from({ length: Math.max(2, Math.ceil(durationMs / 1000) + 1) }, (_, index) => <span key={index} style={{ left: `${index * 1000 / range * 100}%` }}>{index}s</span>)}</div>
          <div className="video-trim-frames">{Array.from({ length: count }, (_, index) => frames[index] ? <img key={index} src={frames[index]} alt="" /> : <span key={index} />)}</div>
          <div className="video-trim-selection" style={selectionStyle} aria-hidden="true" />
          <div className="video-trim-playhead" style={playheadStyle} aria-hidden="true" />
          <input className="is-start" aria-label="裁剪开始时间" type="range" min="0" max={durationMs} step="100" value={startMs} onChange={event => { const next = Math.min(Number(event.target.value), endMs - 100); setStartMs(next); seek(next) }} />
          <input className="is-end" aria-label="裁剪结束时间" type="range" min="0" max={durationMs} step="100" value={endMs} onChange={event => { const next = Math.max(Number(event.target.value), startMs + 100); setEndMs(next); seek(next) }} />
        </div>
      </div>
      <footer><button type="button" onClick={onClose}>取消</button><button type="button" className="is-primary" disabled={!url || durationMs <= 0 || endMs - startMs < 100} onClick={() => onConfirm(Math.round(startMs), Math.round(endMs))}>确认剪辑</button></footer>
    </section>
  </div>
}

export function VideoPromptComposer({ node, disabled, onSubmit }: { node: VideoCanvasNode; disabled?: boolean; onSubmit?(prompt: string, parameters: VideoGenerationParameters): Promise<void> | void }) {
  const [prompt, setPrompt] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [aspectRatio, setAspectRatio] = useState('')
  const [duration, setDuration] = useState('')
  const inherited = useMemo(() => ({ aspectRatio: node.parameters?.aspectRatio ?? '16:9', duration: node.parameters?.durationSeconds ?? (node.durationMs ? node.durationMs / 1000 : 6) }), [node.durationMs, node.parameters])
  return <form className="design-video-composer" aria-label="重新生成视频" onPointerDown={event => event.stopPropagation()} onSubmit={event => {
    event.preventDefault()
    if (!prompt.trim() || !onSubmit || submitting || disabled) return
    setSubmitting(true)
    const parameters: VideoGenerationParameters = { ...(aspectRatio ? { aspectRatio } : {}), ...(duration ? { durationSeconds: Number(duration) } : {}) }
    void Promise.resolve(onSubmit(prompt.trim(), parameters)).then(() => setPrompt('')).finally(() => setSubmitting(false))
  }}>
    <textarea aria-label="视频生成描述" maxLength={2000} rows={3} placeholder="描述希望重新生成的视频内容…" value={prompt} disabled={disabled || submitting} onChange={event => setPrompt(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit() } }} />
    <div className="design-video-composer-controls">
      <button type="button" className="design-video-add" aria-label="添加参考素材" title="资源库将在后续版本开放" disabled>＋</button>
      <span className="design-video-model">{node.parameters?.model ?? '默认视频模型'}</span>
      <select aria-label="视频比例" value={aspectRatio} onChange={event => setAspectRatio(event.target.value)}><option value="">继承 {inherited.aspectRatio}</option><option value="16:9">16:9</option><option value="9:16">9:16</option><option value="1:1">1:1</option><option value="4:3">4:3</option></select>
      <select aria-label="视频时长" value={duration} onChange={event => setDuration(event.target.value)}><option value="">继承 {inherited.duration}s</option><option value="5">5s</option><option value="6">6s</option><option value="10">10s</option><option value="15">15s</option></select>
      <span>×1</span><span className="design-video-cost">预计 600</span>
      <button type="submit" aria-label="开始重新生成视频" disabled={disabled || submitting || !prompt.trim() || !onSubmit}>{submitting ? '…' : '↑'}</button>
    </div>
  </form>
}

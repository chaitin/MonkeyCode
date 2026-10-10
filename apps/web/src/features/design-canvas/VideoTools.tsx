import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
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
  const [expanded, setExpanded] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [generationMode, setGenerationMode] = useState<'reference' | 'first-last'>('reference')
  const [aspectRatio, setAspectRatio] = useState('')
  const [resolution, setResolution] = useState('')
  const [duration, setDuration] = useState('')
  const [soundEnabled, setSoundEnabled] = useState(true)
  const inherited = useMemo(() => ({
    aspectRatio: node.parameters?.aspectRatio ?? '16:9',
    resolution: node.parameters?.resolution ?? '2K',
    duration: node.parameters?.durationSeconds ?? (node.durationMs ? node.durationMs / 1000 : 6),
  }), [node.durationMs, node.parameters])
  const selectedAspectRatio = generationMode === 'first-last' || aspectRatio === 'auto' ? '自适应' : aspectRatio || inherited.aspectRatio
  const selectedResolution = resolution || inherited.resolution
  const selectedDuration = Number(duration || inherited.duration)
  const copyNodeId = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) void navigator.clipboard.writeText(node.id).catch(() => {})
  }
  return <form className={'design-video-composer' + (expanded ? ' is-expanded' : '')} aria-label="重新生成视频" onPointerDown={event => event.stopPropagation()} onSubmit={event => {
    event.preventDefault()
    if (!prompt.trim() || !onSubmit || submitting || disabled) return
    setSubmitting(true)
    const parameters: VideoGenerationParameters = {
      ...(aspectRatio && aspectRatio !== 'auto' ? { aspectRatio } : {}),
      ...(resolution ? { resolution } : {}),
      ...(duration ? { durationSeconds: Number(duration) } : {}),
    }
    void Promise.resolve().then(() => onSubmit(prompt.trim(), parameters)).then(() => setPrompt('')).catch(() => {}).finally(() => setSubmitting(false))
  }}>
    <div className="design-video-composer-body">
      <button type="button" className="design-video-add" aria-label="添加参考素材" title="资源库将在后续版本开放" disabled>＋</button>
      <button type="button" className="design-video-expand" aria-label={expanded ? '收起输入框' : '展开输入框'} title={expanded ? '收起输入框' : '展开输入框'} onClick={() => setExpanded(value => !value)}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.2 3.2h-3v3M9.8 12.8h3v-3M3.4 6l2.8-2.8M12.6 10l-2.8 2.8" /></svg>
      </button>
      <textarea aria-label="视频生成描述" maxLength={7000} rows={6} placeholder="描述希望重新生成的视频内容…" value={prompt} disabled={disabled || submitting} onChange={event => setPrompt(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit() } }} />
      <div className="design-video-composer-meta">
        <button type="button" onClick={copyNodeId}>复制ID</button>
        <span className="design-video-copy-icon" aria-hidden="true" />
        <span className="design-video-text-icon" aria-hidden="true">T</span>
        <span>{prompt.length} / 7000</span>
      </div>
    </div>
    {settingsOpen && <section className="design-video-settings" role="dialog" aria-label="视频生成设置">
      <span className="design-video-settings-label">生成方式</span>
      <div className="design-video-mode-tabs" role="tablist" aria-label="生成方式">
        <button type="button" role="tab" aria-selected={generationMode === 'reference'} onClick={() => setGenerationMode('reference')}>全能参考</button>
        <button type="button" role="tab" aria-selected={generationMode === 'first-last'} onClick={() => { setGenerationMode('first-last'); setAspectRatio('auto') }}>首尾帧</button>
      </div>
      <span className="design-video-settings-label">比例</span>
      <div className="design-video-ratio-grid">
        {(generationMode === 'reference' ? ['自适应', '16:9', '4:3', '1:1', '3:4', '9:16', '21:9'] : ['自适应']).map(value => <button type="button" key={value} className={selectedAspectRatio === value ? 'is-selected' : undefined} aria-pressed={selectedAspectRatio === value} onClick={() => setAspectRatio(value === '自适应' ? 'auto' : value)}>
          <span className="design-video-ratio-preview" data-ratio={value} aria-hidden="true" />
          <span>{value}</span>
        </button>)}
      </div>
      <span className="design-video-settings-label">清晰度</span>
      <div className="design-video-resolution-options">
        {['768P', '2K'].map(value => <button type="button" key={value} className={selectedResolution.toLowerCase() === value.toLowerCase() ? 'is-selected' : undefined} aria-pressed={selectedResolution.toLowerCase() === value.toLowerCase()} onClick={() => setResolution(value)}>{value}</button>)}
      </div>
      <div className="design-video-duration-heading"><span className="design-video-settings-label">时长</span><div><button type="button" aria-label="减少视频时长" disabled={selectedDuration <= 1} onClick={() => setDuration(String(Math.max(1, selectedDuration - 1)))}>−</button><strong>{selectedDuration}</strong><small>s</small><button type="button" aria-label="增加视频时长" disabled={selectedDuration >= 15} onClick={() => setDuration(String(Math.min(15, selectedDuration + 1)))}>＋</button></div></div>
      <input className="design-video-duration-range" aria-label="视频时长" type="range" min="1" max="15" step="1" value={selectedDuration} onChange={event => setDuration(event.target.value)} style={{ '--video-duration-progress': `${(selectedDuration - 1) / 14 * 100}%` } as CSSProperties} />
      <div className="design-video-duration-scale" aria-hidden="true"><span>0s</span><span>5s</span><span>10s</span><span>15s</span></div>
      <div className="design-video-sound-row"><span>声音</span><button type="button" role="switch" aria-checked={soundEnabled} aria-label="生成视频声音" onClick={() => setSoundEnabled(value => !value)}><span /></button></div>
    </section>}
    <div className="design-video-composer-controls">
      <span className="design-video-model" title={node.parameters?.model ?? '默认视频模型'}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 7v2M4 5v6M6 3.5v9M8 6v4M10 4.5v7M12 6v4M14 7v2" /></svg>
        <span>{node.parameters?.model ?? '默认视频模型'}</span>
      </span>
      <span className="design-video-divider" aria-hidden="true" />
      <button type="button" className="design-video-settings-trigger" aria-label={`视频生成参数：${generationMode === 'reference' ? '全能参考' : '首尾帧'}，${selectedAspectRatio}，${selectedResolution}，${selectedDuration}秒`} aria-expanded={settingsOpen} onClick={() => setSettingsOpen(value => !value)}>
        <span>{generationMode === 'reference' ? '全能参考' : '首尾帧'}</span>
        <span className="is-ratio"><span className="design-video-ratio-icon" aria-hidden="true" />{selectedAspectRatio}</span>
        <span>{selectedResolution}</span>
        <span className="is-duration"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.2" /><path d="M8 4.8V8l2.2 1.3" /></svg>{selectedDuration}s</span>
      </button>
      <span className="design-video-divider" aria-hidden="true" />
      <span className="design-video-count">× 1</span>
      <span className="design-video-control-spacer" />
      {submitting && <span className="design-video-submit-status" role="status">正在创建视频…</span>}
      <button type="submit" aria-label="开始重新生成视频" disabled={disabled || submitting || !prompt.trim() || !onSubmit}>{submitting ? '…' : <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 12.5V3.5M4.5 7 8 3.5 11.5 7" /></svg>}</button>
    </div>
  </form>
}

import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { MediaProjectCanvasNode, MediaProjectClip, MediaProjectMediaClip, MediaProjectTrack, MediaProjectTrackKind } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { connect } from '@/services/acp'
import { AudioClipWaveform } from './AudioNodeContent'
import { downloadMediaProject, exportMediaProjectVideo, exportMediaProjectWav, supportedVideoExportMime, type MediaProjectExportProgress, type MediaProjectVideoFormat } from './media-project-export'

const label = (kind: MediaProjectTrackKind) => kind === 'video' ? '视频' : kind === 'audio' ? '音频' : '字幕'
const format = (value: number) => `${Math.floor(value / 60_000).toString().padStart(2, '0')}:${Math.floor(value % 60_000 / 1000).toString().padStart(2, '0')}.${Math.floor(value % 1000 / 100)}`
const durationOf = (tracks: MediaProjectTrack[]) => tracks.flatMap(track => track.clips).reduce((end, clip) => Math.max(end, clip.startMs + clip.durationMs), 0)
const compatible = (track: MediaProjectTrack, clip: MediaProjectClip) => track.kind === 'video' && (clip.kind === 'video' || clip.kind === 'image') || track.kind === 'audio' && clip.kind === 'audio' || track.kind === 'subtitle' && clip.kind === 'text'

export function activeProjectClips(tracks: MediaProjectTrack[], currentMs: number) {
  return tracks.filter(track => !track.hidden).flatMap(track => track.clips.filter(clip => currentMs >= clip.startMs && currentMs < clip.startMs + clip.durationMs).map(clip => ({ track, clip })))
}

export function splitMediaProjectClip(tracks: MediaProjectTrack[], trackId: string, clipId: string, atMs: number, createId = () => crypto.randomUUID()): MediaProjectTrack[] {
  return tracks.map(track => {
    if (track.id !== trackId || track.locked) return track
    const source = track.clips.find(clip => clip.id === clipId)
    if (!source || atMs <= source.startMs || atMs >= source.startMs + source.durationMs) return track
    const elapsed = atMs - source.startMs
    const left = { ...source, durationMs: elapsed }
    const right = { ...source, id: createId(), startMs: atMs, durationMs: source.durationMs - elapsed }
    if (source.kind !== 'text') {
      const sourceStart = source.sourceStartMs ?? 0
      ;(left as MediaProjectMediaClip).sourceEndMs = sourceStart + elapsed
      ;(right as MediaProjectMediaClip).sourceStartMs = sourceStart + elapsed
    }
    return { ...track, clips: track.clips.flatMap(clip => clip.id === clipId ? [left, right] : [clip]) }
  })
}

function useWorkspaceUrl(sessionId: string, path?: string) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let active = true
    setUrl(undefined)
    if (!path) return () => { active = false }
    void connect().then(agent => agent.request<{ url: string }>(M.workspaceLink.name, { sessionId, path })).then(result => { if (active) setUrl(result.url) }).catch(() => { if (active) setUrl(undefined) })
    return () => { active = false }
  }, [path, sessionId])
  return url
}

function ProjectMedia({ sessionId, designPath, clip, currentMs, playing, muted, visual }: { sessionId: string; designPath: string; clip: MediaProjectMediaClip; currentMs: number; playing: boolean; muted: boolean; visual: boolean }) {
  const url = useWorkspaceUrl(sessionId, `${designPath}/${clip.source}`)
  const media = useRef<HTMLMediaElement>(null)
  const active = currentMs >= clip.startMs && currentMs < clip.startMs + clip.durationMs
  const sourceTime = ((clip.sourceStartMs ?? 0) + Math.max(0, currentMs - clip.startMs)) / 1000
  useEffect(() => {
    const element = media.current
    if (!element || !url) return
    element.volume = Math.min(1, clip.volume ?? 1)
    element.muted = muted
    if (!active) { element.pause(); return }
    if (Math.abs(element.currentTime - sourceTime) > .18) element.currentTime = sourceTime
    if (playing) void element.play().catch(() => {})
    else element.pause()
  }, [active, clip.volume, muted, playing, sourceTime, url])
  if (!url || !active) return null
  if (clip.kind === 'image') return visual ? <img className="media-project-player-layer" src={url} alt={clip.title ?? ''} draggable={false} /> : null
  if (clip.kind === 'video') return <video ref={media as RefObject<HTMLVideoElement>} className={visual ? 'media-project-player-layer' : 'media-project-audio-only'} src={url} preload="auto" playsInline />
  return <audio ref={media as RefObject<HTMLAudioElement>} src={url} preload="auto" />
}

function LazyAudioWaveform({ sessionId, path }: { sessionId: string; path: string }) {
  const host = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (!host.current || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect() } }, { rootMargin: '160px' })
    observer.observe(host.current)
    return () => observer.disconnect()
  }, [])
  return <span ref={host} className="media-project-waveform-host">{visible && <AudioClipWaveform sessionId={sessionId} path={path} />}</span>
}

function MediaProjectPlayer({ sessionId, designPath, node, compact = false, tracks = node.tracks, currentMs: controlledCurrent, onCurrentChange }: { sessionId: string; designPath: string; node: MediaProjectCanvasNode; compact?: boolean; tracks?: MediaProjectTrack[]; currentMs?: number; onCurrentChange?(value: number): void }) {
  const durationMs = durationOf(tracks)
  const [localCurrent, setLocalCurrent] = useState(0)
  const currentMs = controlledCurrent ?? localCurrent
  const [playing, setPlaying] = useState(false)
  const currentRef = useRef(currentMs)
  const startedAt = useRef(0)
  const setPosition = (value: number) => {
    const next = Math.max(0, Math.min(durationMs, value))
    currentRef.current = next
    if (playing) startedAt.current = performance.now() - next
    if (onCurrentChange) onCurrentChange(next)
    else setLocalCurrent(next)
  }
  useEffect(() => { currentRef.current = currentMs }, [currentMs])
  useEffect(() => {
    if (!playing) return
    startedAt.current = performance.now() - currentRef.current
    let frame = 0
    const tick = (now: number) => {
      const next = now - startedAt.current
      if (next >= durationMs) { setPlaying(false); setPosition(0); return }
      setPosition(next)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [durationMs, playing])
  const active = activeProjectClips(tracks, currentMs)
  const media = tracks.flatMap((track, trackIndex) => track.clips.filter((clip): clip is MediaProjectMediaClip => clip.kind !== 'text').map(clip => ({ track, trackIndex, clip })))
  return <div className={`media-project-player${compact ? ' is-compact' : ''}${node.projectKind === 'audio' ? ' is-audio' : ''}`} onPointerDown={event => event.stopPropagation()}>
    <div className="media-project-player-stage">
      {node.projectKind === 'video' ? media.map(({ track, trackIndex, clip }) => <div className="media-project-player-layer-wrap" style={{ zIndex: trackIndex + 1 }} key={clip.id}><ProjectMedia sessionId={sessionId} designPath={designPath} clip={clip} currentMs={currentMs} playing={playing} muted={Boolean(track.muted)} visual={!track.hidden && track.kind === 'video'} /></div>) : <div className="media-project-audio-overview" aria-hidden="true">{Array.from({ length: 52 }, (_, index) => <i key={index} style={{ height: `${18 + Math.abs(Math.sin(index * 1.37)) * 68}%` }} />)}</div>}
      {active.filter(item => item.clip.kind === 'text').map(({ track, clip }) => clip.kind === 'text' && <div className="media-project-player-subtitle" key={`${track.id}:${clip.id}`} style={{ fontFamily: clip.style.fontFamily, fontSize: compact ? Math.max(12, clip.style.fontSize / 3) : clip.style.fontSize, fontWeight: clip.style.fontWeight, color: clip.style.color, textAlign: clip.style.textAlign, lineHeight: clip.style.lineHeight, letterSpacing: clip.style.letterSpacing, backgroundColor: clip.style.backgroundColor, opacity: clip.style.opacity }}>{clip.text}</div>)}
      {!durationMs && <span className="media-project-player-empty">拖入素材开始编辑</span>}
    </div>
    <div className="media-project-player-controls"><button type="button" aria-label={playing ? '暂停媒体工程' : '播放媒体工程'} disabled={!durationMs} onClick={() => setPlaying(value => !value)}>{playing ? '❚❚' : '▶'}</button><input aria-label="媒体工程播放位置" type="range" min="0" max={Math.max(1, durationMs)} step="10" value={currentMs} onChange={event => setPosition(Number(event.target.value))} /><span>{format(currentMs)} / {format(durationMs)}</span></div>
  </div>
}

export function MediaProjectNodeContent({ sessionId, designPath, node }: { sessionId: string; designPath: string; node: MediaProjectCanvasNode }) {
  return <MediaProjectPlayer sessionId={sessionId} designPath={designPath} node={node} compact />
}

export function MediaProjectTimelineDialog({ sessionId, designPath, node, onClose, onConfirm }: { sessionId: string; designPath: string; node: MediaProjectCanvasNode; onClose(): void; onConfirm(tracks: MediaProjectTrack[], durationMs: number): void }) {
  const [tracks, setTracks] = useState<MediaProjectTrack[]>(() => structuredClone(node.tracks))
  const [currentMs, setCurrentMs] = useState(0)
  const [videoFormat, setVideoFormat] = useState<MediaProjectVideoFormat>('webm')
  const [exportProgress, setExportProgress] = useState<MediaProjectExportProgress>()
  const [exportError, setExportError] = useState('')
  const exportController = useRef<AbortController | undefined>(undefined)
  const durationMs = useMemo(() => durationOf(tracks), [tracks])
  const invalidSubtitle = tracks.some(track => track.clips.some(clip => clip.kind === 'text' && !clip.text.trim()))
  const addTrack = (kind: MediaProjectTrackKind) => setTracks(current => [...current, { id: crypto.randomUUID(), kind, name: `${label(kind)}轨道 ${current.filter(track => track.kind === kind).length + 1}`, clips: [] }])
  const updateTrack = (trackId: string, update: (track: MediaProjectTrack) => MediaProjectTrack) => setTracks(current => current.map(track => track.id === trackId ? update(track) : track))
  const addSubtitle = (trackId: string) => updateTrack(trackId, track => ({ ...track, clips: [...track.clips, { id: crypto.randomUUID(), kind: 'text', text: '输入字幕', startMs: currentMs, durationMs: 2_000, style: { fontFamily: 'Arial', fontSize: 48, fontWeight: 600, color: '#ffffff', textAlign: 'center', lineHeight: 1.3, letterSpacing: 0, backgroundColor: '#000000', opacity: 1 } }] }))
  const exportProject = async () => {
    if (exportProgress) return
    const controller = new AbortController()
    exportController.current = controller
    setExportError('')
    setExportProgress({ phase: 'loading', progress: 0 })
    try {
      const draft = { ...node, tracks, durationMs }
      const blob = node.projectKind === 'audio'
        ? await exportMediaProjectWav(sessionId, designPath, draft, { signal: controller.signal, onProgress: setExportProgress })
        : await exportMediaProjectVideo(sessionId, designPath, draft, videoFormat, { signal: controller.signal, onProgress: setExportProgress })
      downloadMediaProject(blob, node.title || (node.projectKind === 'video' ? '视频工程' : '音频工程'), node.projectKind === 'audio' ? 'wav' : videoFormat)
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setExportError(error instanceof Error ? error.message : '导出失败')
    } finally { exportController.current = undefined; setExportProgress(undefined) }
  }
  const closeDialog = () => { exportController.current?.abort(); onClose() }
  const moveClip = (clipId: string, fromTrackId: string, toTrackId: string) => setTracks(current => {
    const clip = current.find(track => track.id === fromTrackId)?.clips.find(candidate => candidate.id === clipId)
    const target = current.find(track => track.id === toTrackId)
    if (!clip || !target || !compatible(target, clip)) return current
    return current.map(track => track.id === fromTrackId ? { ...track, clips: track.clips.filter(candidate => candidate.id !== clipId) } : track.id === toTrackId ? { ...track, clips: [...track.clips, clip] } : track)
  })
  return <div className="media-project-backdrop" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget) closeDialog() }}>
    <section className="media-project-dialog" role="dialog" aria-modal="true" aria-labelledby="media-project-title" onPointerDown={event => event.stopPropagation()}>
      <header><div><h2 id="media-project-title">{node.projectKind === 'video' ? '视频工程时间轴' : '音频工程时间轴'}</h2><p>{tracks.length} 条轨道 · 总时长 {format(durationMs)}</p></div><button type="button" aria-label="关闭媒体工程" onClick={closeDialog}>×</button></header>
      <MediaProjectPlayer sessionId={sessionId} designPath={designPath} node={node} tracks={tracks} currentMs={currentMs} onCurrentChange={setCurrentMs} />
      <div className="media-project-actions">{node.projectKind === 'video' && <button type="button" onClick={() => addTrack('video')}>+ 视频轨道</button>}<button type="button" onClick={() => addTrack('audio')}>+ 音频轨道</button>{node.projectKind === 'video' && <button type="button" onClick={() => addTrack('subtitle')}>+ 字幕轨道</button>}<span className="media-project-actions-spacer" />{node.projectKind === 'video' && <select aria-label="视频工程导出格式" value={videoFormat} onChange={event => setVideoFormat(event.target.value as MediaProjectVideoFormat)}><option value="webm">WebM</option><option value="mp4" disabled={!supportedVideoExportMime('mp4')}>MP4{supportedVideoExportMime('mp4') ? '' : '（当前环境不支持）'}</option></select>}{exportProgress ? <button type="button" onClick={() => exportController.current?.abort()}>取消导出</button> : <button type="button" disabled={!durationMs} onClick={() => void exportProject()}>导出{node.projectKind === 'audio' ? ' WAV' : ''}</button>}</div>
      {exportProgress && <div className="media-project-export-progress" role="progressbar" aria-label="媒体工程导出进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(exportProgress.progress * 100)}><i style={{ width: `${exportProgress.progress * 100}%` }} /><span>{exportProgress.phase === 'loading' ? '加载素材' : exportProgress.phase === 'mixing' ? '混合音频' : exportProgress.phase === 'rendering' ? '渲染画面' : '编码文件'} {Math.round(exportProgress.progress * 100)}%</span></div>}
      {exportError && <div className="media-project-export-error" role="alert">{exportError}</div>}
      <div className="media-project-ruler"><span>00:00</span><span>{format(durationMs / 2)}</span><span>{format(durationMs)}</span></div>
      <div className="media-project-tracks">
        {tracks.map(track => <div className="media-project-track" key={track.id} data-kind={track.kind}>
          <div className="media-project-track-head"><strong>{track.name}</strong><span>{label(track.kind)}</span>{track.kind !== 'subtitle' && <button type="button" aria-label={`${track.name}${track.muted ? '取消静音' : '静音'}`} onClick={() => updateTrack(track.id, current => ({ ...current, muted: !current.muted }))}>{track.muted ? '已静音' : '静音'}</button>}<button type="button" aria-label={`${track.name}${track.hidden ? '显示' : '隐藏'}`} onClick={() => updateTrack(track.id, current => ({ ...current, hidden: !current.hidden }))}>{track.hidden ? '显示' : '隐藏'}</button>{track.kind === 'subtitle' && <button type="button" onClick={() => addSubtitle(track.id)}>+ 字幕</button>}{track.clips.length === 0 && tracks.length > 1 && <button type="button" aria-label={`删除${track.name}`} onClick={() => setTracks(current => current.filter(candidate => candidate.id !== track.id))}>删除</button>}</div>
          <div className="media-project-track-lane" onDoubleClick={event => { const rect = event.currentTarget.getBoundingClientRect(); setCurrentMs((event.clientX - rect.left) / rect.width * durationMs) }}>
            <i className="media-project-playhead" style={{ left: `${currentMs / Math.max(1, durationMs) * 100}%` }} />
            {track.clips.length === 0 ? <span className="media-project-empty-track">拖入{label(track.kind)}素材</span> : track.clips.map(clip => <div className="media-project-clip" key={clip.id} style={{ left: `${clip.startMs / Math.max(1, durationMs) * 100}%`, width: `${Math.max(4, clip.durationMs / Math.max(1, durationMs) * 100)}%` }}>
              {clip.kind === 'audio' && <LazyAudioWaveform sessionId={sessionId} path={`${designPath}/${clip.source}`} />}
              {clip.kind === 'text' ? <input className="media-project-subtitle-input" aria-label="字幕内容" value={clip.text} onChange={event => updateTrack(track.id, current => ({ ...current, clips: current.clips.map(candidate => candidate.id === clip.id && candidate.kind === 'text' ? { ...candidate, text: event.target.value } : candidate) }))} /> : <strong>{clip.title || label(track.kind)}</strong>}
              <label>开始 <input type="number" min="0" step="100" value={clip.startMs} onChange={event => updateTrack(track.id, current => ({ ...current, clips: current.clips.map(candidate => candidate.id === clip.id ? { ...candidate, startMs: Math.max(0, Number(event.target.value) || 0) } : candidate) }))} /></label>
              {clip.kind !== 'text' && <label>音量 <input aria-label="片段音量" type="range" min="0" max="1" step="0.05" value={clip.volume ?? 1} onChange={event => updateTrack(track.id, current => ({ ...current, clips: current.clips.map(candidate => candidate.id === clip.id && candidate.kind !== 'text' ? { ...candidate, volume: Number(event.target.value) } : candidate) }))} /></label>}
              <select aria-label="移动片段到轨道" value={track.id} onChange={event => moveClip(clip.id, track.id, event.target.value)}>{tracks.filter(candidate => candidate.kind === track.kind).map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}</select>
              <button type="button" aria-label="在播放头处分割片段" disabled={currentMs <= clip.startMs || currentMs >= clip.startMs + clip.durationMs} onClick={() => setTracks(current => splitMediaProjectClip(current, track.id, clip.id, currentMs))}>分割</button>
              <button type="button" aria-label="删除片段" onClick={() => updateTrack(track.id, current => ({ ...current, clips: current.clips.filter(candidate => candidate.id !== clip.id) }))}>×</button>
            </div>)}
          </div>
        </div>)}
      </div>
      <footer><button type="button" onClick={closeDialog}>取消</button><button type="button" className="is-primary" disabled={invalidSubtitle} title={invalidSubtitle ? '字幕内容不能为空' : undefined} onClick={() => onConfirm(tracks, durationMs)}>保存工程</button></footer>
    </section>
  </div>
}

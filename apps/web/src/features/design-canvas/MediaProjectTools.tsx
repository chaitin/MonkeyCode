import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { CanvasNode, MediaProjectCanvasNode, MediaProjectClip, MediaProjectMediaClip, MediaProjectTrack, MediaProjectTrackKind } from '@monkeyai/protocol'
import { AudioClipWaveform } from './AudioNodeContent'
import { downloadMediaProject, exportMediaProjectVideo, exportMediaProjectWav, supportedVideoExportMime, type MediaProjectExportProgress, type MediaProjectVideoFormat } from './media-project-export'
import { MEDIA_PROJECT_MAX_TRACKS, appendProjectSource, mediaProjectDuration, projectSourceFromNode, type MediaProjectSource } from './media-project-sources'
import { MediaProjectSourcePicker } from './MediaProjectSourcePicker'
import { MediaProjectIcon, MediaProjectThumbnail, useWorkspaceMediaUrl } from './MediaProjectVisuals'

const label = (kind: MediaProjectTrackKind) => kind === 'video' ? '视频' : kind === 'audio' ? '音频' : '字幕'
const format = (value: number) => `${Math.floor(value / 60_000).toString().padStart(2, '0')}:${Math.floor(value % 60_000 / 1000).toString().padStart(2, '0')}.${Math.floor(value % 1000 / 100)}`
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

function ProjectMedia({ sessionId, designPath, clip, currentMs, playing, muted, visual }: { sessionId: string; designPath: string; clip: MediaProjectMediaClip; currentMs: number; playing: boolean; muted: boolean; visual: boolean }) {
  const url = useWorkspaceMediaUrl(sessionId, `${designPath}/${clip.source}`)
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
  const durationMs = mediaProjectDuration(tracks)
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
  return <div className={`media-project-player${compact ? ' is-compact' : ''}${node.projectKind === 'audio' ? ' is-audio' : ''}`}>
    <div className="media-project-player-stage">
      {media.map(({ track, trackIndex, clip }) => <div className="media-project-player-layer-wrap" style={{ zIndex: trackIndex + 1 }} key={clip.id}><ProjectMedia sessionId={sessionId} designPath={designPath} clip={clip} currentMs={currentMs} playing={playing} muted={Boolean(track.muted)} visual={!track.hidden && track.kind === 'video'} /></div>)}
      {node.projectKind === 'audio' && <div className="media-project-audio-overview" aria-hidden="true">{Array.from({ length: 52 }, (_, index) => <i key={index} style={{ height: `${18 + Math.abs(Math.sin(index * 1.37)) * 68}%` }} />)}</div>}
      {active.filter(item => item.clip.kind === 'text').map(({ track, clip }) => clip.kind === 'text' && <div className="media-project-player-subtitle" key={`${track.id}:${clip.id}`} style={{ fontFamily: clip.style.fontFamily, fontSize: compact ? Math.max(12, clip.style.fontSize / 3) : clip.style.fontSize, fontWeight: clip.style.fontWeight, color: clip.style.color, textAlign: clip.style.textAlign, lineHeight: clip.style.lineHeight, letterSpacing: clip.style.letterSpacing, backgroundColor: clip.style.backgroundColor, opacity: clip.style.opacity }}>{clip.text}</div>)}
      {!durationMs && <span className="media-project-player-empty">点击「添加素材」，从画布或资源文件导入</span>}
    </div>
    <div className="media-project-player-controls" onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}><button type="button" aria-label="跳至工程开头" disabled={!durationMs} onClick={() => setPosition(0)}><MediaProjectIcon name="start" size={14} /></button><button type="button" aria-label={playing ? '暂停媒体工程' : '播放媒体工程'} disabled={!durationMs} onClick={() => setPlaying(value => !value)}><MediaProjectIcon name={playing ? 'pause' : 'play'} size={16} /></button><input aria-label="媒体工程播放位置" type="range" min="0" max={Math.max(1, durationMs)} step="10" value={currentMs} onChange={event => setPosition(Number(event.target.value))} /><span>{format(currentMs)} / {format(durationMs)}</span></div>
  </div>
}

export function MediaProjectNodeContent({ sessionId, designPath, node }: { sessionId: string; designPath: string; node: MediaProjectCanvasNode }) {
  return <MediaProjectPlayer sessionId={sessionId} designPath={designPath} node={node} compact />
}

export function MediaProjectEditor({ sessionId, designPath, node, nodes, onClose, onConfirm, onDirtyChange }: { sessionId: string; designPath: string; node: MediaProjectCanvasNode; nodes: CanvasNode[]; onClose(): void; onConfirm(tracks: MediaProjectTrack[], durationMs: number): void | Promise<void>; onDirtyChange?(dirty: boolean): void }) {
  const [tracks, setTracks] = useState<MediaProjectTrack[]>(() => structuredClone(node.tracks))
  const [currentMs, setCurrentMs] = useState(0)
  const [libraryTab, setLibraryTab] = useState<'media' | 'audio' | 'text'>('media')
  const [selectedClipId, setSelectedClipId] = useState<string>()
  const [timelineZoom, setTimelineZoom] = useState(1)
  const editor = useRef<HTMLElement>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [savedTracks, setSavedTracks] = useState(() => JSON.stringify(node.tracks))
  const dirty = JSON.stringify(tracks) !== savedTracks
  useEffect(() => { onDirtyChange?.(dirty || saving) }, [dirty, saving, onDirtyChange])
  const [videoFormat, setVideoFormat] = useState<MediaProjectVideoFormat>('webm')
  const [exportProgress, setExportProgress] = useState<MediaProjectExportProgress>()
  const [exportError, setExportError] = useState('')
  const exportController = useRef<AbortController | undefined>(undefined)
  const durationMs = useMemo(() => mediaProjectDuration(tracks), [tracks])
  // 画布容器直接进工程：片段复用容器已写入工作区的源文件，不需要重新上传字节。
  const sources = useMemo(() => nodes.filter(candidate => candidate.id !== node.id).map(projectSourceFromNode).filter((source): source is MediaProjectSource => Boolean(source)), [node.id, nodes])
  const addSource = (source: MediaProjectSource) => setTracks(current => appendProjectSource(current, source))
  const selectedTrack = tracks.find(track => track.clips.some(clip => clip.id === selectedClipId))
  const selectedClip = selectedTrack?.clips.find(clip => clip.id === selectedClipId)
  const timelineEnd = Math.max(10_000, Math.ceil(durationMs / 1000) * 1000)
  const canSplit = Boolean(selectedTrack && !selectedTrack.locked && selectedClip && currentMs > selectedClip.startMs && currentMs < selectedClip.startMs + selectedClip.durationMs)
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    editor.current?.querySelector<HTMLButtonElement>('button')?.focus()
    return () => { exportController.current?.abort(); if (previous?.isConnected) previous.focus() }
  }, [])
  const invalidSubtitle = tracks.some(track => track.clips.some(clip => clip.kind === 'text' && !clip.text.trim()))
  const addTrack = (kind: MediaProjectTrackKind) => setTracks(current => current.length >= MEDIA_PROJECT_MAX_TRACKS ? current : [...current, { id: crypto.randomUUID(), kind, name: `${label(kind)}轨道 ${current.filter(track => track.kind === kind).length + 1}`, clips: [] }])
  const updateTrack = (trackId: string, update: (track: MediaProjectTrack) => MediaProjectTrack) => setTracks(current => current.map(track => track.id === trackId ? update(track) : track))
  const addSubtitle = (trackId?: string) => {
    let target = tracks.find(track => track.id === trackId && !track.locked) ?? tracks.find(track => track.kind === 'subtitle' && !track.locked)
    if (!target && tracks.length >= MEDIA_PROJECT_MAX_TRACKS) return
    target ??= { id: crypto.randomUUID(), kind: 'subtitle', name: '字幕轨道', clips: [] }
    const clip: MediaProjectClip = { id: crypto.randomUUID(), kind: 'text', text: '输入字幕', startMs: currentMs, durationMs: 2_000, style: { fontFamily: 'Arial', fontSize: 48, fontWeight: 600, color: '#ffffff', textAlign: 'center', lineHeight: 1.3, letterSpacing: 0, backgroundColor: '#000000', opacity: 1 } }
    const track = target
    setTracks(current => (current.some(item => item.id === track.id) ? current : [...current, track]).map(item => item.id === track.id ? { ...item, clips: [...item.clips, clip] } : item))
    setSelectedClipId(clip.id)
  }
  const updateSelectedClip = (update: (clip: MediaProjectClip) => MediaProjectClip) => {
    if (selectedTrack && !selectedTrack.locked) updateTrack(selectedTrack.id, track => ({ ...track, clips: track.clips.map(clip => clip.id === selectedClipId ? update(clip) : clip) }))
  }
  const removeSelectedClip = () => {
    if (!selectedTrack || selectedTrack.locked) return
    updateTrack(selectedTrack.id, track => ({ ...track, clips: track.clips.filter(clip => clip.id !== selectedClipId) }))
    setSelectedClipId(undefined)
  }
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
  const closeEditor = () => { if (!saving) { exportController.current?.abort(); onClose() } }
  const save = async () => {
    if (saving) return
    setSaving(true)
    setSaveError('')
    try { await onConfirm(tracks, durationMs); setSavedTracks(JSON.stringify(tracks)) }
    catch (error) { setSaveError(error instanceof Error ? error.message : '保存媒体工程失败，请重试。') }
    finally { setSaving(false) }
  }
  const moveClip = (clipId: string, fromTrackId: string, toTrackId: string) => setTracks(current => {
    const clip = current.find(track => track.id === fromTrackId)?.clips.find(candidate => candidate.id === clipId)
    const target = current.find(track => track.id === toTrackId)
    if (!clip || !target || target.locked || current.find(track => track.id === fromTrackId)?.locked || !compatible(target, clip)) return current
    return current.map(track => track.id === fromTrackId ? { ...track, clips: track.clips.filter(candidate => candidate.id !== clipId) } : track.id === toTrackId ? { ...track, clips: [...track.clips, clip] } : track)
  })
  const seek = (clientX: number, element: HTMLElement) => {
    const rect = element.getBoundingClientRect()
    if (rect.width) setCurrentMs(Math.max(0, Math.min(durationMs, (clientX - rect.left) / rect.width * timelineEnd)))
  }
  return <section ref={editor} className="media-project-editor" aria-labelledby="media-project-title">
      <header className="media-project-topbar">
        <button type="button" className="media-project-back-button" disabled={saving} onClick={closeEditor}><MediaProjectIcon name="back" size={16} />返回画布</button><span className="media-project-toolbar-divider" />
        <div className="media-project-project-name"><h2 id="media-project-title">{node.title || (node.projectKind === 'video' ? '视频工程' : '音频工程')}</h2><span className={dirty ? 'is-unsaved' : ''}>{saving ? '正在保存…' : dirty ? '有未保存的修改' : '修改已保存'}</span></div>
        <span className="media-project-editor-badge">{node.projectKind === 'video' ? '视频剪辑' : '音频剪辑'}</span>
        <div className="media-project-topbar-actions">
          <button type="button" disabled={invalidSubtitle || saving || node.locked} title={invalidSubtitle ? '字幕内容不能为空' : '保存修改，继续编辑'} onClick={() => void save()}><MediaProjectIcon name="check" size={14} />{saving ? '保存中…' : '保存工程'}</button>
          {node.projectKind === 'video' && <select aria-label="视频工程导出格式" value={videoFormat} onChange={event => setVideoFormat(event.target.value as MediaProjectVideoFormat)}><option value="webm">WebM</option><option value="mp4" disabled={!supportedVideoExportMime('mp4')}>MP4{supportedVideoExportMime('mp4') ? '' : '（不支持）'}</option></select>}
          {exportProgress ? <button type="button" onClick={() => exportController.current?.abort()}>取消导出</button> : <button type="button" className="is-primary" disabled={!durationMs} onClick={() => void exportProject()}><MediaProjectIcon name="export" size={14} />导出{node.projectKind === 'audio' ? ' WAV' : ''}</button>}
        </div>
      </header>
      {exportProgress && <div className="media-project-export-progress" role="progressbar" aria-label="媒体工程导出进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(exportProgress.progress * 100)}><i style={{ width: `${exportProgress.progress * 100}%` }} /><span>{exportProgress.phase === 'loading' ? '加载素材' : exportProgress.phase === 'mixing' ? '混合音频' : exportProgress.phase === 'rendering' ? '渲染画面' : '编码文件'} {Math.round(exportProgress.progress * 100)}%</span></div>}
      {(exportError || saveError) && <div className="media-project-export-error" role="alert">{saveError || exportError}</div>}
      <div className="media-project-workspace">
        <aside className="media-project-library" aria-label="工程素材库">
          <nav className="media-project-library-tools" aria-label="素材类型">
            {([{ id: 'media', icon: 'video', title: '素材' }, { id: 'audio', icon: 'audio', title: '音频' }, ...(node.projectKind === 'video' ? [{ id: 'text', icon: 'text', title: '文本' }] : [])] as const).map(tab => <button type="button" key={tab.id} aria-pressed={libraryTab === tab.id} onClick={() => setLibraryTab(tab.id as typeof libraryTab)}><MediaProjectIcon name={tab.icon as 'video' | 'audio' | 'text'} size={19} /><span>{tab.title}</span></button>)}
          </nav>
          <div className="media-project-library-content"><div className="media-project-panel-heading"><h3>{libraryTab === 'text' ? '文本与字幕' : libraryTab === 'audio' ? '音频素材' : '素材库'}</h3><span>{libraryTab === 'text' ? '字幕' : '工程素材'}</span></div>
            {libraryTab === 'text' ? <div className="media-project-text-library"><button type="button" className="media-project-text-preset" disabled={tracks.length >= MEDIA_PROJECT_MAX_TRACKS && !tracks.some(track => track.kind === 'subtitle' && !track.locked)} onClick={() => addSubtitle()}><span>Aa</span><strong>添加文本</strong><small>在播放头位置插入字幕</small><MediaProjectIcon name="plus" size={16} /></button><p>选中时间轴中的字幕，可在右侧编辑文字内容。</p></div> : null}
            <div className="media-project-media-library" hidden={libraryTab === 'text'}><MediaProjectSourcePicker sessionId={sessionId} designPath={designPath} node={{ ...node, tracks }} sources={sources} kindFilter={libraryTab === 'audio' ? 'audio' : undefined} onAdd={addSource} /></div>
          </div>
        </aside>
        <main className="media-project-preview" aria-label="工程预览"><div className="media-project-preview-heading"><span>工程预览</span><span>{node.projectKind === 'video' ? '视频' : '音频'} · {format(durationMs)}</span></div><MediaProjectPlayer sessionId={sessionId} designPath={designPath} node={node} tracks={tracks} currentMs={currentMs} onCurrentChange={setCurrentMs} /></main>
        {selectedClip && selectedTrack && <aside className="media-project-inspector" aria-label="片段属性">
          <div className="media-project-panel-heading"><h3>{selectedClip.kind === 'text' ? '文本' : '片段'}属性</h3><button type="button" className="media-project-icon-button" aria-label="关闭片段属性" onClick={() => setSelectedClipId(undefined)}><MediaProjectIcon name="close" size={14} /></button></div>
          <div className="media-project-inspector-content"><strong>{selectedClip.kind === 'text' ? '字幕文本' : selectedClip.title || label(selectedTrack.kind)}</strong>
            {selectedTrack.locked && <p role="status">轨道已锁定，解锁后可编辑。</p>}
            {selectedClip.kind === 'text' && <label>字幕内容<textarea aria-label="字幕内容" value={selectedClip.text} disabled={selectedTrack.locked} onChange={event => { const text = event.target.value; updateSelectedClip(clip => clip.kind === 'text' ? { ...clip, text } : clip) }} /></label>}
            <label>开始时间 <span className="media-project-property-value"><input aria-label="片段开始时间" type="number" min="0" step="100" value={selectedClip.startMs} disabled={selectedTrack.locked} onChange={event => { const startMs = Math.max(0, Number(event.target.value) || 0); updateSelectedClip(clip => ({ ...clip, startMs })) }} /><small>毫秒</small></span></label>
            <div className="media-project-property-row"><span>片段时长</span><strong>{format(selectedClip.durationMs)}</strong></div>
            {selectedClip.kind !== 'text' && selectedClip.kind !== 'image' && <label>音量 <span className="media-project-property-value"><input aria-label="片段音量" type="range" min="0" max="1" step="0.05" value={selectedClip.volume ?? 1} disabled={selectedTrack.locked} onChange={event => { const volume = Number(event.target.value); updateSelectedClip(clip => clip.kind !== 'text' ? { ...clip, volume } : clip) }} /><small>{Math.round((selectedClip.volume ?? 1) * 100)}%</small></span></label>}
            <label>所在轨道<select aria-label="移动片段到轨道" value={selectedTrack.id} disabled={selectedTrack.locked} onChange={event => moveClip(selectedClip.id, selectedTrack.id, event.target.value)}>{tracks.filter(track => track.kind === selectedTrack.kind).map(track => <option key={track.id} value={track.id} disabled={track.locked && track.id !== selectedTrack.id}>{track.name}</option>)}</select></label>
            <p className="media-project-inspector-hint">选中片段后，可使用下方工具栏分割或删除。</p>
          </div>
        </aside>}
      </div>
      <section className="media-project-timeline" aria-label="多轨时间轴">
        <div className="media-project-actions">
          <span className="media-project-timeline-title">时间轴</span><span className="media-project-toolbar-divider" />
          <button type="button" className="media-project-icon-button" aria-label="在播放头处分割片段" title="在播放头处分割片段" disabled={!canSplit} onClick={() => { if (selectedTrack && selectedClip) setTracks(current => splitMediaProjectClip(current, selectedTrack.id, selectedClip.id, currentMs)) }}><MediaProjectIcon name="split" /></button>
          <button type="button" className="media-project-icon-button" aria-label="删除片段" title="删除选中片段" disabled={!selectedClip || selectedTrack?.locked} onClick={removeSelectedClip}><MediaProjectIcon name="delete" /></button><span className="media-project-toolbar-divider" />
          {node.projectKind === 'video' && <button type="button" disabled={tracks.length >= MEDIA_PROJECT_MAX_TRACKS} onClick={() => addTrack('video')}><MediaProjectIcon name="plus" size={13} />视频轨道</button>}<button type="button" disabled={tracks.length >= MEDIA_PROJECT_MAX_TRACKS} onClick={() => addTrack('audio')}><MediaProjectIcon name="plus" size={13} />音频轨道</button>{node.projectKind === 'video' && <button type="button" disabled={tracks.length >= MEDIA_PROJECT_MAX_TRACKS} onClick={() => addTrack('subtitle')}><MediaProjectIcon name="plus" size={13} />字幕轨道</button>}
          <span className="media-project-actions-spacer" /><span className="media-project-timeline-duration">{format(currentMs)} / {format(durationMs)}</span><label className="media-project-timeline-zoom"><span>−</span><input aria-label="时间轴缩放" type="range" min="1" max="4" step="0.25" value={timelineZoom} onChange={event => setTimelineZoom(Number(event.target.value))} /><span>+</span></label><button type="button" onClick={() => setTimelineZoom(1)}>适应</button>
        </div>
        <div className="media-project-tracks"><div className="media-project-timeline-content" style={{ width: `${timelineZoom * 100}%` }}>
          <div className="media-project-ruler"><div className="media-project-ruler-label">轨道 <span>{tracks.length}</span></div><div className="media-project-ruler-track" role="slider" tabIndex={0} aria-label="时间轴播放头" aria-valuemin={0} aria-valuemax={durationMs} aria-valuenow={Math.round(currentMs)} aria-valuetext={format(currentMs)} onClick={event => seek(event.clientX, event.currentTarget)} onKeyDown={event => {
            if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { event.preventDefault(); setCurrentMs(event.key === 'Home' ? 0 : event.key === 'End' ? durationMs : Math.max(0, Math.min(durationMs, currentMs + (event.key === 'ArrowLeft' ? -100 : 100)))) }
          }}>{Array.from({ length: 11 }, (_, index) => <span key={index} style={{ left: `${index * 10}%` }}>{format(index * timelineEnd / 10)}</span>)}<i className="media-project-playhead-marker" style={{ left: `${currentMs / timelineEnd * 100}%` }} /></div></div>
          {tracks.map(track => <div className={`media-project-track${track.locked ? ' is-locked' : ''}${track.hidden ? ' is-hidden' : ''}`} key={track.id} data-kind={track.kind}>
            <div className="media-project-track-head"><div className="media-project-track-name"><MediaProjectIcon name={track.kind === 'video' ? 'video' : track.kind === 'audio' ? 'audio' : 'text'} size={14} /><strong title={track.name}>{track.name}</strong></div><div className="media-project-track-controls">
              <button type="button" aria-label={`${track.name}${track.locked ? '解锁' : '锁定'}`} title={track.locked ? '解锁轨道' : '锁定轨道'} aria-pressed={!!track.locked} onClick={() => updateTrack(track.id, current => ({ ...current, locked: !current.locked }))}><MediaProjectIcon name={track.locked ? 'lock' : 'unlock'} size={12} /></button>
              <button type="button" aria-label={`${track.name}${track.hidden ? '显示' : '隐藏'}`} title={track.hidden ? '显示轨道' : '隐藏轨道'} aria-pressed={!!track.hidden} onClick={() => updateTrack(track.id, current => ({ ...current, hidden: !current.hidden }))}><MediaProjectIcon name={track.hidden ? 'hidden' : 'eye'} size={13} /></button>
              {track.kind !== 'subtitle' && <button type="button" aria-label={`${track.name}${track.muted ? '取消静音' : '静音'}`} title={track.muted ? '取消静音' : '静音轨道'} aria-pressed={!!track.muted} onClick={() => updateTrack(track.id, current => ({ ...current, muted: !current.muted }))}><MediaProjectIcon name={track.muted ? 'muted' : 'volume'} size={13} /></button>}
              {track.kind === 'subtitle' && <button type="button" aria-label={`向${track.name}添加字幕`} title="添加字幕" disabled={track.locked} onClick={() => addSubtitle(track.id)}><MediaProjectIcon name="plus" size={13} /></button>}
              {track.clips.length === 0 && tracks.length > 1 && <button type="button" aria-label={`删除${track.name}`} title="删除空轨道" disabled={track.locked} onClick={() => setTracks(current => current.filter(item => item.id !== track.id))}><MediaProjectIcon name="delete" size={12} /></button>}
            </div></div>
            <div className="media-project-track-lane" onClick={event => seek(event.clientX, event.currentTarget)}><i className="media-project-playhead" style={{ left: `${currentMs / timelineEnd * 100}%` }} />
              {track.clips.length === 0 ? <span className="media-project-empty-track">{track.kind === 'subtitle' ? '从文本面板添加字幕' : '从左侧素材库添加素材'}</span> : track.clips.map(clip => <button type="button" className={`media-project-clip${selectedClipId === clip.id ? ' is-selected' : ''}`} key={clip.id} aria-label={`选择片段 ${clip.kind === 'text' ? clip.text : clip.title || label(track.kind)}`} aria-pressed={selectedClipId === clip.id} title={`${clip.kind === 'text' ? clip.text : clip.title || label(track.kind)} · ${format(clip.durationMs)}`} style={{ left: `${clip.startMs / timelineEnd * 100}%`, width: `${clip.durationMs / timelineEnd * 100}%` }} onClick={event => { event.stopPropagation(); setSelectedClipId(clip.id); setCurrentMs(clip.startMs) }}>
                {clip.kind === 'audio' ? <LazyAudioWaveform sessionId={sessionId} path={`${designPath}/${clip.source}`} /> : clip.kind !== 'text' ? <span className="media-project-clip-visual"><MediaProjectThumbnail sessionId={sessionId} path={`${designPath}/${clip.source}`} kind={clip.kind} /></span> : null}
                <span className="media-project-clip-caption"><MediaProjectIcon name={clip.kind === 'text' ? 'text' : clip.kind} size={12} /><strong>{clip.kind === 'text' ? clip.text : clip.title || label(track.kind)}</strong></span><small>{format(clip.durationMs)}</small>
              </button>)}
            </div>
          </div>)}
          {tracks.length === 0 && <div className="media-project-timeline-empty">从左侧选择素材，开始创建你的工程</div>}
        </div></div>
        <div className="media-project-statusbar"><span>{selectedClip ? '已选择 1 个片段' : '点击片段编辑 · 点击标尺定位播放头'}</span><span>{tracks.reduce((count, track) => count + track.clips.length, 0)} 个片段 · {node.projectKind === 'video' ? '视频工程' : '音频工程'}</span></div>
      </section>
  </section>
}

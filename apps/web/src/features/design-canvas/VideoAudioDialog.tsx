import { useEffect, useRef, useState } from 'react'
import { VIDEO_AUDIO_MAX_TRACKS, type VideoAudioTrack, type VideoCanvasNode } from '@monkeyai/protocol'
import { MediaProjectMediaDialog } from './MediaProjectMediaDialog'
import type { MediaProjectSource } from './media-project-sources'
import { VideoNodeContent } from './VideoTools'
import './video-audio.css'

export function videoAudioDraftError(tracks: VideoAudioTrack[]): string {
  if (tracks.length > VIDEO_AUDIO_MAX_TRACKS) return `最多添加 ${VIDEO_AUDIO_MAX_TRACKS} 条音轨`
  for (const track of tracks) {
    if (![track.startMs, track.sourceStartMs, track.sourceEndMs, track.sourceDurationMs, track.volume].every(Number.isFinite) || track.startMs < 0 || track.startMs > 86_400_000 || track.sourceStartMs < 0 || track.sourceEndMs <= track.sourceStartMs || track.sourceEndMs > track.sourceDurationMs || track.sourceDurationMs > 86_400_000 || track.volume < 0 || track.volume > 2 || track.startMs + track.sourceEndMs - track.sourceStartMs > 86_400_000) return '请检查音轨位置、音频入点和出点；音量须为 0–200%'
  }
  return ''
}

export function VideoAudioDialog({ sessionId, designPath, node, sources, disabled, onClose, onConfirm }: { sessionId: string; designPath: string; node: VideoCanvasNode; sources: MediaProjectSource[]; disabled?: boolean; onClose(): void; onConfirm(tracks: VideoAudioTrack[], original: VideoCanvasNode): Promise<void> }) {
  const [original] = useState(() => structuredClone(node))
  const [tracks, setTracks] = useState(() => structuredClone(node.audioTracks ?? []))
  const [picking, setPicking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const dialog = useRef<HTMLElement>(null)
  const invalid = videoAudioDraftError(tracks)
  const blocked = saving || disabled
  useEffect(() => { const opener = document.activeElement as HTMLElement | null; dialog.current?.focus(); return () => { if (opener?.isConnected) opener.focus() } }, [])
  const update = (id: string, patch: Partial<VideoAudioTrack>) => setTracks(current => current.map(track => track.id === id ? { ...track, ...patch } : track))
  const add = (sources: MediaProjectSource[]) => {
    if (blocked) return
    if (tracks.length + sources.length > VIDEO_AUDIO_MAX_TRACKS) { setError(`最多添加 ${VIDEO_AUDIO_MAX_TRACKS} 条音轨，请减少所选素材`); return }
    setTracks(current => [...current, ...sources.filter(source => source.kind === 'audio').map(source => ({ id: crypto.randomUUID(), source: source.source, title: source.title, startMs: original.trimStartMs ?? 0, sourceStartMs: source.sourceStartMs ?? 0, sourceEndMs: source.sourceEndMs ?? source.durationMs, sourceDurationMs: source.sourceDurationMs ?? source.sourceEndMs ?? source.durationMs, volume: 1 }))])
    setError('')
  }
  const save = async () => { if (blocked || invalid) return; setSaving(true); setError(''); try { await onConfirm(tracks, original) } catch (reason) { setError(reason instanceof Error ? reason.message : '音轨保存失败，请重试') } finally { setSaving(false) } }
  return <div className="video-audio-backdrop" onPointerDown={event => { if (event.target === event.currentTarget && !blocked && !picking) onClose() }}>
    <section ref={dialog} className="video-audio-dialog" role="dialog" aria-modal="true" aria-labelledby="video-audio-title" tabIndex={-1} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => {
      event.stopPropagation()
      if (picking) return
      if (event.key === 'Escape') { event.preventDefault(); if (!saving) onClose() }
      if (event.key === 'Tab') { const targets = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled)')]; const target = event.shiftKey ? targets.at(-1) : targets[0]; if (document.activeElement === (event.shiftKey ? targets[0] : targets.at(-1)) || document.activeElement === dialog.current) { event.preventDefault(); target?.focus() } }
    }}>
      <header><div><h2 id="video-audio-title">视频音轨</h2><p>音轨位置相对当前视频开头；超出视频范围的部分不会播放</p></div><button type="button" aria-label="关闭音轨设置" disabled={saving} onClick={onClose}>×</button></header>
      <div className="video-audio-body"><div className="video-audio-preview"><VideoNodeContent key={original.source} sessionId={sessionId} designPath={designPath} path={`${designPath}/${original.source}`} node={{ ...original, audioTracks: invalid ? [] : tracks }} /></div>
      <div className="video-audio-tracks">{tracks.length === 0 && <p>尚未添加音轨，可选择画布音频或导入配乐、配音文件。</p>}
        {tracks.map((track, index) => <fieldset key={track.id} disabled={blocked}><legend>{track.title || `音轨 ${index + 1}`}</legend>
          <label>视频位置（秒）<input aria-label={`音轨 ${index + 1} 视频位置`} type="number" min={-(original.trimStartMs ?? 0) / 1000} step={.01} value={(track.startMs - (original.trimStartMs ?? 0)) / 1000} onChange={event => update(track.id, { startMs: Number(event.target.value) * 1000 + (original.trimStartMs ?? 0) })} /></label>
          <label>音频入点（秒）<input aria-label={`音轨 ${index + 1} 入点`} type="number" min={0} step={.01} value={track.sourceStartMs / 1000} onChange={event => update(track.id, { sourceStartMs: Number(event.target.value) * 1000 })} /></label>
          <label>音频出点（秒）<input aria-label={`音轨 ${index + 1} 出点`} type="number" min={0} max={track.sourceDurationMs / 1000} step={.01} value={track.sourceEndMs / 1000} onChange={event => update(track.id, { sourceEndMs: Number(event.target.value) * 1000 })} /></label>
          <label>音量（%）<input aria-label={`音轨 ${index + 1} 音量`} type="number" min={0} max={200} step={1} value={Math.round(track.volume * 100)} onChange={event => update(track.id, { volume: Number(event.target.value) / 100 })} /></label>
          <label className="video-audio-mute"><input type="checkbox" aria-label={`音轨 ${index + 1} 静音`} checked={track.muted ?? false} onChange={event => update(track.id, { muted: event.target.checked })} />静音</label><button type="button" aria-label={`移除音轨 ${index + 1}`} onClick={() => setTracks(current => current.filter(item => item.id !== track.id))}>移除</button>
        </fieldset>)}
        <button type="button" disabled={blocked || tracks.length >= VIDEO_AUDIO_MAX_TRACKS} onClick={() => setPicking(true)}>添加音轨</button>
      </div></div>
      {(error || invalid || disabled) && <p className="video-audio-validation" role="alert">{disabled ? '视频正在处理或已锁定，暂不能保存' : error || invalid}</p>}
      <footer><button type="button" disabled={saving} onClick={onClose}>取消</button><button type="button" disabled={blocked || Boolean(invalid)} onClick={() => void save()}>{saving ? '保存中…' : '应用音轨'}</button></footer>
    </section>
    {picking && <MediaProjectMediaDialog sessionId={sessionId} designPath={designPath} node={{ id: node.id, projectKind: 'audio', tracks: [], locked: Boolean(blocked) }} sources={sources.filter(source => source.kind === 'audio')} onClose={() => setPicking(false)} onImport={add} />}
  </div>
}

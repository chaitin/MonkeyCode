/**
 * [INPUT]: 读取窗口词表、本地化数值输入、视频素材、已挂载音轨、可选音频和保存回调。
 * [OUTPUT]: 预览音轨草稿并检验时间区间、音量与数量，切语言保留草稿，确认后提交原始毫秒位置。
 * [POS]: 画布视频的音轨编辑弹窗，取消时丢弃当前草稿。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useEffect, useMemo, useRef, useState } from 'react'
import { VIDEO_AUDIO_MAX_TRACKS, type VideoAudioTrack, type VideoCanvasNode } from '@monkeyai/protocol'
import { MediaProjectMediaDialog } from './MediaProjectMediaDialog'
import type { MediaProjectSource } from './media-project-sources'
import { VideoNodeContent } from './VideoTools'
import { VideoAudioField } from './VideoAudioField'
import './video-audio.css'

export class VideoAudioSaveError extends Error {
  readonly reason: 'locked' | 'changed'
  constructor(reason: VideoAudioSaveError['reason']) { super(reason); this.reason = reason }
}

export function videoAudioDraftError(tracks: VideoAudioTrack[]): 'limit' | 'range' | '' {
  if (tracks.length > VIDEO_AUDIO_MAX_TRACKS) return 'limit'
  for (const track of tracks) {
    if (![track.startMs, track.sourceStartMs, track.sourceEndMs, track.sourceDurationMs, track.volume].every(Number.isFinite) || track.startMs < 0 || track.startMs > 86_400_000 || track.sourceStartMs < 0 || track.sourceEndMs <= track.sourceStartMs || track.sourceEndMs > track.sourceDurationMs || track.sourceDurationMs > 86_400_000 || track.volume < 0 || track.volume > 2 || track.startMs + track.sourceEndMs - track.sourceStartMs > 86_400_000) return 'range'
  }
  return ''
}

export function VideoAudioDialog({ sessionId, designPath, node, sources, disabled, onClose, onConfirm }: { sessionId: string; designPath: string; node: VideoCanvasNode; sources: MediaProjectSource[]; disabled?: boolean; onClose(): void; onConfirm(tracks: VideoAudioTrack[], original: VideoCanvasNode): Promise<void> }) {
  const { t, i18n } = useTranslation()
  const numbers = useMemo(() => new Intl.NumberFormat(i18n.language, { useGrouping: false, maximumFractionDigits: 3 }), [i18n.language])
  const [original] = useState(() => structuredClone(node))
  const [tracks, setTracks] = useState(() => structuredClone(node.audioTracks ?? []))
  const [picking, setPicking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<{ key: 'tooMany' | 'saveFailed' | 'locked' | 'changed'; detail?: string }>()
  const dialog = useRef<HTMLElement>(null)
  const invalid = videoAudioDraftError(tracks)
  const blocked = saving || disabled
  useEffect(() => { const opener = document.activeElement as HTMLElement | null; dialog.current?.focus(); return () => { if (opener?.isConnected) opener.focus() } }, [])
  const update = (id: string, patch: Partial<VideoAudioTrack>) => setTracks(current => current.map(track => track.id === id ? { ...track, ...patch } : track))
  const add = (sources: MediaProjectSource[]) => {
    if (blocked) return
    if (tracks.length + sources.length > VIDEO_AUDIO_MAX_TRACKS) { setError({ key: 'tooMany' }); return }
    setTracks(current => [...current, ...sources.filter(source => source.kind === 'audio').map(source => ({ id: crypto.randomUUID(), source: source.source, title: source.title, startMs: original.trimStartMs ?? 0, sourceStartMs: source.sourceStartMs ?? 0, sourceEndMs: source.sourceEndMs ?? source.durationMs, sourceDurationMs: source.sourceDurationMs ?? source.sourceEndMs ?? source.durationMs, volume: 1 }))])
    setError(undefined)
  }
  const save = async () => {
    if (blocked || invalid) return
    setSaving(true)
    setError(undefined)
    try {
      await onConfirm(tracks, original)
    } catch (reason) {
      setError(reason instanceof VideoAudioSaveError ? { key: reason.reason } : { key: 'saveFailed', detail: reason instanceof Error ? reason.message : undefined })
    } finally {
      setSaving(false)
    }
  }
  const feedback = disabled ? 'locked' : invalid || error?.key
  const fieldName = (index: number, key: string) => t('videoEdit.audioTracks.fieldName', { index: index + 1, label: t('videoEdit.audioTracks.' + key) })
  return <div className="video-audio-backdrop" onPointerDown={event => { if (event.target === event.currentTarget && !blocked && !picking) onClose() }}>
    <section ref={dialog} className="video-audio-dialog" role="dialog" aria-modal="true" aria-labelledby="video-audio-title" tabIndex={-1} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => {
      event.stopPropagation()
      if (picking) return
      if (event.key === 'Escape') { event.preventDefault(); if (!saving) onClose() }
      if (event.key === 'Tab') { const targets = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled)')]; const target = event.shiftKey ? targets.at(-1) : targets[0]; if (document.activeElement === (event.shiftKey ? targets[0] : targets.at(-1)) || document.activeElement === dialog.current) { event.preventDefault(); target?.focus() } }
    }}>
      <header><div><h2 id="video-audio-title">{t('videoEdit.audioTracks.title')}</h2><p>{t('videoEdit.audioTracks.hint')}</p></div><button type="button" aria-label={t('videoEdit.audioTracks.close')} disabled={saving} onClick={onClose}>×</button></header>
      <div className="video-audio-body"><div className="video-audio-preview"><VideoNodeContent key={original.source} sessionId={sessionId} designPath={designPath} path={`${designPath}/${original.source}`} node={{ ...original, audioTracks: invalid ? [] : tracks }} /></div>
      <div className="video-audio-tracks">{tracks.length === 0 && <p>{t('videoEdit.audioTracks.empty')}</p>}
        {tracks.map((track, index) => <fieldset key={track.id} disabled={blocked}><legend dir="auto">{track.title || t('videoEdit.audioTracks.untitled', { index: index + 1 })}</legend>
          <VideoAudioField label={t('videoEdit.audioTracks.position')} name={fieldName(index, 'position')} format={numbers} step={0.01}
            min={-(original.trimStartMs ?? 0) / 1000} value={(track.startMs - (original.trimStartMs ?? 0)) / 1000}
            onChange={seconds => update(track.id, { startMs: Math.round(seconds * 1000) + (original.trimStartMs ?? 0) })} />
          <VideoAudioField label={t('videoEdit.audioTracks.inPoint')} name={fieldName(index, 'inPoint')} format={numbers} step={0.01}
            value={track.sourceStartMs / 1000} max={track.sourceDurationMs / 1000} onChange={seconds => update(track.id, { sourceStartMs: Math.round(seconds * 1000) })} />
          <VideoAudioField label={t('videoEdit.audioTracks.outPoint')} name={fieldName(index, 'outPoint')} format={numbers} step={0.01}
            value={track.sourceEndMs / 1000} max={track.sourceDurationMs / 1000} onChange={seconds => update(track.id, { sourceEndMs: Math.round(seconds * 1000) })} />
          <VideoAudioField label={t('videoEdit.audioTracks.volume')} name={fieldName(index, 'volume')} format={numbers} step={1}
            value={track.volume * 100} max={200} onChange={percent => update(track.id, { volume: percent / 100 })} />
          <label className="video-audio-mute"><input type="checkbox" aria-label={fieldName(index, 'mute')} checked={track.muted ?? false} onChange={event => update(track.id, { muted: event.target.checked })} />{t('videoEdit.audioTracks.mute')}</label><button type="button" aria-label={fieldName(index, 'remove')} onClick={() => setTracks(current => current.filter(item => item.id !== track.id))}>{t('videoEdit.audioTracks.remove')}</button>
        </fieldset>)}
        <button type="button" disabled={blocked || tracks.length >= VIDEO_AUDIO_MAX_TRACKS} onClick={() => setPicking(true)}>{t('videoEdit.audioTracks.add')}</button>
      </div></div>
      {feedback && <p className="video-audio-validation" role="alert">{t('videoEdit.audioTracks.' + feedback, { limit: VIDEO_AUDIO_MAX_TRACKS })}{!disabled && error?.detail && <> <bdi>{error.detail}</bdi></>}</p>}
      <footer><button type="button" disabled={saving} onClick={onClose}>{t('common.cancel')}</button><button type="button" disabled={blocked || Boolean(invalid)} onClick={() => void save()}>{t(saving ? 'videoEdit.audioTracks.saving' : 'videoEdit.audioTracks.apply')}</button></footer>
    </section>
    {picking && <MediaProjectMediaDialog sessionId={sessionId} designPath={designPath} node={{ id: node.id, projectKind: 'audio', tracks: [], locked: Boolean(blocked) }} sources={sources.filter(source => source.kind === 'audio')} onClose={() => setPicking(false)} onImport={add} />}
  </div>
}

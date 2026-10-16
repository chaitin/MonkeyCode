import { useEffect, useState } from 'react'
import type { MediaProjectMediaClip } from '@monkeyai/protocol'
import { mediaProjectSpeedData } from './media-project-speed'
import { needsPreparedSpeed, resolveMediaProjectPlaybackSource, type LocalMediaProgress, type PreparedMediaSource } from './media-project-local-media'

export function useMediaProjectProcessedSource(clip: MediaProjectMediaClip, sourceUrl?: string) {
  const signature = JSON.stringify([sourceUrl, clip.sourceStartMs ?? 0, mediaProjectSpeedData(clip).originalDuration, clip.reversed ?? false, needsPreparedSpeed(clip) ? clip.speed : null, clip.speedRamp?.pitchCorrection ?? true])
  const needed = clip.kind !== 'image' && (clip.reversed || needsPreparedSpeed(clip))
  const [result, setResult] = useState<PreparedMediaSource & { signature: string }>()
  const [progress, setProgress] = useState<LocalMediaProgress>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!sourceUrl || !needed) { setError(''); setProgress(undefined); return }
    let disposed = false
    setError(''); setProgress({ stage: 'downloading', progress: 0 })
    void resolveMediaProjectPlaybackSource(clip, sourceUrl, value => { if (!disposed) setProgress(value) }).then(value => { if (!disposed) { setResult({ ...value, signature }); setProgress(undefined) } }, error => { if (!disposed) { setError(error instanceof Error ? error.message : '本地素材处理失败'); setProgress(undefined) } })
    return () => { disposed = true }
    // signature 已包含所有影响本地处理结果的属性，调音量或倍速不重新转码。
  }, [clip, sourceUrl, needed, signature])
  const resolved = needed && result?.signature === signature ? result : undefined
  return { url: needed ? resolved?.url : sourceUrl, trimmed: resolved?.trimmed ?? false, reversed: resolved?.reversed ?? false, retimedSpeed: resolved?.retimedSpeed, progress: needed && !resolved ? progress : undefined, error: needed ? error : '' }
}

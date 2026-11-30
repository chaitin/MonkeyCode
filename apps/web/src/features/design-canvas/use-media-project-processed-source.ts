/**
 * [INPUT]: 接收媒体片段、播放地址及本机倒放或变速结果。
 * [OUTPUT]: 返回有效地址、播放时间映射、进度及按当前窗口语言展示的错误说明。
 * [POS]: 播放器和裁剪面板共用此订阅；迟到的结果不覆盖已切换的片段。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MediaExportError } from '@/shared/media-export-error'
import type { MediaProjectMediaClip } from '@monkeyai/protocol'
import { mediaProjectSpeedData } from './media-project-speed'
import { needsPreparedSpeed, resolveMediaProjectPlaybackSource, type LocalMediaProgress, type PreparedMediaSource } from './media-project-local-media'

export function useMediaProjectProcessedSource(clip: MediaProjectMediaClip, sourceUrl?: string) {
  const { t } = useTranslation()
  const signature = JSON.stringify([sourceUrl, clip.sourceStartMs ?? 0, mediaProjectSpeedData(clip).originalDuration, clip.reversed ?? false, needsPreparedSpeed(clip) ? clip.speed : null, clip.speedRamp?.pitchCorrection ?? true])
  const needed = clip.kind !== 'image' && (clip.reversed || needsPreparedSpeed(clip))
  const [result, setResult] = useState<PreparedMediaSource & { signature: string }>()
  const [progress, setProgress] = useState<LocalMediaProgress>()
  const [error, setError] = useState<Error | string | null>(null)
  useEffect(() => {
    if (!sourceUrl || !needed) { setError(null); setProgress(undefined); return }
    let disposed = false
    setError(null); setProgress({ stage: 'downloading', progress: 0 })
    void resolveMediaProjectPlaybackSource(clip, sourceUrl, value => { if (!disposed) setProgress(value) }).then(value => { if (!disposed) { setResult({ ...value, signature }); setProgress(undefined) } }, cause => { if (!disposed) { setError(cause instanceof Error || typeof cause === 'string' ? cause : ''); setProgress(undefined) } })
    return () => { disposed = true }
    // signature 已包含所有影响本地处理结果的属性，调音量或倍速不重新转码。
  }, [clip, sourceUrl, needed, signature])
  const resolved = needed && result?.signature === signature ? result : undefined
  const detail = error instanceof MediaExportError ? t(error.key, error.values) : error instanceof Error ? error.message : error
  return { url: needed ? resolved?.url : sourceUrl, trimmed: resolved?.trimmed ?? false, reversed: resolved?.reversed ?? false, retimedSpeed: resolved?.retimedSpeed, progress: needed && !resolved ? progress : undefined, error: needed && error !== null ? detail || t('desktopWorkbench.mediaPlayer.prepareFailed') : '' }
}

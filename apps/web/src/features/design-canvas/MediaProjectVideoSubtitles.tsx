/**
 * [INPUT]: 读取片段中的原有字幕、工程播放时钟、字体加载状态和窗口语言。
 * [OUTPUT]: 将当前帧的字幕绘入预览层，并按窗口语言显示字体加载失败原因。
 * [POS]: 视频片段的附带字幕层，与导出共用字幕的像素布局与时间判定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { mediaProjectFontIssue } from './media-project-fonts'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { MediaProjectMediaClip } from '@monkeyai/protocol'
import { drawMediaProjectVideoSubtitles, prepareMediaProjectVideoSubtitles } from './media-project-subtitles'

export function MediaProjectVideoSubtitles({ clip, currentMs, width, height, maxPixels, style }: { clip: MediaProjectMediaClip; currentMs: number; width: number; height: number; maxPixels: number; style: CSSProperties }) {
  const { t } = useTranslation()
  const canvas = useRef<HTMLCanvasElement>(null)
  const [fontRevision, setFontRevision] = useState(0)
  const [error, setError] = useState<ReturnType<typeof mediaProjectFontIssue>>()
  useEffect(() => {
    let disposed = false
    setError(undefined)
    void prepareMediaProjectVideoSubtitles(clip).then(() => { if (!disposed) setFontRevision(value => value + 1) }).catch(error => { if (!disposed) setError(mediaProjectFontIssue(error)) })
    return () => { disposed = true }
  }, [clip.subtitles])
  useEffect(() => {
    const element = canvas.current
    if (!element) return
    const scale = Math.min(1, maxPixels / Math.max(width, height))
    element.width = Math.max(1, Math.round(width * scale))
    element.height = Math.max(1, Math.round(height * scale))
    const ctx = element.getContext('2d')
    if (ctx) drawMediaProjectVideoSubtitles(ctx, clip, currentMs, element.width, element.height)
  }, [clip, currentMs, width, height, maxPixels, fontRevision])
  return <><canvas ref={canvas} className="media-project-player-layer" style={{ ...style, pointerEvents: 'none' }} aria-label={t('subtitleEditor.overlay')} />{error && <span role="alert" className="media-project-render-error">{t('mediaInspector.textStyle.' + error)}</span>}</>
}

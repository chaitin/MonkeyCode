import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { MediaProjectMediaClip } from '@monkeyai/protocol'
import { drawMediaProjectVideoSubtitles, prepareMediaProjectVideoSubtitles } from './media-project-subtitles'

export function MediaProjectVideoSubtitles({ clip, currentMs, width, height, maxPixels, style }: { clip: MediaProjectMediaClip; currentMs: number; width: number; height: number; maxPixels: number; style: CSSProperties }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [fontRevision, setFontRevision] = useState(0)
  const [error, setError] = useState('')
  useEffect(() => {
    let disposed = false
    setError('')
    void prepareMediaProjectVideoSubtitles(clip).then(() => { if (!disposed) setFontRevision(value => value + 1) }).catch(error => { if (!disposed) setError(error instanceof Error ? error.message : '字幕字体加载失败') })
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
  return <><canvas ref={canvas} className="media-project-player-layer" style={{ ...style, pointerEvents: 'none' }} aria-label="视频片段字幕" />{error && <span role="alert" className="media-project-render-error">{error}</span>}</>
}

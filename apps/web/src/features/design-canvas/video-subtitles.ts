/**
 * [INPUT]: 读取视频尺寸、字幕内容、起止时间和画布绘制上下文。
 * [OUTPUT]: 提供字幕草稿初值、保存冲突类型、排版与绘制函数。
 * [POS]: 预览和视频导出共用布局，初始文本由新建操作选择。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { VideoSubtitle } from '@monkeyai/protocol'

export const SUBTITLE_FONTS = ['Arial', 'Song', 'Georgia', 'Helvetica']
export const createVideoSubtitle = (text = '输入字幕'): VideoSubtitle => ({ id: crypto.randomUUID(), text, x: .5, y: .85, fontFamily: 'Arial', fontSize: 48, fontWeight: 600, color: '#ffffff', startMs: 0 })
export class SubtitleSaveError extends Error {
  readonly reason: 'locked' | 'sourceChanged' | 'conflict'
  constructor(reason: SubtitleSaveError['reason']) { super(reason); this.reason = reason }
}
export const subtitleVisible = (subtitle: VideoSubtitle, timeMs: number) => timeMs >= subtitle.startMs && (subtitle.endMs === undefined || timeMs < subtitle.endMs)
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

export function fitSubtitleFrame(width: number, height: number, videoWidth: number, videoHeight: number) {
  const scale = Math.min(width / videoWidth, height / videoHeight)
  const w = videoWidth * scale, h = videoHeight * scale
  return { left: (width - w) / 2, top: (height - h) / 2, width: w, height: h }
}

export function layoutVideoSubtitle(ctx: CanvasRenderingContext2D, subtitle: VideoSubtitle, width: number, height: number) {
  const fontSize = subtitle.fontSize * height / 1080, padding = height * 8 / 1080, lineHeight = fontSize * 1.25
  ctx.font = `${subtitle.fontWeight} ${fontSize}px ${subtitle.fontFamily}`
  const lines: string[] = []
  const maxWidth = Math.max(1, width * .9 - padding * 2)
  for (const paragraph of subtitle.text.replace(/\r\n?/g, '\n').split('\n')) {
    let line = ''
    for (const character of paragraph) {
      if (line && ctx.measureText(line + character).width > maxWidth) { lines.push(line); line = character }
      else line += character
    }
    lines.push(line)
  }
  const boxWidth = Math.min(width, Math.max(fontSize, ...lines.map(line => ctx.measureText(line).width)) + padding * 2)
  const boxHeight = Math.min(height, lines.length * lineHeight + padding * 2)
  const x = clamp(subtitle.x * width - boxWidth / 2, 0, width - boxWidth)
  const y = clamp(subtitle.y * height - boxHeight / 2, 0, height - boxHeight)
  return { x, y, width: boxWidth, height: boxHeight, fontSize, padding, lineHeight, lines }
}

export function drawVideoSubtitle(ctx: CanvasRenderingContext2D, subtitle: VideoSubtitle, width: number, height: number) {
  ctx.save()
  const box = layoutVideoSubtitle(ctx, subtitle, width, height)
  ctx.beginPath(); ctx.rect(box.x, box.y, box.width, box.height); ctx.clip()
  if (subtitle.backgroundColor) { ctx.fillStyle = subtitle.backgroundColor; ctx.fillRect(box.x, box.y, box.width, box.height) }
  ctx.fillStyle = subtitle.color
  ctx.textAlign = 'center'; ctx.textBaseline = 'top'
  ctx.shadowColor = 'rgba(0,0,0,.8)'; ctx.shadowBlur = box.fontSize / 12; ctx.shadowOffsetY = box.fontSize / 24
  box.lines.forEach((line, index) => ctx.fillText(line, box.x + box.width / 2, box.y + box.padding + index * box.lineHeight))
  ctx.restore()
  return box
}

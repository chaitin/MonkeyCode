import type { CSSProperties } from 'react'
import type { MediaProjectTextStyle, MediaProjectTransform } from '@monkeyai/protocol'

export const DEFAULT_MEDIA_PROJECT_TRANSFORM: MediaProjectTransform = {
  x: .5, y: .5, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, fitMode: 'contain',
}

// MiniMax Design 3.0.21：fi / x0。中心偏移比例转换为本工程的中心点比例。
export const MEDIA_PROJECT_PIP_PRESETS = [
  { id: 'top-left', label: '左上', group: '角落位置', x: -.35, y: -.35, scaleX: .3, scaleY: .3 },
  { id: 'top-right', label: '右上', group: '角落位置', x: .35, y: -.35, scaleX: .3, scaleY: .3 },
  { id: 'bottom-left', label: '左下', group: '角落位置', x: -.35, y: .35, scaleX: .3, scaleY: .3 },
  { id: 'bottom-right', label: '右下', group: '角落位置', x: .35, y: .35, scaleX: .3, scaleY: .3 },
  { id: 'split-left', label: '左半屏', group: '分屏', x: -.25, y: 0, scaleX: .5, scaleY: 1 },
  { id: 'split-right', label: '右半屏', group: '分屏', x: .25, y: 0, scaleX: .5, scaleY: 1 },
  { id: 'split-top', label: '上半屏', group: '分屏', x: 0, y: -.25, scaleX: 1, scaleY: .5 },
  { id: 'split-bottom', label: '下半屏', group: '分屏', x: 0, y: .25, scaleX: 1, scaleY: .5 },
  { id: 'center-small', label: '居中小', group: '居中与全屏', x: 0, y: 0, scaleX: .5, scaleY: .5 },
  { id: 'center-medium', label: '居中中', group: '居中与全屏', x: 0, y: 0, scaleX: .7, scaleY: .7 },
  { id: 'fullscreen', label: '全屏', group: '居中与全屏', x: 0, y: 0, scaleX: 1, scaleY: 1 },
] as const

export function mediaProjectPipPreset(transform: MediaProjectTransform, id: string): MediaProjectTransform {
  const preset = MEDIA_PROJECT_PIP_PRESETS.find(item => item.id === id)
  return preset ? { ...transform, x: .5 + preset.x, y: .5 + preset.y, scaleX: preset.scaleX, scaleY: preset.scaleY } : transform
}

export function mediaProjectActivePipPreset(transform: MediaProjectTransform): string | undefined {
  return MEDIA_PROJECT_PIP_PRESETS.find(item => Math.abs(transform.x - .5 - item.x) < .05 && Math.abs(transform.y - .5 - item.y) < .05 && Math.abs(transform.scaleX - item.scaleX) < .05 && Math.abs(transform.scaleY - item.scaleY) < .05)?.id
}

/** 原版 hb 按完整素材算适配尺寸；cover 只在最终舞台边界裁切，不能先裁掉可移动的像素。 */
export function mediaProjectVisualLayout(sourceWidth: number, sourceHeight: number, width: number, height: number, transform = DEFAULT_MEDIA_PROJECT_TRANSFORM) {
  const crop = transform.crop ?? { x: 0, y: 0, width: 1, height: 1 }
  const croppedWidth = sourceWidth * crop.width, croppedHeight = sourceHeight * crop.height
  const fit = transform.fitMode === 'cover' ? Math.max(width / croppedWidth, height / croppedHeight) : Math.min(width / croppedWidth, height / croppedHeight)
  return {
    sourceX: sourceWidth * crop.x, sourceY: sourceHeight * crop.y, sourceWidth: croppedWidth, sourceHeight: croppedHeight,
    width: transform.fitMode === 'stretch' ? width : croppedWidth * fit,
    height: transform.fitMode === 'stretch' ? height : croppedHeight * fit,
    x: width * transform.x, y: height * transform.y,
  }
}

export function mediaProjectAlignment(transform: MediaProjectTransform, source: { width: number; height: number }, project: { width: number; height: number }, alignment: 'left' | 'center-x' | 'right' | 'top' | 'center-y' | 'bottom'): Partial<MediaProjectTransform> {
  const layout = mediaProjectVisualLayout(source.width, source.height, project.width, project.height, transform)
  // 与 hb 一样按适配尺寸和独立缩放对齐，不把旋转后的包围盒当作素材尺寸。
  const halfWidth = layout.width * transform.scaleX / 2, halfHeight = layout.height * transform.scaleY / 2
  if (alignment === 'center-x') return { x: .5 }
  if (alignment === 'center-y') return { y: .5 }
  if (alignment === 'left') return { x: halfWidth / project.width }
  if (alignment === 'right') return { x: 1 - halfWidth / project.width }
  if (alignment === 'top') return { y: halfHeight / project.height }
  return { y: 1 - halfHeight / project.height }
}

export function mediaProjectTextAppearance(style: MediaProjectTextStyle, scale = 1): CSSProperties {
  const shadow = style.shadowColor !== undefined || style.shadowBlur || style.shadowOffsetX || style.shadowOffsetY
  return {
    fontStyle: style.fontStyle ?? 'normal', textDecoration: style.textDecoration ?? 'none',
    textDecorationThickness: '.05em', textUnderlineOffset: '.1em', textDecorationSkipInk: 'none',
    WebkitTextStrokeWidth: (style.strokeWidth ?? 0) * scale, WebkitTextStrokeColor: style.strokeColor ?? '#000000', paintOrder: 'stroke fill',
    textShadow: shadow ? `${(style.shadowOffsetX ?? 0) * scale}px ${(style.shadowOffsetY ?? 0) * scale}px ${(style.shadowBlur ?? 0) * scale}px ${style.shadowColor ?? '#000000'}` : undefined,
    transform: style.scaleX !== undefined || style.scaleY !== undefined ? `scale(${style.scaleX ?? 1}, ${style.scaleY ?? 1})` : undefined,
  }
}

export function mediaProjectVisualTransform(transform = DEFAULT_MEDIA_PROJECT_TRANSFORM) {
  return `translate(${(transform.x - .5) * 100}%, ${(transform.y - .5) * 100}%) rotate(${transform.rotation}deg) scale(${transform.scaleX}, ${transform.scaleY})`
}

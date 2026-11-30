/**
 * [INPUT]: 读取媒体工程的归一化 RGB 通道。
 * [OUTPUT]: 提供色键默认值、四种预设与十六进制颜色转换。
 * [POS]: 效果检查器用稳定标识显示颜色，片段仅保存色键参数。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { MediaProjectChromaKey } from '@monkeyai/protocol'

export const DEFAULT_MEDIA_PROJECT_CHROMA_KEY: MediaProjectChromaKey = { enabled: false, keyColor: { r: 0, g: 1, b: 0 }, tolerance: .3, edgeSoftness: .1, spillSuppression: .5 }
export const MEDIA_PROJECT_KEY_COLORS = [
  { id: 'green', keyColor: { r: 0, g: 1, b: 0 } }, { id: 'blue', keyColor: { r: 0, g: 0, b: 1 } },
  { id: 'magenta', keyColor: { r: 1, g: 0, b: 1 } }, { id: 'cyan', keyColor: { r: 0, g: 1, b: 1 } },
] as const
export function mediaProjectKeyHex(color: MediaProjectChromaKey['keyColor']): string {
  return `#${[color.r, color.g, color.b].map(value => Math.round(value * 255).toString(16).padStart(2, '0')).join('')}`
}
export function mediaProjectKeyColor(hex: string): MediaProjectChromaKey['keyColor'] {
  return { r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255 }
}

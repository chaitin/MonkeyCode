import type { MediaProjectChromaKey } from '@monkeyai/protocol'

export const DEFAULT_MEDIA_PROJECT_CHROMA_KEY: MediaProjectChromaKey = { enabled: false, keyColor: { r: 0, g: 1, b: 0 }, tolerance: .3, edgeSoftness: .1, spillSuppression: .5 }
export const MEDIA_PROJECT_KEY_COLORS = [
  { label: '绿色', keyColor: { r: 0, g: 1, b: 0 } }, { label: '蓝色', keyColor: { r: 0, g: 0, b: 1 } },
  { label: '洋红', keyColor: { r: 1, g: 0, b: 1 } }, { label: '青色', keyColor: { r: 0, g: 1, b: 1 } },
] as const
export function mediaProjectKeyHex(color: MediaProjectChromaKey['keyColor']): string {
  return `#${[color.r, color.g, color.b].map(value => Math.round(value * 255).toString(16).padStart(2, '0')).join('')}`
}
export function mediaProjectKeyColor(hex: string): MediaProjectChromaKey['keyColor'] {
  return { r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255 }
}

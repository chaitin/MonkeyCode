import { MEDIA_PROJECT_BLEND_MODES, type MediaProjectBlendMode, type MediaProjectClip } from '@monkeyai/protocol'

// MiniMax Design 3.0.21：Cg / Sg / Ib，仅开放原版实际列出的12种模式。
const labels: Record<MediaProjectBlendMode, string> = {
  normal: 'Normal', multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay', darken: 'Darken', lighten: 'Lighten',
  'color-dodge': 'Color Dodge', 'color-burn': 'Color Burn', 'hard-light': 'Hard Light', 'soft-light': 'Soft Light', difference: 'Difference', exclusion: 'Exclusion',
}
export const MEDIA_PROJECT_BLEND_OPTIONS = MEDIA_PROJECT_BLEND_MODES.map(value => ({ value, label: labels[value] }))
export function mediaProjectBlend(clip: MediaProjectClip) {
  const mode = clip.blendMode ?? 'normal'
  return { mode, opacity: (clip.blendOpacity ?? 100) / 100, operation: mode === 'normal' ? 'source-over' as const : mode }
}
export function hasMediaProjectBlend(clip: MediaProjectClip): boolean {
  return clip.blendMode !== undefined && clip.blendMode !== 'normal' || clip.blendOpacity !== undefined && clip.blendOpacity !== 100
}

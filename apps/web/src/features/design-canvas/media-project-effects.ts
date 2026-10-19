import { MEDIA_PROJECT_EFFECT_PARAMETERS, type MediaProjectClip, type MediaProjectChromaKey, type MediaProjectMask, type MediaProjectEffect, type MediaProjectEffectKind, type MediaProjectEffectParameter, type MediaProjectMediaClip, type MediaProjectTrack, type VideoColorGrading } from '@monkeyai/protocol'
import { COLOR_GROUPS, DEFAULT_COLOR_GRADING, hasColorGrading } from './color-grading'
import type { MediaProjectEffectUniforms } from './color-grading-renderer'

export interface MediaProjectEffectEntry {
  kind: MediaProjectEffectKind
  label: string
  description: string
  /** 缩略图里用作背景的两色渐变，让卡片在没有真实帧时也能表达效果方向。 */
  swatch: [string, string]
}

export interface MediaProjectEffectGroup {
  title: string
  description: string
  effects: MediaProjectEffectEntry[]
}

export const MEDIA_PROJECT_EFFECT_GROUPS: MediaProjectEffectGroup[] = [
  { title: '基础', description: '画面明暗与色彩', effects: [
    { kind: 'brightness', label: '亮度', description: '整体提亮或压暗画面', swatch: ['#2b2f36', '#e8eef7'] },
    { kind: 'contrast', label: '对比度', description: '增强明暗层次', swatch: ['#101318', '#f4f6fa'] },
    { kind: 'saturation', label: '饱和度', description: '增减色彩浓度', swatch: ['#6b7280', '#e05b7a'] },
    { kind: 'warm', label: '暖色', description: '偏暖的阳光色调', swatch: ['#f0a35e', '#f6d9a8'] },
    { kind: 'cool', label: '冷色', description: '偏冷的清透色调', swatch: ['#5aa6d8', '#bfe3f2'] },
  ] },
  { title: '风格', description: '整体色调倾向', effects: [
    { kind: 'vintage', label: '复古', description: '褪色胶片质感', swatch: ['#8a6f52', '#d9c9a8'] },
    { kind: 'mono', label: '黑白', description: '去掉全部色彩', swatch: ['#1a1a1a', '#ededed'] },
    { kind: 'invert', label: '反转', description: '颜色整体取反', swatch: ['#0f0f0f', '#f2f2f2'] },
  ] },
  { title: '模糊与锐化', description: '清晰度与质感', effects: [
    { kind: 'blur', label: '模糊', description: '柔化画面细节', swatch: ['#4d5560', '#aab4c2'] },
    { kind: 'sharpen', label: '锐化', description: '强化边缘细节', swatch: ['#3d4450', '#cfd6e0'] },
    { kind: 'grain', label: '颗粒', description: '叠加胶片颗粒', swatch: ['#2a2a2a', '#9a9a9a'] },
    { kind: 'vignette', label: '暗角', description: '四周压暗突出主体', swatch: ['#0b0d11', '#4a5260'] },
    { kind: 'glow', label: '辉光', description: '亮部溢出柔光', swatch: ['#ffd9a0', '#fff6e2'] },
  ] },
  { title: '动态模糊', description: '运动拖影', effects: [
    { kind: 'motion-blur', label: '运动模糊', description: '模拟快门拖影', swatch: ['#232a35', '#7f8ea3'] },
    { kind: 'radial-blur', label: '径向模糊', description: '由中心向外拖影', swatch: ['#2d3340', '#93a2b8'] },
  ] },
  { title: '光效', description: '镜头与投影', effects: [
    { kind: 'chromatic', label: '色差', description: '红蓝通道偏移', swatch: ['#ff5d73', '#5db4ff'] },
    { kind: 'shadow', label: '投影', description: '为透明区域添加投影', swatch: ['#111318', '#6b7484'] },
  ] },
]

export const MEDIA_PROJECT_EFFECTS = MEDIA_PROJECT_EFFECT_GROUPS.flatMap(group => group.effects)
export const MEDIA_PROJECT_EFFECT_DEFAULT_INTENSITY = 0.5
export const MEDIA_PROJECT_EFFECT_DRAG_TYPE = 'application/x-monkeyai-media-effect'

export function isMediaProjectEffectKind(value: string): value is MediaProjectEffectKind {
  return MEDIA_PROJECT_EFFECTS.some(item => item.kind === value)
}

export function applyMediaProjectEffect(effects: MediaProjectEffect[] | undefined, kind: MediaProjectEffectKind): MediaProjectEffect[] {
  return effects?.some(item => item.kind === kind) ? effects : toggleMediaProjectEffect(effects, kind)
}

export function mediaProjectEffectDropTarget(track: MediaProjectTrack, atMs: number): MediaProjectMediaClip | undefined {
  if (track.locked || track.kind !== 'video') return undefined
  return track.clips.find((clip): clip is MediaProjectMediaClip => (clip.kind === 'video' || clip.kind === 'image') && atMs >= clip.startMs && atMs < clip.startMs + clip.durationMs)
}

export function applyMediaProjectEffectToClip(tracks: MediaProjectTrack[], trackId: string, clipId: string, kind: MediaProjectEffectKind): MediaProjectTrack[] {
  const targetTrack = tracks.find(track => track.id === trackId && track.kind === 'video' && !track.locked)
  const target = targetTrack?.clips.find((clip): clip is MediaProjectMediaClip => clip.id === clipId && (clip.kind === 'video' || clip.kind === 'image'))
  if (!target || target.effects?.some(effect => effect.kind === kind)) return tracks
  return tracks.map(track => track !== targetTrack ? track : {
    ...track, clips: track.clips.map(clip => clip !== target ? clip : { ...target, effects: applyMediaProjectEffect(target.effects, kind) }),
  })
}

export function mediaProjectEffectPreviewClip(tracks: MediaProjectTrack[], selected?: MediaProjectClip): MediaProjectMediaClip | undefined {
  if (selected?.kind === 'video' || selected?.kind === 'image') return selected
  for (const track of tracks) {
    const clip = track.clips.find((item): item is MediaProjectMediaClip => item.kind === 'video' || item.kind === 'image')
    if (clip) return clip
  }
  return undefined
}

export function mediaProjectEffectPreviewTime(clip: Pick<MediaProjectMediaClip, 'sourceStartMs' | 'durationMs'>): number {
  return Math.max(0, clip.sourceStartMs ?? 0) + Math.min(100, Math.max(0, clip.durationMs / 2))
}

export function mediaProjectEffectPreviewProgress(elapsedMs: number): number {
  const progress = Math.max(0, elapsedMs) % 1800 / 1800
  return progress < .5 ? progress * 2 : (1 - progress) * 2
}

const effect = (kind: MediaProjectEffectKind, intensity: number): MediaProjectEffect => ({ kind, intensity })

export function toggleMediaProjectEffect(effects: MediaProjectEffect[] | undefined, kind: MediaProjectEffectKind): MediaProjectEffect[] {
  const current = effects ?? []
  const next = current.some(item => item.kind === kind) ? current.filter(item => item.kind !== kind) : [...current, effect(kind, MEDIA_PROJECT_EFFECT_DEFAULT_INTENSITY)]
  // 固定按目录顺序排列，效果链的先后不会因点击顺序而变。
  return MEDIA_PROJECT_EFFECTS.filter(entry => next.some(item => item.kind === entry.kind)).map(entry => next.find(item => item.kind === entry.kind)!)
}

export function setMediaProjectEffectIntensity(effects: MediaProjectEffect[], kind: MediaProjectEffectKind, intensity: number): MediaProjectEffect[] {
  return effects.map(item => item.kind === kind ? { ...item, intensity: Math.max(0, Math.min(1, intensity)) } : item)
}

export function setMediaProjectEffectParameter(effects: MediaProjectEffect[], kind: MediaProjectEffectKind, parameter: MediaProjectEffectParameter, value: number): MediaProjectEffect[] {
  const definitions = MEDIA_PROJECT_EFFECT_PARAMETERS[kind]
  const definition = definitions[parameter]
  if (!Object.hasOwn(definitions, parameter) || !definition || !Number.isFinite(value)) return effects
  return effects.map(item => item.kind === kind ? {
    ...item,
    params: { ...Object.fromEntries(Object.entries(definitions).map(([key, range]) => [key, range.default])), ...item.params, [parameter]: Math.max(definition.min, Math.min(definition.max, value)) },
  } : item)
}

/**
 * 效果链按固定顺序叠加成一个调色参数对象。着色器里卷积类效果（锐化/模糊/清晰度）
 * 无法叠加多次，所以同类效果只取第一个，不与用户可见的强度滑块冲突。
 */
export function mediaProjectEffectGrading(effects: MediaProjectEffect[] | undefined, colorGrading?: VideoColorGrading, chromaKey?: MediaProjectChromaKey): { grading: VideoColorGrading; extras: MediaProjectEffectUniforms } {
  const grading: VideoColorGrading = { ...DEFAULT_COLOR_GRADING }
  const extras: MediaProjectEffectUniforms = {}
  if (chromaKey?.enabled) Object.assign(extras, { fxKeyEnabled: 1, fxKeyR: chromaKey.keyColor.r, fxKeyG: chromaKey.keyColor.g, fxKeyB: chromaKey.keyColor.b, fxKeyTolerance: chromaKey.tolerance, fxKeySoftness: chromaKey.edgeSoftness, fxKeySpill: chromaKey.spillSuppression })
  let mono = 0
  for (const item of effects ?? []) {
    if (item.enabled === false) continue
    const value = Math.max(0, Math.min(1, item.intensity)) * 100
    const p = (key: MediaProjectEffectParameter) => item.params?.[key] ?? MEDIA_PROJECT_EFFECT_PARAMETERS[item.kind][key]!.default
    switch (item.kind) {
      case 'brightness': grading.brightness = value * p('value') / 100; break
      case 'contrast': grading.contrast = value * (p('value') - 100) / 100; break
      case 'saturation': grading.saturation = value * (p('value') - 100) / 100; break
      case 'warm': grading.temperature = value; break
      case 'cool': grading.temperature = -value; break
      case 'vintage': grading.temperature = value * 0.5; grading.tint = value * 0.4; grading.saturation = -value * 0.35; grading.blacks = value * 0.3; break
      case 'mono': mono = Math.max(mono, value / 100); break
      case 'invert': extras.fxInvert = Math.max(0, Math.min(1, item.intensity)); break
      case 'blur': grading.blur = value; break
      case 'sharpen': grading.sharpen = value; break
      case 'grain': grading.grain = value * p('amount') / 100; break
      case 'vignette': grading.vignette = value * p('amount') / 100; break
      case 'glow': grading.bloom = value; break
      case 'motion-blur': extras.fxMotionBlur = Math.max(0, Math.min(1, item.intensity)); break
      case 'radial-blur': extras.fxRadialBlur = Math.max(0, Math.min(1, item.intensity)); break
      case 'chromatic': extras.fxChromatic = Math.max(0, Math.min(1, item.intensity)); break
      case 'shadow': extras.fxShadow = Math.max(0, Math.min(1, item.intensity)); break
    }
    if (item.params) {
      switch (item.kind) {
        case 'blur': extras.fxBlurRadius = p('radius'); break
        case 'sharpen': extras.fxSharpenRadius = p('radius'); extras.fxSharpenGain = p('amount') / 100; break
        case 'grain': extras.fxGrainSize = p('size'); break
        case 'vignette': extras.fxVignetteMidpoint = p('midpoint') / 200; extras.fxVignetteFeather = p('feather') / 100; break
        case 'glow': extras.fxGlowRadius = p('radius'); extras.fxGlowGain = p('amount') / 100; break
        case 'motion-blur': extras.fxMotionAngle = p('angle') * Math.PI / 180; extras.fxMotionDistance = p('distance'); break
        case 'radial-blur': extras.fxRadialBlur = (extras.fxRadialBlur ?? 0) * p('amount') / 100; extras.fxRadialCenterX = p('centerX') / 100; extras.fxRadialCenterY = p('centerY') / 100; break
        case 'chromatic': extras.fxChromaticAmount = p('amount'); extras.fxChromaticAngle = p('angle') * Math.PI / 180; break
        case 'shadow': extras.fxShadowCustom = 1; extras.fxShadowX = p('offsetX'); extras.fxShadowY = p('offsetY'); extras.fxShadowBlur = p('blur'); extras.fxShadowOpacity = p('opacity') / 100; break
      }
    }
  }
  if (colorGrading) {
    for (const group of COLOR_GROUPS) for (const control of group.controls) grading[control.key] = Math.max(control.min, Math.min(100, grading[control.key] + colorGrading[control.key]))
    grading.lutIntensity = colorGrading.lutIntensity
    if (colorGrading.lut) grading.lut = colorGrading.lut
  }
  // 最后按强度向黑白插值：0 保持原色，1 完全去色，且不被其他饱和度调整抵消。
  if (mono) grading.saturation = grading.saturation * (1 - mono) - 100 * mono
  return { grading, extras }
}

/** 只判断是否需要走 GPU 通道，避免无效果的片段白白付出一次上传开销。 */
export function hasMediaProjectEffects(effects: MediaProjectEffect[] | undefined, colorGrading?: VideoColorGrading, chromaKey?: MediaProjectChromaKey, masks?: MediaProjectMask[]): boolean {
  return Boolean(masks?.length) || Boolean(chromaKey?.enabled) || Boolean(effects?.some(item => item.enabled !== false && item.intensity > 0)) || hasColorGrading(colorGrading)
}

import type { VideoColorGrading, VideoColorLut } from '@monkeyai/protocol'

export type ColorParameter = Exclude<keyof VideoColorGrading, 'lut'>
export const COLOR_GROUPS: Array<{ title: string; controls: Array<{ key: ColorParameter; label: string; min: number }> }> = [
  { title: '颜色', controls: [
    { key: 'vibrance', label: '自然饱和度', min: -100 }, { key: 'saturation', label: '饱和度', min: -100 },
    { key: 'temperature', label: '色温', min: -100 }, { key: 'tint', label: '色调', min: -100 }, { key: 'hue', label: '色相', min: -100 },
  ] },
  { title: '光亮', controls: [
    { key: 'brightness', label: '亮度', min: -100 }, { key: 'exposure', label: '曝光', min: -100 }, { key: 'contrast', label: '对比度', min: -100 },
    { key: 'blacks', label: '黑色', min: -100 }, { key: 'whites', label: '白色', min: -100 }, { key: 'highlights', label: '高光', min: -100 }, { key: 'shadows', label: '暗调', min: -100 },
  ] },
  { title: '细节', controls: [
    { key: 'sharpen', label: '锐化', min: 0 }, { key: 'clarity', label: '清晰度', min: -100 }, { key: 'smooth', label: '平滑', min: 0 },
    { key: 'blur', label: '模糊', min: 0 }, { key: 'grain', label: '颗粒', min: 0 },
  ] },
  { title: '场景', controls: [
    { key: 'vignette', label: '暗角', min: -100 }, { key: 'atmosphere', label: '氛围美化', min: 0 }, { key: 'bloom', label: '泛光', min: 0 }, { key: 'dehaze', label: '除雾', min: 0 },
  ] },
]
export const DEFAULT_COLOR_GRADING: VideoColorGrading = {
  lutIntensity: 100, vibrance: 0, saturation: 0, temperature: 0, tint: 0, hue: 0,
  brightness: 0, exposure: 0, contrast: 0, blacks: 0, whites: 0, highlights: 0, shadows: 0,
  sharpen: 0, clarity: 0, smooth: 0, blur: 0, grain: 0, vignette: 0, atmosphere: 0, bloom: 0, dehaze: 0,
}

export function hasColorGrading(value?: VideoColorGrading | null): boolean {
  return Boolean(value && (value.lut && value.lutIntensity > 0 || COLOR_GROUPS.some(group => group.controls.some(control => value[control.key] !== 0))))
}

export const LUT_PRESETS = [
  '人像·暖调', '人像·柔光', '风光·鲜艳', '自然·胶片', '旅拍·明亮',
  '经典·黑白', '现代·黑白', '杂志风', '柔光·黑白', '复古拍立得',
] as const

const clamp01 = (value: number) => Math.min(1, Math.max(0, value))
const luma = (r: number, g: number, b: number) => r * 0.2126 + g * 0.7152 + b * 0.0722

/** 在单位 RGB 上做抬黑、对比、伽马、肩部压缩和冷暖，供内置预设采样成 .cube 顺序的 3D LUT。 */
function grade(r: number, g: number, b: number, options: { lift?: number; contrast?: number; gamma?: number; saturation?: number; temperature?: number; tint?: number; shoulder?: number }): [number, number, number] {
  const curve = (value: number) => {
    let next = value * (1 - (options.lift ?? 0)) + (options.lift ?? 0)
    next = (next - 0.5) * (options.contrast ?? 1) + 0.5
    next = Math.pow(Math.max(next, 0), options.gamma ?? 1)
    const shoulder = options.shoulder ?? 0
    if (shoulder > 0) next -= shoulder * (Math.max(next - 0.62, 0) ** 2)
    return next
  }
  let rr = curve(r), gg = curve(g), bb = curve(b)
  const temperature = options.temperature ?? 0, tint = options.tint ?? 0
  rr *= 1 + temperature
  bb *= 1 - temperature
  rr += tint
  gg -= tint
  bb += tint
  const y = luma(rr, gg, bb), saturation = options.saturation ?? 1
  return [clamp01(y + (rr - y) * saturation), clamp01(y + (gg - y) * saturation), clamp01(y + (bb - y) * saturation)]
}

function monochrome(r: number, g: number, b: number, options: Parameters<typeof grade>[3]): [number, number, number] {
  const y = luma(r, g, b)
  const [value] = grade(y, y, y, options)
  return [value, value, value]
}

const PRESET_MAPS: Record<(typeof LUT_PRESETS)[number], (r: number, g: number, b: number) => [number, number, number]> = {
  '人像·暖调': (r, g, b) => grade(r, g, b, { lift: 0.03, contrast: 1.06, gamma: 0.96, saturation: 1.06, temperature: 0.08, tint: 0.015 }),
  '人像·柔光': (r, g, b) => grade(r, g, b, { lift: 0.08, contrast: 0.88, gamma: 0.9, saturation: 0.9, temperature: 0.04, shoulder: 0.35 }),
  '风光·鲜艳': (r, g, b) => {
    const [rr, gg, bb] = grade(r, g, b, { contrast: 1.14, saturation: 1.38, temperature: -0.02 })
    return [rr, clamp01(gg * 1.04), clamp01(bb * 1.03)]
  },
  '自然·胶片': (r, g, b) => {
    const y = luma(r, g, b)
    const [rr, gg, bb] = grade(r, g, b, { lift: 0.07, contrast: 0.96, saturation: 0.88, shoulder: 0.45 })
    return [clamp01(rr + 0.04 * (1 - y) - 0.02 * y), gg, clamp01(bb - 0.03 * (1 - y) + 0.03 * y)]
  },
  '旅拍·明亮': (r, g, b) => grade(r, g, b, { lift: 0.05, contrast: 1.04, gamma: 0.82, saturation: 1.12, temperature: 0.05, shoulder: 0.25 }),
  '经典·黑白': (r, g, b) => monochrome(r, g, b, { contrast: 1.16, gamma: 1.02 }),
  '现代·黑白': (r, g, b) => monochrome(r, g, b, { contrast: 1.42, gamma: 0.96 }),
  '杂志风': (r, g, b) => grade(r, g, b, { contrast: 1.2, saturation: 0.78, temperature: -0.06, tint: -0.01 }),
  '柔光·黑白': (r, g, b) => monochrome(r, g, b, { lift: 0.1, contrast: 0.82, gamma: 0.92, shoulder: 0.3 }),
  '复古拍立得': (r, g, b) => grade(r, g, b, { lift: 0.12, contrast: 0.9, gamma: 0.94, saturation: 0.62, temperature: 0.12, tint: 0.02, shoulder: 0.55 }),
}

const presetCache = new Map<string, VideoColorLut>()

export function presetLut(name: string): VideoColorLut | undefined {
  const map = PRESET_MAPS[name as (typeof LUT_PRESETS)[number]]
  if (!map) return undefined
  const cached = presetCache.get(name)
  if (cached) return { ...cached, domainMin: [...cached.domainMin], domainMax: [...cached.domainMax], data: cached.data.slice() }
  const size = 17
  const data: number[] = []
  for (let blue = 0; blue < size; blue++) for (let green = 0; green < size; green++) for (let red = 0; red < size; red++) {
    data.push(...map(red / (size - 1), green / (size - 1), blue / (size - 1)))
  }
  const lut: VideoColorLut = { name, size, domainMin: [0, 0, 0], domainMax: [1, 1, 1], data }
  presetCache.set(name, lut)
  return { ...lut, domainMin: [...lut.domainMin], domainMax: [...lut.domainMax], data: lut.data.slice() }
}

export function parseCubeLut(text: string, filename: string): VideoColorLut {
  if (text.length > 12 * 1024 * 1024) throw new Error('LUT 文件不能超过 12 MB')
  let size = 0, name = filename.replace(/\.cube$/i, '')
  let domainMin: [number, number, number] = [0, 0, 0], domainMax: [number, number, number] = [1, 1, 1]
  const data: number[] = []
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim()
    if (!line) continue
    const [keyword, ...parts] = line.split(/\s+/)
    if (keyword === 'TITLE') { name = line.slice(5).trim().replace(/^"|"$/g, '') || name; continue }
    if (keyword === 'LUT_3D_SIZE') {
      if (size || parts.length !== 1) throw new Error('LUT 尺寸声明无效')
      size = Number(parts[0])
      if (!Number.isInteger(size) || size < 2 || size > 64) throw new Error('仅支持尺寸 2–64 的 3D .cube LUT')
      continue
    }
    if (keyword === 'DOMAIN_MIN' || keyword === 'DOMAIN_MAX') {
      const values = parts.map(Number)
      if (values.length !== 3 || values.some(value => !Number.isFinite(value))) throw new Error('LUT 输入范围无效')
      if (keyword === 'DOMAIN_MIN') domainMin = values as [number, number, number]
      else domainMax = values as [number, number, number]
      continue
    }
    if (!size || data.length >= size ** 3 * 3) throw new Error('仅支持单个 3D .cube LUT，数据或声明无效')
    const values = [keyword, ...parts].map(Number)
    if (values.length !== 3 || values.some(value => !Number.isFinite(value) || Math.abs(value) > 16)) throw new Error('LUT 色彩数据无效')
    data.push(...values)
  }
  if (!size || data.length !== size ** 3 * 3) throw new Error('LUT 色彩数据数量与尺寸不匹配')
  if (domainMin.some((value, index) => Math.abs(value) > 16 || Math.abs(domainMax[index]!) > 16 || value >= domainMax[index]!)) throw new Error('LUT 输入范围无效')
  return { name: name.slice(0, 200), size, domainMin, domainMax, data }
}

/**
 * [INPUT]: 不可信的设备级背景偏好。
 * [OUTPUT]: 自定义背景契约、25% 浓度/3px 模糊默认参数和前端/宿主共用的校验；不包含默认图片。
 * [POS]: 只允许有大小上限的内嵌位图，禁止远程地址与 SVG。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export const BACKGROUND_IMAGE_MAX_LENGTH = 1_400_000
export const DEFAULT_BACKGROUND_OPTIONS = { opacity: 25, blur: 3, x: 50, y: 50 } as const

export interface CustomBackground {
  image: string
  opacity: number
  blur: number
  x: number
  y: number
}

export function isCustomBackground(value: unknown): value is CustomBackground | null {
  if (value === null) return true
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entry = value as Record<string, unknown>
  const bounded = (key: string, max: number) => typeof entry[key] === 'number' && Number.isFinite(entry[key]) && (entry[key] as number) >= 0 && (entry[key] as number) <= max
  return Object.keys(entry).length === 5 &&
    typeof entry.image === 'string' && entry.image.length <= BACKGROUND_IMAGE_MAX_LENGTH &&
    /^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(entry.image) &&
    bounded('opacity', 40) && bounded('blur', 20) && bounded('x', 100) && bounded('y', 100)
}

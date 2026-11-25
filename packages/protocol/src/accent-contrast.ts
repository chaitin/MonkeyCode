/** 共享 sRGB 对比度计算；不依赖 DOM 或原生渲染器。 */
export type RGB = [number, number, number]

export function rgb(hex: string): RGB {
  return [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16)) as RGB
}

export function hex(color: RGB): string {
  return `#${color.map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('')}`
}

export function mix(color: RGB, target: RGB, amount: number): RGB {
  return color.map((channel, index) => channel + (target[index]! - channel) * amount) as RGB
}

function luminance(color: RGB): number {
  const linear = color.map(channel => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722
}

// 在 sRGB 范围内朝黑/白微调，原色已可读时保持不变。
export function readable(color: RGB, target: RGB, background: RGB, ratio: number): RGB {
  const bg = luminance(background)
  for (let step = 0; step <= 100; step++) {
    const candidate = mix(color, target, step / 100).map(Math.round) as RGB
    const value = luminance(candidate)
    if ((Math.max(value, bg) + 0.05) / (Math.min(value, bg) + 0.05) >= ratio) return candidate
  }
  return target
}

export const WHITE: RGB = [255, 255, 255]
const INK: RGB = [26, 26, 26]
export const BLACK: RGB = [0, 0, 0]

export function contrast(color: RGB, other: RGB): number {
  const left = luminance(color)
  const right = luminance(other)
  return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05)
}

// 先换字色，不为迁就白字把浅色混成灰色。
export function readableFill(picked: RGB, ratio: number): { fill: RGB; foreground: RGB } {
  const onWhite = contrast(picked, WHITE)
  const onInk = contrast(picked, INK)
  let fill = picked
  let foreground = INK
  if (onWhite >= ratio && onWhite >= onInk) foreground = WHITE
  else if (onInk >= ratio) foreground = INK
  else if (onWhite >= onInk) {
    foreground = WHITE
    fill = readable(picked, BLACK, WHITE, ratio)
  } else {
    foreground = INK
    fill = readable(picked, WHITE, INK, ratio)
  }
  return { fill, foreground }
}

/** 保留可读的原色，必要时微调按钮填充；返回必须一起使用的底色和字色。 */
export function accentButtonColors(value: string) {
  const { fill, foreground } = readableFill(rgb(value), 5)
  return { fill: hex(fill), foreground: hex(foreground) }
}

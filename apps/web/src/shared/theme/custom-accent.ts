/**
 * [INPUT]: 依赖六位十六进制色号和解析后的明暗状态。
 * [OUTPUT]: 生成自定义主题色的填充、悬停、文字和焦点变量。按钮与用户气泡优先保留所选原色，按对比度翻转字色，只有两种字色都不够时才微调填充；页面文字与焦点保留 HSL 色相和饱和度，只调明度以适配明暗底色，避免浅紫混黑后发灰。
 * [POS]: 外观自定义颜色与全局主题之间的纯函数接缝。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
type RGB = [number, number, number]

function rgb(hex: string): RGB {
  return [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16)) as RGB
}

function hex(color: RGB): string {
  return `#${color.map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('')}`
}

function mix(color: RGB, target: RGB, amount: number): RGB {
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
function readable(color: RGB, target: RGB, background: RGB, ratio: number): RGB {
  const bg = luminance(background)
  for (let step = 0; step <= 100; step++) {
    const candidate = mix(color, target, step / 100).map(Math.round) as RGB
    const value = luminance(candidate)
    if ((Math.max(value, bg) + 0.05) / (Math.min(value, bg) + 0.05) >= ratio) return candidate
  }
  return target
}

function readableText(color: RGB, dark: boolean): RGB {
  // 使用比实际浅色外壳稍暗、比深色卡片稍亮的参照底色，给不同主题留出余量。
  const background: RGB = dark ? [64, 64, 68] : [232, 234, 238]
  if (contrast(color, background) >= 4.5) return color
  const channels = color.map(value => value / 255)
  const lightness = (Math.max(...channels) + Math.min(...channels)) / 2
  const span = Math.min(lightness, 1 - lightness)
  // 同比例缩放通道到明度的距离，可固定 HSL 色相与饱和度，不把浅色直接混成灰色。
  for (let step = 1; step <= 100; step++) {
    const next = lightness + ((dark ? 1 : 0) - lightness) * step / 100
    const scale = span ? Math.min(next, 1 - next) / span : 0
    const candidate = channels.map(value => Math.round((next + (value - lightness) * scale) * 255)) as RGB
    if (contrast(candidate, background) >= 4.5) return candidate
  }
  return dark ? WHITE : BLACK
}

export function customAccentVars(value: string, dark: boolean): Record<string, string> {
  const color = rgb(value)
  const { fill, foreground } = readableFill(color, 5)
  // 悬停仍用同一字色；纯黑/纯白已无法继续加深/提亮时，反向轻调并守住对比度。
  const hoverTarget = foreground === WHITE ? BLACK : WHITE
  let hover = mix(fill, hoverTarget, 0.12)
  if (hex(hover) === hex(fill)) hover = readable(mix(fill, foreground, 0.08), hoverTarget, foreground, 5)
  const text = readableText(color, dark)
  const primary = hex(fill)
  const label = hex(foreground)
  const ring = hex(text)
  return {
    '--primary': primary,
    '--primary-foreground': label,
    '--primary-hover': hex(hover),
    '--primary-text': ring,
    '--ring': ring,
    '--sidebar-primary': primary,
    '--sidebar-primary-foreground': label,
    '--sidebar-ring': ring,
  }
}

const WHITE: RGB = [255, 255, 255]
const INK: RGB = [26, 26, 26]
const BLACK: RGB = [0, 0, 0]

function contrast(color: RGB, other: RGB): number {
  const left = luminance(color)
  const right = luminance(other)
  return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05)
}

// 先换字色，不为迁就白字把浅色混成灰色。
function readableFill(picked: RGB, ratio: number): { fill: RGB; foreground: RGB } {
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

export function userBubbleVars(value: string, dark: boolean): Record<string, string> {
  const { fill, foreground } = readableFill(rgb(value), 4.5)
  return {
    '--user-bubble': hex(fill),
    '--user-bubble-foreground': hex(foreground),
  }
}

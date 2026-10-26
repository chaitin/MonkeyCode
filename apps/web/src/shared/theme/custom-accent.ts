/**
 * [INPUT]: 依赖六位十六进制色号和解析后的明暗状态。
 * [OUTPUT]: 生成自定义主题色的填充、悬停、文字和焦点变量，保证文字对比度。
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

// 在 sRGB 范围内朝黑/白微调，原色已可读时保持不变；不把用户选的浅色直接铺在白字下面。
function readable(color: RGB, target: RGB, background: RGB, ratio: number): RGB {
  const bg = luminance(background)
  for (let step = 0; step <= 100; step++) {
    const candidate = mix(color, target, step / 100).map(Math.round) as RGB
    const value = luminance(candidate)
    if ((Math.max(value, bg) + 0.05) / (Math.min(value, bg) + 0.05) >= ratio) return candidate
  }
  return target
}

export function customAccentVars(value: string, dark: boolean): Record<string, string> {
  const color = rgb(value)
  const black: RGB = [0, 0, 0]
  const white: RGB = [255, 255, 255]
  const fill = readable(color, black, white, 5)
  // 使用比实际浅色外壳稍暗、比深色卡片稍亮的参照底色，给不同主题留出余量。
  const text = readable(color, dark ? white : black, dark ? [64, 64, 68] : [232, 234, 238], 4.5)
  const primary = hex(fill)
  const ring = hex(text)
  return {
    '--primary': primary,
    '--primary-foreground': '#FFFFFF',
    '--primary-hover': hex(mix(fill, black, 0.12)),
    '--primary-text': ring,
    '--ring': ring,
    '--sidebar-primary': primary,
    '--sidebar-primary-foreground': '#FFFFFF',
    '--sidebar-ring': ring,
  }
}

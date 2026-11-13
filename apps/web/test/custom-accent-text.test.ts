/**
 * [INPUT]: 自定义强调色生成函数。
 * [OUTPUT]: 验证浅紫等文字调色保留色相与饱和度、明暗对比度、可读原色不变，以及按钮和气泡原色不受影响。
 * [POS]: 链接强调色的纯函数回归，不依赖浏览器或账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { customAccentVars, userBubbleVars } from '../src/shared/theme/custom-accent.ts'

function channels(color: string): number[] {
  return [1, 3, 5].map(start => parseInt(color.slice(start, start + 2), 16) / 255)
}

function hsl(color: string) {
  const [r, g, b] = channels(color) as [number, number, number]
  const high = Math.max(r, g, b), low = Math.min(r, g, b)
  const chroma = high - low, lightness = (high + low) / 2
  if (!chroma) return { hue: 0, saturation: 0 }
  const hue = high === r ? (g - b) / chroma : high === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4
  return { hue: (hue * 60 + 360) % 360, saturation: chroma / (1 - Math.abs(2 * lightness - 1)) }
}

function luminance(color: string): number {
  const linear = channels(color).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722
}

function contrast(color: string, background: string): number {
  const left = luminance(color), right = luminance(background)
  return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05)
}

test('浅紫及其他彩色链接保留色相和饱和度，而不是混黑或混白发灰', () => {
  for (const picked of ['#D9C7F5', '#C6DBFE', '#FBE8FA', '#EFEFD1', '#7C3AED', '#301348']) {
    for (const dark of [false, true]) {
      const text = customAccentVars(picked, dark)['--primary-text']!
      const before = hsl(picked), after = hsl(text)
      const hueDistance = Math.abs(before.hue - after.hue)
      assert.ok(Math.min(hueDistance, 360 - hueDistance) < 2, picked + ' 色相不漂移')
      assert.ok(Math.abs(before.saturation - after.saturation) < 0.025, picked + ' 饱和度不被压灰')
    }
  }
  const purple = channels(customAccentVars('#D9C7F5', false)['--primary-text']!)
  assert.ok(purple[2]! - purple[1]! > 0.4, '浅紫在浅底上成为明确的深紫，不是低色差的灰紫')
})

test('文字适配保留可读原色，并在明暗背景上保持至少 4.5:1', () => {
  for (const picked of ['#D9C7F5', '#C6DBFE', '#EFEFD1', '#7C3AED', '#301348', '#FFFFFF', '#000000', '#888888', '#FFFF00', '#00FF00', '#0000FF']) {
    for (const dark of [false, true]) {
      const vars = customAccentVars(picked, dark)
      for (const background of dark ? ['#171717', '#262626', '#404044'] : ['#FFFFFF', '#E8EAEE']) {
        assert.ok(contrast(vars['--primary-text']!, background) >= 4.5, picked + ' 文字仍然可读')
      }
      const reference = dark ? '#404044' : '#E8EAEE'
      if (contrast(picked, reference) >= 4.5) assert.equal(vars['--primary-text'], picked.toLowerCase(), '原色可读时不调整')
      assert.equal(vars['--ring'], vars['--primary-text'])
      assert.equal(vars['--sidebar-ring'], vars['--primary-text'])
    }
  }
})

test('调整链接文字不改变浅色按钮、侧栏填充及用户气泡原色', () => {
  for (const picked of ['#D9C7F5', '#C6DBFE', '#EFEFD1']) for (const dark of [false, true]) {
    const vars = customAccentVars(picked, dark)
    assert.equal(vars['--primary'], picked.toLowerCase())
    assert.equal(vars['--sidebar-primary'], picked.toLowerCase())
    assert.equal(userBubbleVars(picked, dark)['--user-bubble'], picked.toLowerCase())
    assert.equal(vars['--primary-foreground'], '#1a1a1a')
  }
})

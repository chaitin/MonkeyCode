#!/usr/bin/env node
/**
 * [INPUT]: 依赖品牌源图与 sharp 的裁切、缩放和透明蒙版。
 * [OUTPUT]: 生成界面 logo、各平台图标源图和托盘 PNG。
 * [POS]: 品牌资源派生入口；electron-builder 将应用图标源图转换为平台格式。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 一键更换所有图标：从一张源图派生界面 logo、三平台应用图标、托盘图标。
//
//   pnpm brand <源图.png> [--radius 0.22] [--threshold 60] [--inset 2] [--preview]
//   pnpm brand                    # 不带参数：用 packages/ui/src/assets/brand/logo-1024.png 重新生成派生物
//
// 源图两种形态都支持：
//   1. 圆角方块画在纯色底上（白底 / 深底，允许有软阴影）——按与底色的差异找方块，自动测圆角；
//   2. 已经抠好、圆角外透明的方块——按 alpha 找方块。
// 产物清单见下方 TARGETS；改尺寸或加平台只改那张表。

import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_SOURCE = join(ROOT, 'packages/ui/src/assets/brand/logo-1024.png')

// 产物清单。kind=tile：整幅为方块；kind=mac：1024 画布，方块 824 居中（Apple 图标网格）。
const TARGETS = [
  { file: 'packages/ui/src/assets/brand/logo-1024.png', kind: 'tile', size: 1024, note: '品牌原图' },
  { file: 'packages/ui/src/assets/logo.png', kind: 'tile', size: 512, note: '界面 logo' },
  { file: 'apps/desktop/resources/icon.png', kind: 'tile', size: 1024, note: 'Windows 应用图标 / Linux 窗口图标' },
  // Linux 安装包的图标集由 electron-builder 从源图按档位切出，最高一档等于源图尺寸；
  // 用 256 的源图，deb 与 AppImage 的 hicolor 就只到 256。
  { file: 'apps/desktop/resources/icon-linux.png', kind: 'tile', size: 256, note: 'Linux 打包图标源图（hicolor 最高 256 档）' },
  { file: 'apps/desktop/resources/icon-mac.png', kind: 'mac', canvas: 1024, content: 824, note: 'macOS 应用图标' },
  { file: 'apps/desktop/resources/tray/tray.png', kind: 'tile', size: 18, note: '托盘 1x' },
  { file: 'apps/desktop/resources/tray/tray@2x.png', kind: 'tile', size: 36, note: '托盘 2x' },
]

const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    radius: { type: 'string' },                       // 圆角占边长比例，覆盖自动测量
    threshold: { type: 'string', default: '60' },     // 与底色的 RGB 距离阈值
    inset: { type: 'string', default: '2' },          // 裁切时向内收的像素，避免带上边缘抗锯齿
    preview: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
})
if (opts.help) {
  console.log('用法: pnpm brand <源图.png> [--radius 0.22] [--threshold 60] [--inset 2] [--preview]')
  process.exit(0)
}

const source = positionals[0] ? resolve(positionals[0]) : DEFAULT_SOURCE
const threshold = Number(opts.threshold)
const inset = Number(opts.inset)

// ---------- 1. 读源图，判断形态 ----------
const { data, info } = await sharp(source).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
const { width: W, height: H } = info
const px = (x, y) => {
  const i = (y * W + x) * 4
  return [data[i], data[i + 1], data[i + 2], data[i + 3]]
}
const corners = [px(0, 0), px(W - 1, 0), px(0, H - 1), px(W - 1, H - 1)]
const alphaCut = corners.some((p) => p[3] < 16)

let isForeground
if (alphaCut) {
  isForeground = (i) => data[i * 4 + 3] > 16
} else {
  const bg = [0, 1, 2].map((c) => corners.reduce((s, p) => s + p[c], 0) / 4)
  isForeground = (i) => {
    const dr = data[i * 4] - bg[0], dg = data[i * 4 + 1] - bg[1], db = data[i * 4 + 2] - bg[2]
    return Math.sqrt(dr * dr + dg * dg + db * db) > threshold
  }
}

// ---------- 2. 找方块包围盒与圆角 ----------
let minX = W, minY = H, maxX = -1, maxY = -1
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    if (isForeground(y * W + x)) {
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
}
if (maxX < 0) {
  console.error('没有找到方块：源图和底色区分不开，试试调 --threshold')
  process.exit(1)
}
// 阴影可能把底边或右边撑大：取最短边，以左上为锚
const side = Math.min(maxX - minX + 1, maxY - minY + 1)

// 圆角半径：不在最顶行测（抗锯齿会让那一行只剩中间一小段，半径被高估），
// 而是在往里 d 像素的几行上量出内缩量 i，按圆弧公式 r = i + d + sqrt(2·i·d) 反推，再取平均。
function radiusFromEdge(getInset) {
  const samples = []
  for (const d of [4, 8, 16, 32]) {
    if (d >= side / 4) break
    const i = getInset(d)
    if (i === null) continue
    samples.push(i + d + Math.sqrt(2 * i * d))
  }
  return samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : 0
}
const rowInset = (d) => {
  const y = minY + d
  for (let x = minX; x <= maxX; x++) if (isForeground(y * W + x)) return x - minX
  return null
}
const colInset = (d) => {
  const x = minX + d
  for (let y = minY; y <= maxY; y++) if (isForeground(y * W + x)) return y - minY
  return null
}
const measuredRadius = (radiusFromEdge(rowInset) + radiusFromEdge(colInset)) / 2
const cropSide = side - inset * 2
const radiusRatio = opts.radius !== undefined ? Number(opts.radius) : Math.max(0, measuredRadius - inset) / cropSide

console.log(`源图 ${source}`)
console.log(`  ${W}x${H}，${alphaCut ? '已透明抠图' : '纯色底'}；方块 ${side}px @ (${minX},${minY})；圆角 ${(radiusRatio * 100).toFixed(1)}%${opts.radius !== undefined ? '（手动指定）' : ''}`)

// ---------- 3. 生成 ----------
const crop = { left: minX + inset, top: minY + inset, width: cropSide, height: cropSide }
const roundedMask = (size, r) =>
  Buffer.from(`<svg width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${r}" ry="${r}" fill="#fff"/></svg>`)
const tile = (size) =>
  sharp(data, { raw: { width: W, height: H, channels: 4 } })
    .extract(crop)
    .resize(size, size, { kernel: 'lanczos3' })
    // 半径稍放大一点，把源图角上的底色和抗锯齿边一起裁掉
    .composite([{ input: roundedMask(size, Math.round(size * radiusRatio * 1.02)), blend: 'dest-in' }])
    .png({ compressionLevel: 9 })

for (const t of TARGETS) {
  const out = join(ROOT, t.file)
  mkdirSync(dirname(out), { recursive: true })
  if (t.kind === 'tile') {
    await tile(t.size).toFile(out)
  } else {
    const offset = (t.canvas - t.content) / 2
    await sharp({ create: { width: t.canvas, height: t.canvas, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: await tile(t.content).toBuffer(), left: offset, top: offset }])
      .png({ compressionLevel: 9 })
      .toFile(out)
  }
  const m = await sharp(out).metadata()
  console.log(`  ✓ ${t.file.padEnd(48)} ${String(m.width).padStart(4)}x${String(m.height).padEnd(4)} ${t.note}`)
}

// ---------- 4. 预览（可选）----------
if (opts.preview) {
  const mac = await sharp(join(ROOT, 'apps/desktop/resources/icon-mac.png')).resize(256, 256).toBuffer()
  const tray = await sharp(join(ROOT, 'apps/desktop/resources/tray/tray@2x.png')).resize({ height: 216, kernel: 'nearest' }).toBuffer()
  const strip = (bg) => sharp({ create: { width: 236, height: 276, channels: 4, background: bg } }).png().toBuffer()
  const out = join(tmpdir(), 'monkeyai-brand-preview.png')
  await sharp({ create: { width: 256 + 2 * 236 + 60, height: 276, channels: 4, background: '#e8e8e8' } })
    .composite([
      { input: mac, left: 10, top: 10 },
      { input: tray, left: 286, top: 30 },
      { input: await strip('#1c1c1c'), left: 522, top: 0 },
      { input: tray, left: 532, top: 30 },
    ])
    .png()
    .toFile(out)
  console.log(`预览：${out}`)
}

console.log('完成。应用图标要重新打包（pnpm package）才会更新；macOS 替换 app 后图标缓存可能要 killall Dock 才刷新。')

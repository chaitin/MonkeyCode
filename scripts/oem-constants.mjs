/**
 * [INPUT]: 读取 VCS 中的 oem/<brand>/brand.json；仅派生图片来自 generated。
 * [OUTPUT]: 提供构建期可内联的 OEM 常量与背景图路径；profile 缺失时回落到现网默认值。
 * [POS]: Vite / electron-vite / vitest 共用的只读接缝；不写文件、不依赖 sharp。
 * [PROTOCOL]: 变更时更新此头部，然后检查 docs/research/CLIENT-BRANDING/ 与 guidelines.md
 */
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// 让 Node 从源码目录加载共享的 CJS 模块，避免 Vite 将其 require 内联到临时 ESM 配置。
const profile = createRequire(import.meta.url)('./oem-profile.cjs')

export const FALLBACK = Object.freeze(profile.profileConstants('default'))

export function activeBrand(environment = process.env) {
  return environment.MONKEYAI_OEM_PROFILE?.trim() || 'default'
}

export function constantsFile(brand) {
  return join(ROOT, 'oem', 'generated', brand, 'brand.json')
}

export function backgroundFile(brand) {
  const dir = join(ROOT, 'oem', 'generated', brand, 'desktop')
  for (const name of ['background.webp', 'background.png']) {
    const file = join(dir, name)
    if (existsSync(file)) return file
  }
  return null
}

/** 常量取自 VCS 中的 profile，不受上次构建生成物的影响。 */
export function oemConstants(environment = process.env) {
  const brand = activeBrand(environment)
  return brand === 'default' ? FALLBACK : profile.profileConstants(brand)
}

export function oemBrandLogoAsset(brand = activeBrand()) {
  if (brand === 'default' && !process.env.MONKEYAI_OEM_PROFILE?.trim()) return null
  const file = join(ROOT, 'oem', 'generated', brand, 'desktop', 'brand-logo.png')
  return existsSync(file) ? { file, url: '/oem/brand-logo.png' } : null
}

/** 内联进前端的背景图路径；没有品牌背景时为 null。 */
export function oemBackgroundAsset(brand = activeBrand()) {
  if (brand === 'default' && !process.env.MONKEYAI_OEM_PROFILE?.trim()) return null
  const file = backgroundFile(brand)
  if (!file) return null
  return { file, url: '/oem/background' + (file.endsWith('.webp') ? '.webp' : '.png') }
}

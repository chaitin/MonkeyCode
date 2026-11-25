/**
 * [INPUT]: 依赖环境变量 MONKEYAI_OEM_PROFILE 与 oem/generated/<brand>/brand.json。
 * [OUTPUT]: 提供构建期可内联的 OEM 常量与背景图路径；profile 缺失时回落到现网默认值。
 * [POS]: Vite / electron-vite / vitest 共用的只读接缝；不写文件、不依赖 sharp。
 * [PROTOCOL]: 变更时更新此头部，然后检查 docs/research/CLIENT-BRANDING/ 与 guidelines.md
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** 现网默认值；与 packages/host-bridge/src/branding.ts 的兜底保持一致。 */
export const FALLBACK = Object.freeze({
  id: 'default',
  names: { 'zh-CN': '百智办公', 'en-US': 'MonkeyAI' },
  team: { zh: '', en: '' },
  accent: null,
  allowUserAccent: true,
  allowUserBackground: true,
  acceptBrandOverride: false,
  allowCustomUrl: false,
  serverUrl: null,
  updateUrl: null,
  background: null,
})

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

/**
 * 构建期常量。
 *
 * profile 存在但没跑过 oem:apply 时**不报错**：开发态直接 pnpm dev 也要能跑，
 * 只是会拿到 default 的名字。发行打包由 scripts/oem.mjs verify 把关，那里才该失败。
 */
export function oemConstants(environment = process.env) {
  const brand = activeBrand(environment)
  const file = constantsFile(brand)
  if (!existsSync(file)) return { ...FALLBACK, ...(brand === 'default' ? {} : { id: brand }) }
  try {
    return { ...FALLBACK, ...JSON.parse(readFileSync(file, 'utf8')) }
  } catch {
    return { ...FALLBACK, id: brand }
  }
}

export function oemBrandLogoAsset(brand = activeBrand()) {
  const file = join(ROOT, 'oem', 'generated', brand, 'desktop', 'brand-logo.png')
  return existsSync(file) ? { file, url: '/oem/brand-logo.png' } : null
}

/** 内联进前端的背景图路径；没有品牌背景时为 null。 */
export function oemBackgroundAsset(brand = activeBrand()) {
  const file = backgroundFile(brand)
  if (!file) return null
  return { file, url: '/oem/background' + (file.endsWith('.webp') ? '.webp' : '.png') }
}

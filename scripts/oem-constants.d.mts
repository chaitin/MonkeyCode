/**
 * [INPUT]: 无。
 * [OUTPUT]: 声明 scripts/oem-constants.mjs 的导出形状，供 electron.vite.config.ts 类型检查。
 * [POS]: 构建配置的类型边界；与脚本实现保持同步。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export interface OemBrand {
  id: string
  names: Record<'zh-CN' | 'en-US', string>
  team: Record<'zh' | 'en', string>
  accent: string | null
  allowUserAccent: boolean
  forceColorTheme?: 'light' | 'dark'
  allowUserBackground: boolean
  acceptBrandOverride: boolean
  allowCustomUrl: boolean
  serverUrl: string | null
  updateUrl: string | null
  background: { opacity: number; blur: number; hasImage: boolean } | null
}

export const FALLBACK: Readonly<OemBrand>
export function activeBrand(environment?: NodeJS.ProcessEnv): string
export function constantsFile(brand: string): string
export function backgroundFile(brand: string): string | null
export function oemConstants(environment?: NodeJS.ProcessEnv): OemBrand
export function oemBackgroundAsset(brand?: string): { file: string; url: string } | null
export function oemBrandLogoAsset(brand?: string): { file: string; url: string } | null

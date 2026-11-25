/**
 * [INPUT]: 依赖 React、Tailwind、PPTX 资源与兼容 CSS 配方。
 * [OUTPUT]: 构建共享前端；win7 模式使用独立入口、目录与缓存键。
 * [POS]: Web 构建配置；现代模式保持既有目标和产物，兼容 CSS 由后处理步骤转换。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { defineConfig, type Plugin } from 'vite'
import { win7CssRecipe } from '../../scripts/win7-css-recipe.mjs'
import { themeLab } from './dev/theme-lab/plugin'
import { oemBackgroundAsset, oemBrandLogoAsset, oemConstants } from '../../scripts/oem-constants.mjs'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const PPTX_ENGINE_PATH = '/pptx-export/dom-to-pptx.bundle.js'
const pptxEngineFile = resolve(import.meta.dirname, '../../packages/design-expert/skills/ppt-designer/assets/dom-to-pptx.bundle.js.gz')

function preserveBrowserTextBounds(bundle: string): string {
  const autoFitSetting = 'autoFit: true,'
  const wrapSetting = "wrap: !(style.whiteSpace === 'nowrap' || style.whiteSpace === 'pre'),"
  const spacingSetting = 'const hSpacePt = hSpace * 0.75 * scale;\n    const vSpacePt = vSpace * 0.75 * scale;'
  const marginSettings = [
    'padding[0] * 72 + vSpacePt / 2,', 'padding[1] * 72 + hSpacePt / 2,',
    'padding[2] * 72 + vSpacePt / 2,', 'padding[3] * 72 + hSpacePt / 2,',
  ]
  if (bundle.split(autoFitSetting).length - 1 !== 4 || bundle.split(wrapSetting).length - 1 !== 4) throw new Error('editable_export_text_layout_hook_unavailable')
  if (bundle.split(spacingSetting).length - 1 !== 1 || marginSettings.some(setting => bundle.split(setting).length - 1 !== 1)) throw new Error('editable_export_table_layout_hook_unavailable')
  return bundle
    .replaceAll(autoFitSetting, "autoFit: false, fit: 'shrink',")
    .replaceAll(wrapSetting, "wrap: !(style.whiteSpace === 'nowrap' || style.whiteSpace === 'pre' || (node.nodeType === 3 ? node.parentElement : node)?.closest?.('[data-ppt-nowrap=\"true\"]')),")
    .replace(spacingSetting, 'const hSpaceIn = hSpace * (1 / 96) * scale;\n    const vSpaceIn = vSpace * (1 / 96) * scale;')
    .replace(marginSettings[0], 'Math.min(0.99, padding[0] + vSpaceIn / 2),')
    .replace(marginSettings[1], 'Math.min(0.99, padding[1] + hSpaceIn / 2),')
    .replace(marginSettings[2], 'Math.min(0.99, padding[2] + vSpaceIn / 2),')
    .replace(marginSettings[3], 'Math.min(0.99, padding[3] + hSpaceIn / 2),')
}

function pptxEngine(): Plugin {
  const source = () => preserveBrowserTextBounds(gunzipSync(readFileSync(pptxEngineFile)).toString('utf8'))
  return {
    name: 'monkeyai-pptx-export-engine',
    configureServer(server) {
      server.middlewares.use(PPTX_ENGINE_PATH, (_request, response) => {
        response.setHeader('Content-Type', 'text/javascript; charset=utf-8')
        response.setHeader('Cache-Control', 'no-cache')
        response.end(source())
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: PPTX_ENGINE_PATH.slice(1), source: source() })
    },
  }
}

/**
 * OEM 品牌注入：标量走 define，背景图走 emitFile。
 * 背景图不能塞进 define —— 1.4 MB 的图会变成巨型 JS 字符串，首包体积与解析都失控。
 */
function oemBranding(): Plugin {
  const assets = [oemBackgroundAsset(), oemBrandLogoAsset()].filter(asset => asset !== null)
  return {
    name: 'monkeyai-oem-branding',
    configureServer(server) {
      for (const asset of assets) server.middlewares.use(asset.url, (_req, res) => {
        res.setHeader('Content-Type', asset.file.endsWith('.webp') ? 'image/webp' : 'image/png')
        res.end(readFileSync(asset.file))
      })
    },
    generateBundle() {
      for (const asset of assets) this.emitFile({ type: 'asset', fileName: 'oem/' + basename(asset.file), source: readFileSync(asset.file) })
    },
  }
}

export default defineConfig(({ mode }) => {
  const legacy = mode === 'win7'
  const profile = process.env.MONKEYAI_OEM_PROFILE?.trim()
  if (profile && !/^[a-z0-9][a-z0-9_-]*$/.test(profile)) throw new Error('OEM profile 标识无效')
  const fixedLogo = profile && profile !== 'default' ? resolve(import.meta.dirname, '../../oem', profile, 'icon-1024.png') : null
  const recipe = legacy ? win7CssRecipe() : ''
  return {
  // 绝对根路径：app://monkeyai/ 是带 host 的标准协议，深链接（/sessions/x）下资源仍从根解析；Web 版同样按根部署
  base: '/',
  resolve: {
    alias: { '@': resolve(import.meta.dirname, 'src'), ...(fixedLogo ? {
      '@monkeyai/ui/assets/logo.png': fixedLogo,
      '@monkeyai/ui/assets/logo-wink.png': fixedLogo,
    } : {}) },
  },
  define: {
    __MONKEYAI_OEM__: JSON.stringify(oemConstants()),
    __MONKEYAI_OEM_BRAND_LOGO__: JSON.stringify(oemBrandLogoAsset()?.url ?? null),
    __MONKEYAI_OEM_BACKGROUND__: JSON.stringify(oemBackgroundAsset()?.url ?? null),
  },
  plugins: [react(), tailwindcss(), pptxEngine(), themeLab(), oemBranding(), ...(legacy ? [{ name: 'win7-entry', transformIndexHtml: (html: string) => html.replace('/src/app/main.tsx', '/src/app/main-win7.ts') }] : [])],
  build: { outDir: legacy ? 'dist-win7' : 'dist', emptyOutDir: true, ...(legacy ? { target: 'chrome108', cssTarget: 'chrome108', rollupOptions: { output: { entryFileNames: `assets/[name]-${recipe}-[hash].js`, chunkFileNames: `assets/[name]-${recipe}-[hash].js`, assetFileNames: (asset: { names: string[] }) => asset.names.some(name => name.endsWith('.css')) ? `assets/[name]-${recipe}-[hash][extname]` : 'assets/[name]-[hash][extname]' } } } : {}) },
  }
})

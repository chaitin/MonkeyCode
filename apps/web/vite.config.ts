import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { defineConfig, type Plugin } from 'vite'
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

export default defineConfig({
  // 绝对根路径：app://monkeyai/ 是带 host 的标准协议，深链接（/sessions/x）下资源仍从根解析；Web 版同样按根部署
  base: '/',
  resolve: {
    alias: { '@': resolve(import.meta.dirname, 'src') },
  },
  plugins: [react(), tailwindcss(), pptxEngine()],
  build: { outDir: 'dist', emptyOutDir: true },
})

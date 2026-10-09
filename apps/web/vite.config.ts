import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const PPTX_ENGINE_PATH = '/pptx-export/dom-to-pptx.bundle.js'
const pptxEngineFile = resolve(import.meta.dirname, '../../packages/design-expert/skills/ppt-designer/assets/dom-to-pptx.bundle.js.gz')

function preserveBrowserTextBounds(bundle: string): string {
  const setting = 'autoFit: true,'
  const count = bundle.split(setting).length - 1
  if (count !== 4) throw new Error('editable_export_text_layout_hook_unavailable')
  return bundle.replaceAll(setting, "autoFit: false, fit: 'shrink',")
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

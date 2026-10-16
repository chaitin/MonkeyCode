/**
 * [INPUT]: 真实画布组件、共享任务状态、生产 CSS 与本机 Chromium。
 * [OUTPUT]: 验证选中/未选中、工具栏上下切换及缩放时，导出状态真实可见且不遮挡预览。
 * [POS]: 手动浏览器回归：node apps/web/test/media-project-export-status.browser.mjs；输出截图到临时目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const require = createRequire(import.meta.url), { chromium } = require('playwright')
const dom = createMarkdownDom()
const resize = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: class { observe() {} disconnect() {} } })
const project = { id: 'project', type: 'media-project', projectKind: 'video', title: '视频工程', x: 0, y: 0, width: 500, height: 500, zIndex: 1, durationMs: 1000, tracks: [{ id: 'v', kind: 'video', name: '视频', clips: [] }, { id: 'a', kind: 'audio', name: '音频', clips: [] }] }
let navigation
const loader = createSourceLoader({
  '@/services/design': { designCall: async name => name === 'canvas_get' ? { document: { schemaVersion: 1, id: 'canvas', title: '画布', nodes: [project], createdAt: 1, updatedAt: 1 } } : {} },
  '@/services/acp': { connect: async () => ({ request: async () => ({ kind: 'unavailable', reason: 'missing' }) }) },
  '@/services/host': { host: { kind: 'web', platform: 'linux' } },
  '@/shared/notify-error': { notifyError(error) { throw error } },
  sonner: { toast: { success() {}, error() {}, info() {} } },
  '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
  './CanvasNavigation': { CanvasNavigation: props => { navigation = props; return null } },
  './CanvasAssetSidebar': { canvasLayers: () => [], CanvasAssetSidebar: () => null },
  './CanvasHelpMenu': { CanvasHelpMenu: () => null },
  './audio-extraction': { extractAudioFromVideo: async () => {} },
  './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts() {} },
  './VideoTools': { VideoNodeContent: () => null, VideoPromptComposer: () => null },
  './AudioNodeContent': { AudioNodeContent: () => null }, './MediaProjectTools': { MediaProjectNodeContent: () => null },
})
const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
const { useMediaProjectExportJobs } = loader.load(loader.source('features/design-canvas/media-project-export-jobs.ts'))
const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
const { createRoot } = require('react-dom/client')
const container = document.createElement('div'); document.body.append(container)
const root = createRoot(container), output = mkdtempSync(join(tmpdir(), 'monkeyai-export-selected-'))
const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8') + readFileSync(new URL('../src/features/design-canvas/media-project-export-status.css', import.meta.url), 'utf8')
const theme = `:root{--background:#fafafa;--card:#fff;--foreground:#26272b;--muted-foreground:#72757d;--border:#dedfe3;--muted:#f0f1f4;--primary-text:#26272a;--ring:#6b7280;--destructive:#c9464b}*{box-sizing:border-box}body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif}.design-canvas{width:900px;height:680px}.design-canvas-body,.design-canvas-viewport{height:680px}.design-canvas-node-content{background:linear-gradient(135deg,#a6b1a3,#495b50)}.design-canvas-image-toolbar-divider{height:16px}.design-canvas-image-toolbar>.media-project-toolbar-tracks{font-size:12px}`
const executablePath = existsSync(chromium.executablePath()) ? chromium.executablePath() : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
assert.ok(existsSync(executablePath), '没有可用的本机 Chromium')
const browser = await chromium.launch({ executablePath, headless: true })
try {
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', cwd: '/workspace', designPath: '.monkeyai/design/canvas', onOpenMediaProject() {} })))
  const viewport = container.querySelector('.design-canvas-viewport')
  Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 900 }); Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 680 })
  const page = await browser.newPage({ viewport: { width: 900, height: 680 }, deviceScaleFactor: 1 })
  const scenarios = [
    { name: 'selected-above', selected: true, y: 100, scale: .5 },
    { name: 'selected-below', selected: true, y: 30, scale: .5 },
    { name: 'unselected', selected: false, y: 100, scale: .5 },
    { name: 'selected-zoomed-out', selected: true, y: 100, scale: .25 },
  ]
  for (const scenario of scenarios) {
    await React.act(async () => {
      navigation.onView({ x: 160, y: scenario.y }, scenario.scale, 'custom')
      useDesignCanvas.getState().select('s', scenario.selected ? ['project'] : [], scenario.selected ? 'project' : undefined)
      useMediaProjectExportJobs.setState({ jobs: { [JSON.stringify(['s', 'project'])]: { id: 'export', sessionId: 's', nodeId: 'project', title: '视频工程', destination: 'local', format: 'mp4', width: 1280, height: 720, status: 'running', progress: { phase: 'rendering', progress: .42 } } } })
    })
    const html = `<!doctype html><meta charset="utf-8"><style>${css}\n${theme}</style>${container.innerHTML}`
    await page.setContent(html)
    const inspect = () => page.locator('.media-project-export-status').evaluate(node => {
      const rect = node.getBoundingClientRect(), hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
      const preview = document.querySelector('[data-canvas-node="project"] .design-canvas-node-content').getBoundingClientRect()
      return { visible: Boolean(hit && node.contains(hit)), inToolbar: Boolean(node.closest('.media-project-toolbar')), coversPreview: rect.left < preview.right && rect.right > preview.left && rect.top < preview.bottom && rect.bottom > preview.top, text: node.textContent }
    })
    let result = await inspect()
    assert.equal(result.visible, true, `${scenario.name}: 状态被覆盖或截断`)
    assert.equal(result.inToolbar, scenario.selected, `${scenario.name}: 状态锚点错误`)
    assert.equal(result.coversPreview, false, `${scenario.name}: 状态遮挡预览`)
    if (scenario.selected) {
      assert.equal(await page.locator('.media-project-toolbar-export').isVisible(), false)
      assert.equal(await page.locator('.media-project-toolbar-tracks').isVisible(), false)
    }
    if (scenario.name === 'selected-above') {
      await page.evaluate(() => { document.querySelector('.media-project-node-heading').append(document.querySelector('.media-project-export-status')) })
      const before = await inspect()
      assert.equal(before.visible, false, '旧标题布局应复现被选中工具栏遮挡的问题')
      await page.screenshot({ path: join(output, 'before.png') })
      await page.setContent(html)
    }
    await page.screenshot({ path: join(output, `${scenario.name}.png`) })
    writeFileSync(join(output, `${scenario.name}.html`), html)
    console.log(scenario.name, JSON.stringify(result))
  }
  await React.act(async () => useMediaProjectExportJobs.setState({ jobs: {} }))
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>${css}\n${theme}</style>${container.innerHTML}`)
  assert.equal(await page.locator('.media-project-export-status').count(), 0)
  assert.equal(await page.locator('.media-project-toolbar-export').isVisible(), true)
  assert.equal(await page.locator('.media-project-toolbar-tracks').isVisible(), true)
  console.log('任务清除后恢复导出入口与轨道计数')
  console.log('截图目录：'+output)
} finally {
  await browser.close(); await React.act(async () => root.unmount()); useDesignCanvas.getState().reset()
  if (resize) Object.defineProperty(globalThis, 'ResizeObserver', resize); else Reflect.deleteProperty(globalThis, 'ResizeObserver')
  dom.close()
}

/**
 * [INPUT]: 真实 DesignCanvas、主题和本地固定画布文档，隔离 ACP/MCP 预览运行时。
 * [OUTPUT]: 画布工具条轻底板/平按钮的真实交互验收页，不调用模型或修改真实文件。
 * [POS]: 画布浏览器验收夹具；支持主题、容器类型及 generating 视频状态切换。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { DESIGN_UI_MCP_NAME, type CanvasDocument, type CanvasNode } from '@monkeyai/protocol'
import { installPreviewRuntime, installPreviewCapability, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import '../src/app/styles.css'
import '../src/features/design-canvas/design-canvas.css'
import '../src/app/emboss.css'

const query = new URLSearchParams(location.search)
const kind = query.get('kind') ?? 'image'
const sessionId = 'canvas-toolbar-preview'
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="560" viewBox="0 0 900 560"><defs><linearGradient id="bg" x2="1" y2="1"><stop stop-color="#e4d9c8"/><stop offset="1" stop-color="#acb9ac"/></linearGradient></defs><rect width="900" height="560" fill="url(#bg)"/><circle cx="695" cy="270" r="175" fill="#758b7b"/><path d="M565 500Q590 100 710 120Q830 140 850 500" fill="#e9e4d7"/><text x="60" y="105" font-family="sans-serif" font-size="20" letter-spacing="5" fill="#43564a">MONKEYAI / CANVAS</text><text x="60" y="220" font-family="sans-serif" font-size="58" fill="#293f33">Less, but better.</text><text x="64" y="278" font-family="sans-serif" font-size="22" fill="#52645a">A quieter space for your work.</text><path d="M65 450h300" stroke="#52645a"/><text x="65" y="490" font-family="sans-serif" font-size="17" fill="#52645a">TOOLBAR PREVIEW / 2026</text></svg>'
const imageUrl = `data:image/svg+xml,${encodeURIComponent(svg)}`
const base = { id: 'preview-node', title: '画布视觉预览', x: 0, y: 0, width: 900, height: 560, zIndex: 1 }
const node: CanvasNode = kind === 'html' ? { ...base, type: 'html', entry: 'preview.html' }
  : kind === 'video' ? { ...base, type: 'video', empty: true }
  : kind === 'audio' ? { ...base, type: 'audio', source: '', durationMs: 1000 }
  : { ...base, type: 'image', source: 'preview.svg' }
const canvas: CanvasDocument = { schemaVersion: 1, id: 'toolbar-canvas', title: '画布工具条', nodes: [node], createdAt: 1, updatedAt: 1 }
installPreviewRuntime(request => {
  if (request.method === 'initialize') return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} }
  if (request.method.includes('workspace/read')) return request.params.path?.endsWith('.html')
    ? { path: request.params.path, kind: 'html', content: `<!doctype html><html><body style="margin:0"><img style="display:block;width:100%" src="${imageUrl}"></body></html>` }
    : { path: request.params.path, kind: 'image', imageUrl }
  if (request.method.includes('workspace/link')) return { url: imageUrl }
  if (request.method.includes('workspace/list')) return { entries: [] }
  return {}
})
installPreviewCapability(DESIGN_UI_MCP_NAME, (name, args) => {
  if (name === 'canvas_get') return { document: canvas }
  if (name === 'canvas_select') return { selection: { nodeIds: args.nodeIds, focusedNodeId: args.focusedNodeId } }
  throw new Error(`验收页不执行写入或生成：${name}`)
})
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: 'darwin', getRuntimeEndpoint: async () => PREVIEW_ENDPOINT }
const { initI18n } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { usePrefs } = await import('../src/shared/prefs/store')
const { ThemeProvider } = await import('../src/shared/theme/ThemeProvider')
const { DesignCanvas } = await import('../src/features/design-canvas/DesignCanvas')
const { useDesignCanvas } = await import('../src/entities/design-canvas/store')
usePrefs.setState({ theme: query.get('theme') === 'century-blue' ? 'century-blue' : query.get('theme') === 'light' ? 'light' : query.get('theme') === 'dark' ? 'dark' : 'textured-gray' })
useDesignCanvas.setState({ documents: { [sessionId]: canvas }, selected: { [sessionId]: { nodeIds: [node.id], focusedNodeId: node.id } }, ...(kind === 'video' && query.has('generating') ? {
  generating: { [sessionId]: { [node.id]: true } },
  videoGenerationTasks: { [sessionId]: { [node.id]: { status: 'running' as const, progress: '后端任务处理中', request: { kind: 'video' as const, nodeId: node.id, prompt: '预览', model: 'preview', mode: 'text_to_video' as const, references: [], parameters: {} } } } },
} : {}) })
createRoot(document.getElementById('root')!).render(<ThemeProvider>
  <main style={{ height: '100vh', display: 'flex', flexDirection: 'column', padding: 16, gap: 12, background: 'var(--background)' }}>
    <header className="flex items-center justify-between gap-3 text-sm" style={{ color: 'var(--foreground)' }}>
      <span>画布工具条 · 轻底板 / 平按钮</span>
      <nav className="flex gap-3">{(['century-blue', 'textured-gray'] as const).map(theme => <button key={theme} onClick={() => usePrefs.setState({ theme })}>{theme === 'century-blue' ? '冰川蓝' : '磨砂灰'}</button>)}</nav>
    </header>
    <div style={{ minHeight: 0, flex: 1, borderRadius: 16, overflow: 'hidden', background: 'var(--emboss-surface, var(--background))' }}>
      <DesignCanvas sessionId={sessionId} cwd="/preview" designPath=".monkeyai/design/preview" designType={kind === 'html' ? 'prototype' : 'image'} onPreview={() => { document.documentElement.dataset.previewClicked = 'true' }} onOpenSettings={() => { document.documentElement.dataset.settingsClicked = 'true' }} onOpenFeedback={() => { document.documentElement.dataset.feedbackClicked = 'true' }} />
    </div>
  </main>
</ThemeProvider>)

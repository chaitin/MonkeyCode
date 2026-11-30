/**
 * [INPUT]: 真实 DesignCanvas、主题和本地固定画布文档，隔离 ACP/MCP 预览运行时。
 * [OUTPUT]: 构造两页演示文稿及其 PNG 预览供图片版导出。以真实 PNG 和节点标识复现旧版合成、同名导入图片及合成选区。提供画布工具条的真实交互验收页，不调用模型或修改真实文件。
 * 分镜历史场景通过隔离的执行端读写，按实际窗口语言显示错误通知。
 * [POS]: 画布浏览器验收夹具；支持主题、容器类型、视频生成进度和引用图片缺失后的手动重载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Toaster } from 'sonner'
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
const node: CanvasNode = kind === 'deck' ? { ...base, type: 'html', entry: 'first.html', slideIndex: 1, preview: 'first.png' }
  : kind === 'html' ? { ...base, type: 'html', entry: 'preview.html' }
  : kind === 'video' ? { ...base, type: 'video', empty: true }
  : kind === 'audio' ? { ...base, type: 'audio', source: '', durationMs: 1000 }
  : { ...base, type: 'image', source: 'preview.svg' }
const canvas: CanvasDocument = { schemaVersion: 1, id: 'toolbar-canvas', title: '画布工具条', nodes: [node], createdAt: 1, updatedAt: 1 }
if (kind === 'deck') {
  canvas.title = '京都 — عرض'
  canvas.nodes.push({ ...base, x: 1000, id: 'slide-two', type: 'html', entry: 'second.html', slideIndex: 2, preview: 'second.png' })
}
function deckPreview(path: string) {
  const index = path.endsWith('first.png') ? 1 : 2
  const thumbnail = document.createElement('canvas')
  thumbnail.width = 640
  thumbnail.height = 360
  const paint = thumbnail.getContext('2d')!
  paint.fillStyle = index === 1 ? '#214a78' : '#b2682e'
  paint.fillRect(0, 0, 640, 360)
  paint.fillStyle = 'white'
  paint.font = '32px sans-serif'
  paint.fillText(`京都 — عرض ${index}`, 32, 90)
  return thumbnail.toDataURL('image/png')
}
const exerciseComposition = query.has('compose')
const legacyResultId = '3a324726-5c22-4b70-ad7a-7c2a9a29806f'
if (exerciseComposition) canvas.nodes.push(
  { ...base, id: 'lettering', type: 'html', title: '文字 · نص', entry: 'text.html', passThrough: true },
  { ...base, id: legacyResultId, type: 'image', title: 'Mon affiche', source: `assets/images/${legacyResultId}.png` },
  { ...base, id: 'imported', type: 'image', title: '合成海报', source: 'assets/images/imported.png' },
  { ...base, id: 'renamed', type: 'image', title: '京都', source: 'new.png', compositeKey: 'align:lettering,preview-node' },
)
const blankPng = exerciseComposition ? document.createElement('canvas').toDataURL('image/png') : ''
const exerciseAsset = kind === 'html' && query.has('recoverAsset')
let assetReads = 0
installPreviewRuntime(request => {
  if (request.method === 'initialize') return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} }
  if (kind === 'deck' && request.method.includes('workspace/read') && /(?:first|second)\.png$/.test(request.params?.path)) {
    return { path: request.params.path, kind: 'image', imageUrl: deckPreview(request.params.path) }
  }
  if (exerciseComposition && request.params?.path?.endsWith('.png')) {
    if (request.method.includes('workspace/read')) return { path: request.params.path, kind: 'image', imageUrl: blankPng }
    if (request.method.includes('workspace/link')) return { url: blankPng }
  }
  if (exerciseAsset && request.method.includes('workspace/read') && request.params.path?.endsWith('شعار-京都.svg')) {
    if (++assetReads === 1) return { path: request.params.path, kind: 'unavailable', reason: 'missing' }
    return { path: request.params.path, kind: 'image', imageUrl }
  }
  if (request.method.includes('workspace/read')) return request.params.path?.endsWith('.html')
    ? { path: request.params.path, kind: 'html', content: `<!doctype html><html><body style="margin:0"><img style="display:block;width:100%" src="${exerciseAsset ? 'assets/شعار-京都.svg' : imageUrl}"></body></html>` }
    : { path: request.params.path, kind: 'image', imageUrl }
  if (request.method.includes('workspace/link')) return { url: imageUrl }
  if (request.method.includes('workspace/list')) return { entries: [] }
  return {}
})
if (kind !== 'history') installPreviewCapability(DESIGN_UI_MCP_NAME, (name, args) => {
  if (name === 'canvas_get') return { document: canvas }
  if (name === 'canvas_select') return { selection: { nodeIds: args.nodeIds, focusedNodeId: args.focusedNodeId } }
  throw new Error(`验收页不执行写入或生成：${name}`)
})
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: 'darwin', getRuntimeEndpoint: async () => kind === 'history' ? { ...PREVIEW_ENDPOINT, httpBase: location.origin } : PREVIEW_ENDPOINT }
const { initI18n, setLocale } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { usePrefs } = await import('../src/shared/prefs/store')
const { ThemeProvider } = await import('../src/shared/theme/ThemeProvider')
const { DesignCanvas } = await import('../src/features/design-canvas/DesignCanvas')
const { useDesignCanvas } = await import('../src/entities/design-canvas/store')
usePrefs.setState({ theme: query.get('theme') === 'century-blue' ? 'century-blue' : query.get('theme') === 'light' ? 'light' : query.get('theme') === 'dark' ? 'dark' : 'textured-gray' })
if (kind !== 'history') useDesignCanvas.setState({ documents: { [sessionId]: canvas }, selected: { [sessionId]: { nodeIds: exerciseComposition ? [node.id, 'lettering'] : [node.id], focusedNodeId: node.id } }, ...(kind === 'video' && query.has('generating') ? {
  generating: { [sessionId]: { [node.id]: true } },
  videoGenerationTasks: { [sessionId]: { [node.id]: { status: 'running' as const, progress: 'backendRunning' as const, request: { kind: 'video' as const, nodeId: node.id, prompt: '预览', model: 'preview', mode: 'text_to_video' as const, references: [], parameters: {} } } } },
} : {}) })
if (kind === 'history') {
  await useDesignCanvas.getState().load(sessionId)
  Object.assign(window, { canvasHistory: {
    setLocale,
    removeShot: () => useDesignCanvas.getState().apply(sessionId, { type: 'node.delete', nodeId: 'shot-a' }),
    resync: () => useDesignCanvas.getState().resync(sessionId),
    inspect: () => {
      const state = useDesignCanvas.getState()
      return { canvas: state.documents[sessionId], past: state.past[sessionId]?.length ?? 0, future: state.future[sessionId]?.length ?? 0 }
    },
  } })
}
createRoot(document.getElementById('root')!).render(<ThemeProvider>
  {kind === 'history' && <Toaster />}
  <main style={{ height: '100vh', display: 'flex', flexDirection: 'column', padding: 16, gap: 12, background: 'var(--background)' }}>
    <header className="flex items-center justify-between gap-3 text-sm" style={{ color: 'var(--foreground)' }}>
      <span>画布工具条 · 轻底板 / 平按钮</span>
      <nav className="flex gap-3">{(['century-blue', 'textured-gray'] as const).map(theme => <button key={theme} onClick={() => usePrefs.setState({ theme })}>{theme === 'century-blue' ? '冰川蓝' : '磨砂灰'}</button>)}</nav>
    </header>
    <div style={{ minHeight: 0, flex: 1, borderRadius: 16, overflow: 'hidden', background: 'var(--emboss-surface, var(--background))' }}>
      <DesignCanvas sessionId={sessionId} cwd="/preview" designPath=".monkeyai/design/preview" designType={kind === 'deck' ? 'slide_deck' : kind === 'html' ? 'prototype' : 'image'} onComposeSelection={async selection => { document.documentElement.dataset.composition = JSON.stringify(selection) }} onPreview={() => { document.documentElement.dataset.previewClicked = 'true' }} onOpenSettings={() => { document.documentElement.dataset.settingsClicked = 'true' }} onOpenFeedback={() => { document.documentElement.dataset.feedbackClicked = 'true' }} />
    </div>
  </main>
</ThemeProvider>)

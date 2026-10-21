import type { CanvasPreviewRequestNotification, SessionFilePreview } from '@monkeyai/protocol'
import { hydrateHtmlAssets } from '@monkeyai/protocol/html-artifact'

async function previewSource(path: string, read: (path: string) => Promise<SessionFilePreview>): Promise<{ type: 'image' | 'html'; content: string }> {
  const preview = await read(path)
  if (preview.kind === 'html' && typeof preview.content === 'string') return { type: 'html', content: await hydrateHtmlAssets(path, preview.content, read) }
  if (preview.kind === 'image' && typeof preview.imageUrl === 'string') return { type: 'image', content: preview.imageUrl }
  throw new Error(`canvas_preview_source_unavailable (${preview.reason ?? preview.kind}): ${path}`)
}

const htmlAttribute = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

export async function compositePreview(value: CanvasPreviewRequestNotification, read: (path: string) => Promise<SessionFilePreview>): Promise<string> {
  const layers = await Promise.all(value.layers!.map(async layer => ({ ...layer, ...(await previewSource(layer.path, read)) })))
  const primary = layers.find(layer => layer.nodeId === value.nodeId)
  if (!primary || primary.type !== 'html' || layers.some(layer => layer.type === 'html' && layer.nodeId !== value.nodeId)) throw new Error('canvas_preview_composite_unsupported')
  const layerStyle = (layer: typeof primary) => {
    const transform = `rotate(${layer.rotation ?? 0}deg) scale(${layer.flipX ? -1 : 1},${layer.flipY ? -1 : 1})`
    const mask = layer.mask?.length ? `;clip-path:polygon(${layer.mask.map(point => `${point.x * 100}% ${point.y * 100}%`).join(',')})` : ''
    return `position:absolute;left:${layer.x}px;top:${layer.y}px;width:${layer.width}px;height:${layer.height}px;z-index:${layer.zIndex};transform:${transform};transform-origin:center;opacity:${layer.opacity ?? 1};overflow:hidden${mask}`
  }
  const content = layers.map(layer => {
    if (layer.type === 'image') {
      const crop = layer.crop ?? { x: 0, y: 0, width: 1, height: 1 }
      const imageStyle = `position:absolute;left:${-crop.x * 100 / crop.width}%;top:${-crop.y * 100 / crop.height}%;width:${100 / crop.width}%;height:${100 / crop.height}%;max-width:none`
      return `<div data-canvas-preview-layer="${htmlAttribute(layer.nodeId)}" style="${layerStyle(layer)}"><img src="${htmlAttribute(layer.content)}" alt="" style="${imageStyle}"></div>`
    }
    const contentWidth = layer.contentWidth ?? layer.width, contentHeight = layer.contentHeight ?? layer.height
    const iframeStyle = `display:block;border:0;background:transparent;width:${contentWidth}px;height:${contentHeight}px;transform:scale(${layer.width / contentWidth},${layer.height / contentHeight});transform-origin:top left`
    return `<div data-canvas-preview-primary style="${layerStyle(layer)}"><iframe srcdoc="${htmlAttribute(layer.content)}" style="${iframeStyle}" scrolling="no"></iframe></div>`
  }).join('')
  // 该标记同时是桌面截图层启用字体加载与字形核验的契约，改动需同步 poster-fonts.browser.mjs。
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:${value.width}px;height:${value.height}px;overflow:hidden;background:transparent;position:relative}img,iframe{display:block}</style></head><body${layers.some(layer => layer.type === 'image') ? ' data-monkeyai-poster-preview' : ''}>${content}</body></html>`
}

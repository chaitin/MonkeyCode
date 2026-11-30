/**
 * [INPUT]: 读取画布节点、素材文件、导出格式与窗口的翻译函数。
 * [OUTPUT]: 保存 SVG 源文件或含变换与标注的位图，按当前语言报告失败原因。
 * [POS]: 桌面画布的图片下载入口；文件标题由作品提供，无标题时采用本地名称。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { TFunction } from 'i18next'
import type { CanvasNode, ImageCanvasNode } from '@monkeyai/protocol'
import { paintImageMarkups } from './image-markups.ts'

export type ImageExportFormat = 'png' | 'jpg' | 'webp' | 'svg'

export const canDownloadSvg = (node: CanvasNode): node is ImageCanvasNode => node.type === 'image' && node.source.toLowerCase().endsWith('.svg')
const MAX_PIXELS = 20_000_000

function loadImage(url: string, t: TFunction): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error(t('imageEdit.exportError.read')))
    image.src = url
  })
}

export async function downloadCanvasImage(node: CanvasNode, members: ImageCanvasNode[], designPath: string, read: (path: string) => Promise<Blob>, format: ImageExportFormat, t: TFunction): Promise<void> {
  if (node.type !== 'image' && node.type !== 'html') throw new Error(t('imageEdit.exportError.node'))
  if (format === 'svg') {
    if (!canDownloadSvg(node) || members.length) throw new Error(t('imageEdit.exportError.svgOnly'))
    const blob = await read(`${designPath}/${node.source}`)
    const svg = new DOMParser().parseFromString(await blob.text(), 'image/svg+xml')
    if (svg.documentElement.localName !== 'svg' || svg.documentElement.namespaceURI !== 'http://www.w3.org/2000/svg' || svg.getElementsByTagName('parsererror').length) throw new Error(t('imageEdit.exportError.svgInvalid'))
    saveDownload(blob, node.title || t('canvasResults.image'), format)
    return
  }
  const layers = members.length ? members.filter(layer => !layer.hidden).sort((a, b) => a.zIndex - b.zIndex) : [node]
  const images = await Promise.all(layers.map(async layer => {
    const source = layer.type === 'image' ? layer.source : layer.preview
    if (!source) throw new Error(t('imageEdit.exportError.preview'))
    const blob = await read(`${designPath}/${source}`)
    // 用本地 Blob 地址解码，避免受保护文件地址跨域污染导出画布。
    const url = URL.createObjectURL(blob)
    try { return { layer, image: await loadImage(url, t) } }
    finally { URL.revokeObjectURL(url) }
  }))
  const first = images[0]
  const crop = node.type === 'image' && !members.length ? node.crop : undefined
  const width = Math.max(1, Math.round(first ? first.image.naturalWidth * (crop?.width ?? 1) : node.width))
  const height = Math.max(1, Math.round(first ? first.image.naturalHeight * (crop?.height ?? 1) : node.height))
  const angle = node.type === 'image' && !members.length ? (node.rotation ?? 0) * Math.PI / 180 : 0
  const outWidth = Math.ceil(Math.abs(width * Math.cos(angle)) + Math.abs(height * Math.sin(angle)))
  const outHeight = Math.ceil(Math.abs(width * Math.sin(angle)) + Math.abs(height * Math.cos(angle)))
  if (outWidth * outHeight > MAX_PIXELS) throw new Error(t('imageEdit.exportError.size', { limit: MAX_PIXELS / 1_000_000 }))
  const canvas = document.createElement('canvas')
  canvas.width = outWidth; canvas.height = outHeight
  const context = canvas.getContext('2d')
  if (!context) throw new Error(t('imageEdit.exportError.canvas'))
  if (format === 'jpg') { context.fillStyle = '#fff'; context.fillRect(0, 0, outWidth, outHeight) }
  context.translate(outWidth / 2, outHeight / 2)
  context.rotate(angle)
  if (node.type === 'image' && !members.length) context.scale(node.flipX ? -1 : 1, node.flipY ? -1 : 1)
  for (const { layer, image } of images) {
    context.save()
    const imageNode = layer.type === 'image' ? layer : undefined
    context.globalAlpha = imageNode?.opacity ?? 1
    if (imageNode?.mask?.length) {
      context.beginPath()
      imageNode.mask.forEach((point, index) => {
        const x = (point.x - 0.5) * width, y = (point.y - 0.5) * height
        if (index === 0) context.moveTo(x, y); else context.lineTo(x, y)
      })
      context.closePath(); context.clip()
    }
    const region = imageNode?.crop ?? { x: 0, y: 0, width: 1, height: 1 }
    context.drawImage(image, region.x * image.naturalWidth, region.y * image.naturalHeight, region.width * image.naturalWidth, region.height * image.naturalHeight, -width / 2, -height / 2, width, height)
    context.restore()
    if (imageNode?.markups?.length) {
      context.save()
      context.translate(-width / 2, -height / 2)
      paintImageMarkups(context, imageNode.markups, width, height)
      context.restore()
    }
  }
  const mime = format === 'jpg' ? 'image/jpeg' : `image/${format}`
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error(t('imageEdit.exportError.encode'))), mime, 0.95))
  if (blob.type !== mime) throw new Error(t('imageEdit.exportError.format'))
  saveDownload(blob, node.title || t('canvasResults.image'), format)
}

function saveDownload(blob: Blob, title: string, format: ImageExportFormat): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')}.${format}`
  document.body.append(anchor)
  anchor.click(); anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

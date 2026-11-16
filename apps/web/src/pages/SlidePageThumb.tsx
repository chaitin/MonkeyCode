/**
 * [INPUT]: 依赖文件预览协调器、图片缓存、HTML 素材内联和幻灯片尺寸。
 * [OUTPUT]: 提供幻灯片缩略图；没有预览图片时读取 HTML 并缩放展示。
 * [POS]: 画布产物列表的缩略图；远程正文复用文件通道，不进入 ACP 消息。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState, type CSSProperties } from 'react'
import type { HtmlCanvasNode } from '@monkeyai/protocol'
import { WORKSPACE_IMAGE_CSP_SOURCES } from '@monkeyai/protocol/html-artifact'
import { hydrateHtmlAssets } from '@/entities/design-canvas/html-artifact'
import { loadImagePreview } from '@/entities/image-preview/preview'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'

/** 没有保存预览图时，用页面本身缩成缩略图，避免左侧列表只剩黑底标题。 */
export function SlidePageThumb({ sessionId, designPath, node, revision }: {
  sessionId: string
  designPath: string
  node: HtmlCanvasNode
  revision?: number
}) {
  const previewPath = node.preview ? `${designPath}/${node.preview}` : undefined
  const [imageUrl, setImageUrl] = useState<string>()
  const [html, setHtml] = useState<string>()
  useEffect(() => {
    if (!previewPath) return
    let active = true
    void loadImagePreview({ kind: 'workspace', sessionId, path: previewPath }).then(preview => {
      if (active && preview.kind === 'image') setImageUrl(preview.url)
    }).catch(() => { if (active) setImageUrl(undefined) })
    return () => { active = false }
  }, [sessionId, previewPath, revision])
  useEffect(() => {
    if (previewPath) return
    let active = true
    const path = `${designPath}/${node.entry}`
    const resourceUrls: string[] = []
    void connect().then(async agent => {
      const read = (assetPath: string) => clientFiles.preview(agent, { sessionId, path: assetPath })
      const result = await read(path)
      if (result.kind !== 'html' || typeof result.content !== 'string') return
      const link = async (assetPath: string) => {
        const url = await clientFiles.resourceUrl(agent, { sessionId, path: assetPath })
        if (active) resourceUrls.push(url)
        else clientFiles.releaseResource(url)
        return url
      }
      return thumbDocument(await hydrateHtmlAssets(path, result.content, read, link))
    }).then(content => { if (active && content) setHtml(content) }).catch(() => {
      active = false
      resourceUrls.forEach(url => clientFiles.releaseResource(url))
    })
    return () => { active = false; resourceUrls.forEach(url => clientFiles.releaseResource(url)) }
  }, [sessionId, designPath, node.entry, previewPath, revision])
  if (imageUrl) return <img src={imageUrl} alt="" />
  if (!html) return null
  return <HtmlThumb html={html} width={positive(node.contentWidth) || positive(node.width) || 1200} height={positive(node.contentHeight) || positive(node.height) || 675} />
}

function HtmlThumb({ html, width, height }: { html: string; width: number; height: number }) {
  const style = { '--slide-w': `${width}px`, '--slide-h': `${height}px` } as CSSProperties
  return <span className="design-artifact-preview-page-frame">
    <iframe title="" tabIndex={-1} sandbox="allow-same-origin" srcDoc={html} style={style} />
  </span>
}

function thumbDocument(content: string): string {
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob: https: ${WORKSPACE_IMAGE_CSP_SOURCES}; style-src 'unsafe-inline'; font-src 'self' data:;">`
  return /<head[\s>]/i.test(content) ? content.replace(/<head([^>]*)>/i, `<head$1>${policy}`) : policy + content
}

function positive(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

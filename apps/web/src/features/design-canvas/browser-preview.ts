import type { CanvasNode, DesignType, HtmlCanvasNode } from '@monkeyai/protocol'

/** 能交给浏览器预览的 HTML 页面：隐藏、空白和还没提交的草稿都不算。 */
export function previewablePages(nodes: CanvasNode[] | undefined): HtmlCanvasNode[] {
  return (nodes ?? []).filter((node): node is HtmlCanvasNode => node.type === 'html' && !node.hidden && !node.empty && !node.draft)
}

/** 浏览器统一预览画布产物：已提交的非空 HTML 和非空图片都可打开。 */
export function previewableArtifacts(nodes: CanvasNode[] | undefined): CanvasNode[] {
  return (nodes ?? []).filter(node => !node.hidden && (node.type === 'image' ? !node.empty : node.type === 'html' ? !node.empty && !node.draft : false))
}

/**
 * 浏览器预览是 HTML 容器本身的能力，不由会话类型独占：海报、Logo 这类图片设计没有可预览的页面，
 * 其余会话只要有页面就能预览。原型是单页浏览，演示文稿按页翻页；未定类型的通用会话按单页浏览处理。
 */
export function supportsBrowserPreview(_designType: DesignType | undefined, artifacts: CanvasNode[]): boolean {
  return previewableArtifacts(artifacts).length > 0
}

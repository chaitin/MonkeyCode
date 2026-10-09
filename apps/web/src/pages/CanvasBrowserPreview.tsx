import { useEffect, useState } from 'react'
import type { HtmlCanvasNode, SessionFilePreview } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { connect } from '@/services/acp'
import { hydrateHtmlAssets } from '@/entities/design-canvas/html-artifact'
import { fitSlidePreview } from './fit-slide-preview'
import { guardWebPreview } from './guard-web-preview'

function relativeEntry(from: string, to: string): string {
  const source = from.split('/').slice(0, -1)
  const target = to.split('/')
  while (source.length && target.length && source[0] === target[0]) {
    source.shift()
    target.shift()
  }
  return [...source.map(() => '..'), ...target].join('/')
}

function prototypeRoutes(current: HtmlCanvasNode, nodes: HtmlCanvasNode[]): Record<string, string> {
  const routes: Record<string, string> = {}
  for (const node of nodes) routes[node.id] = relativeEntry(current.entry, node.entry)
  return routes
}

/** 把当前画布页面发布到本机地址，交给内置浏览器打开。 */
export function useCanvasBrowserNavigation(scope: WorkspaceScope, preview: { designPath: string; nodes: HtmlCanvasNode[]; focusedNodeId?: string; revision?: number; deck: boolean } | undefined, active: boolean) {
  const [published, setPublished] = useState<{ key: string; navigation: { id: number; url: string }; content: string } | null>(null)
  const node = preview?.nodes.find(item => item.id === preview.focusedNodeId) ?? preview?.nodes.at(-1)
  const path = node ? `${preview!.designPath}/${node.entry}` : undefined
  const publicationKey = path ? `${scope.accountId}:${scope.sessionId}:${path}` : ''
  useEffect(() => {
    if (!active || !path || !preview) return
    let current = true
    void connect().then(async agent => {
      const read = (assetPath: string) => agent.request<SessionFilePreview>(M.workspaceRead.name, { sessionId: scope.sessionId, path: assetPath })
      const result = await read(path)
      if (result.kind !== 'html' || typeof result.content !== 'string') throw new Error('HTML preview unavailable')
      const content = await hydrateHtmlAssets(path, result.content, read)
      const page = preview.deck ? fitSlidePreview(result.content, node?.contentWidth ?? node?.width, node?.contentHeight ?? node?.height) : guardWebPreview(content, prototypeRoutes(node!, preview.nodes))
      // runtime 把页面挂到会话的 /files 下，给出限时地址；同目录的资源从工作区读
      const { url } = await agent.request<{ url: string }>(M.workspacePublish.name, { sessionId: scope.sessionId, path, content: page })
      return { content: preview.deck ? content : page, url }
    }).then(({ content, url }) => {
      if (!current) return
      setPublished(previous => ({ key: publicationKey, content, navigation: { id: (previous?.navigation.id ?? 0) + 1, url } }))
    }).catch(() => {})
    return () => { current = false }
  }, [active, path, publicationKey, preview?.revision, preview?.deck, scope.accountId, scope.sessionId])
  return active && published?.key === publicationKey ? published : null
}

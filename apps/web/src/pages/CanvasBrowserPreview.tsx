import { useEffect, useState } from 'react'
import type { HtmlCanvasNode, SessionFilePreview } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { connect } from '@/services/acp'
import { hydrateHtmlAssets } from '@/entities/design-canvas/html-artifact'
import { fitSlidePreview } from './fit-slide-preview'

/** 把当前画布页面发布到本机地址，交给内置浏览器打开。 */
export function useCanvasBrowserNavigation(scope: WorkspaceScope, preview: { designPath: string; nodes: HtmlCanvasNode[]; focusedNodeId?: string; revision?: number; deck: boolean } | undefined, active: boolean) {
  const [navigation, setNavigation] = useState<{ id: number; url: string } | null>(null)
  const node = preview?.nodes.find(item => item.id === preview.focusedNodeId) ?? preview?.nodes.at(-1)
  const path = node ? `${preview!.designPath}/${node.entry}` : undefined
  useEffect(() => {
    if (!active || !path || !preview) return
    let current = true
    void connect().then(async agent => {
      const read = (assetPath: string) => agent.request<SessionFilePreview>(M.workspaceRead.name, { sessionId: scope.sessionId, path: assetPath })
      const result = await read(path)
      if (result.kind !== 'html' || typeof result.content !== 'string') throw new Error('HTML preview unavailable')
      const content = preview.deck ? result.content : await hydrateHtmlAssets(path, result.content, read)
      const page = preview.deck ? fitSlidePreview(content, node?.contentWidth ?? node?.width, node?.contentHeight ?? node?.height) : content
      // runtime 把页面挂到会话的 /files 下，给出限时地址；同目录的资源从工作区读
      return (await agent.request<{ url: string }>(M.workspacePublish.name, { sessionId: scope.sessionId, path, content: page })).url
    }).then(url => { if (current) setNavigation(previous => ({ id: (previous?.id ?? 0) + 1, url })) }).catch(() => {})
    return () => { current = false }
  }, [active, path, preview?.revision, preview?.deck, scope.accountId, scope.sessionId])
  return navigation
}

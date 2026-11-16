/**
 * [INPUT]: 依赖文件协调器与本机临时页面发布、HTML 素材内联和预览文档约束。
 * [OUTPUT]: 提供 useCanvasBrowserNavigation，返回已发布页面及按请求隔离的错误。
 * [POS]: 本机画布产物到内置浏览器导航的适配层；远程不启用，过期读取不覆盖当前页面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import type { HtmlCanvasNode } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { errorMessage } from '@/shared/errors'
import { hydrateHtmlAssets } from '@/entities/design-canvas/html-artifact'
import { fitSlidePreview } from './fit-slide-preview'
import { guardWebPreview } from './guard-web-preview'

/** 把当前画布页面发布到本机地址，交给内置浏览器打开。 */
export function useCanvasBrowserNavigation(scope: WorkspaceScope, preview: { designPath: string; nodes: HtmlCanvasNode[]; focusedNodeId?: string; revision?: number; refresh?: number; deck: boolean } | undefined, active: boolean) {
  const [published, setPublished] = useState<{ key: string; navigation: { id: number; url: string }; content: string } | null>(null)
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null)
  const node = preview?.nodes.find(item => item.id === preview.focusedNodeId) ?? preview?.nodes.at(-1)
  const path = node ? `${preview!.designPath}/${node.entry}` : undefined
  const publicationKey = path ? `${scope.accountId}:${scope.sessionId}:${path}` : ''
  const requestKey = `${publicationKey}:${preview?.revision}:${preview?.refresh}:${preview?.deck}`
  useEffect(() => {
    if (!active || !path || !preview) return
    let current = true
    setFailure(null)
    void connect().then(async agent => {
      const read = (assetPath: string) => clientFiles.preview(agent, { sessionId: scope.sessionId, path: assetPath })
      const result = await read(path)
      if (result.kind !== 'html' || typeof result.content !== 'string') throw new Error('HTML preview unavailable')
      // 只有幻灯片的 srcDoc 需要内联图片；原型通过 /files 读取相邻资源，避免 Base64 撑破页面发布上限。
      const link = (assetPath: string) => agent.request<{ url: string }>(M.workspaceLink.name, { sessionId: scope.sessionId, path: assetPath }).then(result => result.url)
      const content = preview.deck ? await hydrateHtmlAssets(path, result.content, read, link) : result.content
      const page = preview.deck ? fitSlidePreview(result.content, node?.contentWidth ?? node?.width, node?.contentHeight ?? node?.height) : guardWebPreview(result.content)
      // runtime 把页面挂到会话的 /files 下，给出限时地址；同目录的资源从工作区读
      const { url } = await agent.request<{ url: string }>(M.workspacePublish.name, { sessionId: scope.sessionId, path, content: page })
      return { content, url }
    }).then(({ content, url }) => {
      if (!current) return
      setPublished(previous => ({ key: publicationKey, content, navigation: { id: (previous?.navigation.id ?? 0) + 1, url } }))
    }).catch(error => {
      if (current) setFailure({ key: requestKey, message: errorMessage(error) })
    })
    return () => { current = false }
  }, [active, path, publicationKey, requestKey, scope.accountId, scope.sessionId])
  return {
    published: active && published?.key === publicationKey ? published : null,
    error: active && path && failure?.key === requestKey ? failure.message : null,
  }
}

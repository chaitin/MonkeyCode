import { useEffect, useState } from 'react'
import type { HtmlCanvasNode, SessionFilePreview } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { connect } from '@/services/acp'
import { hydrateHtmlAssets } from '@/entities/design-canvas/html-artifact'
import { HtmlPreview } from '@/features/workspace/HtmlPreview'

export function DesignArtifactPreview({ scope, designPath, nodes, focusedNodeId, revision, deck }: {
  scope: WorkspaceScope
  designPath: string
  nodes: HtmlCanvasNode[]
  focusedNodeId?: string
  revision?: number
  deck: boolean
}) {
  const [chosenId, setChosenId] = useState<string>()
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop')
  const [refresh, setRefresh] = useState(0)
  const [page, setPage] = useState<{ path: string; content: string }>()
  const [error, setError] = useState(false)
  const node = nodes.find(item => item.id === chosenId) ?? nodes.find(item => item.id === focusedNodeId) ?? nodes.at(-1)
  const path = node ? `${designPath}/${node.entry}` : undefined

  useEffect(() => {
    if (!path) { setPage(undefined); return }
    let active = true
    setPage(undefined)
    setError(false)
    void connect().then(async agent => {
      const read = (assetPath: string) => agent.request<SessionFilePreview>(M.workspaceRead.name, { sessionId: scope.sessionId, path: assetPath })
      const result = await read(path)
      if (result.kind !== 'html' || typeof result.content !== 'string') throw new Error('HTML preview unavailable')
      return hydrateHtmlAssets(path, result.content, read)
    }).then(content => { if (active) setPage({ path, content }) }).catch(() => { if (active) setError(true) })
    return () => { active = false }
  }, [scope.accountId, scope.sessionId, path, revision, refresh])

  return <div className="design-artifact-preview">
    <div className="design-artifact-preview-toolbar">
      <select aria-label="选择预览页面" value={node?.id ?? ''} disabled={!nodes.length} onChange={event => setChosenId(event.target.value)}>
        {nodes.length ? nodes.map((item, index) => <option key={item.id} value={item.id}>{item.title || `${deck ? '幻灯片' : '页面'} ${index + 1}`}</option>) : <option value="">暂无预览</option>}
      </select>
      {!deck && <div className="design-artifact-preview-devices" role="group" aria-label="预览设备">
        <button type="button" aria-pressed={viewport === 'desktop'} onClick={() => setViewport('desktop')}>桌面</button>
        <button type="button" aria-pressed={viewport === 'mobile'} onClick={() => setViewport('mobile')}>手机</button>
      </div>}
      <button type="button" disabled={!path} onClick={() => setRefresh(value => value + 1)}>刷新</button>
    </div>
    {deck && <p className="design-artifact-preview-note">此处是 HTML 辅助预览，不代表最终 PPTX 文件的实际渲染效果。</p>}
    <div className={`design-artifact-preview-stage${viewport === 'mobile' && !deck ? ' is-mobile' : ''}`}>
      {!path ? <p role="status">{deck ? '等待生成幻灯片 HTML 辅助预览' : '等待生成网页原型'}</p>
        : error ? <p role="alert">预览加载失败，请检查页面文件。</p>
          : page?.path !== path ? <p role="status">正在加载预览…</p>
            : <div className="design-artifact-preview-frame"><HtmlPreview key={`${path}:${revision}:${refresh}`} scope={scope} path={path} content={page.content} /></div>}
    </div>
  </div>
}

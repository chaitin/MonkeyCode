import { useEffect, useState } from 'react'
import type { HtmlCanvasNode, SessionFilePreview } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { connect } from '@/services/acp'
import { hydrateHtmlAssets } from '@/entities/design-canvas/html-artifact'
import { HtmlPreview } from '@/features/workspace/HtmlPreview'
import { host } from '@/services/host'
import { fitSlidePreview } from './fit-slide-preview'
import { guardWebPreview } from './guard-web-preview'
import { SlidePageThumb } from './SlidePageThumb'

export function DesignArtifactPreview({ scope, designPath, nodes, focusedNodeId, revision, deck }: {
  scope: WorkspaceScope
  designPath: string
  nodes: HtmlCanvasNode[]
  focusedNodeId?: string
  revision?: number
  deck: boolean
}) {
  const [chosenId, setChosenId] = useState(focusedNodeId)
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop')
  const [refresh, setRefresh] = useState(0)
  const [page, setPage] = useState<{ path: string; content: string }>()
  const [error, setError] = useState(false)
  useEffect(() => { if (focusedNodeId) setChosenId(focusedNodeId) }, [focusedNodeId])
  const node = nodes.find(item => item.id === chosenId) ?? nodes.find(item => item.id === focusedNodeId) ?? nodes.at(-1)
  const index = node ? nodes.findIndex(item => item.id === node.id) : -1
  const step = (delta: number) => {
    const next = nodes[index + delta]
    if (next) setChosenId(next.id)
  }
  useEffect(() => {
    if (!deck) return
    const editable = () => document.activeElement instanceof HTMLElement && Boolean(document.activeElement.closest('input, textarea, select, [contenteditable="true"]'))
    const turn = (delta: 1 | -1) => { if (!editable()) step(delta) }
    const stop = host.htmlPreview.onPageTurn?.(turn)
    if (host.kind === 'electron') return () => stop?.()
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.metaKey || event.ctrlKey || ![' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) || editable()) return
      event.preventDefault()
      turn(event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      stop?.()
    }
  }, [deck, index, nodes])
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
      const link = (assetPath: string) => agent.request<{ url: string }>(M.workspaceLink.name, { sessionId: scope.sessionId, path: assetPath }).then(result => result.url)
      return hydrateHtmlAssets(path, result.content, read, link)
    }).then(content => { if (active) setPage({ path, content }) }).catch(() => { if (active) setError(true) })
    return () => { active = false }
  }, [scope.accountId, scope.sessionId, path, revision, refresh])

  return <div className="design-artifact-preview">
    <div className="design-artifact-preview-toolbar">
      <button type="button" aria-label="上一页" disabled={index <= 0} onClick={() => step(-1)}>上一页</button>
      <select aria-label="选择预览页面" value={node?.id ?? ''} disabled={!nodes.length} onChange={event => setChosenId(event.target.value)}>
        {nodes.length ? nodes.map((item, index) => <option key={item.id} value={item.id}>{item.title || `${deck ? '幻灯片' : '页面'} ${index + 1}`}</option>) : <option value="">暂无预览</option>}
      </select>
      <button type="button" aria-label="下一页" disabled={index < 0 || index >= nodes.length - 1} onClick={() => step(1)}>下一页</button>
      {!deck && <div className="design-artifact-preview-devices" role="group" aria-label="预览设备">
        <button type="button" aria-pressed={viewport === 'desktop'} onClick={() => setViewport('desktop')}>桌面</button>
        <button type="button" aria-pressed={viewport === 'mobile'} onClick={() => setViewport('mobile')}>手机</button>
      </div>}
      <button type="button" disabled={!path} onClick={() => setRefresh(value => value + 1)}>刷新</button>
    </div>
    {deck && <p className="design-artifact-preview-note">此处展示可编辑 PPTX 的 HTML 页面来源；导出后仍需检查 Office 中的字体和排版。</p>}
    <div className="design-artifact-preview-body">
    {deck && <ol className="design-artifact-preview-pages" aria-label="幻灯片列表">
      {nodes.map((item, pageIndex) => <li key={item.id}>
        <button type="button" className={item.id === node?.id ? 'is-current' : undefined} aria-current={item.id === node?.id ? 'true' : undefined} onClick={() => setChosenId(item.id)}>
          <span>{pageIndex + 1}</span>
          <span className="design-artifact-preview-page-card">
            <SlidePageThumb sessionId={scope.sessionId} designPath={designPath} node={item} revision={revision} />
            <small>{item.title || `幻灯片 ${pageIndex + 1}`}</small>
          </span>
        </button>
      </li>)}
    </ol>}
    <div className={`design-artifact-preview-stage${deck ? ' is-deck' : ''}${viewport === 'mobile' && !deck ? ' is-mobile' : ''}`}>
      {!path ? <p role="status">{deck ? '等待生成幻灯片 HTML 页面' : '等待生成网页原型'}</p>
        : error ? <p role="alert">预览加载失败，请检查页面文件。</p>
          : page?.path !== path ? <p role="status">正在加载预览…</p>
            : <div className="design-artifact-preview-frame"><HtmlPreview key={`${path}:${revision}:${refresh}`} scope={scope} path={path} pageTurns={deck} content={deck ? fitSlidePreview(page.content, node?.contentWidth ?? node?.width, node?.contentHeight ?? node?.height) : guardWebPreview(page.content)} /></div>}
    </div>
    </div>
  </div>
}

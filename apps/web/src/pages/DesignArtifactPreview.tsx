import { useEffect, useState } from 'react'
import { loadImagePreview } from '@/entities/image-preview/preview'
import type { HtmlCanvasNode, SessionFilePreview } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { connect } from '@/services/acp'
import { hydrateHtmlAssets } from '@/entities/design-canvas/html-artifact'
import { HtmlPreview } from '@/features/workspace/HtmlPreview'
import { host } from '@/services/host'
import { fitSlidePreview } from './fit-slide-preview'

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
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.metaKey || event.ctrlKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable]')) return
      event.preventDefault()
      step(event.key === 'ArrowRight' ? 1 : -1)
    }
    window.addEventListener('keydown', onKey)
    const stop = host.htmlPreview.onPageTurn?.(delta => step(delta))
    return () => {
      window.removeEventListener('keydown', onKey)
      stop?.()
    }
  }, [index, nodes])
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
    {deck && <p className="design-artifact-preview-note">此处是 HTML 辅助预览，不代表最终 PPTX 文件的实际渲染效果。</p>}
    <div className="design-artifact-preview-body">
    {deck && <ol className="design-artifact-preview-pages" aria-label="幻灯片列表">
      {nodes.map((item, pageIndex) => <li key={item.id}>
        <button type="button" className={item.id === node?.id ? 'is-current' : undefined} aria-current={item.id === node?.id ? 'true' : undefined} onClick={() => setChosenId(item.id)}>
          <span>{pageIndex + 1}</span>
          <span className="design-artifact-preview-page-card">
            {item.preview && <SlideThumb sessionId={scope.sessionId} path={`${designPath}/${item.preview}`} />}
            <small>{item.title || `幻灯片 ${pageIndex + 1}`}</small>
          </span>
        </button>
      </li>)}
    </ol>}
    <div className={`design-artifact-preview-stage${deck ? ' is-deck' : ''}${viewport === 'mobile' && !deck ? ' is-mobile' : ''}`}>
      {!path ? <p role="status">{deck ? '等待生成幻灯片 HTML 辅助预览' : '等待生成网页原型'}</p>
        : error ? <p role="alert">预览加载失败，请检查页面文件。</p>
          : page?.path !== path ? <p role="status">正在加载预览…</p>
            : <div className="design-artifact-preview-frame"><HtmlPreview key={`${path}:${revision}:${refresh}`} scope={scope} path={path} content={deck ? fitSlidePreview(page.content, node?.contentWidth ?? node?.width, node?.contentHeight ?? node?.height) : page.content} /></div>}
    </div>
    </div>
  </div>
}

function SlideThumb({ sessionId, path }: { sessionId: string; path: string }) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let active = true
    void loadImagePreview({ kind: 'workspace', sessionId, path }).then(preview => {
      if (active && preview.kind === 'image') setUrl(preview.url)
    }).catch(() => {})
    return () => { active = false }
  }, [sessionId, path])
  return url ? <img src={url} alt="" /> : null
}

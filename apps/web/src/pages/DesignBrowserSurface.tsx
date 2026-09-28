import { useEffect, useState } from 'react'
import type { HtmlCanvasNode, SessionFilePreview } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { BrowserPane } from '@/features/workspace/BrowserPane'
import { connect } from '@/services/acp'
import { host } from '@/services/host'
import { loadImagePreview } from '@/entities/image-preview/preview'
import { useCanvasBrowserNavigation } from './CanvasBrowserPreview'
import { assignSlidePages, deckSlideOrder, slideMarker } from './deck-slide-order'

/** 幻灯片列表在左，顶部用内置浏览器地址栏，不再使用上一页/下一页工具条。 */
export function DesignBrowserSurface({ scope, designPath, nodes, focusedNodeId, revision, deck, active, navigation }: {
  scope: WorkspaceScope
  designPath: string
  nodes: HtmlCanvasNode[]
  focusedNodeId?: string
  revision?: number
  deck: boolean
  active: boolean
  navigation: { id: number; url: string } | null
}) {
  const [footerPages, setFooterPages] = useState<Record<string, number>>({})
  useEffect(() => {
    if (!deck) return
    let current = true
    void connect().then(async agent => {
      const found: Record<string, ReturnType<typeof slideMarker>> = {}
      await Promise.all(nodes.map(async item => {
        const result = await agent.request<SessionFilePreview>(M.workspaceRead.name, { sessionId: scope.sessionId, path: `${designPath}/${item.entry}` })
        found[item.id] = result.kind === 'html' && typeof result.content === 'string' ? slideMarker(result.content) : undefined
      }))
      if (current) setFooterPages(assignSlidePages(nodes.map(item => item.id), found))
    }).catch(() => {})
    return () => { current = false }
  }, [deck, designPath, revision, scope.sessionId, nodes])
  const slides = deck ? deckSlideOrder(nodes, footerPages) : nodes
  const [chosenId, setChosenId] = useState(focusedNodeId)
  useEffect(() => { if (focusedNodeId) setChosenId(focusedNodeId) }, [focusedNodeId])
  const node = slides.find(item => item.id === chosenId) ?? slides.find(item => item.id === focusedNodeId) ?? slides.at(0)
  const index = node ? slides.findIndex(item => item.id === node.id) : -1
  const step = (delta: number) => {
    const next = slides[index + delta]
    if (next) setChosenId(next.id)
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!deck || event.altKey || event.metaKey || event.ctrlKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable]')) return
      event.preventDefault()
      step(event.key === 'ArrowRight' ? 1 : -1)
    }
    window.addEventListener('keydown', onKey)
    const stop = host.htmlPreview.onPageTurn?.(delta => { if (deck) step(delta) })
    return () => {
      window.removeEventListener('keydown', onKey)
      stop?.()
    }
  }, [deck, index, slides])
  const published = useCanvasBrowserNavigation(scope, { designPath, nodes: slides, focusedNodeId: node?.id, revision, deck }, active)
  return <div className="design-artifact-preview-body">
    {deck && <ol className="design-artifact-preview-pages" aria-label="幻灯片列表">
      {slides.map((item, pageIndex) => <li key={item.id}>
        <button type="button" className={item.id === node?.id ? 'is-current' : undefined} aria-current={item.id === node?.id ? 'true' : undefined} onClick={() => setChosenId(item.id)}>
          <span>{footerPages[item.id] ?? pageIndex + 1}</span>
          <span className="design-artifact-preview-page-card">
            {item.preview && <SlideThumb sessionId={scope.sessionId} path={`${designPath}/${item.preview}`} />}
            <small>{item.title || `幻灯片 ${pageIndex + 1}`}</small>
          </span>
        </button>
      </li>)}
    </ol>}
    <BrowserPane scope={scope} active={active} navigation={published ?? navigation} />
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

import { useEffect, useRef, useState } from 'react'
import type { HtmlCanvasNode, SessionFilePreview } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { BrowserPane } from '@/features/workspace/BrowserPane'
import { connect } from '@/services/acp'
import { host } from '@/services/host'
import { useCanvasBrowserNavigation } from './CanvasBrowserPreview'
import { SlidePageThumb } from './SlidePageThumb'
import { assignSlidePages, deckSlideOrder, slideMarker } from './deck-slide-order'

/** 幻灯片列表在左，顶部仍是浏览器。没有幻灯片时不显示左侧列表。 */
export function DesignBrowserSurface({ scope, designPath, nodes, focusedNodeId, revision, deck, active, navigation, onShowCanvas }: {
  scope: WorkspaceScope
  designPath: string
  nodes: HtmlCanvasNode[]
  focusedNodeId?: string
  revision?: number
  deck: boolean
  active: boolean
  navigation: { id: number; url: string } | null
  onShowCanvas?(): void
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
  const slidesRef = useRef(slides)
  const focusedRef = useRef(focusedNodeId)
  const stepRef = useRef<(delta: number) => void>(() => {})
  slidesRef.current = slides
  focusedRef.current = focusedNodeId
  stepRef.current = (delta: number) => {
    setChosenId(current => {
      const list = slidesRef.current
      const index = list.findIndex(item => item.id === (current ?? focusedRef.current))
      const next = list[(index < 0 ? 0 : index) + delta]
      return next?.id ?? current
    })
  }
  useEffect(() => {
    if (!deck || !active) return
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.metaKey || event.ctrlKey || ![' ', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
      const target = event.target
      if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]')) return
      event.preventDefault()
      stepRef.current(event.key === 'ArrowLeft' ? -1 : 1)
    }
    window.addEventListener('keydown', onKey)
    const stop = host.htmlPreview.onPageTurn?.(delta => stepRef.current(delta))
    return () => {
      window.removeEventListener('keydown', onKey)
      stop?.()
    }
  }, [deck, active])
  const published = useCanvasBrowserNavigation(scope, { designPath, nodes: slides, focusedNodeId: node?.id, revision, deck }, active)
  const pages = deck && slides.length > 0 ? <ol className="design-artifact-preview-pages" aria-label="幻灯片列表">
    {slides.map((item, pageIndex) => <li key={item.id}>
      <button type="button" className={item.id === node?.id ? 'is-current' : undefined} aria-current={item.id === node?.id ? 'true' : undefined} onClick={() => setChosenId(item.id)}>
        <span>{footerPages[item.id] ?? pageIndex + 1}</span>
        <span className="design-artifact-preview-page-card">
          <SlidePageThumb sessionId={scope.sessionId} designPath={designPath} node={item} revision={revision} />
          <small>{item.title || `幻灯片 ${pageIndex + 1}`}</small>
        </span>
      </button>
    </li>)}
  </ol> : undefined
  return <BrowserPane scope={scope} active={active} navigation={published ?? navigation} variant="design" onShowCanvas={onShowCanvas} sidebar={pages} letterbox={Boolean(deck && pages)} pageTurnUrl={deck && pages ? published?.url : undefined} />
}

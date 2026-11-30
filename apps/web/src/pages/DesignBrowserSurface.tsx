/**
 * [INPUT]: 依赖画布产物、会话作用域、文件协调器、本机浏览器导航与受限 HTML 预览。
 * [OUTPUT]: 提供 DesignBrowserSurface，组合产物预览、幻灯片列表和翻页操作；产物更新固定投递主标签，不覆盖新标签。
 * [POS]: 本机使用 BrowserPane，远程使用文件预览；远程不调用临时发布或本机会话浏览器。工具外框由 WorkbenchTools 提供。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { CanvasNode, HtmlCanvasNode, ImageCanvasNode } from '@monkeyai/protocol'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { BrowserPane, type BrowserAnnotationActions } from '@/features/workspace/BrowserPane'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { host, windowTarget } from '@/services/host'
import { useCanvasBrowserNavigation } from './CanvasBrowserPreview'
import { DesignArtifactPreview } from './DesignArtifactPreview'
import { SlidePageThumb } from './SlidePageThumb'
import { assignSlidePages, deckSlideOrder, slideMarker } from './deck-slide-order'

/** 幻灯片列表在左，顶部仍是浏览器。没有幻灯片时不显示左侧列表。 */
export function DesignBrowserSurface({ scope, designPath, nodes, focusedNodeId, revision, deck, active, navigation, onShowCanvas, surfaceNavigation, navigationOnly, onClosePanel, annotation }: {
  scope: WorkspaceScope
  designPath: string
  nodes: CanvasNode[]
  focusedNodeId?: string
  revision?: number
  deck: boolean
  active: boolean
  navigation: { id: number; url: string } | null
  onShowCanvas?(): void
  surfaceNavigation?: ReactNode
  navigationOnly?: boolean
  onClosePanel?(): void
  annotation?: BrowserAnnotationActions
}) {
  const { t, i18n } = useTranslation()
  const remote = windowTarget()?.transport === 'relay'
  const [footerPages, setFooterPages] = useState<Record<string, number>>({})
  const [contentRefresh, setContentRefresh] = useState(0)
  const htmlNodes = useMemo(() => nodes.filter((item): item is HtmlCanvasNode => item.type === 'html'), [nodes])
  useEffect(() => {
    if (!deck) return
    let current = true
    void connect().then(async agent => {
      const found: Record<string, ReturnType<typeof slideMarker>> = {}
      await Promise.all(htmlNodes.map(async item => {
        const result = await clientFiles.preview(agent, { sessionId: scope.sessionId, path: `${designPath}/${item.entry}` })
        found[item.id] = result.kind === 'html' && typeof result.content === 'string' ? slideMarker(result.content) : undefined
      }))
      if (current) setFooterPages(assignSlidePages(nodes.map(item => item.id), found))
    }).catch(() => {})
    return () => { current = false }
  }, [deck, designPath, revision, scope.sessionId, htmlNodes])
  const slides = deck ? deckSlideOrder(htmlNodes, footerPages) : htmlNodes
  const artifacts: CanvasNode[] = deck ? slides : nodes
  const [chosenId, setChosenId] = useState(focusedNodeId)
  useEffect(() => { if (focusedNodeId) setChosenId(focusedNodeId) }, [focusedNodeId])
  // 多个可预览容器没有明确目标时不要猜测；保留浏览器默认起始页。唯一产物仍可直接预览。
  const node = artifacts.find(item => item.id === chosenId) ?? artifacts.find(item => item.id === focusedNodeId) ?? (artifacts.length === 1 ? artifacts[0] : undefined)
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
    if (!deck || !active || remote) return
    const editable = () => document.activeElement instanceof HTMLElement && Boolean(document.activeElement.closest('input, textarea, select, [contenteditable="true"]'))
    const turn = (delta: 1 | -1) => { if (!editable()) stepRef.current(delta) }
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
  }, [deck, active, remote])
  const { published, error } = useCanvasBrowserNavigation(scope, { designPath, nodes: htmlNodes, focusedNodeId: node?.type === 'html' ? node.id : undefined, revision, refresh: contentRefresh, deck }, !remote && active && node?.type === 'html')
  const previewKey = `${scope.accountId}:${scope.sessionId}:${designPath}`
  const displayedSlide = useRef<{ previewKey: string; published: NonNullable<typeof published>; node: HtmlCanvasNode; identity: string } | undefined>(undefined)
  if (displayedSlide.current?.previewKey !== previewKey) displayedSlide.current = undefined
  // 帧身份只随实际发布成功的版本变化，不能把等待中的 revision/refresh 套到旧内容上。
  if (published && node?.type === 'html') displayedSlide.current = { previewKey, published, node, identity: `${previewKey}:${node.id}:${published.navigation.id}` }
  const displayed = deck && node?.type === 'html' ? displayedSlide.current : undefined
  // 远程产物沿文件预览通道展示；会话浏览器与临时发布仍只对本机开放。
  if (remote) {
    if (node?.type === 'html') return <DesignArtifactPreview scope={scope} designPath={designPath} nodes={slides} focusedNodeId={node.id} revision={revision} deck={deck} active={active} />
    if (node?.type === 'image') return <div className="design-artifact-preview">
      <div className="design-artifact-preview-toolbar"><button type="button" onClick={() => setContentRefresh(value => value + 1)}>{t('workspace.browser.reload')}</button></div>
      {active && <ArtifactImagePreview scope={scope} designPath={designPath} node={node} revision={`${revision}:${contentRefresh}`} />}
    </div>
    return <div className="workspace-placeholder">{t('desktopWorkbench.chooseItem')}</div>
  }
  const content = error
    ? <div className="workspace-placeholder" role="alert">
      <p>{t('desktopWorkbench.unavailable')}</p>
      <small className="max-w-lg break-all">{error}</small>
      <button type="button" className="text-sm underline" onClick={() => setContentRefresh(value => value + 1)}>{t('desktopWorkbench.retry')}</button>
    </div>
    : node?.type === 'image'
    ? <ArtifactImagePreview scope={scope} designPath={designPath} node={node} revision={`${revision}:${contentRefresh}`} />
    : displayed
    ? <SlidePreviewFrame identity={displayed.identity} content={displayed.published.content} width={displayed.node.contentWidth ?? displayed.node.width} height={displayed.node.contentHeight ?? displayed.node.height} />
    : undefined
  const pages = deck && slides.length > 0 ? <ol className="design-artifact-preview-pages" aria-label={t('desktopWorkbench.slides')}>
    {slides.map((item, pageIndex) => <li key={item.id}>
      <button type="button" className={item.id === node?.id ? 'is-current' : undefined} aria-current={item.id === node?.id ? 'true' : undefined} onClick={() => setChosenId(item.id)}>
        <span>{footerPages[item.id] ?? pageIndex + 1}</span>
        <span className="design-artifact-preview-page-card">
          <SlidePageThumb sessionId={scope.sessionId} designPath={designPath} node={item} revision={revision} />
          <small dir="auto">{item.title || t('desktopWorkbench.slide', { index: pageIndex + 1 })}</small>
        </span>
      </button>
    </li>)}
  </ol> : undefined
  return <BrowserPane annotation={annotation} key={node ? 'artifact-preview' : 'default-browser'} scope={scope} active={active} navigation={node && !error ? displayed?.published.navigation ?? published?.navigation ?? navigation : null} navigationTarget="main" onShowCanvas={onShowCanvas} surfaceNavigation={surfaceNavigation} navigationOnly={navigationOnly} onClosePanel={onClosePanel} sidebar={node ? pages : undefined} letterbox={Boolean(node && deck && pages)} pageTurnUrl={node && deck && pages && !error ? displayed?.published.navigation.url : undefined} content={content} contentTitle={node?.title || (node?.type === 'image' ? '图片预览' : deck ? '演示文稿预览' : '设计预览')} onReloadContent={() => setContentRefresh(value => value + 1)} />
}

function ArtifactImagePreview({ scope, designPath, node, revision }: { scope: WorkspaceScope; designPath: string; node: ImageCanvasNode; revision: string }) {
  const { t } = useTranslation()
  const [url, setUrl] = useState<string>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let current = true
    let resourceUrl: string | undefined
    setUrl(undefined)
    setFailed(false)
    void connect().then(agent => clientFiles.resourceUrl(agent, { sessionId: scope.sessionId, path: `${designPath}/${node.source}` }))
      .then(value => { if (current) { resourceUrl = value; setUrl(value) } else clientFiles.releaseResource(value) }).catch(() => { if (current) setFailed(true) })
    return () => { current = false; if (resourceUrl) clientFiles.releaseResource(resourceUrl) }
  }, [designPath, node.source, revision, scope.sessionId])
  return <div className="design-artifact-image-preview">{url && !failed
    ? <img src={url} alt={node.title ?? ''} draggable={false} onError={() => setFailed(true)} />
    : <span>{failed ? t('image.unavailable') : t('imageGeneration.loading')}</span>}</div>
}

interface SlideFrame {
  identity: string
  content: string
  width: number
  height: number
}

function SlidePreviewFrame({ identity, content, width, height }: { identity: string; content: string; width?: number; height?: number }) {
  const { t } = useTranslation()
  const frame = (): SlideFrame => ({ identity, content, width: width && width > 0 ? width : 1920, height: height && height > 0 ? height : 1080 })
  const container = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [current, setCurrent] = useState<SlideFrame>(frame)
  const [pending, setPending] = useState<SlideFrame>()
  useEffect(() => {
    if (identity !== current.identity) setPending(frame())
  }, [identity, content, width, height, current.identity])
  useLayoutEffect(() => {
    const element = container.current
    if (!element) return
    const measure = () => {
      const bounds = element.getBoundingClientRect()
      if (bounds.width > 0 && bounds.height > 0) setSize({ width: bounds.width, height: bounds.height })
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    observer?.observe(element)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [])
  const style = (item: SlideFrame, visible: boolean) => {
    const scale = Math.min(size.width / item.width, size.height / item.height)
    const ready = Number.isFinite(scale) && scale > 0
    return {
      position: 'absolute' as const,
      width: item.width,
      height: item.height,
      border: 0,
      display: 'block',
      transformOrigin: '0 0',
      transform: ready ? `translate(${(size.width - item.width * scale) / 2}px, ${(size.height - item.height * scale) / 2}px) scale(${scale})` : undefined,
      visibility: ready && visible ? 'visible' as const : 'hidden' as const,
    }
  }
  const showPending = (item: SlideFrame) => {
    setCurrent(currentFrame => item.identity === pending?.identity ? item : currentFrame)
    setPending(candidate => candidate?.identity === item.identity ? undefined : candidate)
  }
  return <div ref={container} style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', background: '#f4f4f5' }}>
    <iframe key={current.identity} title={t('desktopWorkbench.slidePreview')} srcDoc={current.content} sandbox="allow-scripts" allow="autoplay" referrerPolicy="no-referrer" style={style(current, true)} />
    {pending && <iframe key={pending.identity} title={t('desktopWorkbench.loadingSlide')} srcDoc={pending.content} sandbox="allow-scripts" allow="autoplay" referrerPolicy="no-referrer" style={style(pending, false)} onLoad={() => showPending(pending)} />}
  </div>
}

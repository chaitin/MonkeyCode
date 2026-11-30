/**
 * [INPUT]: 依赖文件协调器、HTML 素材内联、页面约束及 HtmlPreview 的受限预览。
 * [OUTPUT]: 提供 HTML 产物分页、设备尺寸切换、刷新与幻灯片翻页；隐藏时释放原生预览和翻页订阅。
 * [POS]: 画布产物与文件预览通道的连接层；不调用会话浏览器导航或临时页面发布。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useEffect, useState } from 'react'
import type { HtmlCanvasNode } from '@monkeyai/protocol'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { hydrateHtmlAssets } from '@/entities/design-canvas/html-artifact'
import { HtmlPreview } from '@/features/workspace/HtmlPreview'
import { host } from '@/services/host'
import { SelectField } from '@/shared/ui/SelectField'
import { fitSlidePreview } from './fit-slide-preview'
import { guardWebPreview } from './guard-web-preview'
import { SlidePageThumb } from './SlidePageThumb'

export function DesignArtifactPreview({ scope, designPath, nodes, focusedNodeId, revision, deck, active = true }: {
  scope: WorkspaceScope
  designPath: string
  nodes: HtmlCanvasNode[]
  focusedNodeId?: string
  revision?: number
  deck: boolean
  active?: boolean
}) {
  const { t, i18n } = useTranslation()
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
    if (!deck || !active) return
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
  }, [deck, active, index, nodes])
  const path = node ? `${designPath}/${node.entry}` : undefined

  useEffect(() => {
    if (!active) return
    if (!path) { setPage(undefined); return }
    let current = true
    setPage(undefined)
    setError(false)
    const resourceUrls: string[] = []
    void connect().then(async agent => {
      const read = (assetPath: string) => clientFiles.preview(agent, { sessionId: scope.sessionId, path: assetPath })
      const result = await read(path)
      if (result.kind !== 'html' || typeof result.content !== 'string') throw new Error('HTML preview unavailable')
      const link = async (assetPath: string) => {
        const url = await clientFiles.resourceUrl(agent, { sessionId: scope.sessionId, path: assetPath })
        if (current) resourceUrls.push(url)
        else clientFiles.releaseResource(url)
        return url
      }
      return hydrateHtmlAssets(path, result.content, read, link)
    }).then(content => { if (current) setPage({ path, content }) }).catch(() => {
      if (current) setError(true)
      current = false
      resourceUrls.forEach(url => clientFiles.releaseResource(url))
    })
    return () => { current = false; resourceUrls.forEach(url => clientFiles.releaseResource(url)) }
  }, [active, scope.accountId, scope.sessionId, path, revision, refresh])

  return <div className="design-artifact-preview">
    <div className="design-artifact-preview-toolbar">
      <button type="button" aria-label={t('desktopWorkbench.previous')} disabled={index <= 0} onClick={() => step(-1)}>{t('desktopWorkbench.previous')}</button>
      <SelectField label={t('desktopWorkbench.pickPage')} value={node?.id ?? ''} disabled={!nodes.length} options={nodes.length ? nodes.map((item, index) => ({ value: item.id, label: item.title || t(deck ? 'desktopWorkbench.slide' : 'desktopWorkbench.page', { index: index + 1 }) })) : [{ value: '', label: t('desktopWorkbench.none') }]} onChange={setChosenId} />
      <button type="button" aria-label={t('desktopWorkbench.next')} disabled={index < 0 || index >= nodes.length - 1} onClick={() => step(1)}>{t('desktopWorkbench.next')}</button>
      {!deck && <div className="design-artifact-preview-devices" role="group" aria-label={t('desktopWorkbench.viewport')}>
        <button type="button" aria-pressed={viewport === 'desktop'} onClick={() => setViewport('desktop')}>{t('desktopWorkbench.desktop')}</button>
        <button type="button" aria-pressed={viewport === 'mobile'} onClick={() => setViewport('mobile')}>{t('desktopWorkbench.phone')}</button>
      </div>}
      <button type="button" disabled={!path} onClick={() => setRefresh(value => value + 1)}>{t('workspace.browser.reload')}</button>
    </div>
    {deck && <p className="design-artifact-preview-note">{t('desktopWorkbench.pptx')}</p>}
    <div className="design-artifact-preview-body">
    {deck && <ol className="design-artifact-preview-pages" aria-label={t('desktopWorkbench.slides')}>
      {nodes.map((item, pageIndex) => <li key={item.id}>
        <button type="button" className={item.id === node?.id ? 'is-current' : undefined} aria-current={item.id === node?.id ? 'true' : undefined} onClick={() => setChosenId(item.id)}>
          <span>{(pageIndex + 1).toLocaleString(i18n.language)}</span>
          <span className="design-artifact-preview-page-card">
            <SlidePageThumb sessionId={scope.sessionId} designPath={designPath} node={item} revision={revision} />
            <small dir="auto">{item.title || t('desktopWorkbench.slide', { index: pageIndex + 1 })}</small>
          </span>
        </button>
      </li>)}
    </ol>}
    <div className={`design-artifact-preview-stage${deck ? ' is-deck' : ''}${viewport === 'mobile' && !deck ? ' is-mobile' : ''}`}>
      {!active ? null : !path ? <p role="status">{deck ? t('desktopWorkbench.waitSlides') : t('desktopWorkbench.waitWeb')}</p>
        : error ? <p role="alert">{t('desktopWorkbench.loadFailed')}</p>
          : page?.path !== path ? <p role="status">{t('desktopWorkbench.loading')}</p>
            : <div className="design-artifact-preview-frame"><HtmlPreview key={`${path}:${revision}:${refresh}`} scope={scope} path={path} pageTurns={deck} content={deck ? fitSlidePreview(page.content, node?.contentWidth ?? node?.width, node?.contentHeight ?? node?.height) : guardWebPreview(page.content)} /></div>}
    </div>
    </div>
  </div>
}

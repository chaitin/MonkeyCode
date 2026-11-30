/**
 * [INPUT]: 依赖窗口词表、画布节点名称、画布图层、ACP 工作目录查询、图片预览与工作区拖动契约。
 * [OUTPUT]: 提供 CanvasAssetSidebar、图层转换和素材筛选；通过回调选择、排序、移动或放置素材。切换语言保留目录、过滤与选中图层。
 * [POS]: 画布内部的素材侧栏；只读取目录与图片，节点变更由画布执行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { canvasNodeLabel } from './CanvasNodeIdentity'
import { useEffect, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowLeft01Icon, Cancel01Icon, File01Icon, Folder01Icon, Image01Icon, Upload01Icon } from '@hugeicons/core-free-icons'
import type { CanvasNode, DesignType, WorkspaceDirectory } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { connect } from '@/services/acp'
import { serializeWorkspaceImageDrag, WORKSPACE_IMAGE_DRAG_TYPE } from '@/shared/workspace-image-drag'
import { SlidingTrack } from '@monkeyai/ui/components/sliding-indicator'
import { loadImagePreview } from '@/entities/image-preview/preview'

export type AssetPanelMode = 'canvas' | 'workspace'
const CANVAS_LAYER_DRAG_TYPE = 'application/x-monkeyai-canvas-layer'

const PLACEABLE = /\.(png|jpe?g|webp)$/i
const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp|svg|avif|heic)$/i

type WorkspaceEntry = WorkspaceDirectory['entries'][number]

export function canvasAssetCollection(designType?: DesignType) {
  switch (designType) {
    case 'slide_deck': return { title: 'presentation', group: 'pages' }
    case 'prototype': case 'web_clone': case 'wireframe': case 'mobile': case 'live_artifact': return { title: 'screens', group: 'pages' }
    case 'document': return { title: 'document', group: 'pages' }
    case 'video': case 'hyperframes': return { title: 'scenes', group: 'scenes' }
    case 'brand': case 'design_system': return { title: 'brand', group: 'brand' }
    default: return { title: 'layers', group: 'layers' }
  }
}

/** 素材面板只暴露用户可理解的目录和可放入画布的图片，内部目录不作为产品信息泄露。 */
export function visibleWorkspaceAssets(entries: WorkspaceEntry[]): WorkspaceEntry[] {
  return entries.filter(entry => !entry.name.startsWith('.') && (entry.kind === 'directory' || (entry.kind !== 'symlink' && PLACEABLE.test(entry.name))))
}

function fileName(path: string): string {
  return path.split('/').pop() || path
}

function parentDirectory(path: string): string | null {
  if (!path) return null
  const slash = path.lastIndexOf('/')
  return slash < 0 ? '' : path.slice(0, slash)
}

export interface CanvasLayerItem {
  id: string
  name: string
  path: string
  image: boolean
  locked: boolean
}

/** 画布图层，从上到下。每个节点单独一行，顺序就是叠放顺序。 */
export function canvasLayers(nodes: CanvasNode[], designPath: string, t: TFunction, lockedIds: ReadonlySet<string> = new Set()): CanvasLayerItem[] {
  return [...nodes].sort((a, b) => b.zIndex - a.zIndex).map(node => {
    const relative = node.type === 'html' ? node.entry : node.type === 'image' || node.type === 'video' || node.type === 'audio' ? node.source ?? '' : ''
    return {
      id: node.id,
      name: node.title || fileName(relative) || canvasNodeLabel(node, t),
      path: relative ? `${designPath}/${relative}` : '',
      image: node.type === 'image' || IMAGE_FILE.test(relative),
      locked: lockedIds.has(node.id),
    }
  })
}

function AssetThumb({ sessionId, path }: { sessionId: string; path: string }) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let active = true
    void loadImagePreview({ kind: 'workspace', sessionId, path }).then(preview => {
      if (active && preview.kind === 'image') setUrl(preview.url)
    }).catch(() => {})
    return () => { active = false }
  }, [sessionId, path])
  return url
    ? <img src={url} alt="" draggable={false} />
    : <HugeiconsIcon icon={Image01Icon} size={16} strokeWidth={1.6} aria-hidden="true" />
}

export function CanvasAssetSidebar({ sessionId, designType, mode, layers, selectedId, refreshKey, onModeChange, onFocus, onReorder, onMove, onPlace, onUpload, onClose }: {
  sessionId: string
  designType?: DesignType
  mode: AssetPanelMode
  layers: CanvasLayerItem[]
  selectedId?: string
  refreshKey: number
  onModeChange(mode: AssetPanelMode): void
  onFocus(nodeId: string): void
  onReorder(nodeId: string, direction: -1 | 1): void
  onMove(nodeId: string, toIndex: number): void
  onPlace(path: string, name: string): void
  onUpload(files: File[]): void
  onClose(): void
}) {
  const { t, i18n } = useTranslation()
  const [directory, setDirectory] = useState('')
  const [draggingId, setDraggingId] = useState<string>()
  const [dropAt, setDropAt] = useState<number>()
  const [query, setQuery] = useState('')
  const [listing, setListing] = useState<{ sessionId: string; directory: string; entries: WorkspaceEntry[] }>()
  const [loading, setLoading] = useState(false)
  const [missing, setMissing] = useState(false)
  const searchText = (value: string) => value.normalize('NFC').toLocaleLowerCase(i18n.language)
  const needle = searchText(query.trim())
  const collection = canvasAssetCollection(designType)
  const groupKey = 'canvasAssets.' + collection.group
  const heading = t('canvasAssets.titles.' + collection.title)
  const searchLabel = mode === 'canvas' ? t(groupKey + '.search') : t('mediaTimeline.assets.searchImages')

  useEffect(() => { setDirectory(''); setQuery(''); setDraggingId(undefined); setDropAt(undefined) }, [mode])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  useEffect(() => {
    if (mode !== 'workspace') return
    let active = true
    setLoading(true)
    setMissing(false)
    void connect().then(agent => agent.request<WorkspaceDirectory>(M.workspaceList.name, { sessionId, path: directory }))
      .then(next => { if (active) setListing({ sessionId, directory, entries: next.entries }) })
      .catch(() => { if (active) { setListing(undefined); setMissing(true) } })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [sessionId, directory, refreshKey, mode])

  const workspaceEntries = visibleWorkspaceAssets(listing?.sessionId === sessionId && listing.directory === directory ? listing.entries : []).filter(entry => !needle || searchText(entry.name).includes(needle))
  const canvasEntries = layers.filter(layer => !needle || searchText(layer.name).includes(needle))
  const back = mode === 'workspace' ? parentDirectory(directory) : null

  return <aside className="design-canvas-asset-sidebar" role="dialog" aria-label={mode === 'canvas' ? heading : t('canvasAssets.workspace.title')} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
    <header>
      <SlidingTrack className="design-canvas-asset-tabs" role="tablist" aria-label={t('canvasAssets.workspace.sources')}>
        <button type="button" role="tab" aria-selected={mode === 'canvas'} onClick={() => onModeChange('canvas')}>{t(groupKey + '.tab')}</button>
        <button type="button" role="tab" aria-selected={mode === 'workspace'} onClick={() => onModeChange('workspace')}>{t('canvasAssets.workspace.tab')}</button>
      </SlidingTrack>
      <button type="button" aria-label={t('common.close')} onClick={onClose}><HugeiconsIcon icon={Cancel01Icon} size={14} strokeWidth={1.8} /></button>
    </header>
    <label className="design-canvas-asset-search">
      <input value={query} dir="auto" placeholder={searchLabel} aria-label={searchLabel} onChange={event => setQuery(event.target.value)} />
    </label>
    <div className="design-canvas-asset-context">
      <strong dir="auto">{mode === 'canvas' ? heading : directory ? directory.split('/').pop() : t('canvasAssets.workspace.heading')}</strong>
      <small>{mode === 'canvas' ? t(groupKey + '.count', { total: layers.length }) : t(directory ? 'canvasAssets.workspace.inFolder' : 'canvasAssets.workspace.choose')}</small>
    </div>
    <div className="design-canvas-asset-list" aria-busy={mode === 'workspace' && loading}>
      {mode === 'workspace' && back !== null && <button type="button" className="design-canvas-asset-back" aria-label={t('canvasAssets.workspace.back')} onClick={() => setDirectory(back)}>
        <HugeiconsIcon icon={ArrowLeft01Icon} size={14} strokeWidth={1.8} aria-hidden="true" />
        <span dir="auto">{directory.split('/').pop()}</span>
      </button>}
      {mode === 'canvas' && canvasEntries.length === 0 && <p>{t(needle ? 'canvasAssets.actions.noMatches' : groupKey + '.empty')}</p>}
      {mode === 'workspace' && missing && !loading && <p>{t('canvasAssets.workspace.missing')}</p>}
      {mode === 'workspace' && !missing && !loading && workspaceEntries.length === 0 && <p>{t(needle ? 'canvasAssets.workspace.noMatches' : directory ? 'canvasAssets.workspace.emptyFolder' : 'canvasAssets.workspace.empty')}</p>}
      <ul>
        {mode === 'canvas' && canvasEntries.map((layer, index) => {
          const canDrag = !layer.locked && needle.length === 0
          return <li
            key={layer.id}
            className={'design-canvas-layer-row' + (selectedId === layer.id ? ' is-active' : '') + (draggingId === layer.id ? ' is-dragging' : '') + (dropAt === index ? ' is-drop-before' : '') + (dropAt === index + 1 && index === canvasEntries.length - 1 ? ' is-drop-after' : '')}
            onDragOver={event => {
              if (needle.length > 0 || !Array.from(event.dataTransfer.types).includes(CANVAS_LAYER_DRAG_TYPE)) return
              event.preventDefault()
              event.stopPropagation()
              event.dataTransfer.dropEffect = 'move'
              const bounds = event.currentTarget.getBoundingClientRect()
              setDropAt(index + (event.clientY > bounds.top + bounds.height / 2 ? 1 : 0))
            }}
            onDrop={event => {
              event.preventDefault()
              event.stopPropagation()
              const id = event.dataTransfer.getData(CANVAS_LAYER_DRAG_TYPE)
              const after = event.clientY > event.currentTarget.getBoundingClientRect().top + event.currentTarget.getBoundingClientRect().height / 2
              setDraggingId(undefined)
              setDropAt(undefined)
              if (id && !needle) onMove(id, index + (after ? 1 : 0))
            }}
          >
            <button type="button" className="design-canvas-layer-select" aria-current={selectedId === layer.id} title={t('canvasAssets.actions.locate', { name: layer.name })} onClick={() => onFocus(layer.id)}>
              <span className="design-canvas-asset-thumb">{layer.image && layer.path ? <AssetThumb sessionId={sessionId} path={layer.path} /> : <HugeiconsIcon icon={File01Icon} size={16} strokeWidth={1.6} aria-hidden="true" />}</span>
              <span className="design-canvas-layer-name" dir="auto">{layer.name}</span>
            </button>
            <span className="design-canvas-layer-actions">
              <button type="button" aria-label={t('canvasAssets.actions.upNamed', { name: layer.name })} title={t('canvasAssets.actions.up')} disabled={index === 0 || layer.locked || needle.length > 0} onClick={() => onReorder(layer.id, -1)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 10 4-4 4 4" /></svg></button>
              <button type="button" aria-label={t('canvasAssets.actions.downNamed', { name: layer.name })} title={t('canvasAssets.actions.down')} disabled={index === canvasEntries.length - 1 || layer.locked || needle.length > 0} onClick={() => onReorder(layer.id, 1)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg></button>
            </span>
            <span
              className="design-canvas-layer-grip"
              draggable={canDrag}
              role="button"
              aria-label={t('canvasAssets.actions.dragNamed', { name: layer.name })}
              title={t(canDrag ? 'canvasAssets.actions.drag' : 'canvasAssets.actions.fixed')}
              onDragStart={event => {
                if (!canDrag) { event.preventDefault(); return }
                event.stopPropagation()
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData(CANVAS_LAYER_DRAG_TYPE, layer.id)
                setDraggingId(layer.id)
              }}
              onDragEnd={() => { setDraggingId(undefined); setDropAt(undefined) }}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 4h2M9 4h2M5 8h2M9 8h2M5 12h2M9 12h2" /></svg>
            </span>
          </li>
        })}
        {mode === 'workspace' && workspaceEntries.map(entry => {
          const path = directory ? `${directory}/${entry.name}` : entry.name
          const folder = entry.kind === 'directory'
          const placeable = !folder
          return <li key={entry.path}>
            <button
              type="button"
              title={folder ? entry.name : t('canvasAssets.workspace.place', { name: entry.name })}
              draggable={placeable}
              onDragStart={event => {
                if (!placeable) return
                event.dataTransfer.effectAllowed = 'copy'
                event.dataTransfer.setData(WORKSPACE_IMAGE_DRAG_TYPE, serializeWorkspaceImageDrag({ sessionId, path, name: entry.name }))
              }}
              onClick={() => folder ? setDirectory(path) : onPlace(path, entry.name)}
            >
              <span className="design-canvas-asset-thumb">
                {folder ? <HugeiconsIcon icon={Folder01Icon} size={16} strokeWidth={1.6} aria-hidden="true" /> : <AssetThumb sessionId={sessionId} path={path} />}
              </span>
              <span dir="auto">{entry.name}</span>
            </button>
          </li>
        }) }
      </ul>
    </div>
    <label className="design-canvas-asset-upload">
      <HugeiconsIcon icon={Upload01Icon} size={14} strokeWidth={1.7} aria-hidden="true" />
      {t('canvasAssets.workspace.upload')}
      <input type="file" accept="image/png,image/jpeg,image/webp" multiple onChange={event => {
        const files = Array.from(event.currentTarget.files ?? [])
        event.currentTarget.value = ''
        if (files.length) onUpload(files)
      }} />
    </label>
  </aside>
}

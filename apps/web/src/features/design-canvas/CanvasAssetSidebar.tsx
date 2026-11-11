/**
 * [INPUT]: 依赖画布图层、ACP 工作目录查询、图片预览与工作区拖动契约。
 * [OUTPUT]: 提供 CanvasAssetSidebar、图层转换和素材筛选；通过回调选择、排序、移动或放置素材。来源页签的选中底板滑动。
 * [POS]: 画布内部的素材侧栏；只读取目录与图片，节点变更由画布执行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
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

export function designAssetLabels(designType?: DesignType): { tab: string; title: string; empty: string; unit: string } {
  if (designType === 'slide_deck') return { tab: '页面', title: '本次演示文稿', empty: '演示文稿还没有页面。', unit: '页' }
  if (designType === 'prototype' || designType === 'web_clone' || designType === 'wireframe' || designType === 'mobile' || designType === 'live_artifact') return { tab: '页面', title: '本次界面设计', empty: '当前设计还没有页面。', unit: '页' }
  if (designType === 'document') return { tab: '页面', title: '本次文档', empty: '当前文档还没有页面。', unit: '页' }
  if (designType === 'video' || designType === 'hyperframes') return { tab: '场景', title: '本次视觉作品', empty: '当前作品还没有场景。', unit: '个场景' }
  if (designType === 'brand' || designType === 'design_system') return { tab: '资产', title: '本次品牌设计', empty: '当前设计还没有资产。', unit: '项' }
  return { tab: '图层', title: '本次设计', empty: '画布上还没有图层。', unit: '个图层' }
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
export function canvasLayers(nodes: CanvasNode[], designPath: string, lockedIds: ReadonlySet<string> = new Set()): CanvasLayerItem[] {
  return [...nodes].sort((a, b) => b.zIndex - a.zIndex).map(node => {
    const relative = node.type === 'html' ? node.entry : node.type === 'image' || node.type === 'video' || node.type === 'audio' ? node.source ?? '' : ''
    return {
      id: node.id,
      name: node.title || fileName(relative) || (node.type === 'group' ? '容器组' : node.type === 'html' ? 'HTML 容器' : node.type === 'video' ? '视频容器' : node.type === 'audio' ? '音频容器' : node.type === 'text' ? '文本容器' : node.type === 'media-project' ? node.projectKind === 'video' ? '视频工程' : '音频工程' : '图片容器'),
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
  const [directory, setDirectory] = useState('')
  const [draggingId, setDraggingId] = useState<string>()
  const [dropAt, setDropAt] = useState<number>()
  const [query, setQuery] = useState('')
  const [listing, setListing] = useState<WorkspaceDirectory>()
  const [loading, setLoading] = useState(false)
  const [missing, setMissing] = useState(false)
  const needle = query.trim().toLowerCase()
  const labels = designAssetLabels(designType)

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
      .then(next => { if (active) setListing(next) })
      .catch(() => { if (active) { setListing(undefined); setMissing(true) } })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [sessionId, directory, refreshKey, mode])

  const workspaceEntries = visibleWorkspaceAssets(listing?.entries ?? []).filter(entry => !needle || entry.name.toLowerCase().includes(needle))
  const canvasEntries = layers.filter(layer => !needle || layer.name.toLowerCase().includes(needle))
  const back = mode === 'workspace' ? parentDirectory(directory) : null

  return <aside className="design-canvas-asset-sidebar" role="dialog" aria-label={mode === 'canvas' ? labels.title : '设计素材'} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
    <header>
      <SlidingTrack className="design-canvas-asset-tabs" role="tablist" aria-label="文件来源">
        <button type="button" role="tab" aria-selected={mode === 'canvas'} onClick={() => onModeChange('canvas')}>{labels.tab}</button>
        <button type="button" role="tab" aria-selected={mode === 'workspace'} onClick={() => onModeChange('workspace')}>素材</button>
      </SlidingTrack>
      <button type="button" aria-label="关闭" onClick={onClose}><HugeiconsIcon icon={Cancel01Icon} size={14} strokeWidth={1.8} /></button>
    </header>
    <label className="design-canvas-asset-search">
      <input value={query} placeholder={mode === 'canvas' ? `搜索${labels.tab}` : '搜索图片素材'} aria-label={mode === 'canvas' ? `搜索${labels.tab}` : '搜索图片素材'} onChange={event => setQuery(event.target.value)} />
    </label>
    <div className="design-canvas-asset-context">
      <strong>{mode === 'canvas' ? labels.title : directory ? directory.split('/').pop() : '可添加到画布的素材'}</strong>
      <small>{mode === 'canvas' ? `${layers.length} ${labels.unit}` : directory ? '当前文件夹中的图片' : '上传图片或从工作区选择图片'}</small>
    </div>
    <div className="design-canvas-asset-list" aria-busy={mode === 'workspace' && loading}>
      {mode === 'workspace' && back !== null && <button type="button" className="design-canvas-asset-back" onClick={() => setDirectory(back)}>
        <HugeiconsIcon icon={ArrowLeft01Icon} size={14} strokeWidth={1.8} aria-hidden="true" />
        <span>{directory.split('/').pop()}</span>
      </button>}
      {mode === 'canvas' && canvasEntries.length === 0 && <p>{needle ? `没有匹配的${labels.tab}。` : labels.empty}</p>}
      {mode === 'workspace' && missing && !loading && <p>还读不到工作区。生成或导入文件后再试。</p>}
      {mode === 'workspace' && !missing && !loading && workspaceEntries.length === 0 && <p>{needle ? '没有匹配的图片素材。' : directory ? '这个文件夹里没有可添加的图片。' : '还没有可添加的图片。可先上传图片。'}</p>}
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
              if (id) onMove(id, index + (after ? 1 : 0))
            }}
          >
            <button type="button" className="design-canvas-layer-select" aria-current={selectedId === layer.id} title={`定位到画布 · ${layer.name}`} onClick={() => onFocus(layer.id)}>
              <span className="design-canvas-asset-thumb">{layer.image && layer.path ? <AssetThumb sessionId={sessionId} path={layer.path} /> : <HugeiconsIcon icon={File01Icon} size={16} strokeWidth={1.6} aria-hidden="true" />}</span>
              <span className="design-canvas-layer-name">{layer.name}</span>
            </button>
            <span className="design-canvas-layer-actions">
              <button type="button" aria-label={`上移${layer.name}`} title="上移一层" disabled={index === 0 || layer.locked || needle.length > 0} onClick={() => onReorder(layer.id, -1)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 10 4-4 4 4" /></svg></button>
              <button type="button" aria-label={`下移${layer.name}`} title="下移一层" disabled={index === canvasEntries.length - 1 || layer.locked || needle.length > 0} onClick={() => onReorder(layer.id, 1)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg></button>
            </span>
            <span
              className="design-canvas-layer-grip"
              draggable={canDrag}
              role="button"
              aria-label={`拖动调整${layer.name}的顺序`}
              title={canDrag ? '拖动调整顺序' : '这个图层不能拖动'}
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
          const symlink = entry.kind === 'symlink'
          const placeable = !folder && !symlink && PLACEABLE.test(entry.name)
          const image = !folder && !symlink && IMAGE_FILE.test(entry.name)
          return <li key={entry.path}>
            <button
              type="button"
              disabled={symlink || (!folder && !placeable)}
              title={symlink ? '符号链接不在文件列表中展开' : folder ? entry.name : placeable ? `添加到画布 · ${entry.name}` : '暂不支持添加到画布'}
              draggable={placeable}
              onDragStart={event => {
                if (!placeable) return
                event.dataTransfer.effectAllowed = 'copy'
                event.dataTransfer.setData(WORKSPACE_IMAGE_DRAG_TYPE, serializeWorkspaceImageDrag({ sessionId, path, name: entry.name }))
              }}
              onClick={() => folder ? setDirectory(path) : placeable && onPlace(path, entry.name)}
            >
              <span className="design-canvas-asset-thumb">
                {folder ? <HugeiconsIcon icon={Folder01Icon} size={16} strokeWidth={1.6} aria-hidden="true" /> : image ? <AssetThumb sessionId={sessionId} path={path} /> : <HugeiconsIcon icon={File01Icon} size={16} strokeWidth={1.6} aria-hidden="true" />}
              </span>
              <span>{entry.name}</span>
            </button>
          </li>
        }) }
      </ul>
    </div>
    <label className="design-canvas-asset-upload">
      <HugeiconsIcon icon={Upload01Icon} size={14} strokeWidth={1.7} aria-hidden="true" />
      上传图片
      <input type="file" accept="image/png,image/jpeg,image/webp" multiple onChange={event => {
        const files = Array.from(event.currentTarget.files ?? [])
        event.currentTarget.value = ''
        if (files.length) onUpload(files)
      }} />
    </label>
  </aside>
}

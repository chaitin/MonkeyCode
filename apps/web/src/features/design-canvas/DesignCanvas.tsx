import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type FormEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type WheelEvent } from 'react'
import type { AudioCanvasNode, CanvasBezierAnchor, CanvasCompositeMode, CanvasNode, CanvasOperation, DesignType, HtmlCanvasNode, ImageCanvasNode, MediaProjectCanvasNode, MediaProjectTrack, ModelListing, SessionFilePreview, TextCanvasNode, VideoCanvasNode, VideoGenerationParameters, VideoTimelineClip, VideoWatermark } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { connect } from '@/services/acp'
import { notifyError } from '@/shared/notify-error'
import { designCall } from '@/services/design'
import { toast } from 'sonner'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { canvasFrameDocument, hydrateHtmlAssets } from '@/entities/design-canvas/html-artifact'
import './design-canvas.css'
import { CropSelection } from './CropSelection'
import { PenSelection } from './PenSelection'
import { GridSliceSelection } from './GridSliceSelection'
import { GridSizePicker } from './GridSizePicker'
import { CanvasNavigation } from './CanvasNavigation'
import { canvasContextActions, canvasNodeFile, revealContainerLabel } from './canvas-context-menu'
import { canvasBackgroundVars, readCanvasAppearance, writeCanvasAppearance, type CanvasAppearance } from './canvas-appearance'
import { canvasOffsetForView, readSessionUiState, writeSessionUiState, type SessionCanvasView } from '@/shared/session-ui-state'
import { bounds, centerRect, fitSideEditorView, iframeViewportPoint, nodeBounds } from './navigation-geometry'
import { canDownloadSvg, downloadCanvasImage, type ImageExportFormat } from './download-image'
import { canExportSlideDeck, exportSlideDeck, pptxExportError, type PptxExportMode, type PptxExportProgress } from './export-pptx'
import { cropRatios, fitCrop, type CropRatio } from './crop-geometry'
import { HtmlElementEditor, installBundledFonts } from './HtmlElementEditor'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuItem, DropdownMenuSeparator } from '@monkeyai/ui/components/dropdown-menu'
import { HugeiconsIcon } from '@hugeicons/react'
import { AiBackgroundEraserIcon, ArrowDown01Icon, Copy01Icon, Delete02Icon, Edit02Icon, Folder01Icon, FolderOpenIcon, MagicWand01Icon, Layers01Icon, Download01Icon, SparklesIcon, Eraser01Icon, RepairIcon } from '@hugeicons/core-free-icons'
import { CanvasAssetSidebar, canvasLayers, type AssetPanelMode } from './CanvasAssetSidebar'
import { CanvasHelpMenu, type CanvasHelpMenuProps } from './CanvasHelpMenu'
import { supportsBrowserPreview } from './browser-preview'
import { parseWorkspaceImageDrag, WORKSPACE_IMAGE_DRAG_TYPE } from '@/shared/workspace-image-drag'
import { DEFAULT_VIDEO_WATERMARK, VideoNodeContent, VideoPromptComposer, VideoTimelineDialog, VideoTrimDialog, VideoWatermarkDialog, type VideoGenerationRequest } from './VideoTools'
import { ImagePromptComposer, type ImageGenerationParameters } from './ImageTools'
import { blankContainerPlacement, estimatedNodeLabelWidth, nodeLabelStackLevels, type BlankContainerKind } from './container-placement'
import { AudioNodeContent, AudioTrimDialog } from './AudioNodeContent'
import { host } from '@/services/host'
import { workspaceAbsolutePath, workspaceRelativePath } from '@/shared/workspace-path'
import { extractAudioFromVideo } from './audio-extraction'
import { MediaProjectNodeContent, MediaProjectTimelineDialog } from './MediaProjectTools'

interface Point { x: number; y: number }
interface EraseStroke { points: Point[]; size: number }
interface ContainerMenu { left: number; top: number; origin: Point }
interface NodeContextMenu { left: number; top: number; nodeIds: string[] }
type Tool = 'select' | 'hand' | 'zoom' | 'crop' | 'pen' | 'grid' | 'erase'
type PromptedImageAction = 'extract_layers' | 'remove_background' | 'repair'
const isGifImage = (node: ImageCanvasNode) => /\.gif(?:$|[?#])/i.test(node.source)
interface GifTimelineInfo { nodeId: string; frameCount: number; durationMs: number; loopCount: number; startMs: number }

interface Interaction { kind: 'pan' | 'move' | 'resize' | 'rotate' | 'crop' | 'erase' | 'marquee' | 'html-press'; pointerId: number; start: Point; origin: Point; node?: CanvasNode; moveMembers?: { id: string; x: number; y: number }[]; selectionBase?: string[]; clientStart?: Point; lastClient?: Point }
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const readFileDataUrl = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(String(reader.result))
  reader.onerror = () => reject(new Error('读取文件失败'))
  reader.readAsDataURL(file)
})

const readVideoMetadata = (file: File) => new Promise<{ width: number; height: number; durationMs: number }>((resolve, reject) => {
  const video = document.createElement('video')
  const url = URL.createObjectURL(file)
  const cleanup = () => { video.onloadedmetadata = null; video.onerror = null; video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url) }
  video.preload = 'metadata'
  video.onloadedmetadata = () => {
    const width = video.videoWidth, height = video.videoHeight, durationMs = Math.round(video.duration * 1000)
    cleanup()
    if (!width || !height || !Number.isFinite(durationMs) || durationMs <= 0) reject(new Error('无法读取视频尺寸或时长'))
    else resolve({ width, height, durationMs })
  }
  video.onerror = () => { cleanup(); reject(new Error('无法读取视频文件')) }
  video.src = url
})

const readAudioDuration = (file: File) => new Promise<number>((resolve, reject) => {
  const audio = document.createElement('audio')
  const url = URL.createObjectURL(file)
  const cleanup = () => { audio.onloadedmetadata = null; audio.onerror = null; audio.removeAttribute('src'); audio.load(); URL.revokeObjectURL(url) }
  audio.preload = 'metadata'
  audio.onloadedmetadata = () => {
    const durationMs = Math.round(audio.duration * 1000)
    cleanup()
    if (!Number.isFinite(durationMs) || durationMs <= 0) reject(new Error('无法读取音频时长'))
    else resolve(durationMs)
  }
  audio.onerror = () => { cleanup(); reject(new Error('无法读取音频文件')) }
  audio.src = url
})

const canonicalAudioMime = (file: File): 'audio/mpeg' | 'audio/wav' | 'audio/mp4' | undefined => {
  const extension = file.name.toLowerCase().split('.').pop()
  if (file.type === 'audio/mpeg' || file.type === 'audio/mp3' || extension === 'mp3') return 'audio/mpeg'
  if (file.type === 'audio/wav' || file.type === 'audio/x-wav' || extension === 'wav') return 'audio/wav'
  if (file.type === 'audio/mp4' || file.type === 'audio/x-m4a' || extension === 'm4a') return 'audio/mp4'
}

const withDataUrlMime = (dataUrl: string, mimeType: string) => dataUrl.replace(/^data:[^;,]*;/, `data:${mimeType};`)

type ContainerKind = 'image' | 'video' | 'audio' | 'html' | 'slide' | 'text'

function containerTypeTag(node: CanvasNode, designType?: DesignType): { kind: ContainerKind; label: string } {
  if (node.type === 'image') return { kind: 'image', label: '图片' }
  if (node.type === 'video') return { kind: 'video', label: '视频' }
  if (node.type === 'audio') return { kind: 'audio', label: '音频' }
  if (node.type === 'text') return { kind: 'text', label: '文本' }
  if (node.type === 'media-project') return { kind: node.projectKind, label: node.projectKind === 'video' ? '视频工程' : '音频工程' }
  if (node.passThrough) return { kind: 'text', label: '文字' }
  if (node.slideIndex !== undefined || designType === 'slide_deck') return { kind: 'slide', label: '幻灯片' }
  if (designType === 'prototype' || designType === 'mobile' || designType === 'wireframe') return { kind: 'html', label: '网页' }
  return { kind: 'html', label: 'HTML' }
}

function ContainerTypeIcon({ kind }: { kind: ContainerKind }) {
  if (kind === 'audio') return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M9 18V6l10-2v12" /><circle cx="6" cy="18" r="3" /><circle cx="16" cy="16" r="3" /></svg>
  if (kind === 'video') return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="3" y="5" width="14" height="14" rx="2" /><path d="m17 10 4-2v8l-4-2z" /></svg>
  if (kind === 'slide') return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="1.5" /><path d="M8 20h8M12 16v4" /></svg>
  if (kind === 'text') return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M5 6h14M12 6v12M8 18h8" /></svg>
  if (kind === 'html') return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m9 8-4 4 4 4M15 8l4 4-4 4" /></svg>
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m4 18 5-5 4 4 2-2 5 5" /></svg>
}

function ContainerTypeTag({ node, designType, side = false, style }: { node: CanvasNode; designType?: DesignType; side?: boolean; style?: CSSProperties }) {
  const typeTag = containerTypeTag(node, designType)
  return <span className={`design-canvas-node-type is-${typeTag.kind}${side ? ' is-side' : ''}`} style={style}><ContainerTypeIcon kind={typeTag.kind} /><span>{typeTag.label}</span></span>
}

function canvasNodeLabel(node: CanvasNode): string {
  return node.title || (node.type === 'html' ? 'HTML' : node.type === 'video' ? '视频' : node.type === 'audio' ? '音频' : node.type === 'text' ? '文本' : node.type === 'media-project' ? node.projectKind === 'video' ? '视频工程' : '音频工程' : '图片')
}

function ToolbarIdentity({ node }: { node: CanvasNode }) {
  const fallback = node.type === 'html' ? 'HTML' : node.type === 'video' ? '视频' : node.type === 'audio' ? '音频' : node.type === 'text' ? '文本' : node.type === 'media-project' ? node.projectKind === 'video' ? '视频工程' : '音频工程' : '图片'
  const rawTitle = node.title?.trim() || fallback
  const slideIndex = node.type === 'html' ? node.slideIndex : undefined
  const index = slideIndex === undefined ? undefined : String(slideIndex).padStart(2, '0')
  const title = index ? rawTitle.replace(new RegExp(`^(?:第\\s*)?0*${slideIndex}(?:\\s*[.、:：-]|\\s+)`), '').trim() || rawTitle : rawTitle
  return <>
    {index && <span className="design-canvas-image-toolbar-index">{index}</span>}
    <span className="design-canvas-image-toolbar-title">{title}</span>
  </>
}
const angleFromCenter = (node: CanvasNode, point: Point) => Math.atan2(point.y - node.y - node.height / 2, point.x - node.x - node.width / 2) * 180 / Math.PI
const normalizeAngle = (angle: number) => (angle % 360 + 360) % 360

function imagePoint(node: ImageCanvasNode, point: Point, constrain = true): Point {
  const angle = -(node.rotation ?? 0) * Math.PI / 180
  const dx = point.x - node.x - node.width / 2, dy = point.y - node.y - node.height / 2
  const local = {
    x: ((dx * Math.cos(angle) - dy * Math.sin(angle)) * (node.flipX ? -1 : 1)) / node.width + 0.5,
    y: ((dx * Math.sin(angle) + dy * Math.cos(angle)) * (node.flipY ? -1 : 1)) / node.height + 0.5,
  }
  return constrain ? { x: clamp(local.x, 0, 1), y: clamp(local.y, 0, 1) } : local
}



function generationStatusText(designType: DesignType | undefined, nodeType?: CanvasNode['type']): string {
  if (nodeType === 'video') return '视频生成中'
  if (nodeType === 'image' || designType === 'image') return '图片生成中'
  if (designType === 'slide_deck') return '演示文稿生成中'
  if (designType === 'document') return '文档生成中'
  if (designType === 'video' || designType === 'hyperframes') return '视频生成中'
  if (designType === 'audio') return '音频生成中'
  if (designType === 'brand') return '品牌设计生成中'
  if (designType === 'design_system') return '设计系统生成中'
  if (designType === 'mobile') return '移动端原型生成中'
  if (designType === 'wireframe') return '线框图生成中'
  return '网页原型生成中'
}

function CanvasNodePlaceholder({ active, label }: { active: boolean; label?: string }) {
  return <div className={`design-canvas-node-state ${active ? 'is-loading' : 'is-idle'}`} aria-hidden="true">
    {active && <div className="design-canvas-node-thinking"><img src="/composer-matrix-loader.svg" alt="" /><strong>{label ?? '加载中'}</strong></div>}
  </div>
}

function CanvasNodeFailure({ title, detail }: { title: string; detail: string }) {
  return <div className="design-canvas-node-failure" role="alert">
    <span className="design-canvas-node-failure-icon" aria-hidden="true">!</span>
    <strong>{title}</strong>
    <span>{detail}</span>
  </div>
}

const unavailableDetail = (reason?: SessionFilePreview['reason']): string => reason === 'too_large'
  ? '文件超过预览大小限制'
  : reason === 'binary'
    ? '当前文件格式无法预览'
    : reason === 'not_file'
      ? '资源路径不是有效文件'
      : '生成文件不存在或读取失败'

function imageIsVisuallyBlank(image: HTMLImageElement): boolean {
  const canvas = document.createElement('canvas')
  canvas.width = 32
  canvas.height = 32
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return false
  try {
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
    let visible = 0, changed = 0
    const first = [pixels[0]!, pixels[1]!, pixels[2]!]
    for (let offset = 0; offset < pixels.length; offset += 4) {
      if (pixels[offset + 3]! > 8) visible++
      if (Math.abs(pixels[offset]! - first[0]) > 12 || Math.abs(pixels[offset + 1]! - first[1]) > 12 || Math.abs(pixels[offset + 2]! - first[2]) > 12) changed++
    }
    return !visible || changed < 2
  } catch {
    return false
  }
}

function NodeContent({ sessionId, designPath, designType, node, revision, editing, statusText, generationActive, previewWatermark, onDone, onTextChange }: { sessionId: string; designPath: string; designType?: DesignType; node: CanvasNode; revision: number; editing?: boolean; statusText?: string; generationActive?: boolean; previewWatermark?: VideoWatermark | null; onDone(): void; onTextChange?(value: string): void }) {
  const [data, setData] = useState<(SessionFilePreview & { rawContent?: string })>()
  const [imageFailure, setImageFailure] = useState<string>()
  const loadedResource = useRef<string | undefined>(undefined)
  const loadedRevision = useRef(-Infinity)
  const mounted = useRef(true)
  const initialSize = useRef({ width: node.width, height: node.height })
  const relative = node.type === 'html' ? node.entry : node.type === 'image' || node.type === 'video' || node.type === 'audio' ? node.source : undefined
  const path = relative ? `${designPath}/${relative}` : undefined
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    const resource = `${sessionId}\0${node.type}\0${path ?? ''}`
    if (loadedResource.current !== resource) {
      loadedResource.current = resource
      loadedRevision.current = -Infinity
      setData(undefined)
    }
    setImageFailure(undefined)
    if (node.type === 'video' || node.type === 'audio' || !path) return
    void connect().then(async agent => {
      const read = (assetPath: string) => agent.request<SessionFilePreview>(M.workspaceRead.name, { sessionId, path: assetPath })
      let value: SessionFilePreview | undefined
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          value = await read(path)
          if (value.kind !== 'unavailable' || value.reason !== 'missing') break
        } catch {
          value = undefined
        }
        if (attempt < 2) await new Promise(resolve => window.setTimeout(resolve, 150 * (attempt + 1)))
      }
      if (!value) throw new Error('canvas_asset_unavailable')
      if (node.type !== 'html' || value.kind !== 'html' || typeof value.content !== 'string') return value
      return { ...value, rawContent: value.content, content: await hydrateHtmlAssets(path, value.content, read) }
    }).then(value => {
      if (mounted.current && loadedResource.current === resource && revision >= loadedRevision.current) {
        loadedRevision.current = revision
        setData(value)
      }
    }).catch(() => {
      if (mounted.current && loadedResource.current === resource && revision >= loadedRevision.current) {
        loadedRevision.current = revision
        setData({ path, kind: 'unavailable', reason: 'missing' })
      }
    })
  }, [sessionId, node.type, path, revision])
  if (node.type === 'video') return generationActive ? <CanvasNodePlaceholder active label={statusText} /> : <VideoNodeContent sessionId={sessionId} designPath={designPath} path={path} node={node} previewWatermark={previewWatermark} />
  if (node.type === 'audio') return <AudioNodeContent sessionId={sessionId} path={path!} node={node} />
  if (node.type === 'media-project') return <MediaProjectNodeContent sessionId={sessionId} designPath={designPath} node={node} />
  if (node.type === 'text') {
    const style: CSSProperties = { fontFamily: node.fontFamily, fontSize: node.fontSize, fontWeight: node.fontWeight, color: node.color, textAlign: node.textAlign, lineHeight: node.lineHeight, letterSpacing: node.letterSpacing, backgroundColor: node.backgroundColor ?? 'transparent', opacity: node.opacity ?? 1 }
    return editing ? <textarea className="design-canvas-text-editor" style={style} defaultValue={node.content} autoFocus onPointerDown={event => event.stopPropagation()} onBlur={event => onTextChange?.(event.currentTarget.value)} /> : <div className="design-canvas-text-content" style={style}>{node.content}</div>
  }
  if (node.type === 'image' && node.compositeError) return <CanvasNodeFailure title="合成失败" detail={node.compositeError} />
  if (generationActive) return <CanvasNodePlaceholder active label={statusText} />
  if (!data) return <CanvasNodePlaceholder active label={statusText ?? '加载中'} />
  if (node.type === 'html' && data.kind === 'unavailable' && statusText) return <CanvasNodePlaceholder active label={statusText} />
  if (data.kind === 'unavailable') return <CanvasNodeFailure title={node.type === 'image' ? '图片加载失败' : '内容加载失败'} detail={unavailableDetail(data.reason)} />
  if (imageFailure) return <CanvasNodeFailure title="图片加载失败" detail={imageFailure} />
  if (data.kind === 'image' && data.imageUrl) {
    const crop = node.type === 'image' ? node.crop ?? { x: 0, y: 0, width: 1, height: 1 } : { x: 0, y: 0, width: 1, height: 1 }
    const style: CSSProperties = { position: 'absolute', left: `${-crop.x * 100 / crop.width}%`, top: `${-crop.y * 100 / crop.height}%`, width: `${100 / crop.width}%`, height: `${100 / crop.height}%`, maxWidth: 'none' }
    return node.title === '图片容器'
      ? <><img src={data.imageUrl} alt="" draggable={false} style={style} onError={() => setImageFailure('图片文件损坏或无法解码')} /><div className="design-canvas-image-placeholder"><strong>空白图片容器</strong><span>选中后，在对话中描述想放入的内容</span></div></>
      : <img src={data.imageUrl} alt={node.title ?? ''} draggable={false} style={style} onLoad={event => { if (node.title === '合成海报' && imageIsVisuallyBlank(event.currentTarget)) setImageFailure('合成结果为空白，请重新合成') }} onError={() => setImageFailure('图片文件损坏或无法解码')} />
  }
  if (node.type === 'html' && data.kind === 'html') {
    if (data.rawContent?.includes('<!-- monkeyai-empty-container -->')) {
      const label = designType === 'prototype' ? '空白网页原型容器' : designType === 'slide_deck' ? '空白演示文稿容器' : '空白 HTML 容器'
      return <div className="design-canvas-image-placeholder design-canvas-empty-html-placeholder"><strong>{label}</strong><span>选中后，在对话中描述想放入的内容</span></div>
    }
    const contentWidth = node.contentWidth ?? initialSize.current.width
    const contentHeight = node.contentHeight ?? initialSize.current.height
    const frameStyle: CSSProperties = {
      width: contentWidth,
      height: contentHeight,
      maxWidth: 'none',
      transform: `scale(${node.width / contentWidth}, ${node.height / contentHeight})`,
      transformOrigin: 'top left',
    }
    const html = canvasFrameDocument(data.content ?? '', node.passThrough === true)
    return editing
      ? <HtmlElementEditor sessionId={sessionId} nodeId={node.id} content={html} rawContent={data.rawContent ?? data.content ?? ''} frameStyle={frameStyle} onDone={onDone} />
      : <iframe title={node.title ?? node.id} tabIndex={-1} sandbox={node.passThrough ? 'allow-same-origin' : 'allow-scripts'} allow="autoplay" srcDoc={html} style={frameStyle} onLoad={event => { const doc = event.currentTarget.contentDocument; if (doc) installBundledFonts(doc) }} />
  }
  return <CanvasNodeFailure title="内容加载失败" detail="资源类型与容器不匹配" />
}

function effectiveNode(node: CanvasNode, interaction: Interaction | null, point: Point | null): CanvasNode {
  if (!interaction?.node || !point) return node
  const dx = point.x - interaction.start.x, dy = point.y - interaction.start.y
  if (interaction.kind === 'move') {
    const member = interaction.moveMembers?.find(candidate => candidate.id === node.id)
    if (member) return { ...node, x: member.x + dx, y: member.y + dy }
  }
  if (interaction.node.id !== node.id) return node
  if (interaction.kind === 'move') return { ...node, x: interaction.origin.x + dx, y: interaction.origin.y + dy }
  if (interaction.kind === 'resize') return { ...node, width: Math.max(40, interaction.origin.x + dx), height: Math.max(40, interaction.origin.y + dy) }
  if (interaction.kind === 'rotate' && node.type === 'image') {
    const delta = (angleFromCenter(node, point) - interaction.origin.y + 540) % 360 - 180
    return { ...node, rotation: normalizeAngle(interaction.origin.x + delta) }
  }
  return node
}

interface DesignCanvasProps extends CanvasHelpMenuProps {
  sessionId: string
  cwd: string
  designPath: string
  models?: ModelListing[]
  designType?: DesignType
  agentRunning?: boolean
  allowComposition?: boolean
  onComposeSelection?(selection: { nodeIds: string[]; primaryNodeId: string; compositeMode: CanvasCompositeMode }): Promise<void>
  onRegenerateImage?(node: ImageCanvasNode, prompt: string, parameters: ImageGenerationParameters): Promise<void>
  onRegenerateVideo?(node: VideoCanvasNode, prompt: string, parameters: VideoGenerationParameters, generation?: VideoGenerationRequest): Promise<void>
  onPreview?(nodeId: string): void
}

export function DesignCanvas({ sessionId, cwd, designPath, models = [], designType, agentRunning = false, allowComposition = true, onComposeSelection, onRegenerateImage, onRegenerateVideo, onPreview, onOpenSettings, onOpenFeedback }: DesignCanvasProps) {
  const viewport = useRef<HTMLDivElement>(null)
  const containerToolbar = useRef<HTMLDivElement>(null)
  const importing = useRef(false)
  const [dropActive, setDropActive] = useState(false)
  const [importBusy, setImportBusy] = useState(false)
  const [generatingVideoId, setGeneratingVideoId] = useState<string>()
  const [generatingImageId, setGeneratingImageId] = useState<string>()
  const generatingVideoObserved = useRef(false)
  const generatingImageObserved = useRef(false)
  const document = useDesignCanvas(state => state.documents[sessionId])
  const loading = useDesignCanvas(state => state.loading[sessionId])
  const processing = useDesignCanvas(state => state.processing[sessionId])
  const error = useDesignCanvas(state => state.errors[sessionId])
  const selection = useDesignCanvas(state => state.selected[sessionId]) ?? { nodeIds: [] }
  const selected = selection.focusedNodeId
  const { load, apply, duplicate, media, erase, undo, redo, select, syncSelection, dismissSplitFailure } = useDesignCanvas.getState()
  const [appearance, setAppearance] = useState<CanvasAppearance>(() => readCanvasAppearance(sessionId))
  const [offset, setOffset] = useState<Point>({ x: 0, y: 0 })
  const [scale, setScale] = useState(1)
  const viewAnimation = useRef<number | null>(null)
  const cancelViewAnimation = useCallback(() => {
    if (viewAnimation.current !== null) cancelAnimationFrame(viewAnimation.current)
    viewAnimation.current = null
  }, [])
  useEffect(() => cancelViewAnimation, [cancelViewAnimation])
  const [zoomMode, setZoomMode] = useState<'fit' | 'custom'>('fit')
  const [tool, setTool] = useState<Tool>('select')
  const [spacePan, setSpacePan] = useState(false)
  const spacePanRef = useRef(false)
  const [zoomHold, setZoomHold] = useState(false)
  const zoomHoldRef = useRef(false)
  const zoomByRef = useRef<(clientX: number, clientY: number, factor: number) => void>(() => {})
  const [interaction, setInteraction] = useState<Interaction | null>(null)
  const interactionRef = useRef<Interaction | null>(null)
  const finishRef = useRef<(event: Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>) => void>(() => {})
  const [pointer, setPointer] = useState<Point | null>(null)
  const [cropDraft, setCropDraft] = useState({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 })
  const [cropRatio, setCropRatio] = useState<CropRatio>('自定义')
  const [penAnchors, setPenAnchors] = useState<CanvasBezierAnchor[]>([])
  const [penClosed, setPenClosed] = useState(false)
  const undoPenAnchor = useCallback(() => { setPenAnchors(current => current.slice(0, -1)); setPenClosed(false) }, [])
  const [gridColumns, setGridColumns] = useState([0.5])
  const [gridRows, setGridRows] = useState([0.5])
  const [eraseSize, setEraseSize] = useState(40)
  const [eraseStrokes, setEraseStrokes] = useState<EraseStroke[]>([])
  const [eraseDraft, setEraseDraft] = useState<EraseStroke | null>(null)
  const eraseDraftRef = useRef<EraseStroke | null>(null)
  const [eraseCursor, setEraseCursor] = useState<{ nodeId: string; point: Point } | null>(null)
  const updateEraseDraft = (stroke: EraseStroke | null) => { eraseDraftRef.current = stroke; setEraseDraft(stroke) }
  const clearEraseSelection = () => { updateEraseDraft(null); setEraseStrokes([]) }
  const [downloading, setDownloading] = useState(false)
  const [pptxProgress, setPptxProgress] = useState<PptxExportProgress | null>(null)
  const pptxProgressLabel = pptxProgress?.phase === 'rendering'
    ? (pptxProgress.completed ? `正在渲染 ${pptxProgress.completed}/${pptxProgress.total}` : '准备渲染…')
    : pptxProgress ? '正在生成 PPTX…' : null
  const [requestingComposition, setRequestingComposition] = useState(false)
  const [compositionMode, setCompositionMode] = useState(false)
  const [compositeMode, setCompositeMode] = useState<CanvasCompositeMode>('current')
  const [editingHtmlId, setEditingHtmlId] = useState<string>()
  const [editingNodeId, setEditingNodeId] = useState<string>()
  const [layerPanelOpen, setLayerPanelOpen] = useState(false)
  const [assetPanel, setAssetPanel] = useState<AssetPanelMode | null>(null)
  const [containerMenu, setContainerMenu] = useState<ContainerMenu>()
  const [nodeContextMenu, setNodeContextMenu] = useState<NodeContextMenu>()
  const [renamingNode, setRenamingNode] = useState<{ nodeId: string; value: string }>()
  const [trimmingVideoId, setTrimmingVideoId] = useState<string>()
  const [trimmingAudioId, setTrimmingAudioId] = useState<string>()
  const [timelineVideoId, setTimelineVideoId] = useState<string>()
  const [gifTimelineInfo, setGifTimelineInfo] = useState<GifTimelineInfo>()
  const [gifExpandingId, setGifExpandingId] = useState<string>()
  const [mediaProjectId, setMediaProjectId] = useState<string>()
  const [watermarkingVideoId, setWatermarkingVideoId] = useState<string>()
  const [watermarkPreview, setWatermarkPreview] = useState<VideoWatermark>()
  const [extractingAudioVideoId, setExtractingAudioVideoId] = useState<string>()
  const splitting = useDesignCanvas(state => state.splitting[sessionId])
  const splitImage = (nodeId: string, retry = false, action: 'extract_layers' | 'remove_background' | 'upscale' | 'repair' = 'extract_layers', prompt?: string) => void useDesignCanvas.getState().split(sessionId, nodeId, retry, action, prompt).catch(error => notifyError(error, '处理失败，副本已保留，可重试'))
  const retrySplitImage = (nodeId: string, action: 'extract_layers' | 'remove_background' | 'upscale' | 'repair' | 'erase') => { if (action !== 'erase') splitImage(nodeId, true, action, splitting?.[nodeId]?.prompt) }
  const imagePromptRef = useRef<HTMLTextAreaElement>(null)
  const [imagePromptComposer, setImagePromptComposer] = useState<{ nodeId: string; action: PromptedImageAction }>()
  const [imagePromptDraft, setImagePromptDraft] = useState('')
  useEffect(() => { setAssetPanel(null); setNodeContextMenu(undefined); setRenamingNode(undefined); void load(sessionId) }, [load, sessionId])
  useEffect(() => { setImagePromptComposer(undefined); setImagePromptDraft('') }, [selected])
  useEffect(() => { if (imagePromptComposer) imagePromptRef.current?.focus() }, [imagePromptComposer])
  const pendingView = useRef<SessionCanvasView | null>(null)
  const skipViewPersist = useRef(true)
  const committedSessionId = useRef(sessionId)
  useLayoutEffect(() => {
    committedSessionId.current = sessionId
    skipViewPersist.current = true
    setAppearance(readCanvasAppearance(sessionId))
    const saved = readSessionUiState(sessionId).canvasView
    if (saved?.mode === 'custom') {
      setZoomMode('custom')
      pendingView.current = saved
    } else {
      setZoomMode('fit')
      pendingView.current = null
    }
  }, [sessionId])
  useLayoutEffect(() => {
    if (zoomMode !== 'custom' || !pendingView.current) return
    const element = viewport.current
    if (!element) return
    const apply = () => {
      const saved = pendingView.current
      if (!saved) return
      const next = canvasOffsetForView(saved, { width: element.clientWidth, height: element.clientHeight })
      if (!next) return
      pendingView.current = null
      setScale(next.scale)
      setOffset({ x: next.x, y: next.y })
    }
    apply()
    const observer = new ResizeObserver(apply)
    observer.observe(element)
    return () => observer.disconnect()
  }, [sessionId, zoomMode])
  useEffect(() => {
    if (skipViewPersist.current) { skipViewPersist.current = false; return }
    if (pendingView.current) return
    const element = viewport.current
    const persist = () => {
      if (zoomMode === 'fit' || !element || element.clientWidth < 64 || element.clientHeight < 64) {
        writeSessionUiState(sessionId, { canvasView: { mode: 'fit' } })
        return
      }
      writeSessionUiState(sessionId, { canvasView: { mode: 'custom', scale, centerX: (element.clientWidth / 2 - offset.x) / scale, centerY: (element.clientHeight / 2 - offset.y) / scale } })
    }
    const timer = window.setTimeout(persist, 200)
    return () => {
      window.clearTimeout(timer)
      if (committedSessionId.current !== sessionId) persist()
    }
  }, [offset, scale, sessionId, zoomMode])
  const selectedNode = document?.nodes.find(node => node.id === selected)
  const emptyVideoNodes = document?.nodes.filter((node): node is VideoCanvasNode => node.type === 'video' && node.empty === true) ?? []
  const emptyImageNodes = document?.nodes.filter((node): node is ImageCanvasNode => node.type === 'image' && node.empty === true) ?? []
  const inferredVideoId = selectedNode?.type === 'video' && selectedNode.empty ? selectedNode.id : emptyVideoNodes.length === 1 ? emptyVideoNodes[0]!.id : undefined
  const inferredImageId = selectedNode?.type === 'image' && selectedNode.empty ? selectedNode.id : emptyImageNodes.length === 1 ? emptyImageNodes[0]!.id : undefined
  const activeGeneratingVideoId = generatingVideoId ?? (agentRunning ? inferredVideoId : undefined)
  const activeGeneratingImageId = generatingImageId ?? (agentRunning ? inferredImageId : undefined)
  const isNodeLocked = useCallback((node: CanvasNode | undefined) => Boolean(node && (agentRunning || node.locked || processing?.[node.id] || activeGeneratingVideoId === node.id || activeGeneratingImageId === node.id)), [activeGeneratingImageId, activeGeneratingVideoId, agentRunning, processing])
  useEffect(() => {
    if (!generatingVideoId) return
    if (agentRunning) { generatingVideoObserved.current = true; return }
    if (generatingVideoObserved.current) { generatingVideoObserved.current = false; setGeneratingVideoId(undefined) }
  }, [agentRunning, generatingVideoId])
  useEffect(() => {
    if (!generatingImageId) return
    if (agentRunning) { generatingImageObserved.current = true; return }
    if (generatingImageObserved.current) { generatingImageObserved.current = false; setGeneratingImageId(undefined) }
  }, [agentRunning, generatingImageId])
  useEffect(() => { setGeneratingVideoId(undefined); setGeneratingImageId(undefined); generatingVideoObserved.current = false; generatingImageObserved.current = false }, [sessionId])
  useEffect(() => {
    if (interaction?.node && isNodeLocked(interaction.node)) {
      interactionRef.current = null
      setInteraction(null)
      setPointer(null)
      eraseDraftRef.current = null
      setEraseDraft(null)
      setEraseStrokes([])
      setEraseCursor(null)
    }
    if (editingHtmlId && isNodeLocked(document?.nodes.find(node => node.id === editingHtmlId))) setEditingHtmlId(undefined)
  }, [document, editingHtmlId, interaction, isNodeLocked])
  const selectedImage = selectedNode?.type === 'image' ? selectedNode : undefined

  const cropImage = useCallback((node: ImageCanvasNode, selection: { crop?: ImageCanvasNode['crop']; mask?: Point[] }) => {
    const state = useDesignCanvas.getState()
    if (agentRunning || node.locked || state.processing[sessionId]?.[node.id]) return
    void media(sessionId, { nodeId: node.id, action: 'crop', ...selection }).then(() => {
      setTool('select')
      toast.success('裁切完成，新图片已放到原图旁边')
    }).catch(error => notifyError(error, '图片裁切失败'))
  }, [agentRunning, media, sessionId])
  const penCutoutImage = useCallback((node: ImageCanvasNode) => {
    const state = useDesignCanvas.getState()
    if (!penClosed || penAnchors.length < 3 || agentRunning || node.locked || state.processing[sessionId]?.[node.id]) return
    void media(sessionId, { nodeId: node.id, action: 'pen_cutout', path: penAnchors }).then(() => {
      setPenAnchors([]); setPenClosed(false); setTool('select')
      toast.success('钢笔抠图完成，新图片已放到原图旁边')
    }).catch(error => notifyError(error, '钢笔抠图失败'))
  }, [agentRunning, media, penAnchors, penClosed, sessionId])
  const sliceImage = useCallback((node: ImageCanvasNode) => {
    const state = useDesignCanvas.getState()
    if (agentRunning || node.locked || state.processing[sessionId]?.[node.id]) return
    void media(sessionId, { nodeId: node.id, action: 'grid_slice', columns: gridColumns, rows: gridRows }).then(() => {
      setTool('select')
      toast.success('宫格切图完成，原图已保留')
    }).catch(error => notifyError(error, '宫格切图失败'))
  }, [agentRunning, gridColumns, gridRows, media, sessionId])
  const selectedNodeLocked = isNodeLocked(selectedNode)
  useEffect(() => { setTool('select') }, [sessionId])
  useEffect(() => { setTool(current => current === 'hand' ? current : 'select'); setCropDraft({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 }); setCropRatio('自定义'); setPenAnchors([]); setPenClosed(false); setGridColumns([0.5]); setGridRows([0.5]); clearEraseSelection(); setEditingNodeId(compositionMode || selectedNodeLocked ? undefined : selected) }, [compositionMode, selected, selectedNodeLocked, sessionId])
  useEffect(() => {
    if (tool !== 'pen') { setPenAnchors([]); setPenClosed(false) }
    if (tool === 'erase') return
    eraseDraftRef.current = null
    setEraseDraft(null)
    setEraseStrokes([])
    setEraseCursor(null)
  }, [tool])
  useEffect(() => {
    if (!agentRunning) return
    setCompositionMode(false)
    setLayerPanelOpen(false)
  }, [agentRunning])
  const deleteNodes = useCallback(async (nodes: CanvasNode[]) => {
    const state = useDesignCanvas.getState()
    const uniqueNodes = [...new Map(nodes.map(node => [node.id, node])).values()]
    if (!uniqueNodes.length || agentRunning || uniqueNodes.some(node => node.locked || state.processing[sessionId]?.[node.id])) return
    const deletedIds = new Set(uniqueNodes.map(node => node.id))
    const operation: CanvasOperation = uniqueNodes.length === 1
      ? { type: 'node.delete', nodeId: uniqueNodes[0]!.id }
      : { type: 'node.batch', operations: uniqueNodes.map(node => ({ type: 'node.delete', nodeId: node.id })) }
    try {
      await apply(sessionId, operation)
      const current = useDesignCanvas.getState().selected[sessionId]
      if (current?.nodeIds.some(id => deletedIds.has(id))) {
        const nodeIds = current.nodeIds.filter(id => !deletedIds.has(id))
        select(sessionId, nodeIds, current.focusedNodeId && deletedIds.has(current.focusedNodeId) ? nodeIds.at(-1) : current.focusedNodeId)
      }
      toast.success(uniqueNodes.length === 1 ? '已删除容器，可撤销恢复' : `已删除 ${uniqueNodes.length} 个容器，可撤销恢复`)
    } catch (error) { notifyError(error, '删除容器失败') }
  }, [agentRunning, apply, select, sessionId])
  const deleteImage = useCallback((node: CanvasNode) => deleteNodes([node]), [deleteNodes])
  const downloadImage = async (node: CanvasNode, format: ImageExportFormat) => {
    if (downloading) return
    setDownloading(true)
    try {
      const agent = await connect()
      await downloadCanvasImage(node, [], designPath, path => agent.request<SessionFilePreview>(M.workspaceRead.name, { sessionId, path }), format)
    } catch (error) { notifyError(error, '下载图片失败') }
    finally { setDownloading(false) }
  }
  const expandGifTimeline = async (nodeId: string, startMs?: number) => {
    if (gifExpandingId && gifExpandingId !== nodeId) return
    setGifExpandingId(nodeId)
    try {
      const result = await useDesignCanvas.getState().expandGifTimeline(sessionId, { nodeId, ...(startMs === undefined ? {} : { startMs }) })
      setGifTimelineInfo(undefined)
      toast.success(`已展开为 ${result.frameCount} 帧 · ${(result.durationMs / 1000).toFixed(1)} 秒${result.sampled ? '（已智能抽帧）' : ''}`)
    } catch (error) { notifyError(error, 'GIF 分帧失败') }
    finally { setGifExpandingId(undefined) }
  }
  const openGifTimeline = async (node: ImageCanvasNode) => {
    if (gifExpandingId) return
    setGifExpandingId(node.id)
    try {
      const info = await designCall<{ frameCount: number; durationMs: number; loopCount: number }>('canvas_inspect_gif', { sessionId, nodeId: node.id })
      if (info.durationMs <= 10_000) await expandGifTimeline(node.id)
      else setGifTimelineInfo({ nodeId: node.id, frameCount: info.frameCount, durationMs: info.durationMs, loopCount: info.loopCount, startMs: 0 })
    } catch (error) { notifyError(error, '读取 GIF 信息失败') }
    finally { setGifExpandingId(undefined) }
  }
  const exportVideoGif = async (node: VideoCanvasNode) => {
    if (downloading || !node.clips?.length) return
    setDownloading(true)
    try {
      const result = await designCall<{ source: string }>('canvas_export_video_gif', { sessionId, nodeId: node.id })
      const agent = await connect()
      const { url } = await agent.request<{ url: string }>(M.workspaceLink.name, { sessionId, path: `${designPath}/${result.source}` })
      const response = await fetch(url)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const blobUrl = URL.createObjectURL(await response.blob())
      const anchor = window.document.createElement('a')
      anchor.href = blobUrl
      anchor.download = `${(node.title?.trim() || '图片时间轴').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')}.gif`
      window.document.body.append(anchor)
      anchor.click()
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000)
    } catch (error) { notifyError(error, '导出 GIF 失败') }
    finally { setDownloading(false) }
  }
  const downloadVideo = async (node: VideoCanvasNode) => {
    if (downloading || node.empty || !node.source) return
    setDownloading(true)
    try {
      const agent = await connect()
      const { url } = await agent.request<{ url: string }>(M.workspaceLink.name, { sessionId, path: `${designPath}/${node.source}` })
      const response = await fetch(url)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const blobUrl = URL.createObjectURL(await response.blob())
      const extension = node.source.match(/\.([a-z0-9]{2,8})(?:[?#]|$)/i)?.[1]?.toLowerCase() ?? 'mp4'
      const anchor = window.document.createElement('a')
      anchor.href = blobUrl
      anchor.download = `${(node.title?.trim() || '视频').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')}.${extension}`
      window.document.body.append(anchor)
      anchor.click()
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000)
    } catch (error) { notifyError(error, '下载视频失败') }
    finally { setDownloading(false) }
  }
  const downloadPptx = async (mode: PptxExportMode) => {
    if (downloading || designType !== 'slide_deck') return
    setDownloading(true)
    setPptxProgress(null)
    try {
      const result = await exportSlideDeck({
        sessionId,
        designPath,
        nodes: (document?.nodes.filter((node): node is HtmlCanvasNode => node.type === 'html') ?? []),
        title: document?.title,
        mode,
        onProgress: setPptxProgress,
      })
      const label = mode === 'editable' ? '可编辑版' : '不可编辑版（图片）'
      toast.success(result.saved ? `已导出 ${result.slideCount} 页 PPTX（${label}）` : `已生成 ${result.slideCount} 页 PPTX（${label}），保存在工作区的 presentation.pptx`)
    } catch (error) { notifyError(new Error(pptxExportError(error)), '导出 PPTX 失败') }
    finally { setDownloading(false); setPptxProgress(null) }
  }
  const requestComposition = async (primaryNodeId: string) => {
    if (requestingComposition || !onComposeSelection) return
    setRequestingComposition(true)
    try {
      select(sessionId, selection.nodeIds, primaryNodeId)
      await syncSelection(sessionId)
      await onComposeSelection({ nodeIds: selection.nodeIds, primaryNodeId, compositeMode })
      setCompositionMode(false)
      toast.success('已交给 Agent 合成，完成后会在画布右侧生成新图片')
    } catch (error) { notifyError(error, '无法发起海报合成') }
    finally { setRequestingComposition(false) }
  }
  const normalizedRatio = selectedImage ? cropRatios[cropRatio] * selectedImage.height / selectedImage.width : 0

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (viewport.current?.closest('[hidden]')) return
      const target = event.target as HTMLElement | null
      if (event.key === 'Escape' && (containerMenu || nodeContextMenu || renamingNode)) {
        event.preventDefault()
        setContainerMenu(undefined)
        setNodeContextMenu(undefined)
        setRenamingNode(undefined)
        return
      }
      if (event.key === 'Escape' && compositionMode) {
        event.preventDefault()
        setTool('select')
        setCompositionMode(false)
        setEditingHtmlId(undefined)
        setEditingNodeId(undefined)
        select(sessionId)
        return
      }
      const typing = Boolean(target?.closest('input, textarea, select, [contenteditable="true"]'))
      if (event.code === 'Space' && !typing) {
        event.preventDefault()
        if (!event.repeat) {
          spacePanRef.current = true
          setSpacePan(true)
        }
        return
      }
      if (event.code === 'KeyZ' && !event.metaKey && !event.ctrlKey && !event.altKey && !typing) {
        event.preventDefault()
        if (!event.repeat) {
          zoomHoldRef.current = true
          setZoomHold(true)
        }
        return
      }
      if (typing || target?.closest('button')) return
      if (!event.metaKey && !event.ctrlKey && !event.altKey && (event.key === '+' || event.key === '=' || event.key === '-' || event.key === '_')) {
        event.preventDefault()
        const bounds = viewport.current?.getBoundingClientRect()
        if (bounds) zoomByRef.current(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2, event.key === '-' || event.key === '_' ? 1 / 1.25 : 1.25)
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z' && tool === 'pen') { event.preventDefault(); if (!event.shiftKey && penAnchors.length) undoPenAnchor(); return }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); if (!agentRunning) void (event.shiftKey ? redo(sessionId) : undo(sessionId)); return }
      if ((event.key === 'Delete' || event.key === 'Backspace') && tool === 'pen' && penAnchors.length) { event.preventDefault(); undoPenAnchor(); return }
      const selectedNodesForDelete = document?.nodes.filter(node => selection.nodeIds.includes(node.id)) ?? []
      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedNodesForDelete.length && selectedNodesForDelete.every(node => !node.locked)) { event.preventDefault(); void deleteNodes(selectedNodesForDelete); return }
      const next = ({ v: 'select', h: 'hand', c: 'crop', p: 'pen', e: 'erase' } as const)[event.key.toLowerCase() as 'v' | 'h' | 'c' | 'p' | 'e']
      if (next) {
        if (next === 'erase' && selectedImage && isGifImage(selectedImage)) return
        setTool(next)
        if (next === 'hand') { setEditingNodeId(undefined); setEditingHtmlId(undefined) }
      }
      if (event.key === 'Escape') { setTool('select'); setCompositionMode(false); setEditingHtmlId(undefined); setEditingNodeId(undefined); select(sessionId) }
      if (event.key === 'Enter' && tool === 'crop' && selectedImage) { event.preventDefault(); cropImage(selectedImage, { crop: cropDraft }) }
      if (event.key === 'Enter' && tool === 'pen' && selectedImage) { event.preventDefault(); penCutoutImage(selectedImage) }
      if (event.key === 'Enter' && tool === 'grid' && selectedImage) { event.preventDefault(); sliceImage(selectedImage) }
    }
    const releaseZoomHold = () => {
      zoomHoldRef.current = false
      setZoomHold(false)
      setTool(current => current === 'zoom' ? 'select' : current)
    }
    const stopTemporary = () => {
      spacePanRef.current = false
      setSpacePan(false)
      releaseZoomHold()
    }
    const onKeyUp = (event: globalThis.KeyboardEvent) => {
      if (event.code === 'Space') {
        spacePanRef.current = false
        setSpacePan(false)
      }
      if (event.code === 'KeyZ') releaseZoomHold()
    }
    const onBlur = stopTemporary
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [agentRunning, apply, compositionMode, containerMenu, cropImage, cropDraft, deleteNodes, document, nodeContextMenu, penAnchors.length, penCutoutImage, redo, renamingNode, select, selectedImage, selection.nodeIds, sessionId, sliceImage, tool, undo, undoPenAnchor])

  const worldPoint = (event: Pick<ReactPointerEvent, 'clientX' | 'clientY'>): Point => {
    const bounds = viewport.current?.getBoundingClientRect()
    return { x: (event.clientX - (bounds?.left ?? 0) - offset.x) / scale, y: (event.clientY - (bounds?.top ?? 0) - offset.y) / scale }
  }
  const viewCenter = (): Point => {
    const bounds = viewport.current?.getBoundingClientRect()
    return bounds ? { x: (bounds.width / 2 - offset.x) / scale, y: (bounds.height / 2 - offset.y) / scale } : { x: 80, y: 80 }
  }
  const blankContainerInput = (kind: BlankContainerKind, origin: Point) => {
    const bounds = viewport.current?.getBoundingClientRect()
    if (!bounds) return { ...origin, width: 1, height: 1 }
    return blankContainerPlacement({ kind, origin, viewport: bounds, offset, scale })
  }
  const importDataUrl = async (name: string, dataUrl: string, origin: Point) => {
    if (!/^data:image\/(png|jpeg|webp|gif);base64,/i.test(dataUrl)) throw new Error('仅支持 PNG、JPG、WebP、GIF 图片')
    await useDesignCanvas.getState().importImage(sessionId, { name, dataUrl, x: origin.x, y: origin.y })
  }
  const appendVideoImage = async (nodeId: string, name: string, dataUrl: string) => {
    if (!/^data:image\/(png|jpeg|webp|gif);base64,/i.test(dataUrl)) throw new Error('视频时间轴仅支持 PNG、JPG、WebP、GIF 图片')
    await useDesignCanvas.getState().appendVideoImage(sessionId, { nodeId, name, dataUrl })
  }
  const appendMediaProjectFiles = async (node: MediaProjectCanvasNode, files: File[]) => {
    if (files.length > 20) { toast.error('一次最多添加 20 个媒体文件'); return }
    importing.current = true; setImportBusy(true)
    let appended = 0
    try {
      for (const file of files) {
        try {
          if (['video/mp4', 'video/webm'].includes(file.type)) {
            if (node.projectKind === 'audio') throw new Error('音频工程只能添加音频')
            if (file.size > 30 * 1024 * 1024) throw new Error('每段视频不能超过 30 MB')
            const [{ durationMs }, dataUrl] = await Promise.all([readVideoMetadata(file), readFileDataUrl(file)])
            await useDesignCanvas.getState().appendMediaProject(sessionId, { nodeId: node.id, kind: 'video', name: file.name, dataUrl, durationMs })
          } else if (canonicalAudioMime(file)) {
            if (file.size > 30 * 1024 * 1024) throw new Error('每段音频不能超过 30 MB')
            const mimeType = canonicalAudioMime(file)!
            const [durationMs, dataUrl] = await Promise.all([readAudioDuration(file), readFileDataUrl(file)])
            await useDesignCanvas.getState().appendMediaProject(sessionId, { nodeId: node.id, kind: 'audio', name: file.name, dataUrl: withDataUrlMime(dataUrl, mimeType), durationMs })
          } else throw new Error(node.projectKind === 'video' ? '视频工程仅支持 MP4、WebM、MP3、WAV、M4A' : '音频工程仅支持 MP3、WAV、M4A')
          appended++
        } catch (error) { notifyError(error, `添加 ${file.name} 失败`) }
      }
      if (appended) toast.success(`已添加 ${appended} 个片段到${node.projectKind === 'video' ? '视频' : '音频'}工程`)
    } finally { importing.current = false; setImportBusy(false) }
  }
  const importLocalFiles = async (files: File[], origin: Point) => {
    if (agentRunning) { toast.info('AI 生成完成后即可添加媒体'); return }
    if (!files.length || importing.current) return
    if (files.length > 20) { toast.error('一次最多导入 20 个媒体文件'); return }
    importing.current = true; setImportBusy(true)
    let imported = 0
    try {
      for (const [index, file] of files.entries()) {
        try {
          const position = { x: origin.x + index * 32, y: origin.y + index * 32 }
          if (['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
            if (file.size > 10 * 1024 * 1024) throw new Error('每张图片不能超过 10 MB')
            const dataUrl = await readFileDataUrl(file)
            await importDataUrl(file.name, dataUrl, position)
          } else if (['video/mp4', 'video/webm'].includes(file.type)) {
            if (file.size > 30 * 1024 * 1024) throw new Error('每段视频不能超过 30 MB')
            const [{ width, height, durationMs }, dataUrl] = await Promise.all([readVideoMetadata(file), readFileDataUrl(file)])
            await useDesignCanvas.getState().importVideo(sessionId, { name: file.name, dataUrl, ...position, width, height, durationMs })
          } else if (canonicalAudioMime(file)) {
            if (file.size > 30 * 1024 * 1024) throw new Error('每段音频不能超过 30 MB')
            const mimeType = canonicalAudioMime(file)!
            const [durationMs, dataUrl] = await Promise.all([readAudioDuration(file), readFileDataUrl(file)])
            await useDesignCanvas.getState().importAudio(sessionId, { name: file.name, dataUrl: withDataUrlMime(dataUrl, mimeType), ...position, durationMs })
          } else throw new Error('仅支持 PNG、JPG、WebP、GIF 图片，MP4、WebM 视频及 MP3、WAV、M4A 音频')
          imported++
        } catch (error) { notifyError(error, `导入 ${file.name} 失败`) }
      }
      if (imported) toast.success(`已导入 ${imported} 个媒体文件`)
    } finally { importing.current = false; setImportBusy(false) }
  }
  const openContainerMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('[data-canvas-node], button, input, iframe, [role="menu"], .is-html-editing')) return
    event.preventDefault()
    event.stopPropagation()
    if (agentRunning) { toast.info('AI 生成完成后即可创建容器'); return }
    const bounds = viewport.current?.getBoundingClientRect()
    if (!bounds) return
    setContainerMenu({
      left: clamp(event.clientX - bounds.left, 12, Math.max(12, bounds.width - 228)),
      top: clamp(event.clientY - bounds.top, 12, Math.max(12, bounds.height - 340)),
      origin: worldPoint(event),
    })
  }
  const createImageContainer = async () => {
    if (!containerMenu) return
    const input = blankContainerInput('image', containerMenu.origin)
    setContainerMenu(undefined)
    try {
      await useDesignCanvas.getState().createImage(sessionId, input)
      toast.success('已创建图片容器')
    } catch (error) { notifyError(error, '创建图片容器失败') }
  }
  const createMediaProjectContainer = async (projectKind: 'video' | 'audio') => {
    if (!containerMenu) return
    const input = blankContainerInput(projectKind === 'video' ? 'video-project' : 'audio-project', containerMenu.origin)
    setContainerMenu(undefined)
    try {
      await useDesignCanvas.getState().createMediaProject(sessionId, { ...input, projectKind })
      toast.success(`已创建${projectKind === 'video' ? '视频' : '音频'}工程`)
    } catch (error) { notifyError(error, `创建${projectKind === 'video' ? '视频' : '音频'}工程失败`) }
  }
  const createHtmlContainer = async () => {
    if (!containerMenu) return
    const input = blankContainerInput(designType === 'slide_deck' ? 'slide' : 'html', containerMenu.origin)
    setContainerMenu(undefined)
    try {
      await useDesignCanvas.getState().createHtml(sessionId, input)
      toast.success('已创建 HTML 容器')
    } catch (error) { notifyError(error, '创建 HTML 容器失败') }
  }
  const placeAsset = async (path: string, name: string) => {
    if (agentRunning) { toast.info('AI 生成完成后即可添加图片'); return }
    if (importing.current) return
    importing.current = true; setImportBusy(true)
    try {
      const agent = await connect()
      const preview = await agent.request<SessionFilePreview>(M.workspaceRead.name, { sessionId, path })
      if (preview.kind !== 'image' || !preview.imageUrl) throw new Error('仅支持 PNG、JPG、WebP、GIF 图片')
      await importDataUrl(name, preview.imageUrl, viewCenter())
      toast.success('已添加到画布')
    } catch (error) { notifyError(error, `导入 ${name} 失败`) }
    finally { importing.current = false; setImportBusy(false) }
  }
  const toggleAssetPanel = (mode: AssetPanelMode) => setAssetPanel(current => current === mode ? null : mode)
  const dropImages = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault(); event.stopPropagation(); setDropActive(false)
    if (agentRunning) { toast.info('AI 生成完成后即可添加媒体'); return }
    if (importing.current) return
    const origin = worldPoint(event)
    const targetId = (event.target as HTMLElement).closest<HTMLElement>('[data-canvas-node]')?.dataset.canvasNode
    const targetVideo = nodes.find((node): node is VideoCanvasNode => node.id === targetId && node.type === 'video')
    const targetProject = nodes.find((node): node is MediaProjectCanvasNode => node.id === targetId && node.type === 'media-project')
    const workspaceImage = parseWorkspaceImageDrag(event.dataTransfer.getData(WORKSPACE_IMAGE_DRAG_TYPE))
    if (workspaceImage) {
      if (workspaceImage.sessionId !== sessionId) { toast.error('只能拖入当前会话的图片'); return }
      importing.current = true; setImportBusy(true)
      try {
        const agent = await connect()
        const preview = await agent.request<SessionFilePreview>(M.workspaceRead.name, { sessionId, path: workspaceImage.path })
        if (preview.kind !== 'image' || !preview.imageUrl) throw new Error('仅支持 PNG、JPG、WebP、GIF 图片')
        if (targetVideo) {
          await appendVideoImage(targetVideo.id, workspaceImage.name, preview.imageUrl)
          toast.success('已添加到视频时间轴')
        } else {
          await importDataUrl(workspaceImage.name, preview.imageUrl, origin)
          toast.success('已导入 1 张图片')
        }
      } catch (error) { notifyError(error, `导入 ${workspaceImage.name} 失败`) }
      finally { importing.current = false; setImportBusy(false) }
      return
    }
    const files = Array.from(event.dataTransfer.files)
    if (targetProject && files.length) {
      await appendMediaProjectFiles(targetProject, files)
      return
    }
    if (targetVideo && files.length) {
      if (files.length > 20) { toast.error('一次最多添加 20 张图片'); return }
      importing.current = true; setImportBusy(true)
      let appended = 0
      try {
        for (const file of files) {
          try {
            if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) throw new Error('视频时间轴仅支持图片')
            if (file.size > 10 * 1024 * 1024) throw new Error('每张图片不能超过 10 MB')
            await appendVideoImage(targetVideo.id, file.name, await readFileDataUrl(file))
            appended++
          } catch (error) { notifyError(error, `添加 ${file.name} 失败`) }
        }
        if (appended) toast.success(`已添加 ${appended} 张图片到视频时间轴`)
      } finally { importing.current = false; setImportBusy(false) }
      return
    }
    await importLocalFiles(files, origin)
  }
  const zoomAt = (clientX: number, clientY: number, factor: number) => {
    const bounds = viewport.current?.getBoundingClientRect(); if (!bounds) return
    cancelViewAnimation()
    const next = clamp(scale * factor, 0.01, 4), cursor = { x: clientX - bounds.left, y: clientY - bounds.top }, world = { x: (cursor.x - offset.x) / scale, y: (cursor.y - offset.y) / scale }
    setZoomMode('custom'); setScale(next); setOffset({ x: cursor.x - world.x * next, y: cursor.y - world.y * next })
  }
  zoomByRef.current = zoomAt
  const updateView = useCallback((nextOffset: Point, nextScale: number, mode?: 'fit' | 'custom') => {
    cancelViewAnimation()
    if (mode) setZoomMode(mode)
    setOffset(nextOffset)
    setScale(nextScale)
  }, [cancelViewAnimation])
  const beginEditing = (node: CanvasNode) => {
    if (isNodeLocked(node)) return
    select(sessionId, [node.id], node.id)
    setEditingNodeId(node.id)
    setEditingHtmlId(node.type === 'html' ? node.id : undefined)
  }
  const exitEditing = (clearSelection = true) => {
    setEditingNodeId(undefined)
    setEditingHtmlId(undefined)
    setLayerPanelOpen(false)
    if (clearSelection) select(sessionId)
  }
  useEffect(() => {
    if (!editingNodeId) return
    const onPointerDown = (event: PointerEvent) => {
      const element = event.target instanceof Element ? event.target : null
      if (element?.closest('.design-canvas, .html-element-editor, [role="menu"], [data-radix-popper-content-wrapper]')) return
      exitEditing(false)
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => window.removeEventListener('pointerdown', onPointerDown, true)
  }, [editingNodeId, sessionId])
  const toggleCompositionNode = (node: CanvasNode) => {
    const nodeIds = selection.nodeIds.includes(node.id) ? selection.nodeIds.filter(id => id !== node.id) : [...selection.nodeIds, node.id]
    select(sessionId, nodeIds, nodeIds.includes(node.id) ? node.id : nodeIds.at(-1))
    setEditingNodeId(undefined)
    setEditingHtmlId(undefined)
  }
  const begin = (event: ReactPointerEvent, kind: Interaction['kind'], node?: CanvasNode) => {
    if (event.button !== 0 && event.button !== 1) return
    cancelViewAnimation()
    const activeTool = spacePanRef.current ? 'hand' : zoomHoldRef.current ? 'zoom' : tool
    const actualKind = activeTool === 'hand' || event.button === 1 ? 'pan' : kind
    if (activeTool === 'select' && editingNodeId && !node && !event.shiftKey && !event.metaKey && !event.ctrlKey) { event.preventDefault(); event.stopPropagation(); exitEditing(); return }
    event.preventDefault(); event.stopPropagation()
    if (activeTool === 'zoom' && kind !== 'resize') { zoomAt(event.clientX, event.clientY, event.altKey ? 0.8 : 1.25); return }
    if (node && isNodeLocked(node) && actualKind !== 'pan') { select(sessionId, [node.id], node.id); return }
    if (node && compositionMode && kind === 'move' && activeTool === 'select') { toggleCompositionNode(node); return }
    const additive = event.shiftKey || event.metaKey || event.ctrlKey
    if (node && additive && kind === 'move' && activeTool === 'select') {
      const nodeIds = selection.nodeIds.includes(node.id) ? selection.nodeIds.filter(id => id !== node.id) : [...selection.nodeIds, node.id]
      select(sessionId, nodeIds, nodeIds.includes(node.id) ? node.id : selection.focusedNodeId === node.id ? nodeIds.at(-1) : selection.focusedNodeId)
      return
    }
    if (actualKind === 'pan') setZoomMode('custom')
    const point = actualKind === 'pan' ? { x: event.clientX, y: event.clientY } : worldPoint(event)
    const selectionBase = actualKind === 'marquee' && additive ? selection.nodeIds : []
    const moveNodeIds = actualKind === 'move' && node && selection.nodeIds.includes(node.id) ? selection.nodeIds : node ? [node.id] : []
    const moveMembers = actualKind === 'move' ? (document?.nodes ?? []).filter(candidate => moveNodeIds.includes(candidate.id) && !isNodeLocked(candidate)).map(candidate => ({ id: candidate.id, x: candidate.x, y: candidate.y })) : undefined
    const movingSelection = (moveMembers?.length ?? 0) > 1
    const fromLabel = event.target instanceof Element && Boolean(event.target.closest('.design-canvas-node-label'))
    // A press on an HTML page may be a click into content edit or a drag of the container.
    // Do not enter edit or start moving until the pointer actually travels.
    const htmlBodyPress = Boolean(node?.type === 'html' && actualKind === 'move' && activeTool !== 'hand' && !fromLabel)
    const gestureKind = htmlBodyPress ? 'html-press' : actualKind
    if (node && actualKind !== 'pan' && activeTool !== 'hand' && !htmlBodyPress) {
      if (movingSelection) { setEditingNodeId(undefined); setEditingHtmlId(undefined) }
      else beginEditing(node)
    } else if (!node && actualKind === 'marquee' && !additive) select(sessionId)
    if (htmlBodyPress && node && !movingSelection) select(sessionId, [node.id], node.id)
    // Capture on the stable viewport rather than the node: the node is re-rendered
    // on every move while showing the live preview.
    viewport.current?.setPointerCapture(event.pointerId)
    if (actualKind === 'erase' && node?.type === 'image') updateEraseDraft({ points: [imagePoint(node, point)], size: eraseSize })
    setPointer(gestureKind === 'pan' || gestureKind === 'html-press' ? null : point)
    const origin = actualKind === 'pan' ? offset
      : actualKind === 'move' ? { x: node!.x, y: node!.y }
        : actualKind === 'rotate' ? { x: node!.type === 'image' ? node!.rotation ?? 0 : 0, y: angleFromCenter(node!, point) }
          : actualKind === 'marquee' ? point
            : { x: node!.width, y: node!.height }
    const nextInteraction: Interaction = { kind: gestureKind, pointerId: event.pointerId, start: point, origin, node, moveMembers, selectionBase, clientStart: htmlBodyPress ? { x: event.clientX, y: event.clientY } : undefined }
    interactionRef.current = nextInteraction
    setInteraction(nextInteraction)
  }
  const releaseGesture = (pointerId: number) => {
    if (interactionRef.current?.pointerId !== pointerId) return
    interactionRef.current = null
    if (viewport.current?.hasPointerCapture(pointerId)) viewport.current.releasePointerCapture(pointerId)
    setInteraction(null)
    setPointer(null)
    updateEraseDraft(null)
  }
  const move = (event: ReactPointerEvent) => {
    const current = interactionRef.current
    if (!current || current.pointerId !== event.pointerId) return
    // pointerup inside the editing iframe never reaches the viewport. Commit the last
    // observed drag point rather than dropping the live preview or using a later hover point.
    if (event.buttons === 0) {
      if (current.lastClient && ['move', 'resize', 'rotate'].includes(current.kind)) finishRef.current({ pointerId: event.pointerId, clientX: current.lastClient.x, clientY: current.lastClient.y })
      else releaseGesture(event.pointerId)
      return
    }
    const tracked = { ...current, lastClient: { x: event.clientX, y: event.clientY } }
    interactionRef.current = tracked
    if (current.kind === 'html-press') {
      const client = current.clientStart
      if (!client || Math.hypot(event.clientX - client.x, event.clientY - client.y) < 4) return
      const promoted: Interaction = { ...tracked, kind: 'move' }
      interactionRef.current = promoted
      setInteraction(promoted)
      setPointer(worldPoint(event))
      return
    }
    event.preventDefault()
    if (current.kind === 'pan') { setOffset({ x: current.origin.x + event.clientX - current.start.x, y: current.origin.y + event.clientY - current.start.y }); return }
    const point = worldPoint(event)
    if (current.kind === 'erase' && current.node?.type === 'image') {
      const draft = eraseDraftRef.current
      const next = imagePoint(current.node, point), previous = draft?.points.at(-1)
      const selectedPoints = eraseStrokes.reduce((total, stroke) => total + stroke.points.length, 0)
      if (draft && (!previous || selectedPoints + draft.points.length < 512 && Math.hypot((next.x - previous.x) * current.node.width, (next.y - previous.y) * current.node.height) >= 2 / scale)) updateEraseDraft({ ...draft, points: [...draft.points, next] })
      setEraseCursor({ nodeId: current.node.id, point: next })
    }
    setPointer(point)
  }
  const finish = (event: Pick<ReactPointerEvent, 'pointerId' | 'clientX' | 'clientY'>) => {
    const current = interactionRef.current
    if (!current || current.pointerId !== event.pointerId) return
    interactionRef.current = null
    if (viewport.current?.hasPointerCapture(event.pointerId)) viewport.current.releasePointerCapture(event.pointerId)
    const point = current.kind === 'pan' ? null : worldPoint(event), preview = current.node && point ? effectiveNode(current.node, current, point) : undefined
    setInteraction(null); setPointer(null)
    if (current.kind === 'html-press') {
      if (current.node?.type === 'html' && editingHtmlId === current.node.id && current.node.slideIndex !== undefined) forwardSlideClick(current.node.id, event.clientX, event.clientY)
      else if (current.node) beginEditing(current.node)
      return
    }
    if (current.kind === 'marquee' && point) {
      const left = Math.min(current.start.x, point.x), top = Math.min(current.start.y, point.y)
      const right = Math.max(current.start.x, point.x), bottom = Math.max(current.start.y, point.y)
      const hits = (document?.nodes ?? []).filter(node => !node.hidden && node.x < right && node.x + node.width > left && node.y < bottom && node.y + node.height > top).map(node => node.id)
      const nodeIds = [...new Set([...(current.selectionBase ?? []), ...hits])]
      select(sessionId, nodeIds, hits.at(-1) ?? (selection.focusedNodeId && nodeIds.includes(selection.focusedNodeId) ? selection.focusedNodeId : nodeIds.at(-1)))
      return
    }
    if (current.kind === 'erase' && current.node?.type === 'image') {
      const draft = eraseDraftRef.current
      const end = imagePoint(current.node, worldPoint(event)), last = draft?.points.at(-1)
      const selectedPoints = eraseStrokes.reduce((total, stroke) => total + stroke.points.length, 0)
      const points = draft && selectedPoints + draft.points.length < 512 && last && Math.hypot(end.x - last.x, end.y - last.y) > 0.0001 ? [...draft.points, end] : draft?.points ?? []
      if (draft && points.length) setEraseStrokes(strokes => [...strokes, { ...draft, points }])
      updateEraseDraft(null)
      setEraseCursor({ nodeId: current.node.id, point: end })
      return
    }
    if (!preview || !point) return
    if (current.kind === 'move') {
      const dx = point.x - current.start.x, dy = point.y - current.start.y
      const members = current.moveMembers?.length ? current.moveMembers : [{ id: preview.id, x: current.origin.x, y: current.origin.y }]
      const operations: Exclude<CanvasOperation, { type: 'node.batch' }>[] = members.map(member => ({ type: 'node.move', nodeId: member.id, x: member.x + dx, y: member.y + dy }))
      void apply(sessionId, { type: 'node.batch', operations }).catch(error => notifyError(error, '更新图层容器失败'))
    }
    if (current.kind === 'resize') {
      void apply(sessionId, { type: 'node.batch', operations: [{ type: 'node.resize', nodeId: preview.id, width: preview.width, height: preview.height }] }).catch(error => notifyError(error, '更新图层容器失败'))
    }
    if (current.kind === 'rotate' && preview.type === 'image') {
      void apply(sessionId, { type: 'node.update', nodeId: preview.id, patch: { type: 'image', rotation: preview.rotation ?? 0 } }).catch(error => notifyError(error, '旋转图片容器失败'))
    }
    if (current.kind === 'crop' && preview.type === 'image') {
      const start = imagePoint(preview, current.start), end = imagePoint(preview, point)
      const x1 = Math.min(start.x, end.x), y1 = Math.min(start.y, end.y)
      const x2 = Math.max(start.x, end.x), y2 = Math.max(start.y, end.y)
      if (x2 - x1 > 0.02 && y2 - y1 > 0.02) setCropDraft(fitCrop({ x: x1, y: y1, width: x2 - x1, height: y2 - y1 }, x2 - x1, y2 - y1, normalizedRatio))
    }
  }
  finishRef.current = finish
  useEffect(() => {
    if (!interaction) return
    // Releasing over the editor panel (portaled outside the viewport) must end the gesture.
    // Otherwise the container keeps following the pointer after the mouse leaves the edit box.
    const end = (event: PointerEvent) => finishRef.current(event)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    return () => {
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
    }
  }, [interaction])
  const zoom = (event: WheelEvent) => { event.preventDefault(); cancelViewAnimation(); if (event.ctrlKey || event.metaKey || zoomHoldRef.current) zoomAt(event.clientX, event.clientY, Math.exp(-event.deltaY * 0.002)); else { setZoomMode('custom'); setOffset(current => ({ x: current.x - event.deltaX, y: current.y - event.deltaY })) } }
  const forwardSlideClick = (nodeId: string, clientX: number, clientY: number) => {
    const frame = viewport.current?.querySelector(`[data-canvas-node="${nodeId}"] iframe`)
    if (!(frame instanceof HTMLIFrameElement) || !frame.contentDocument) return
    const rect = frame.getBoundingClientRect()
    const point = iframeViewportPoint(frame, rect, clientX, clientY)
    const target = frame.contentDocument.elementFromPoint(point.x, point.y)
    target?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y }))
  }
  const imagePointerDown = (event: ReactPointerEvent, node: CanvasNode) => {
    if (tool === 'grid' || tool === 'pen') { event.stopPropagation(); return }
    if (tool === 'erase' && (node.type !== 'image' || processing?.[node.id])) { event.stopPropagation(); return }
    begin(event, tool === 'crop' && node.type === 'image' ? 'crop' : tool === 'erase' ? 'erase' : 'move', node)
  }
  const startErase = (node: ImageCanvasNode) => {
    if (!eraseStrokes.length || selectedNodeProcessing) return
    const strokes = eraseStrokes.map(stroke => ({
      points: stroke.points,
      radius: Math.min(0.5, stroke.size / (2 * Math.min(node.width, node.height))),
    }))
    clearEraseSelection()
    setTool('select')
    void erase(sessionId, node.id, strokes)
      .then(() => toast.success('已生成智能消除副本，原图保持不变'))
      .catch(error => notifyError(error, '智能消除失败'))
  }
  const setImage = (patch: Partial<Pick<ImageCanvasNode, 'rotation' | 'flipX' | 'flipY' | 'opacity'>> & { crop?: ImageCanvasNode['crop'] | null; mask?: ImageCanvasNode['mask'] | null }) => selectedImage && !isNodeLocked(selectedImage) && void apply(sessionId, { type: 'node.update', nodeId: selectedImage.id, patch: { type: 'image', ...patch } })
  const nodes = useMemo(() => document?.nodes.map(node => effectiveNode(node, interaction, pointer)).filter(node => !node.hidden && !(node.type === 'html' && node.draft)) ?? [], [document, interaction, pointer])
  const navigationNodes = useMemo(() => document?.nodes.filter(node => !(node.type === 'html' && node.draft) || agentRunning) ?? [], [agentRunning, document])
  const minimapActiveNodeIds = useMemo(() => {
    const runningTasks = Object.values(splitting ?? {}).filter(task => task.status === 'running').map(task => task.nodeId)
    return new Set([
      ...(runningTasks.length ? runningTasks : Object.keys(processing ?? {})),
      ...(agentRunning ? selection.nodeIds : []),
      ...(agentRunning ? navigationNodes.filter(node => node.type === 'html' && node.draft).map(node => node.id) : []),
    ])
  }, [agentRunning, navigationNodes, processing, selection.nodeIds, splitting])
  const [minimapCompletedNodeIds, setMinimapCompletedNodeIds] = useState<ReadonlySet<string>>(new Set())
  const previousMinimapActiveNodeIds = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const previous = previousMinimapActiveNodeIds.current
    const existing = new Set(navigationNodes.map(node => node.id))
    setMinimapCompletedNodeIds(current => {
      const next = minimapActiveNodeIds.size > 0 && previous.size === 0
        ? new Set<string>()
        : new Set([...current].filter(nodeId => existing.has(nodeId)))
      for (const nodeId of minimapActiveNodeIds) next.delete(nodeId)
      for (const nodeId of previous) if (!minimapActiveNodeIds.has(nodeId) && existing.has(nodeId)) next.add(nodeId)
      return next.size === current.size && [...next].every(nodeId => current.has(nodeId)) ? current : next
    })
    previousMinimapActiveNodeIds.current = new Set(minimapActiveNodeIds)
  }, [minimapActiveNodeIds, navigationNodes])
  const selectedNodes = nodes.filter(node => selection.nodeIds.includes(node.id))
  const multiSelection = selectedNodes.length > 1
  const labelVisualScale = scale / Math.max(scale, 0.2)
  const labelStackLevels = nodeLabelStackLevels(nodes.filter(node => {
    const selectedSlide = node.type === 'html' && node.slideIndex !== undefined && selection.nodeIds.includes(node.id)
    return !selectedSlide && node.id !== editingHtmlId && (multiSelection || node.id !== selected)
  }).map(node => ({
    ...node,
    x: node.x * scale,
    y: node.y * scale,
    width: estimatedNodeLabelWidth(canvasNodeLabel(node), selection.nodeIds.includes(node.id) ? undefined : containerTypeTag(node, designType).label, node.width * labelVisualScale),
  })), 18 * labelVisualScale)
  const multiSelectionBounds = multiSelection ? bounds(selectedNodes.map(nodeBounds)) : undefined
  const multiSelectionDragNode = multiSelection ? selectedNodes.find(node => node.id === selected && !isNodeLocked(node)) ?? selectedNodes.find(node => !isNodeLocked(node)) : undefined
  const compositeNode = selectedNodes.find((node): node is HtmlCanvasNode => node.id === selected && node.type === 'html')
    ?? selectedNodes.find((node): node is HtmlCanvasNode => node.type === 'html')
  const selectedHtmlNodes = selectedNodes.filter((node): node is HtmlCanvasNode => node.type === 'html')
  const selectedImageNodes = selectedNodes.filter((node): node is ImageCanvasNode => node.type === 'image')
  const canCompose = selectedHtmlNodes.length === 1 && selectedImageNodes.length > 0
  const compositionHint = selectedHtmlNodes.length > 1
    ? '一次只能选择一个文字容器'
    : selectedHtmlNodes.length === 0
      ? '还需要选择一个文字容器'
      : selectedImageNodes.length === 0
        ? '还需要选择一个图片容器'
        : `已选择 ${selectedNodes.length} 个容器，可以合成`
  const activateComposition = () => {
    setTool('select')
    setEditingNodeId(undefined)
    setEditingHtmlId(undefined)
    setCompositionMode(true)
  }
  const selectTool = (next: 'select' | 'hand') => {
    setCompositionMode(false)
    setTool(next)
    if (next === 'hand') { setEditingNodeId(undefined); setEditingHtmlId(undefined) }
  }
  const selectedCanvasImage = nodes.find((node): node is ImageCanvasNode => node.id === selected && node.type === 'image')
  const selectedCanvasImageIsGif = Boolean(selectedCanvasImage && isGifImage(selectedCanvasImage))
  const selectedCanvasVideo = nodes.find((node): node is VideoCanvasNode => node.id === selected && node.type === 'video')
  const editingMediaProject = nodes.find((node): node is MediaProjectCanvasNode => node.id === mediaProjectId && node.type === 'media-project')
  const trimmingVideo = nodes.find((node): node is VideoCanvasNode => node.id === trimmingVideoId && node.type === 'video')
  const trimmingAudio = nodes.find((node): node is AudioCanvasNode => node.id === trimmingAudioId && node.type === 'audio')
  const timelineVideo = nodes.find((node): node is VideoCanvasNode => node.id === timelineVideoId && node.type === 'video')
  const watermarkingVideo = nodes.find((node): node is VideoCanvasNode => node.id === watermarkingVideoId && node.type === 'video')
  const orderedLayers = useMemo(() => [...nodes].sort((a, b) => b.zIndex - a.zIndex), [nodes])
  const canvasLayerItems = useMemo(() => canvasLayers(nodes, designPath, new Set(nodes.filter(isNodeLocked).map(node => node.id))), [nodes, designPath, isNodeLocked])
  const reorderLayer = (nodeId: string, direction: -1 | 1) => {
    const target = nodes.find(node => node.id === nodeId)
    if (isNodeLocked(target)) return
    const currentIndex = orderedLayers.findIndex(node => node.id === nodeId)
    const targetIndex = currentIndex + direction
    if (currentIndex < 0 || targetIndex < 0 || targetIndex >= orderedLayers.length) return
    const reordered = [...orderedLayers]
    const [moved] = reordered.splice(currentIndex, 1)
    reordered.splice(targetIndex, 0, moved!)
    const operations: Exclude<CanvasOperation, { type: 'node.batch' }>[] = reordered.flatMap((node, index) => {
      const zIndex = reordered.length - index - 1
      return node.zIndex === zIndex ? [] : [{ type: 'node.reorder' as const, nodeId: node.id, zIndex }]
    })
    if (operations.length) void apply(sessionId, { type: 'node.batch', operations }).catch(error => notifyError(error, '调整图层顺序失败'))
  }
  const moveLayer = (nodeId: string, toIndex: number) => {
    const target = nodes.find(node => node.id === nodeId)
    if (isNodeLocked(target)) return
    const currentIndex = orderedLayers.findIndex(node => node.id === nodeId)
    if (currentIndex < 0 || toIndex < 0 || toIndex > orderedLayers.length) return
    const insertAt = Math.max(0, Math.min(orderedLayers.length - 1, toIndex > currentIndex ? toIndex - 1 : toIndex))
    if (insertAt === currentIndex) return
    const reordered = [...orderedLayers]
    const [moved] = reordered.splice(currentIndex, 1)
    reordered.splice(insertAt, 0, moved!)
    const operations: Exclude<CanvasOperation, { type: 'node.batch' }>[] = reordered.flatMap((node, index) => {
      const zIndex = reordered.length - index - 1
      return node.zIndex === zIndex ? [] : [{ type: 'node.reorder' as const, nodeId: node.id, zIndex }]
    })
    if (operations.length) void apply(sessionId, { type: 'node.batch', operations }).catch(error => notifyError(error, '调整图层顺序失败'))
  }
  const animateViewTo = (targetOffset: Point, duration: number, targetScale = scale) => {
    const startOffset = offset
    const startScale = scale
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
    cancelViewAnimation()
    setZoomMode('custom')
    if (reduceMotion) {
      setOffset(targetOffset)
      setScale(targetScale)
      return
    }
    const startedAt = performance.now()
    const animate = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / duration)
      const eased = progress * progress * progress * (progress * (progress * 6 - 15) + 10)
      setOffset({
        x: startOffset.x + (targetOffset.x - startOffset.x) * eased,
        y: startOffset.y + (targetOffset.y - startOffset.y) * eased,
      })
      setScale(startScale + (targetScale - startScale) * eased)
      if (progress < 1) viewAnimation.current = requestAnimationFrame(animate)
      else viewAnimation.current = null
    }
    viewAnimation.current = requestAnimationFrame(animate)
  }
  const focusLayer = (node: CanvasNode) => {
    const element = viewport.current
    if (element) {
      const viewportBounds = element.getBoundingClientRect()
      const sidebarBounds = element.querySelector<HTMLElement>('.design-canvas-asset-sidebar')?.getBoundingClientRect()
      const leftInset = sidebarBounds ? Math.max(0, sidebarBounds.right - viewportBounds.left) : 0
      animateViewTo(centerRect(nodeBounds(node), { width: element.clientWidth, height: element.clientHeight }, scale, { left: leftInset }), 360)
    }
    if (isNodeLocked(node)) { select(sessionId, [node.id], node.id); return }
    setCompositionMode(false)
    setTool('select')
    setEditingHtmlId(undefined)
    setEditingNodeId(node.id)
    select(sessionId, [node.id], node.id)
  }
  const focusFromMinimap = (node: CanvasNode) => {
    const element = viewport.current
    if (element && element.clientWidth >= 64 && element.clientHeight >= 64) {
      animateViewTo(centerRect(nodeBounds(node), { width: element.clientWidth, height: element.clientHeight }, scale), 560)
    }
    setCompositionMode(false)
    setTool('select')
    setEditingHtmlId(undefined)
    if (!isNodeLocked(node)) setEditingNodeId(node.id)
    select(sessionId, [node.id], node.id)
  }
  const openVideoWatermark = (node: VideoCanvasNode) => {
    setWatermarkPreview(node.watermark ?? DEFAULT_VIDEO_WATERMARK)
    setWatermarkingVideoId(node.id)
    const element = viewport.current
    if (!element || element.clientWidth < 64 || element.clientHeight < 64) return
    const view = fitSideEditorView(nodeBounds(node), { width: element.clientWidth, height: element.clientHeight })
    animateViewTo(view.offset, 460, view.scale)
  }
  const isNodeSelected = (node: CanvasNode) => selection.nodeIds.includes(node.id)
  const toolbarNode = nodes.find(node => node.id === selected)
  const selectedLayerGroupId = toolbarNode?.type === 'image' ? toolbarNode.layerGroupId : undefined
  const containerLayers = selectedLayerGroupId
    ? nodes.filter((node): node is ImageCanvasNode => node.type === 'image' && node.layerGroupId === selectedLayerGroupId).sort((a, b) => b.zIndex - a.zIndex)
    : []
  const layerPanelStyle: CSSProperties | undefined = containerLayers.length > 1 ? {
    left: offset.x + Math.max(...containerLayers.map(node => node.x + node.width)) * scale + 10,
    top: Math.max(12, offset.y + Math.min(...containerLayers.map(node => node.y)) * scale),
  } : undefined
  const selectedNodeProcessing = Boolean(toolbarNode && (agentRunning || processing?.[toolbarNode.id] || activeGeneratingVideoId === toolbarNode.id || activeGeneratingImageId === toolbarNode.id))
  const [containerToolbarCentered, setContainerToolbarCentered] = useState(false)
  useLayoutEffect(() => {
    const element = containerToolbar.current
    if (!element || !toolbarNode) {
      setContainerToolbarCentered(false)
      return
    }
    const update = () => setContainerToolbarCentered(element.scrollWidth > toolbarNode.width * scale)
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  })
  const selectedNodeTop = toolbarNode ? offset.y + toolbarNode.y * scale : 0
  const containerToolbarBelow = Boolean(toolbarNode && selectedNodeTop < 58)
  const containerToolbarStyle: CSSProperties | undefined = toolbarNode ? {
    left: offset.x + (toolbarNode.x + (containerToolbarCentered ? toolbarNode.width / 2 : 0)) * scale,
    top: containerToolbarBelow ? selectedNodeTop + toolbarNode.height * scale : selectedNodeTop,
  } : undefined
  const nodeDownloadSize = toolbarNode ? clamp(Math.min(toolbarNode.width, toolbarNode.height) * scale * 0.16, 16, 32) : 32
  const nodeDownloadInset = clamp(nodeDownloadSize * 0.25, 4, 8)
  const nodeDownloadStyle: CSSProperties | undefined = toolbarNode ? {
    left: offset.x + (toolbarNode.x + toolbarNode.width) * scale,
    top: selectedNodeTop,
    '--node-download-size': `${nodeDownloadSize}px`,
    '--node-download-inset': `${nodeDownloadInset}px`,
  } as CSSProperties : undefined
  const showNodeDownload = Boolean(toolbarNode && !multiSelection && (toolbarNode.type === 'image' && tool !== 'grid' && tool !== 'pen' || toolbarNode.type === 'html' || toolbarNode.type === 'video'))
  const showImagePromptComposer = Boolean(imagePromptComposer && toolbarNode?.id === imagePromptComposer.nodeId && toolbarNode.type === 'image' && !multiSelection && tool === 'select')
  const imagePromptComposerStyle: CSSProperties | undefined = showImagePromptComposer && toolbarNode ? {
    left: offset.x + (toolbarNode.x + toolbarNode.width / 2) * scale,
    top: offset.y + (toolbarNode.y + toolbarNode.height) * scale + (containerToolbarBelow ? 56 : 12),
    width: Math.min(420, Math.max(320, toolbarNode.width * scale)),
    transform: 'translateX(-50%)',
  } : undefined
  const imageComposerStyle: CSSProperties | undefined = selectedCanvasImage && !multiSelection && tool === 'select' && !imagePromptComposer ? {
    left: offset.x + (selectedCanvasImage.x + selectedCanvasImage.width / 2) * scale,
    top: offset.y + (selectedCanvasImage.y + selectedCanvasImage.height) * scale + (containerToolbarBelow ? 56 : 12),
    width: Math.min(620, Math.max(520, selectedCanvasImage.width * scale)),
    maxWidth: 'calc(100vw - 48px)',
    transform: 'translateX(-50%)',
  } : undefined
  const videoComposerStyle: CSSProperties | undefined = selectedCanvasVideo && !multiSelection && tool === 'select' ? {
    left: offset.x + (selectedCanvasVideo.x + selectedCanvasVideo.width / 2) * scale,
    top: offset.y + (selectedCanvasVideo.y + selectedCanvasVideo.height) * scale + (containerToolbarBelow ? 56 : 12),
    width: Math.min(620, Math.max(520, selectedCanvasVideo.width * scale)),
    maxWidth: 'calc(100vw - 48px)',
    transform: 'translateX(-50%)',
  } : undefined
  const watermarkDialogStyle: CSSProperties | undefined = watermarkingVideo && (() => {
    const viewportWidth = viewport.current?.clientWidth ?? 0
    const viewportHeight = viewport.current?.clientHeight ?? 0
    const nodeLeft = offset.x + watermarkingVideo.x * scale
    const nodeTop = offset.y + watermarkingVideo.y * scale
    const nodeRight = nodeLeft + watermarkingVideo.width * scale
    const panelWidth = Math.min(360, Math.max(300, watermarkingVideo.width * scale * .82))
    const panelHeight = Math.min(Math.max(280, watermarkingVideo.height * scale + 40), Math.max(280, viewportHeight - 32))
    const placeRight = !viewportWidth || nodeRight + 16 + panelWidth <= viewportWidth - 16
    return {
      left: placeRight ? nodeRight + 16 : Math.max(16, nodeLeft - panelWidth - 16),
      top: Math.max(16, Math.min(nodeTop, viewportHeight ? viewportHeight - panelHeight - 16 : nodeTop)),
      width: panelWidth,
      height: panelHeight,
    }
  })()

  const applyVideoTimeline = (node: VideoCanvasNode, clips: VideoTimelineClip[]) => {
    if (node.locked || !clips.length) return
    const durationMs = Math.max(...clips.map(clip => clip.startMs + clip.durationMs))
    void apply(sessionId, { type: 'node.update', nodeId: node.id, patch: { type: 'video', clips, durationMs, empty: null } }).then(() => setTimelineVideoId(undefined)).catch(error => notifyError(error, '保存图片时间轴失败'))
  }
  const applyVideoTrim = (node: VideoCanvasNode, startMs: number, endMs: number) => {
    if (!node.source || node.locked || endMs <= startMs) return
    if (startMs === (node.trimStartMs ?? 0) && endMs === (node.trimEndMs ?? node.durationMs)) { setTrimmingVideoId(undefined); return }
    const previousAction = (node.trimStartMs ?? 0) > 0 || node.durationMs !== undefined && node.trimEndMs !== undefined && node.trimEndMs < node.durationMs ? 'trimmed' as const : 'generated' as const
    const version = { id: crypto.randomUUID(), source: node.source, createdAt: Date.now(), action: previousAction, ...(node.durationMs === undefined ? {} : { durationMs: node.durationMs }), ...(node.trimStartMs === undefined ? {} : { trimStartMs: node.trimStartMs }), ...(node.trimEndMs === undefined ? {} : { trimEndMs: node.trimEndMs }), ...(node.parameters === undefined ? {} : { parameters: node.parameters }) }
    void apply(sessionId, { type: 'node.update', nodeId: node.id, patch: { type: 'video', trimStartMs: startMs, trimEndMs: endMs, versions: [...(node.versions ?? []), version].slice(-50) } })
      .then(() => { setTrimmingVideoId(undefined); toast.success('剪辑已应用，原版本已保留') })
      .catch(error => notifyError(error, '视频剪辑失败'))
  }
  const applyAudioTrim = (node: AudioCanvasNode, startMs: number, endMs: number) => {
    if (node.locked || endMs <= startMs) return
    if (startMs === (node.trimStartMs ?? 0) && endMs === (node.trimEndMs ?? node.durationMs)) { setTrimmingAudioId(undefined); return }
    void apply(sessionId, { type: 'node.update', nodeId: node.id, patch: { type: 'audio', trimStartMs: startMs, trimEndMs: endMs } })
      .then(() => { setTrimmingAudioId(undefined); toast.success('音频剪辑已应用') })
      .catch(error => notifyError(error, '音频剪辑失败'))
  }
  const restoreVideoVersion = (node: VideoCanvasNode, version: NonNullable<VideoCanvasNode['versions']>[number]) => {
    if (node.locked) return
    const current = node.source ? { id: crypto.randomUUID(), source: node.source, createdAt: Date.now(), action: 'restored' as const, ...(node.durationMs === undefined ? {} : { durationMs: node.durationMs }), ...(node.trimStartMs === undefined ? {} : { trimStartMs: node.trimStartMs }), ...(node.trimEndMs === undefined ? {} : { trimEndMs: node.trimEndMs }), ...(node.parameters === undefined ? {} : { parameters: node.parameters }) } : undefined
    void apply(sessionId, { type: 'node.update', nodeId: node.id, patch: { type: 'video', source: version.source, empty: null, durationMs: version.durationMs ?? null, trimStartMs: version.trimStartMs ?? null, trimEndMs: version.trimEndMs ?? null, parameters: version.parameters ?? null, versions: [...(node.versions ?? []), ...(current ? [current] : [])].slice(-50) } })
      .then(() => toast.success('已恢复历史视频版本'))
      .catch(error => notifyError(error, '恢复视频版本失败'))
  }
  const applyVideoWatermark = (node: VideoCanvasNode, watermark: VideoWatermark | null) => {
    if (node.locked) return
    void apply(sessionId, { type: 'node.update', nodeId: node.id, patch: { type: 'video', watermark } })
      .then(() => { setWatermarkingVideoId(undefined); setWatermarkPreview(undefined); toast.success(watermark ? '水印已应用' : '水印已移除') })
      .catch(error => notifyError(error, '水印设置失败'))
  }
  const extractVideoAudio = async (node: VideoCanvasNode) => {
    if (!node.source || node.empty || node.locked || extractingAudioVideoId) return
    setExtractingAudioVideoId(node.id)
    try {
      const agent = await connect()
      const { url } = await agent.request<{ url: string }>(M.workspaceLink.name, { sessionId, path: `${designPath}/${node.source}` })
      const response = await fetch(url)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const result = await extractAudioFromVideo(await response.blob(), {
        name: node.title || node.source.split('/').at(-1),
        startMs: node.trimStartMs,
        endMs: node.trimEndMs,
      })
      if (result.audioFile.size > 30 * 1024 * 1024) throw new Error('分离后的音频超过 30 MB')
      if (result.videoFile.size > 30 * 1024 * 1024) throw new Error('分离后的无声视频超过 30 MB')
      const outputX = node.x + node.width + 96
      await useDesignCanvas.getState().importVideo(sessionId, {
        name: result.videoFile.name,
        dataUrl: await readFileDataUrl(result.videoFile),
        x: outputX,
        y: node.y,
        width: node.width,
        height: node.height,
        durationMs: result.durationMs,
      })
      await useDesignCanvas.getState().importAudio(sessionId, {
        name: result.audioFile.name,
        dataUrl: await readFileDataUrl(result.audioFile),
        x: outputX,
        y: node.y + node.height + 96,
        durationMs: result.durationMs,
      })
      toast.success('已保留原视频，并分离出无声视频和独立音频')
    } catch (error) { notifyError(error, '音频分离失败') }
    finally { setExtractingAudioVideoId(undefined) }
  }
  const videoToolPlaceholder = (name: string) => toast.info(`${name}入口已就绪，处理逻辑将在后续接入`)
  const resizeNodeToAspectRatio = (node: ImageCanvasNode | VideoCanvasNode, aspectRatio: string, failureMessage: string) => {
    if (node.locked) return
    const [widthPart, heightPart] = aspectRatio.split(':').map(Number)
    if (!widthPart || !heightPart) return
    const area = node.width * node.height
    const width = Math.round(Math.sqrt(area * widthPart / heightPart))
    const height = Math.round(Math.sqrt(area * heightPart / widthPart))
    const x = Math.round(node.x + (node.width - width) / 2)
    const y = Math.round(node.y + (node.height - height) / 2)
    void apply(sessionId, { type: 'node.batch', operations: [
      { type: 'node.move', nodeId: node.id, x, y },
      { type: 'node.resize', nodeId: node.id, width, height },
    ] }).catch(error => notifyError(error, failureMessage))
  }
  const resizeVideoToAspectRatio = (node: VideoCanvasNode, aspectRatio: string) => {
    if (aspectRatio !== 'adaptive') resizeNodeToAspectRatio(node, aspectRatio, '调整视频容器比例失败')
  }
  const resizeImageToAspectRatio = (node: ImageCanvasNode, aspectRatio: string) => resizeNodeToAspectRatio(node, aspectRatio, '调整图片容器比例失败')

  const contextNodes = nodeContextMenu?.nodeIds.flatMap(id => nodes.find(node => node.id === id) ?? []) ?? []
  const contextActionsDisabled = agentRunning || contextNodes.some(node => isNodeLocked(node))
  const openNodeContextMenu = (event: ReactMouseEvent, node: CanvasNode) => {
    event.preventDefault()
    event.stopPropagation()
    const bounds = viewport.current?.getBoundingClientRect()
    if (!bounds) return
    const nodeIds = selection.nodeIds.includes(node.id)
      ? selection.nodeIds.filter(id => nodes.some(candidate => candidate.id === id))
      : [node.id]
    select(sessionId, nodeIds, node.id)
    setContainerMenu(undefined)
    const menuHeight = nodeIds.length === 1 && host.kind === 'electron' ? 188 : nodeIds.length === 1 ? 148 : 108
    setNodeContextMenu({ left: Math.min(Math.max(8, event.clientX - bounds.left), Math.max(8, bounds.width - 208)), top: Math.min(Math.max(8, event.clientY - bounds.top), Math.max(8, bounds.height - menuHeight)), nodeIds })
  }
  const copyContextNodes = async () => {
    if (!contextNodes.length || contextActionsDisabled) return
    const count = contextNodes.length
    setNodeContextMenu(undefined)
    try {
      await duplicate(sessionId, contextNodes.map(node => node.id))
      toast.success(count === 1 ? '已复制容器' : `已复制 ${count} 个容器`)
    } catch (error) { notifyError(error, '复制容器失败') }
  }
  const revealContextNode = async () => {
    const node = contextNodes.length === 1 ? contextNodes[0] : undefined
    const file = node && canvasNodeFile(node)
    if (!file || host.kind !== 'electron') return
    setNodeContextMenu(undefined)
    const relative = workspaceRelativePath(`${designPath}/${file}`, cwd)
    if (relative === null) { toast.error('容器文件不在当前工作区内'); return }
    try { await host.revealInFolder(workspaceAbsolutePath(relative, cwd)) }
    catch (error) { notifyError(error, '打开容器文件失败') }
  }
  const deleteContextNodes = () => {
    if (!contextNodes.length || contextActionsDisabled) return
    setNodeContextMenu(undefined)
    void deleteNodes(contextNodes)
  }
  const renameContextNode = async (event: FormEvent) => {
    event.preventDefault()
    if (!renamingNode) return
    const node = nodes.find(candidate => candidate.id === renamingNode.nodeId)
    const title = renamingNode.value.trim()
    if (!node || !title) return
    try {
      await apply(sessionId, { type: 'node.update', nodeId: node.id, patch: { type: node.type, title } })
      setRenamingNode(undefined)
      toast.success('已重命名容器')
    } catch (error) { notifyError(error, '重命名容器失败') }
  }

  const marqueeStyle: CSSProperties | undefined = interaction?.kind === 'marquee' && pointer ? {
    left: Math.min(interaction.start.x, pointer.x),
    top: Math.min(interaction.start.y, pointer.y),
    width: Math.abs(pointer.x - interaction.start.x),
    height: Math.abs(pointer.y - interaction.start.y),
  } : undefined

  const renderNode = (node: CanvasNode) => {
    const nodeLocked = isNodeLocked(node)
    const image = node.type === 'image' ? node : undefined
    const video = node.type === 'video' ? node : undefined
    const audio = node.type === 'audio' ? node : undefined
    const project = node.type === 'media-project' ? node : undefined
    const text = node.type === 'text' ? node : undefined
    const task = splitting?.[node.id]
    const backgroundText = task?.progress?.stage === 'compositing' ? '正在写回画布' : '正在分离主体'
    const backgroundCompactText = task?.progress?.stage === 'compositing' ? '写回中' : '分离主体中'
    const processingText = task?.action === 'extract_layers'
      ? task.progress?.stage === 'generating' ? `正在生成 ${task.progress.current ?? 1}/${task.progress.total ?? '?'}`
        : task.progress?.stage === 'compositing' ? '正在合成图层' : '正在识别元素'
      : task?.action === 'remove_background' ? backgroundText
        : task?.action === 'upscale' ? '正在高清处理'
          : task?.action === 'repair' ? '正在修复瑕疵'
            : task?.action === 'erase' ? '正在智能消除' : '正在处理'
    const compactProcessingText = task?.action === 'extract_layers'
      ? task.progress?.stage === 'generating' ? `生成 ${task.progress.current ?? 1}/${task.progress.total ?? '?'}`
        : task.progress?.stage === 'compositing' ? '合成中' : '识别中'
      : task?.action === 'remove_background' ? backgroundCompactText
        : task?.action === 'upscale' ? '高清中'
          : task?.action === 'repair' ? '修复中'
            : task?.action === 'erase' ? '消除中' : '处理中'
    const mask = image?.mask?.map(point => `${point.x * 100}% ${point.y * 100}%`).join(',')
    const compactProcessing = node.width * scale < 180 || node.height * scale < 96
    const processingPillStyle = {
      '--design-status-inverse-scale': 1 / Math.max(scale, 0.5),
      '--design-status-max-width': `${Math.max(24, node.width * scale - 12)}px`,
    } as CSSProperties
    const editingHtml = node.type === 'html' && editingHtmlId === node.id
    const editingNode = editingNodeId === node.id
    const slide = node.type === 'html' && node.slideIndex !== undefined
    const nodeLabel = canvasNodeLabel(node)
    const labelScale = 1 / Math.max(scale, 0.2)
    const labelStackLevel = labelStackLevels.get(node.id) ?? 0
    const nodeLabelStyle = { transform: `scale(${labelScale})`, transformOrigin: 'left bottom', bottom: `calc(100% + ${(3 + labelStackLevel * 18) * labelScale}px)` } as CSSProperties
    const sideTagStyle = { transform: `scale(${labelScale})`, transformOrigin: 'right top', right: `calc(100% + ${8 * labelScale}px)`, top: 0 } as CSSProperties
    return <div key={node.id} data-canvas-node={node.id} className={'design-canvas-node' + (image ? ' is-image' : '') + (video ? ' is-video' : '') + (audio ? ' is-audio' : '') + (project ? ' is-media-project' : '') + (text ? ' is-text' : '') + (video?.empty ? ' is-empty' : '') + (slide ? ' is-slide' : '') + (node.type === 'html' && node.passThrough ? ' is-pass-through' : '') + (editingHtml ? ' is-html-editing' : '') + (isNodeSelected(node) ? ' is-selected' : '') + (editingNode ? ' is-node-editing' : '') + (watermarkingVideoId === node.id ? ' is-watermark-editing' : '') + (nodeLocked ? ' is-locked' : '')} aria-disabled={nodeLocked} title={agentRunning && activeGeneratingVideoId !== node.id && activeGeneratingImageId !== node.id ? 'AI 正在生成，完成后即可编辑' : undefined} style={{ left: node.x, top: node.y, width: node.width, height: node.height, zIndex: node.zIndex, transform: image ? `rotate(${image.rotation ?? 0}deg) scale(${image.flipX ? -1 : 1}, ${image.flipY ? -1 : 1})` : undefined }} onDoubleClick={event => { event.preventDefault(); event.stopPropagation(); if (project && !nodeLocked) setMediaProjectId(project.id); else if (text && !nodeLocked) { select(sessionId, [text.id], text.id); setEditingNodeId(text.id) } }} onContextMenu={event => openNodeContextMenu(event, node)} onPointerDown={event => { if (!editingHtml || spacePanRef.current || slide) imagePointerDown(event, node) }} onPointerMove={event => { if (tool === 'erase' && image && selected === node.id && !nodeLocked) setEraseCursor({ nodeId: node.id, point: imagePoint(image, worldPoint(event)) }) }} onPointerLeave={() => { if (interactionRef.current?.kind !== 'erase') setEraseCursor(null) }}>
      {isNodeSelected(node) && <ContainerTypeTag node={node} designType={designType} side style={sideTagStyle} />}
      <div className="design-canvas-node-label" style={nodeLabelStyle} hidden={(slide && isNodeSelected(node)) || (selected === node.id && !multiSelection)} onPointerDown={event => { event.stopPropagation(); if (tool === 'hand' || spacePanRef.current) { imagePointerDown(event, node); return } if (compositionMode && !isNodeLocked(node)) { toggleCompositionNode(node); return } if (selection.nodeIds.includes(node.id)) imagePointerDown(event, node); else { beginEditing(node); setLayerPanelOpen(false) } }}>{!isNodeSelected(node) && <ContainerTypeTag node={node} designType={designType} />}<span className="design-canvas-node-label-text">{nodeLabel}</span></div>
      <div className={'design-canvas-node-content' + (editingHtml ? ' is-html-editing' : '') + (task?.status === 'running' || activeGeneratingVideoId === node.id || activeGeneratingImageId === node.id ? ' is-processing' : '')} style={image ? { opacity: image.opacity ?? 1, ...(mask ? { clipPath: `polygon(${mask})` } : {}) } : undefined}>
        <NodeContent sessionId={sessionId} designPath={designPath} designType={designType} node={node} revision={document?.updatedAt ?? 0} editing={editingHtml || node.type === 'text' && editingNode} statusText={task?.status === 'running' ? processingText : activeGeneratingVideoId === node.id ? '视频生成中' : activeGeneratingImageId === node.id ? '图片生成中' : node.type !== 'video' && agentRunning ? generationStatusText(designType, node.type) : undefined} generationActive={activeGeneratingVideoId === node.id || activeGeneratingImageId === node.id} previewWatermark={watermarkingVideoId === node.id ? watermarkPreview : undefined} onDone={() => setEditingHtmlId(undefined)} onTextChange={value => { if (node.type === 'text' && value !== node.content) void apply(sessionId, { type: 'node.update', nodeId: node.id, patch: { type: 'text', content: value } }).catch(error => notifyError(error, '保存文本失败')); setEditingNodeId(undefined) }} />
      </div>
      {task?.status === 'running' && node.type === 'image' && <div className="design-image-processing is-running" role="status" aria-live="polite" aria-label={`${processingText}…`}><div className={'design-image-processing-pill' + (compactProcessing ? ' is-compact' : '')} style={processingPillStyle}><span className="design-image-processing-spinner" aria-hidden="true" /><span>{compactProcessing ? compactProcessingText : `${processingText}…`}</span></div></div>}
      {task?.status === 'failed' && <div className="design-image-failure" role="alert" onPointerDown={event => event.stopPropagation()}><span title={task.error}>{task.action === 'extract_layers' ? '图层分离失败' : '图片处理失败'}</span>{task.action !== 'erase' && <button type="button" onClick={() => retrySplitImage(node.id, task.action)}>重试</button>}<button type="button" onClick={() => dismissSplitFailure(sessionId, node.id)}>关闭</button></div>}
      {selected === node.id && !multiSelection && !nodeLocked && tool === 'select' && <button type="button" aria-label="调整节点尺寸" className="design-canvas-resize" onPointerDown={event => begin(event, 'resize', node)} />}
      {selected === node.id && !multiSelection && image && !nodeLocked && tool === 'select' && <button type="button" aria-label="旋转图片容器" className="design-canvas-rotate" onPointerDown={event => begin(event, 'rotate', node)} />}
      {selected === node.id && image && !nodeLocked && tool === 'crop' && <CropSelection node={image} crop={cropDraft} ratio={normalizedRatio} scale={scale} disabled={selectedNodeProcessing} onChange={setCropDraft} />}
      {selected === node.id && image && !nodeLocked && tool === 'pen' && <PenSelection node={image} anchors={penAnchors} closed={penClosed} scale={scale} disabled={selectedNodeProcessing} pointAt={event => imagePoint(image, worldPoint(event), false)} onChange={setPenAnchors} onClose={() => setPenClosed(true)} />}
      {selected === node.id && image && !nodeLocked && tool === 'grid' && <GridSliceSelection node={image} columns={gridColumns} rows={gridRows} scale={scale} disabled={selectedNodeProcessing} onChange={(axis, lines) => axis === 'columns' ? setGridColumns(lines) : setGridRows(lines)} />}
      {selected === node.id && image && !nodeLocked && tool === 'erase' && (eraseStrokes.length > 0 || eraseDraft || eraseCursor?.nodeId === node.id) && <svg className="design-canvas-erase-draft" viewBox={`0 0 ${node.width} ${node.height}`} preserveAspectRatio="none" aria-hidden="true">
        {[...eraseStrokes, ...(eraseDraft ? [eraseDraft] : [])].map((stroke, index) => stroke.points.length === 1
          ? <circle key={index} cx={stroke.points[0]!.x * node.width} cy={stroke.points[0]!.y * node.height} r={stroke.size / 2} />
          : <polyline key={index} points={stroke.points.map(point => `${point.x * node.width},${point.y * node.height}`).join(' ')} style={{ strokeWidth: stroke.size }} />)}
        {eraseCursor?.nodeId === node.id && !eraseDraft && <circle className="design-canvas-erase-cursor" cx={eraseCursor.point.x * node.width} cy={eraseCursor.point.y * node.height} r={eraseSize / 2} />}
      </svg>}
    </div>
  }

  return <section className="design-canvas" aria-label="设计画布" tabIndex={-1}>
    <div className="design-canvas-body">
      <div ref={viewport} tabIndex={-1} data-canvas-pattern={appearance.pattern} style={canvasBackgroundVars(appearance) as CSSProperties} onDoubleClick={openContainerMenu} onDragOver={event => { if (event.dataTransfer.types.includes('Files') || event.dataTransfer.types.includes(WORKSPACE_IMAGE_DRAG_TYPE)) { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = agentRunning ? 'none' : 'copy'; if (!agentRunning) setDropActive(true) } }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropActive(false) }} onDrop={event => void dropImages(event)} className={`design-canvas-viewport tool-${tool}${compositionMode ? ' is-composing' : ''}${spacePan ? ' is-space-panning' : ''}${zoomHold ? ' is-zoom-holding' : ''}${interaction?.kind === 'pan' ? ' is-panning' : ''}`} onPointerDownCapture={event => {
        if (!(event.target as HTMLElement).closest('input, textarea, select, button, iframe, [contenteditable], .is-html-editing')) event.currentTarget.focus()
      }} onPointerDown={event => {
          // Pointer events from the editing iframe reach the canvas viewport as well;
          // do not interpret them as clicking empty canvas and close the editor.
          if ((event.target as HTMLElement).closest('iframe, .is-html-editing')) return
          setContainerMenu(undefined)
          setNodeContextMenu(undefined)
          begin(event, 'marquee')
        }} onPointerMove={move} onPointerUp={finish} onPointerCancel={event => { const current = interactionRef.current; if (current?.pointerId === event.pointerId && current.lastClient && ['move', 'resize', 'rotate'].includes(current.kind)) finish({ pointerId: event.pointerId, clientX: current.lastClient.x, clientY: current.lastClient.y }); else releaseGesture(event.pointerId) }} onWheel={zoom}>
        {(dropActive || importBusy) && <div className="design-canvas-drop-hint" role="status">{importBusy ? '正在导入媒体…' : '松手添加图片 / GIF / 视频 / 音频到画布'}</div>}
        {agentRunning && designType && nodes.length === 0 && <div className="design-canvas-generation-placeholder" data-design-type={designType}><CanvasNodePlaceholder active label={generationStatusText(designType)} /></div>}
        {!loading && !error && document && !agentRunning && nodes.length === 0 && !containerMenu && <div className="design-canvas-create-hint"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 3.5 19 9.2l-6.1 2.1-2.2 6.2L4.5 3.5Z" /></svg><span><strong>双击画布</strong><span>自由创建容器</span></span></div>}
        <div className="design-canvas-world" style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`, '--selection-outline-width': `${1 / scale}px`, '--selection-dash-width': `${1.5 / scale}px`, '--selection-dash-length': `${8 / scale}px`, '--selection-dash-cycle': `${14 / scale}px`, '--resize-handle-size': `${10 / scale}px`, '--resize-handle-offset': `${-5 / scale}px`, '--rotate-handle-size': `${10 / scale}px`, '--rotate-handle-offset': `${-26 / scale}px`, '--rotate-connector-right': `${9 / scale}px`, '--rotate-connector-width': `${16 / scale}px`, '--control-border-width': `${1 / scale}px`, '--placeholder-gap': `${8 / scale}px`, '--placeholder-icon-size': `${24 / scale}px`, '--placeholder-font-size': `${14 / scale}px` } as CSSProperties}>
          {nodes.map(renderNode)}
          {multiSelectionBounds && <div className={'design-canvas-multi-selection' + (multiSelectionDragNode ? '' : ' is-disabled')} style={{ left: multiSelectionBounds.x, top: multiSelectionBounds.y, width: multiSelectionBounds.width, height: multiSelectionBounds.height }} role="group" aria-label={`移动选中的 ${selectedNodes.length} 个容器`} aria-disabled={!multiSelectionDragNode} onPointerDown={event => { if (multiSelectionDragNode) begin(event, 'move', multiSelectionDragNode) }} onContextMenu={event => { if (multiSelectionDragNode) openNodeContextMenu(event, multiSelectionDragNode) }} />}
          {marqueeStyle && <div className="design-canvas-marquee" style={marqueeStyle} aria-hidden="true" />}
        </div>
        {containerMenu && <div className="design-canvas-create-menu" role="menu" aria-label="选择容器类型" style={{ left: containerMenu.left, top: containerMenu.top }} onPointerDown={event => event.stopPropagation()}>
          <div className="design-canvas-create-menu-title">创建容器</div>
          <button type="button" role="menuitem" onClick={() => void createImageContainer()}><span className="design-canvas-create-menu-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m4 18 5-5 4 4 2-2 5 5" /></svg></span><span><strong>图片容器</strong><small>创建空白图片容器</small></span></button>
          <button type="button" role="menuitem" disabled><span className="design-canvas-create-menu-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><rect x="3" y="5" width="14" height="14" rx="2" /><path d="m17 10 4-2v8l-4-2z" /><path d="m9 9 4 3-4 3z" /></svg></span><span><strong>视频容器</strong><small>创建空白视频容器</small></span></button>
          <button type="button" role="menuitem" disabled><span className="design-canvas-create-menu-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 9h10M7 13h10M7 17h6" /></svg></span><span><strong>视频工程</strong><small>多轨视频、音频与字幕</small></span></button>
          <button type="button" role="menuitem" disabled><span className="design-canvas-create-menu-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M4 12h2l2-6 3 12 3-9 2 6 2-3h2" /></svg></span><span><strong>音频工程</strong><small>多轨配音、音乐与音效</small></span></button>
          <button type="button" role="menuitem" disabled><span className="design-canvas-create-menu-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M5 6h14M12 6v12M8 18h8" /></svg></span><span><strong>文本容器</strong><small>创建可直接编辑的文字</small></span></button>
          <button type="button" role="menuitem" onClick={() => void createHtmlContainer()}><span className="design-canvas-create-menu-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="m9 8-4 4 4 4M15 8l4 4-4 4M14 5l-4 14" /></svg></span><span><strong>HTML 容器</strong><small>创建透明网页原型容器</small></span></button>
        </div>}
        {nodeContextMenu && contextNodes.length > 0 && <div className="design-canvas-context-menu" role="menu" aria-label="容器操作" style={{ left: nodeContextMenu.left, top: nodeContextMenu.top }} onPointerDown={event => event.stopPropagation()}>
          <button type="button" role="menuitem" disabled={contextActionsDisabled} onClick={() => void copyContextNodes()}><HugeiconsIcon icon={Copy01Icon} size={17} strokeWidth={1.7} aria-hidden="true" /><span>复制</span></button>
          {canvasContextActions(contextNodes.length).includes('rename') && <button type="button" role="menuitem" disabled={contextActionsDisabled} onClick={() => { const node = contextNodes[0]!; setNodeContextMenu(undefined); setRenamingNode({ nodeId: node.id, value: node.title?.trim() || (node.type === 'html' ? 'HTML' : node.type === 'video' ? '视频' : node.type === 'audio' ? '音频' : node.type === 'text' ? '文本' : node.type === 'media-project' ? node.projectKind === 'video' ? '视频工程' : '音频工程' : '图片') }) }}><HugeiconsIcon icon={Edit02Icon} size={17} strokeWidth={1.7} aria-hidden="true" /><span>重命名</span></button>}
          {host.kind === 'electron' && canvasContextActions(contextNodes.length).includes('reveal') && <button type="button" role="menuitem" disabled={!canvasNodeFile(contextNodes[0]!)} onClick={() => void revealContextNode()}><HugeiconsIcon icon={FolderOpenIcon} size={17} strokeWidth={1.7} aria-hidden="true" /><span>{revealContainerLabel(host.platform)}</span></button>}
          <div className="design-canvas-context-menu-separator" role="separator" />
          <button type="button" role="menuitem" className="is-danger" disabled={contextActionsDisabled} onClick={deleteContextNodes}><HugeiconsIcon icon={Delete02Icon} size={17} strokeWidth={1.7} aria-hidden="true" /><span>删除</span></button>
        </div>}
        {renamingNode && <div className="design-canvas-rename-backdrop" onPointerDown={() => setRenamingNode(undefined)}>
          <form className="design-canvas-rename-dialog" role="dialog" aria-modal="true" aria-labelledby="design-canvas-rename-title" onPointerDown={event => event.stopPropagation()} onSubmit={renameContextNode}>
            <h2 id="design-canvas-rename-title">重命名容器</h2>
            <input autoFocus aria-label="容器名称" maxLength={80} value={renamingNode.value} onChange={event => setRenamingNode({ ...renamingNode, value: event.target.value })} />
            <div><button type="button" onClick={() => setRenamingNode(undefined)}>取消</button><button type="submit" className="is-primary" disabled={!renamingNode.value.trim()}>保存</button></div>
          </form>
        </div>}
        {imagePromptComposerStyle && imagePromptComposer && toolbarNode?.type === 'image' && (() => {
          const action = imagePromptComposer.action
          const label = action === 'remove_background' ? '消除背景' : action === 'extract_layers' ? '图像分层' : '修复'
          const inputLabel = action === 'remove_background' ? '消除背景主体' : action === 'extract_layers' ? '图像分层要求' : '重点修复区域'
          const placeholder = action === 'remove_background'
            ? '不填则自动识别主体；也可描述要保留的内容，例如「只要耳机」'
            : action === 'extract_layers'
              ? '描述希望分成几层，例如「分成 3 层：背景、人物、文字」；如果不输入，模型将自主判断层数'
              : '描述重点修复图片的哪个部分，例如「修复人物面部和手部」'
          const icon = action === 'remove_background' ? AiBackgroundEraserIcon : action === 'extract_layers' ? Layers01Icon : RepairIcon
          return <form className="design-background-composer" style={imagePromptComposerStyle} aria-label={label} onPointerDown={event => event.stopPropagation()} onSubmit={event => { event.preventDefault(); if (selectedNodeProcessing || selectedCanvasImageIsGif || toolbarNode.locked) return; const failed = splitting?.[toolbarNode.id]?.status === 'failed' && splitting[toolbarNode.id]?.action === action; splitImage(toolbarNode.id, failed, action, imagePromptDraft.trim() || undefined); setImagePromptComposer(undefined); setImagePromptDraft('') }}><textarea ref={imagePromptRef} aria-label={inputLabel} placeholder={placeholder} value={imagePromptDraft} rows={3} maxLength={2000} disabled={selectedNodeProcessing || selectedCanvasImageIsGif} onChange={event => setImagePromptDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit() } }} /><div className="design-background-composer-bar"><span className="design-background-composer-action"><HugeiconsIcon icon={icon} size={15} strokeWidth={1.7} aria-hidden="true" /><span>{label}</span></span><button type="submit" aria-label={`开始${label}`} title={`开始${label}`} disabled={selectedNodeProcessing || selectedCanvasImageIsGif}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 12.5V3.5M4.5 7 8 3.5 11.5 7" /></svg></button></div></form>
        })()}
        {selectedCanvasImage && imageComposerStyle && <div className="design-image-composer-position" style={imageComposerStyle}><ImagePromptComposer key={selectedCanvasImage.id} node={selectedCanvasImage} models={models} disabled={agentRunning || selectedCanvasImage.locked || selectedCanvasImageIsGif || activeGeneratingImageId === selectedCanvasImage.id} onAspectRatioChange={aspectRatio => resizeImageToAspectRatio(selectedCanvasImage, aspectRatio)} onSubmit={onRegenerateImage ? async (prompt, parameters) => { setGeneratingImageId(selectedCanvasImage.id); generatingImageObserved.current = false; try { await onRegenerateImage(selectedCanvasImage, prompt, parameters) } catch (error) { setGeneratingImageId(undefined); throw error } } : undefined} /></div>}
        {selectedCanvasVideo && videoComposerStyle && <div className="design-video-composer-position" style={videoComposerStyle}><VideoPromptComposer node={selectedCanvasVideo} models={models} frameOptions={document?.nodes.flatMap(item => item.type === 'image' && !item.empty ? [{ id: item.id, title: item.title?.trim() || '图片', sourcePath: item.source, preview: item.preview }] : [])} disabled={agentRunning || selectedCanvasVideo.locked || activeGeneratingVideoId === selectedCanvasVideo.id} onAspectRatioChange={aspectRatio => resizeVideoToAspectRatio(selectedCanvasVideo, aspectRatio)} onSubmit={onRegenerateVideo ? async (prompt, parameters, generation) => { setGeneratingVideoId(selectedCanvasVideo.id); generatingVideoObserved.current = false; try { await onRegenerateVideo(selectedCanvasVideo, prompt, parameters, generation) } catch (error) { setGeneratingVideoId(undefined); throw error } } : undefined} /></div>}
        {showNodeDownload && toolbarNode && nodeDownloadStyle && (toolbarNode.type === 'video'
          ? <button type="button" className="design-canvas-node-download" style={nodeDownloadStyle} aria-label="下载视频" title="下载视频" disabled={downloading || selectedNodeProcessing || toolbarNode.empty || !toolbarNode.source} onPointerDown={event => event.stopPropagation()} onClick={() => void downloadVideo(toolbarNode)}><HugeiconsIcon icon={Download01Icon} size={16} strokeWidth={1.8} aria-hidden="true" /></button>
          : <DropdownMenu>
            <DropdownMenuTrigger className="design-canvas-node-download" style={nodeDownloadStyle} aria-label="下载容器" title="下载" disabled={downloading || selectedNodeProcessing || toolbarNode.type === 'html' && !toolbarNode.preview} onPointerDown={event => event.stopPropagation()}><HugeiconsIcon icon={Download01Icon} size={16} strokeWidth={1.8} aria-hidden="true" /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={6} className="design-container-menu" onPointerDown={event => event.stopPropagation()}>
              {canDownloadSvg(toolbarNode) && <DropdownMenuItem title="下载原始 SVG 文件（不包含画布上的裁切、旋转等编辑）" onClick={() => void downloadImage(toolbarNode, 'svg')}>SVG 源文件</DropdownMenuItem>}
              {(['png', 'jpg', 'webp'] as const).map(format => <DropdownMenuItem key={format} onClick={() => void downloadImage(toolbarNode, format)}>{format.toUpperCase()}</DropdownMenuItem>)}
              {toolbarNode.type === 'html' && designType === 'slide_deck' && <><DropdownMenuSeparator /><DropdownMenuItem disabled={!canExportSlideDeck} title="元素可继续编辑，但不能保证格式与原稿完全一致" onClick={() => void downloadPptx('editable')}>PPTX（可编辑版）</DropdownMenuItem><DropdownMenuItem disabled={!canExportSlideDeck} title="每页以整张图片导出，不可编辑，但可保证格式" onClick={() => void downloadPptx('image')}>PPTX（不可编辑版）</DropdownMenuItem></>}
            </DropdownMenuContent>
          </DropdownMenu>)}
        {toolbarNode && !multiSelection && toolbarNode.type === 'image' && containerToolbarStyle && <div ref={containerToolbar} className={'design-canvas-image-toolbar' + (containerToolbarBelow ? ' is-below' : '') + (containerToolbarCentered ? ' is-centered' : '')} style={containerToolbarStyle} role="toolbar" aria-label="容器工具" onPointerDown={event => event.stopPropagation()}>
          <ToolbarIdentity node={toolbarNode} />
          <span className="design-canvas-image-toolbar-divider" />
          {onPreview && !toolbarNode.empty && <button type="button" title="在浏览器中预览图片" onClick={() => onPreview(toolbarNode.id)}>预览</button>}
          {editingNodeId === toolbarNode.id && tool === 'select' && <button type="button" className="is-exit" onClick={() => exitEditing()}>完成</button>}
          {selectedCanvasImage && (tool === 'grid' ? <>
            <GridSizePicker columns={gridColumns.length + 1} rows={gridRows.length + 1} disabled={selectedNodeProcessing} onChange={(columns, rows) => {
              setGridColumns(Array.from({ length: columns - 1 }, (_, index) => (index + 1) / columns))
              setGridRows(Array.from({ length: rows - 1 }, (_, index) => (index + 1) / rows))
            }} />
            <span className="design-canvas-image-toolbar-divider" />
            <button type="button" disabled={selectedNodeProcessing} onClick={() => setTool('select')}>取消</button>
            <button type="button" className="design-crop-confirm" disabled={selectedNodeProcessing || selectedCanvasImage.locked} onClick={() => sliceImage(selectedCanvasImage)}>{selectedNodeProcessing ? '切图中…' : '生成切图'}</button>
          </> : tool === 'pen' ? <>
            <span className="design-pen-toolbar-status" title={penClosed ? '路径已闭合。拖直角锚点拉出手柄，按住 Alt 移动锚点；已有手柄时直接拖是移动，Alt 调整手柄' : '点击添加直角点；贴着或略超出图片边缘会落到边上。拖动新点拉出手柄，点击首个节点闭合'}>{penAnchors.length} 点 · {penClosed ? '已闭合' : '未闭合'}</span>
            <span className="design-canvas-image-toolbar-divider" />
            <button type="button" disabled={!penAnchors.length || selectedNodeProcessing} title="回退上个节点（⌘/Ctrl+Z 或 Backspace）" aria-label="回退上个节点" onClick={undoPenAnchor}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M5.5 4 2.5 7l3 3" /><path d="M3 7h5.5a4 4 0 0 1 4 4v1" /></svg><span>回退</span></button>
            <button type="button" disabled={!penAnchors.length || selectedNodeProcessing} title="清空全部节点" aria-label="清空全部节点" onClick={() => { setPenAnchors([]); setPenClosed(false) }}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M3.5 4.5h9M6 2.5h4M5 4.5l.5 8h5l.5-8" /><path d="M7 6.5v4M9 6.5v4" /></svg><span>清空</span></button>
            <span className="design-canvas-image-toolbar-divider" />
            <button type="button" title="取消钢笔抠图" onClick={() => setTool('select')}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg><span>取消</span></button>
            <button type="button" className="design-crop-confirm" title="按当前闭合路径生成透明图片" disabled={!penClosed || penAnchors.length < 3 || selectedNodeProcessing || selectedCanvasImage.locked} onClick={() => penCutoutImage(selectedCanvasImage)}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3.5 8 3 3 6-6" /></svg><span>{selectedNodeProcessing ? '生成中…' : '完成'}</span></button>
          </> : tool === 'crop' ? <>
            <DropdownMenu>
              <DropdownMenuTrigger className="design-crop-ratio-trigger" aria-label="裁剪比例" disabled={selectedNodeProcessing}>{cropRatio}<HugeiconsIcon icon={ArrowDown01Icon} size={14} aria-hidden="true" /></DropdownMenuTrigger>
              <DropdownMenuContent className="design-crop-ratio-menu" align="start" sideOffset={8} onPointerDown={event => event.stopPropagation()}>
                <DropdownMenuRadioGroup value={cropRatio} onValueChange={value => {
                  const ratio = value as CropRatio
                  setCropRatio(ratio)
                  setCropDraft(fitCrop(cropDraft, cropDraft.width, cropDraft.height, cropRatios[ratio] * selectedCanvasImage.height / selectedCanvasImage.width))
                }}>{Object.keys(cropRatios).map(ratio => <DropdownMenuRadioItem key={ratio} value={ratio}>{ratio}</DropdownMenuRadioItem>)}</DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <input aria-label="裁剪宽度" title="裁剪宽度（画布尺寸）" type="number" min="1" max={Math.round(selectedCanvasImage.width)} value={Math.round(cropDraft.width * selectedCanvasImage.width)} disabled={selectedNodeProcessing} onChange={event => {
              const width = Number(event.target.value) / selectedCanvasImage.width
              if (width > 0) setCropDraft(fitCrop(cropDraft, width, cropDraft.height, normalizedRatio))
            }} />
            <span>×</span>
            <input aria-label="裁剪高度" title="裁剪高度（画布尺寸）" type="number" min="1" max={Math.round(selectedCanvasImage.height)} value={Math.round(cropDraft.height * selectedCanvasImage.height)} disabled={selectedNodeProcessing} onChange={event => {
              const height = Number(event.target.value) / selectedCanvasImage.height
              if (height > 0) setCropDraft(fitCrop(cropDraft, normalizedRatio ? height * normalizedRatio : cropDraft.width, height, normalizedRatio))
            }} />
            <button type="button" disabled={selectedNodeProcessing} onClick={() => setTool('select')}>取消</button>
            <button type="button" className="design-crop-confirm" disabled={selectedNodeProcessing || selectedCanvasImage.locked} onClick={() => cropImage(selectedCanvasImage, { crop: cropDraft })}>{selectedNodeProcessing ? '裁剪中…' : '裁剪'}</button>
          </> : tool === 'erase' ? <>
            <label className="design-erase-size"><span>橡皮擦 {eraseSize}px</span><input aria-label="橡皮擦大小" type="range" min="8" max="160" step="4" value={eraseSize} disabled={selectedNodeProcessing} onChange={event => setEraseSize(Number(event.target.value))} /></label>
            <button type="button" disabled={!eraseStrokes.length} onClick={clearEraseSelection}>清除</button>
            <button type="button" onClick={() => { clearEraseSelection(); setTool('select') }}>取消</button>
            <button type="button" className="design-crop-confirm" disabled={!eraseStrokes.length || selectedNodeProcessing || selectedCanvasImage.locked || selectedCanvasImageIsGif} onClick={() => startErase(selectedCanvasImage)}>开始消除</button>
          </> : <>
            {selectedCanvasImageIsGif && <button type="button" title="将 GIF 分帧后放入相邻时间轴" disabled={selectedNodeProcessing || gifExpandingId === selectedCanvasImage.id} onClick={() => void openGifTimeline(selectedCanvasImage)}><HugeiconsIcon icon={Layers01Icon} size={16} strokeWidth={1.7} aria-hidden="true" /><span>{gifExpandingId === selectedCanvasImage.id ? '分帧中…' : '时间轴编辑'}</span></button>}
            <button type="button" title={selectedCanvasImageIsGif ? '暂不支持处理 GIF 图片' : '涂抹图片中需要消除的区域（快捷键 E）'} disabled={selectedNodeProcessing || selectedCanvasImage.locked || selectedCanvasImageIsGif} onClick={() => setTool('erase')}><HugeiconsIcon icon={Eraser01Icon} size={16} strokeWidth={1.7} aria-hidden="true" /><span>橡皮擦</span></button>
            <button type="button" title={selectedCanvasImageIsGif ? '暂不支持处理 GIF 图片' : '在容器下方描述要保留的主体，留空则自动识别'} disabled={selectedNodeProcessing || selectedCanvasImageIsGif} onClick={() => { setImagePromptComposer({ nodeId: selectedCanvasImage.id, action: 'remove_background' }); setImagePromptDraft('') }}><HugeiconsIcon icon={AiBackgroundEraserIcon} size={16} strokeWidth={1.7} aria-hidden="true" /><span>消除背景</span></button>
            <button type="button" title={selectedCanvasImageIsGif ? '暂不支持处理 GIF 图片' : '描述期望的分层数量和内容，再生成可独立移动的透明图层'} disabled={selectedNodeProcessing || selectedCanvasImageIsGif} onClick={() => { setImagePromptComposer({ nodeId: selectedCanvasImage.id, action: 'extract_layers' }); setImagePromptDraft('') }}><HugeiconsIcon icon={Layers01Icon} size={16} strokeWidth={1.7} aria-hidden="true" /><span>图像分层</span></button>
            <button type="button" title={selectedCanvasImageIsGif ? '暂不支持处理 GIF 图片' : '描述要重点修复的区域，再生成修复副本'} disabled={selectedNodeProcessing || selectedCanvasImageIsGif} onClick={() => { setImagePromptComposer({ nodeId: selectedCanvasImage.id, action: 'repair' }); setImagePromptDraft('') }}><HugeiconsIcon icon={RepairIcon} size={16} strokeWidth={1.7} aria-hidden="true" /><span>修复</span></button>
            <button type="button" title={selectedCanvasImageIsGif ? '暂不支持处理 GIF 图片' : '复制图片容器，在副本中生成 2K 高清版本'} disabled={selectedNodeProcessing || selectedCanvasImageIsGif} onClick={() => splitImage(selectedCanvasImage.id, false, 'upscale')}><HugeiconsIcon icon={SparklesIcon} size={16} strokeWidth={1.7} aria-hidden="true" /><span>高清</span></button>
          </>)}
          {selectedCanvasImage && tool !== 'grid' && tool !== 'pen' && <DropdownMenu>
            <DropdownMenuTrigger className="design-container-more" aria-label="更多容器操作" title="更多">
              <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><circle cx="4" cy="9" r="1.6" /><circle cx="9" cy="9" r="1.6" /><circle cx="14" cy="9" r="1.6" /></svg>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={8} className="design-container-menu" onPointerDown={event => event.stopPropagation()}>
              <>
                <label className="flex flex-col gap-2 px-2 py-2 text-xs" onKeyDown={event => event.stopPropagation()}>
                  <span>透明度 {Math.round((selectedCanvasImage.opacity ?? 1) * 100)}%</span>
                  <input aria-label="透明度" type="range" min="0" max="1" step="0.05" disabled={selectedNodeProcessing || selectedCanvasImage.locked} value={selectedCanvasImage.opacity ?? 1} onChange={event => setImage({ opacity: Number(event.target.value) })} />
                </label>
                <DropdownMenuItem disabled={selectedNodeProcessing || selectedCanvasImage.locked} onClick={() => setTool('crop')}>裁剪</DropdownMenuItem>
                <DropdownMenuItem title="用钢笔路径精确保留图片区域（快捷键 P）" disabled={selectedNodeProcessing || selectedCanvasImage.locked} onClick={() => setTool('pen')}>钢笔抠图</DropdownMenuItem>
                <DropdownMenuItem disabled={selectedNodeProcessing || selectedCanvasImage.locked} onClick={() => setTool('grid')}>宫格切图</DropdownMenuItem>
                <DropdownMenuItem disabled={selectedNodeProcessing || selectedCanvasImage.locked} onClick={() => setImage({ flipX: !selectedCanvasImage.flipX })}>翻转</DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
              <DropdownMenuItem variant="destructive" disabled={selectedNodeProcessing || toolbarNode.locked} onClick={() => void deleteImage(toolbarNode)}>删除</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>}
        </div>}
        {toolbarNode && !multiSelection && toolbarNode.type === 'video' && containerToolbarStyle && <div ref={containerToolbar} className={'design-canvas-image-toolbar design-canvas-video-toolbar' + (containerToolbarBelow ? ' is-below' : '') + (containerToolbarCentered ? ' is-centered' : '')} style={containerToolbarStyle} role="toolbar" aria-label="视频容器工具" onPointerDown={event => event.stopPropagation()}>
          <ToolbarIdentity node={toolbarNode} />
          <span className="design-canvas-image-toolbar-divider" />
          <button type="button" disabled={!toolbarNode.source && !toolbarNode.clips?.length || toolbarNode.locked} onClick={() => toolbarNode.clips?.length ? setTimelineVideoId(toolbarNode.id) : setTrimmingVideoId(toolbarNode.id)}><span className="design-video-tool-icon is-trim" aria-hidden="true" /><span>剪辑</span></button>
          <button type="button" disabled={toolbarNode.locked} aria-pressed={Boolean(toolbarNode.watermark)} onClick={() => openVideoWatermark(toolbarNode)}><span className="design-video-tool-icon is-watermark" aria-hidden="true" /><span>水印</span></button>
          <button type="button" disabled={!toolbarNode.source || toolbarNode.empty || toolbarNode.locked || Boolean(extractingAudioVideoId)} onClick={() => void extractVideoAudio(toolbarNode)}><span className="design-video-tool-icon is-audio" aria-hidden="true" /><span>{extractingAudioVideoId === toolbarNode.id ? '分离中…' : '音频分离'}</span></button>
          <button type="button" onClick={() => videoToolPlaceholder('高清&&补帧')}><span className="design-video-tool-icon is-enhance" aria-hidden="true" /><span>高清&&补帧</span></button>
          <button type="button" onClick={() => videoToolPlaceholder('字幕生成')}><span className="design-video-tool-icon is-subtitle" aria-hidden="true" /><span>字幕生成</span></button>
          <button type="button" onClick={() => videoToolPlaceholder('字幕消除')}><span className="design-video-tool-icon is-subtitle-remove" aria-hidden="true" /><span>字幕消除</span></button>
          <button type="button" onClick={() => videoToolPlaceholder('调色')}><span className="design-video-tool-icon is-color" aria-hidden="true" /><span>调色</span></button>
          <DropdownMenu>
            <DropdownMenuTrigger className="design-container-more" aria-label="更多视频操作" title="更多"><svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><circle cx="4" cy="9" r="1.6" /><circle cx="9" cy="9" r="1.6" /><circle cx="14" cy="9" r="1.6" /></svg></DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={8} className="design-container-menu design-video-history-menu" onPointerDown={event => event.stopPropagation()}>
              {toolbarNode.clips?.length ? <><DropdownMenuItem disabled={downloading} onClick={() => void exportVideoGif(toolbarNode)}>导出 GIF</DropdownMenuItem><DropdownMenuSeparator /></> : null}
              {(toolbarNode.versions?.length ?? 0) > 0 ? <><div className="design-video-history-title">历史版本</div>{toolbarNode.versions!.slice().reverse().map((version, index) => <DropdownMenuItem key={version.id} onClick={() => restoreVideoVersion(toolbarNode, version)}><span>版本 {toolbarNode.versions!.length - index}</span><small>{new Date(version.createdAt).toLocaleString()}</small></DropdownMenuItem>)}<DropdownMenuSeparator /></> : <DropdownMenuItem disabled>暂无历史版本</DropdownMenuItem>}
              <DropdownMenuItem variant="destructive" disabled={toolbarNode.locked} onClick={() => void deleteImage(toolbarNode)}>删除</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>}
        {toolbarNode && !multiSelection && toolbarNode.type === 'audio' && containerToolbarStyle && <div ref={containerToolbar} className={'design-canvas-image-toolbar design-canvas-audio-toolbar' + (containerToolbarBelow ? ' is-below' : '') + (containerToolbarCentered ? ' is-centered' : '')} style={containerToolbarStyle} role="toolbar" aria-label="音频容器工具" onPointerDown={event => event.stopPropagation()}>
          <ToolbarIdentity node={toolbarNode} />
          <span className="design-canvas-image-toolbar-divider" />
          <button type="button" disabled={toolbarNode.locked} onClick={() => setTrimmingAudioId(toolbarNode.id)}><span className="design-video-tool-icon is-trim" aria-hidden="true" /><span>剪辑</span></button>
          <DropdownMenu>
            <DropdownMenuTrigger className="design-container-more" aria-label="更多音频操作" title="更多"><svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><circle cx="4" cy="9" r="1.6" /><circle cx="9" cy="9" r="1.6" /><circle cx="14" cy="9" r="1.6" /></svg></DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={8} className="design-container-menu" onPointerDown={event => event.stopPropagation()}><DropdownMenuItem variant="destructive" disabled={toolbarNode.locked} onClick={() => void deleteImage(toolbarNode)}>删除</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu>
        </div>}
        {toolbarNode && !multiSelection && toolbarNode.type === 'media-project' && containerToolbarStyle && <div ref={containerToolbar} className={'design-canvas-image-toolbar media-project-toolbar' + (containerToolbarBelow ? ' is-below' : '') + (containerToolbarCentered ? ' is-centered' : '')} style={containerToolbarStyle} role="toolbar" aria-label={`${toolbarNode.projectKind === 'video' ? '视频' : '音频'}工程工具`} onPointerDown={event => event.stopPropagation()}>
          <ToolbarIdentity node={toolbarNode} />
          <span className="design-canvas-image-toolbar-divider" />
          <button type="button" disabled={toolbarNode.locked} onClick={() => setMediaProjectId(toolbarNode.id)}>编辑时间轴</button>
          <button type="button" disabled={!toolbarNode.durationMs} onClick={() => setMediaProjectId(toolbarNode.id)}>导出</button>
          <span>{toolbarNode.tracks.length} 条轨道</span>
          <DropdownMenu><DropdownMenuTrigger className="design-container-more" aria-label="更多工程操作" title="更多"><svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><circle cx="4" cy="9" r="1.6" /><circle cx="9" cy="9" r="1.6" /><circle cx="14" cy="9" r="1.6" /></svg></DropdownMenuTrigger><DropdownMenuContent align="end" sideOffset={8} className="design-container-menu" onPointerDown={event => event.stopPropagation()}><DropdownMenuItem variant="destructive" disabled={toolbarNode.locked} onClick={() => void deleteImage(toolbarNode)}>删除</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
        </div>}
        {toolbarNode && !multiSelection && toolbarNode.type === 'text' && containerToolbarStyle && <div ref={containerToolbar} className={'design-canvas-image-toolbar design-canvas-text-toolbar' + (containerToolbarBelow ? ' is-below' : '') + (containerToolbarCentered ? ' is-centered' : '')} style={containerToolbarStyle} role="toolbar" aria-label="文本容器工具" onPointerDown={event => event.stopPropagation()}>
          <ToolbarIdentity node={toolbarNode} />
          <span className="design-canvas-image-toolbar-divider" />
          <button type="button" onClick={() => setEditingNodeId(toolbarNode.id)}>{editingNodeId === toolbarNode.id ? '编辑中' : '编辑文本'}</button>
          <input aria-label="文本字号" type="number" min="8" max="500" value={toolbarNode.fontSize} onChange={event => void apply(sessionId, { type: 'node.update', nodeId: toolbarNode.id, patch: { type: 'text', fontSize: Number(event.target.value) } })} />
          <input aria-label="文本颜色" type="color" value={toolbarNode.color} onChange={event => void apply(sessionId, { type: 'node.update', nodeId: toolbarNode.id, patch: { type: 'text', color: event.target.value } })} />
          {(['left', 'center', 'right'] as const).map(alignment => <button type="button" key={alignment} aria-label={`文本${alignment === 'left' ? '左对齐' : alignment === 'center' ? '居中' : '右对齐'}`} aria-pressed={toolbarNode.textAlign === alignment} onClick={() => void apply(sessionId, { type: 'node.update', nodeId: toolbarNode.id, patch: { type: 'text', textAlign: alignment } })}>{alignment === 'left' ? '左' : alignment === 'center' ? '中' : '右'}</button>)}
        </div>}
        {toolbarNode && !multiSelection && toolbarNode.type === 'html' && containerToolbarStyle && <div ref={containerToolbar} className={'design-canvas-editing-toolbar' + (containerToolbarBelow ? ' is-below' : '') + (containerToolbarCentered ? ' is-centered' : '')} style={containerToolbarStyle} role="toolbar" aria-label="容器工具" onPointerDown={event => event.stopPropagation()}>
          <ToolbarIdentity node={toolbarNode} />
          <span className="design-canvas-image-toolbar-divider" />
          {onPreview && supportsBrowserPreview(designType, [toolbarNode]) && <button type="button" title="在浏览器中预览当前画布" onClick={() => onPreview(toolbarNode.id)}>预览</button>}
          {designType === 'image' && toolbarNode.preview && !toolbarNode.passThrough && <button type="button" title="从旧海报的预览图生成可独立移动的图层" disabled={selectedNodeProcessing} onClick={() => splitImage(toolbarNode.id)}><HugeiconsIcon icon={Layers01Icon} size={16} strokeWidth={1.7} aria-hidden="true" /><span>图像分层</span></button>}
          {editingHtmlId === toolbarNode.id
            ? <button type="button" className="is-exit" onClick={() => exitEditing()}>完成</button>
            : <button type="button" onClick={() => beginEditing(toolbarNode)}>编辑</button>}
          <DropdownMenu>
            <DropdownMenuTrigger className="design-container-more" aria-label="更多容器操作" title="更多" disabled={selectedNodeProcessing}>
              <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><circle cx="4" cy="9" r="1.6" /><circle cx="9" cy="9" r="1.6" /><circle cx="14" cy="9" r="1.6" /></svg>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={8} className="design-container-menu" onPointerDown={event => event.stopPropagation()}>
              <DropdownMenuItem variant="destructive" disabled={selectedNodeProcessing || toolbarNode.locked} onClick={() => void deleteImage(toolbarNode)}>删除</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>}
        {gifTimelineInfo && <div className="video-trim-backdrop" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget && !gifExpandingId) setGifTimelineInfo(undefined) }}>
          <section className="video-trim-dialog gif-timeline-dialog" role="dialog" aria-modal="true" aria-labelledby="gif-timeline-title" onPointerDown={event => event.stopPropagation()}>
            <header><div><h2 id="gif-timeline-title">选择 GIF 编辑区间</h2><p>GIF 共 {gifTimelineInfo.frameCount} 帧 · {(gifTimelineInfo.durationMs / 1000).toFixed(1)} 秒；一次最多展开 10 秒</p></div><button type="button" aria-label="关闭 GIF 区间选择" disabled={Boolean(gifExpandingId)} onClick={() => setGifTimelineInfo(undefined)}>×</button></header>
            <div className="gif-timeline-range">
              <label><span>开始时间</span><strong>{(gifTimelineInfo.startMs / 1000).toFixed(1)}s</strong></label>
              <input aria-label="GIF 编辑开始时间" type="range" min="0" max={Math.max(0, gifTimelineInfo.durationMs - 10_000)} step="100" value={gifTimelineInfo.startMs} disabled={Boolean(gifExpandingId)} onChange={event => setGifTimelineInfo(current => current ? { ...current, startMs: Number(event.target.value) } : current)} />
              <div><span>0s</span><span>结束 {(Math.min(gifTimelineInfo.durationMs, gifTimelineInfo.startMs + 10_000) / 1000).toFixed(1)}s</span><span>{(gifTimelineInfo.durationMs / 1000).toFixed(1)}s</span></div>
            </div>
            <footer><button type="button" disabled={Boolean(gifExpandingId)} onClick={() => setGifTimelineInfo(undefined)}>取消</button><button type="button" className="is-primary" disabled={Boolean(gifExpandingId)} onClick={() => void expandGifTimeline(gifTimelineInfo.nodeId, gifTimelineInfo.startMs)}>{gifExpandingId ? '分帧中…' : '展开到时间轴'}</button></footer>
          </section>
        </div>}
        {editingMediaProject && <MediaProjectTimelineDialog sessionId={sessionId} designPath={designPath} node={editingMediaProject} onClose={() => setMediaProjectId(undefined)} onConfirm={(tracks: MediaProjectTrack[], durationMs: number) => { void apply(sessionId, { type: 'node.update', nodeId: editingMediaProject.id, patch: { type: 'media-project', tracks, durationMs } }).then(() => { setMediaProjectId(undefined); toast.success('媒体工程已保存') }).catch(error => notifyError(error, '保存媒体工程失败')) }} />}
        {timelineVideo && <VideoTimelineDialog sessionId={sessionId} designPath={designPath} node={timelineVideo} onClose={() => setTimelineVideoId(undefined)} onConfirm={clips => applyVideoTimeline(timelineVideo, clips)} />}
        {trimmingVideo && <VideoTrimDialog sessionId={sessionId} designPath={designPath} node={trimmingVideo} onClose={() => setTrimmingVideoId(undefined)} onConfirm={(startMs, endMs) => applyVideoTrim(trimmingVideo, startMs, endMs)} />}
        {trimmingAudio && <AudioTrimDialog sessionId={sessionId} designPath={designPath} node={trimmingAudio} onClose={() => setTrimmingAudioId(undefined)} onConfirm={(startMs, endMs) => applyAudioTrim(trimmingAudio, startMs, endMs)} />}
        {watermarkingVideo && <VideoWatermarkDialog node={watermarkingVideo} style={watermarkDialogStyle} onPreview={setWatermarkPreview} onClose={() => { setWatermarkingVideoId(undefined); setWatermarkPreview(undefined) }} onConfirm={watermark => applyVideoWatermark(watermarkingVideo, watermark)} onRemove={() => applyVideoWatermark(watermarkingVideo, null)} />}
        {agentRunning && <div className="design-canvas-agent-running" role="status" aria-live="polite"><span className="design-canvas-agent-running-mark" aria-hidden="true"><svg viewBox="0 0 16 16"><circle className="track" cx="8" cy="8" r="6" /><circle className="arc" cx="8" cy="8" r="6" /></svg></span><span className="design-canvas-agent-running-label">AI 正在生成</span><span className="design-canvas-agent-running-dot" aria-hidden="true" /><span className="design-canvas-agent-running-hint">完成后可编辑元素</span></div>}
        {compositionMode && <div className={'design-canvas-compose-hint' + (canCompose ? ' is-ready' : '')} role="status">{selectedNodes.length === 0 ? '请选择要合成的图片和文字容器，可点击或框选' : compositionHint}<span>Esc 取消</span></div>}
        {assetPanel && <CanvasAssetSidebar sessionId={sessionId} designType={designType} mode={assetPanel} layers={canvasLayerItems} selectedId={selected} refreshKey={document?.updatedAt ?? 0} onModeChange={setAssetPanel} onFocus={nodeId => { const node = document?.nodes.find(item => item.id === nodeId); if (node) focusLayer(node) }} onReorder={reorderLayer} onMove={moveLayer} onPlace={(path, name) => void placeAsset(path, name)} onUpload={files => void importLocalFiles(files, viewCenter())} onClose={() => setAssetPanel(null)} />}
        <div className="design-canvas-global-toolbar" role="toolbar" aria-label="画布工具" onPointerDown={event => event.stopPropagation()}>
          <button type="button" className="design-global-icon-button" aria-label="画布" title="画布上的文件" aria-pressed={assetPanel === 'canvas'} aria-expanded={assetPanel === 'canvas'} onClick={() => toggleAssetPanel('canvas')}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><rect x="2.25" y="2.25" width="11.5" height="11.5" rx="1.5" /><path d="M2.25 5.75h11.5" /></svg></button>
          <button type="button" className="design-global-icon-button" aria-label="素材" title="可添加到画布的图片素材" aria-pressed={assetPanel === 'workspace'} aria-expanded={assetPanel === 'workspace'} onClick={() => toggleAssetPanel('workspace')}><HugeiconsIcon icon={Folder01Icon} size={16} strokeWidth={1.7} aria-hidden="true" /></button>
          <span className="design-global-toolbar-divider" />
          <DropdownMenu>
            <DropdownMenuTrigger className="design-global-tool-picker" aria-label="选择画布工具">
              {tool === 'hand' || spacePan ? <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M5.3 7V3.8a1 1 0 0 1 2 0V7 3a1 1 0 0 1 2 0v4-2.4a1 1 0 0 1 2 0V7l.3-.9a1 1 0 0 1 1.9.6l-1 3.5A4 4 0 0 1 8.7 13H8a4 4 0 0 1-3.5-2.1L2.7 7.6a1 1 0 0 1 1.7-1L5.3 8V7Z" /></svg> : <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 2 9 6-4 1.2L6 13 3 2Z" /></svg>}
              <span>{tool === 'hand' || spacePan ? '移动' : '选择'}</span><kbd>{tool === 'hand' || spacePan ? 'H' : 'V'}</kbd>{(tool === 'hand' || spacePan) && <kbd className="design-tool-shortcut-wide">Space</kbd>}<svg className="design-global-tool-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 4.5 3 3 3-3" /></svg>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" sideOffset={10} className="design-tool-menu" onPointerDown={event => event.stopPropagation()}>
              <DropdownMenuItem className={tool === 'select' && !spacePan ? 'is-active' : undefined} onClick={() => selectTool('select')}><span className="design-tool-menu-check">{tool === 'select' && !spacePan ? '✓' : ''}</span><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 2 9 6-4 1.2L6 13 3 2Z" /></svg><span>选择</span><kbd>V</kbd></DropdownMenuItem>
              <DropdownMenuItem className={tool === 'hand' || spacePan ? 'is-active' : undefined} onClick={() => selectTool('hand')}><span className="design-tool-menu-check">{tool === 'hand' || spacePan ? '✓' : ''}</span><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M5.3 7V3.8a1 1 0 0 1 2 0V7 3a1 1 0 0 1 2 0v4-2.4a1 1 0 0 1 2 0V7l.3-.9a1 1 0 0 1 1.9.6l-1 3.5A4 4 0 0 1 8.7 13H8a4 4 0 0 1-3.5-2.1L2.7 7.6a1 1 0 0 1 1.7-1L5.3 8V7Z" /></svg><span>移动</span><kbd>H</kbd></DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {allowComposition && <><span className="design-global-toolbar-divider" />
          <div className="design-global-compose-group">
            <button type="button" className="design-global-compose" aria-pressed={compositionMode} disabled={agentRunning || requestingComposition || (compositionMode && !canCompose)} title={compositionMode ? compositionHint : '选择多个容器并合成为新的图片容器'} onClick={() => compositionMode ? compositeNode && void requestComposition(compositeNode.id) : activateComposition()}><HugeiconsIcon icon={MagicWand01Icon} size={16} strokeWidth={1.7} aria-hidden="true" /><span>{requestingComposition ? '正在合成…' : compositionMode ? canCompose ? `${compositeMode === 'current' ? '按当前效果合成' : '自动对齐合成'} · ${selectedNodes.length}` : '请选择容器' : '合成图片'}</span></button>
            <DropdownMenu>
              <DropdownMenuTrigger className="design-global-compose-menu" aria-label="选择合成模式" disabled={agentRunning || requestingComposition} onClick={() => { if (!compositionMode) activateComposition() }}><HugeiconsIcon icon={ArrowDown01Icon} size={14} aria-hidden="true" /></DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top" sideOffset={10} className="design-compose-mode-menu">
                <DropdownMenuRadioGroup value={compositeMode} onValueChange={value => setCompositeMode(value as CanvasCompositeMode)}>
                  <DropdownMenuRadioItem value="current"><span><strong>按当前效果合成</strong><small>保留位置、旋转、裁剪和透明度</small></span></DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="align"><span><strong>自动对齐后合成</strong><small>以图片容器为基准精确重叠</small></span></DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div></>}
          {designType === 'slide_deck' && <><span className="design-global-toolbar-divider" />
          <DropdownMenu>
            <DropdownMenuTrigger disabled={downloading || !canExportSlideDeck} title="可编辑版不保证格式；不可编辑版可保证格式"><HugeiconsIcon icon={Download01Icon} size={16} strokeWidth={1.7} aria-hidden="true" /><span>{pptxProgressLabel ?? (downloading ? '正在导出…' : '导出 PPTX')}</span></DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top" sideOffset={10} className="design-container-menu design-compose-mode-menu">
              <DropdownMenuItem title="元素可继续编辑，但不能保证格式与原稿完全一致" onClick={() => void downloadPptx('editable')}><span><strong>可编辑版本</strong><small>可继续编辑，不保证格式完全一致</small></span></DropdownMenuItem>
              <DropdownMenuItem title="每页以整张图片导出，不可编辑，但可保证格式" onClick={() => void downloadPptx('image')}><span><strong>不可编辑版本（图片）</strong><small>不可单独编辑，可保证格式</small></span></DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu></>}
          <span className="design-global-toolbar-divider" />
          <CanvasHelpMenu onOpenSettings={onOpenSettings} onOpenFeedback={onOpenFeedback} />
        </div>
        <CanvasNavigation key={sessionId} viewport={viewport} nodes={navigationNodes} offset={offset} scale={scale} fitMode={zoomMode === 'fit'} focusedNodeId={selected} activeNodeIds={minimapActiveNodeIds} completedNodeIds={minimapCompletedNodeIds} appearance={appearance} onAppearance={next => { setAppearance(next); writeCanvasAppearance(sessionId, next) }} onView={updateView} onFocusNode={nodeId => { const node = document?.nodes.find(item => item.id === nodeId && !item.hidden); if (node) focusFromMinimap(node) }} />
        {interaction?.kind === 'crop' && pointer && interaction.node && <div className="design-canvas-crop-hint">拖动框选保留区域</div>}
        {tool === 'erase' && selectedCanvasImage && !interaction && <div className="design-canvas-crop-hint">在图片上涂抹要消除的区域</div>}
        {toolbarNode && layerPanelStyle && <div className={'design-canvas-layer-panel' + (layerPanelOpen ? ' is-open' : '')} style={layerPanelStyle} onPointerDown={event => event.stopPropagation()} onMouseEnter={() => setLayerPanelOpen(true)} onMouseLeave={() => setLayerPanelOpen(false)}>
          <button type="button" className="design-canvas-layer-panel-trigger" aria-label={`${toolbarNode.title || '当前容器'}的图层列表`} aria-expanded={layerPanelOpen} onClick={() => setLayerPanelOpen(open => !open)}><HugeiconsIcon icon={Layers01Icon} size={15} strokeWidth={1.7} aria-hidden="true" /><span>{containerLayers.length} 个图层</span></button>
          {layerPanelOpen && <div className="design-canvas-layer-panel-list" role="listbox" aria-label={`${toolbarNode.title || '当前容器'}的图层列表`}>
            {containerLayers.map(candidate => <button key={candidate.id} type="button" role="option" aria-selected={selected === candidate.id} className={selected === candidate.id ? 'is-active' : ''} onClick={() => beginEditing(candidate)}><span className="design-layer-kind">{candidate.layerKind === 'background' ? '背景' : candidate.layerKind === 'text' ? '文字' : candidate.layerKind === 'effect' ? '效果' : '对象'}</span><span className="design-layer-name">{candidate.title || candidate.id.slice(0, 6)}</span></button>)}
          </div>}
        </div>}
        {error && !document && <div className="design-canvas-overlay is-error">{error}</div>}
      </div>
    </div>
  </section>
}

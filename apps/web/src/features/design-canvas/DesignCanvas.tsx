/**
 * [INPUT]: 依赖画布实体状态、设计服务、文件协调器、连接恢复通知和页面注入的会话操作。
 * [OUTPUT]: 导入前按目标设备校验媒体工具。按设计图片状态禁用新图片操作，保留原图与旧任务入口； 提供 DesignCanvas，展示和编辑节点，执行预览、导出与媒体操作；底部工具栏集中提供整份 PPT 的校对、预览与下载。
 * [POS]: design-canvas 的画布组合入口；远程正文走文件通道，连接恢复重载失败资源；会话发送与工具面板开关由页面提供，工具外框由 workspace 承载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { requireDesignTool, useDesignImagesOnly } from '@/services/design/availability'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type FormEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type WheelEvent } from 'react'
import type { AudioCanvasNode, CanvasBezierAnchor, CanvasCompositeMode, CanvasNode, CanvasOperation, DesignType, HtmlCanvasNode, ImageCanvasNode, MediaProjectCanvasNode, ModelListing, SessionFilePreview, TextCanvasNode, VideoCanvasNode, VideoGenerationParameters, VideoSequenceCanvas, VideoTimelineClip, VideoAudioTrack, VideoSubtitle, VideoWatermark } from '@monkeyai/protocol'
import { productionState } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { connect, onConnection } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { notifyError } from '@/shared/notify-error'
import { errorMessage, friendlyError } from '@/shared/errors'
import i18next from 'i18next'
import { SelectField } from '@/shared/ui/SelectField'
import { designCall } from '@/services/design'
import { toast } from 'sonner'
import { useImageProcessing } from './use-image-processing'
import { ImageProcessingNotice } from './ImageProcessingNotice'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { canvasFrameDocument, hydrateHtmlAssets } from '@/entities/design-canvas/html-artifact'
import './design-canvas.css'
import '@/shared/ui/composer.css'
import { Button } from '@monkeyai/ui/components/button'
import { InlineSlider } from '@monkeyai/ui/components/range-slider-inline'
import { CropSelection } from './CropSelection'
import { PenSelection } from './PenSelection'
import { GridSliceSelection } from './GridSliceSelection'
import { GridSizePicker } from './GridSizePicker'
import { CanvasNavigation } from './CanvasNavigation'
import { CanvasRecentResults } from './CanvasRecentResults'
import { CanvasGroupCard } from './CanvasGroupCard'
import { ProductionSourceChanges } from './ProductionSourceChanges'
import { arrangeCanvasGroup, canvasGroupDropTarget, canvasGroupLeaveTarget, canvasScopeNodes, createCanvasGroup, groupBreadcrumbAvoidance, groupBreadcrumbChromeEdges, moveCanvasNodesToGroup, removeCanvasNodesFromGroup, ungroupCanvasNodes, type CanvasRect, type GroupBreadcrumbObstacle } from './canvas-groups'
import { canvasContextActions, canvasNodeFile, revealContainerLabel } from './canvas-context-menu'
import { canHandleCanvasWheel } from './canvas-wheel'
import { canvasBackgroundVars, readCanvasAppearance, writeCanvasAppearance, type CanvasAppearance } from './canvas-appearance'
import { canvasOffsetForView, readSessionUiState, writeSessionUiState, type SessionCanvasView } from '@/shared/session-ui-state'
import { bounds, centerRect, fitView, fitSideEditorView, iframeViewportPoint, nodeBounds, sideEditorPanelPlacement } from './navigation-geometry'
import { canDownloadSvg, downloadCanvasImage, type ImageExportFormat } from './download-image'
import { repairSlideLayout } from './pptx-layout-repair'
import { canExportSlideDeck, DELIVERY_PPTX, downloadSlideDeck, exportSlideDeck, pptxDownloadError, pptxExportError, type PptxExportMode, type PptxExportProgress } from './export-pptx'
import { cropRatios, fitCrop, type CropRatio } from './crop-geometry'
import { HtmlElementEditor, installBundledFonts } from './HtmlElementEditor'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuItem, DropdownMenuSeparator } from '@monkeyai/ui/components/dropdown-menu'
import { HugeiconsIcon } from '@hugeicons/react'
import { AiBackgroundEraserIcon, ArrowDown01Icon, ArrowUp02Icon, CanvasIcon, Copy01Icon, Cursor01Icon, Delete02Icon, Download01Icon, Edit02Icon, Eraser01Icon, Folder01Icon, FolderExportIcon, FolderOpenIcon, GridViewIcon, Layers01Icon, MagicWand01Icon, RepairIcon, SparklesIcon, TextCheckIcon } from '@hugeicons/core-free-icons'
import { CanvasAssetSidebar, canvasLayers, type AssetPanelMode } from './CanvasAssetSidebar'
import { CanvasHelpMenu, type CanvasHelpMenuProps } from './CanvasHelpMenu'
import { supportsBrowserPreview } from './browser-preview'
import { parseWorkspaceImageDrag, WORKSPACE_IMAGE_DRAG_TYPE } from '@/shared/workspace-image-drag'
import { DEFAULT_VIDEO_WATERMARK, VideoFrameDialog, VideoNodeContent, VideoPreviewDialog, VideoPromptComposer, VideoTimelineDialog, VideoTrimDialog, VideoWatermarkDialog, captureVideoFrame, type VideoGenerationRequest } from './VideoTools'
import { ImageGeneration } from '@monkeyai/ui/components/image-generation'
import { ImagePromptComposer, type ImageGenerationParameters } from './ImageTools'
import { ImageMarkupLayer, ImageMarkupToolbar } from './ImageMarkupLayer'
import { applyMarkupStyle, markupSizePx, type MarkupTool } from './image-markups.ts'
import { VideoAudioDialog } from './VideoAudioDialog'
import { VideoColorDialog } from './VideoColorTools'
import { hasColorGrading } from './color-grading'
import { VideoSubtitlePanel, type VideoSubtitleEditor } from './VideoSubtitleTools'
import { VideoSubtitleTimeline } from './VideoSubtitleTimeline'
import { createVideoSubtitle } from './video-subtitles'
import { fitSubtitleEditorView, subtitleEditorPanelPlacement, subtitleTimelinePlacement } from './subtitle-editor-geometry'
import { blankContainerPlacement, estimatedNodeLabelWidth, nodeLabelStackLevels, type BlankContainerKind } from './container-placement'
import { COMPOSER_HEIGHT, composerPlacement, editorViewportInsets, htmlViewportInsets, imageViewportInsets, videoViewportInsets } from './composer-geometry'
import { AudioNodeContent, AudioTrimDialog } from './AudioNodeContent'
import { TextNodeCard, TextWhiteboardEditor, TextWhiteboardPreview } from './TextWhiteboard'
import { productionMediaFeedback, productionManuscriptAction, productionPrompt, productionVideoPlanPrompt, productionStoryboardPlanScope, productionSegment, productionSegmentPrompt } from './production-workflow'
import { host, windowTarget } from '@/services/host'
import { workspaceAbsolutePath, workspaceRelativePath } from '@/shared/workspace-path'
import { extractAudioFromVideo } from './audio-extraction'
import { withCanvasMediaFile } from './media-project-canvas-export'
import { MediaProjectNodeContent } from './MediaProjectTools'
import { MediaProjectExportStatus } from './MediaProjectExportStatus'
import { appendProjectSource, canvasMediaProjectDropTarget, mediaProjectDuration, projectSourceFromNode } from './media-project-sources'
import { imageSequenceDropTarget, imageSequenceTargetReason, sortSequenceImages, type ImageSequenceInput } from './image-sequence'
import { submitOnEnter } from '@/shared/ui/prompt-keys'

const CROP_RATIO_GROUPS: CropRatio[][] = [
  ['适应（原始）', '自定义'],
  ['16:9', '4:3', '2.35:1', '2:1', '1.85:1'],
  ['9:16', '3:4', '5.8寸', '1:1', '1:2'],
]

function cropRatioPreviewStyle(ratio: CropRatio): CSSProperties | undefined {
  const value = cropRatios[ratio]
  if (!value) return undefined
  return { width: `${Math.min(28, 24 * value)}px`, height: `${Math.min(24, 28 / value)}px` }
}

interface Point { x: number; y: number }
interface EraseStroke { points: Point[]; size: number }
interface ContainerMenu { left: number; top: number; origin: Point }
interface NodeContextMenu { left: number; top: number; nodeIds: string[] }
type Tool = 'select' | 'hand' | 'zoom' | 'crop' | 'pen' | 'grid' | 'erase' | 'markup'
type PromptedImageAction = 'extract_layers' | 'remove_background' | 'repair'
const isGifImage = (node: ImageCanvasNode) => /\.gif(?:$|[?#])/i.test(node.source)
interface GifTimelineInfo { nodeId: string; frameCount: number; durationMs: number; loopCount: number; startMs: number }

interface Interaction { kind: 'pan' | 'move' | 'resize' | 'rotate' | 'crop' | 'erase' | 'marquee' | 'html-press' | 'group-press'; pointerId: number; start: Point; origin: Point; node?: CanvasNode; moveMembers?: { id: string; x: number; y: number }[]; selectionBase?: string[]; clientStart?: Point; lastClient?: Point; viewStart?: { offset: Point; scale: number } }
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

// 图片时间轴没有视频画面，空容器也无可截取内容：置灰时说明原因。
const videoFrameGrabTitle = (node: VideoCanvasNode, locked: boolean) => locked
  ? node.locked ? '容器已锁定，解锁后可截帧' : '容器正在处理，完成后即可截帧'
  : node.clips?.length ? '图片时间轴没有视频画面，可导出 GIF'
    : !node.source || node.empty ? '暂无可截取的画面' : undefined

// 空容器还没有可播放的画面，置灰时说明原因；判定与 VideoNodeContent 的渲染口径保持一致。
const videoPreviewTitle = (node: VideoCanvasNode) => node.empty || !node.source && !node.clips?.length ? '容器还没有画面，无法预览' : undefined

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

type ContainerKind = 'image' | 'video' | 'audio' | 'html' | 'slide' | 'text' | 'group'

function containerTypeTag(node: CanvasNode, designType?: DesignType): { kind: ContainerKind; label: string } {
  if (node.type === 'group') return { kind: 'group', label: '分组' }
  if (node.type === 'image') return { kind: 'image', label: '图片' }
  if (node.type === 'video') return { kind: 'video', label: node.clips?.length ? 'GIF 序列' : '视频' }
  if (node.type === 'audio') return { kind: 'audio', label: '音频' }
  if (node.type === 'text') return { kind: 'text', label: '文本' }
  if (node.type === 'media-project') return { kind: node.projectKind, label: node.projectKind === 'video' ? '视频工程' : '音频工程' }
  if (node.passThrough) return { kind: 'text', label: '文字' }
  if (node.slideIndex !== undefined || designType === 'slide_deck') return { kind: 'slide', label: '幻灯片' }
  if (designType === 'prototype' || designType === 'mobile' || designType === 'wireframe') return { kind: 'html', label: '网页' }
  return { kind: 'html', label: 'HTML' }
}

function ContainerTypeIcon({ kind }: { kind: ContainerKind }) {
  if (kind === 'group') return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3Z" /></svg>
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
  return node.title || (node.type === 'group' ? '分组' : node.type === 'html' ? 'HTML' : node.type === 'video' ? '视频' : node.type === 'audio' ? '音频' : node.type === 'text' ? '文本' : node.type === 'media-project' ? node.projectKind === 'video' ? '视频工程' : '音频工程' : '图片')
}

function ToolbarIdentity({ node }: { node: CanvasNode }) {
  const fallback = node.type === 'group' ? '分组' : node.type === 'html' ? 'HTML' : node.type === 'video' ? '视频' : node.type === 'audio' ? '音频' : node.type === 'text' ? '文本' : node.type === 'media-project' ? node.projectKind === 'video' ? '视频工程' : '音频工程' : '图片'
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
  if (designType === 'prototype' || designType === 'web_clone' || designType === 'live_artifact') return '网页原型生成中'
  return '产物生成中'
}

function CanvasNodePlaceholder({ active, label }: { active: boolean; label?: string }) {
  return <div className={`design-canvas-node-state ${active ? 'is-loading' : 'is-idle'}`} aria-hidden="true">
    {active && <div className="design-canvas-node-thinking"><img src="/composer-matrix-loader.svg" alt="" /><strong>{label ?? '加载中'}</strong></div>}
  </div>
}

function CanvasGenerationSurface({ label, showStatus = true }: { label: string; showStatus?: boolean }) {
  return <div className="design-canvas-node-state is-loading design-canvas-image-generation">
    <ImageGeneration status="generating" size="fluid" aspectRatio="auto" resolution="" interactive={false} showStatus={showStatus} statusText={label} className="design-canvas-image-generation-surface" />
  </div>
}

function CanvasNodeFailure({ title, detail, onRetry }: { title: string; detail: string; onRetry?(): void }) {
  return <div className="design-canvas-node-failure" role="alert">
    <span className="design-canvas-node-failure-icon" aria-hidden="true">!</span>
    <strong>{title}</strong>
    <span title={detail}>{detail}</span>
    {onRetry && <button type="button" onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); onRetry() }}>重新加载</button>}
  </div>
}

function unavailableDetail({ reason, path }: SessionFilePreview): string {
  const message = reason === 'too_large' ? '文件超过预览大小限制'
    : reason === 'binary' ? '当前文件格式无法预览'
      : reason === 'not_file' ? '资源路径不是有效文件'
        : reason === 'missing' ? '文件不存在或无法访问' : '资源不可用'
  return `${message}${reason ? `（${reason}）` : ''}${path ? `\n路径：${path}` : ''}`
}

function previewErrorDetail(error: unknown): string {
  const messages: string[] = []
  const seen = new Set<unknown>()
  for (let current = error; current != null && !seen.has(current) && seen.size < 6;) {
    seen.add(current)
    const message = errorMessage(current)
    if (!messages.includes(message)) messages.push(message)
    current = typeof current === 'object' ? (current as { cause?: unknown }).cause : undefined
  }
  return messages.join('\n原因：') || errorMessage(error)
}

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

function NodeContent({ sessionId, designPath, designType, node, revision, agentRunning, editing, statusText, generationActive, previewWatermark, subtitleEditor, onDone, textDisabled, onVideoIntrinsicSize, viewScale }: { sessionId: string; designPath: string; designType?: DesignType; node: CanvasNode; revision: number; agentRunning?: boolean; editing?: boolean; statusText?: string; generationActive?: boolean; previewWatermark?: VideoWatermark | null; subtitleEditor?: VideoSubtitleEditor; viewScale?: number; onDone(): void; textDisabled?: boolean; onVideoIntrinsicSize?(width: number, height: number): void }) {
  const [data, setData] = useState<(SessionFilePreview & { rawContent?: string; loadError?: string })>()
  const [imageFailure, setImageFailure] = useState<string>()
  const [failedPreview, setFailedPreview] = useState<string>()
  const [reload, setReload] = useState(0)
  const automaticRetries = useRef(0)
  const retry = () => { setData(undefined); setImageFailure(undefined); setReload(value => value + 1) }
  const loadedResource = useRef<string | undefined>(undefined)
  const loadedRevision = useRef(-Infinity)
  const mounted = useRef(true)
  const initialSize = useRef({ width: node.width, height: node.height })
  const relative = node.type === 'html' ? node.entry : node.type === 'image' || node.type === 'video' || node.type === 'audio' ? node.source : undefined
  const path = relative ? `${designPath}/${relative}` : undefined
  const htmlDraft = node.type === 'html' && node.draft === true
  const composite = node.type === 'image' && Boolean(node.compositeKey)
  const thumbnailPath = composite && node.type === 'image' && node.preview ? `${designPath}/${node.preview}` : undefined
  const previewIdentity = `${sessionId}\0${thumbnailPath ?? ''}\0${revision}`
  const previewPath = failedPreview === previewIdentity ? undefined : thumbnailPath
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    const resource = `${sessionId}\0${node.type}\0${path ?? ''}\0${previewPath ?? ''}`
    if (loadedResource.current !== resource) {
      loadedResource.current = resource
      loadedRevision.current = -Infinity
      automaticRetries.current = 0
      setData(undefined)
    }
    setImageFailure(undefined)
    if (node.type === 'video' || node.type === 'audio' || htmlDraft || !path) return
    let cancelled = false
    let retryTimer: number | undefined
    const resourceUrls: string[] = []
    void connect().then(async agent => {
      const read = (assetPath: string) => {
        if (cancelled) throw new Error('canvas_load_cancelled')
        return clientFiles.preview(agent, { sessionId, path: assetPath })
      }
      const link = async (assetPath: string) => {
        const url = await clientFiles.resourceUrl(agent, { sessionId, path: assetPath })
        if (cancelled) clientFiles.releaseResource(url)
        else resourceUrls.push(url)
        return url
      }
      if (composite) {
        if (previewPath) {
          const thumbnail = await read(previewPath).catch(() => undefined)
          if (thumbnail?.kind === 'image' && thumbnail.imageUrl) return { ...thumbnail, path: previewPath }
        }
        const url = await link(path)
        return { path, kind: 'image' as const, imageUrl: url }
      }
      let value: SessionFilePreview | undefined
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          value = await read(path)
          if (value.kind !== 'unavailable' || value.reason !== 'missing') break
        } catch (error) {
          if (attempt === 2) throw error
          value = undefined
        }
        if (attempt < 2) await new Promise(resolve => { retryTimer = window.setTimeout(resolve, 150 * (attempt + 1)) })
      }
      if (!value) throw new Error('canvas_asset_unavailable')
      // 正文预览有 12 MiB 图片上限；大图改用资源地址，远程地址由宿主代理鉴权。
      if (node.type === 'image' && value.kind === 'unavailable' && value.reason === 'too_large') {
        const url = await link(path)
        if (url) return { path, kind: 'image' as const, imageUrl: url }
      }
      if (node.type !== 'html' || value.kind !== 'html' || typeof value.content !== 'string') return value
      return { ...value, rawContent: value.content, content: await hydrateHtmlAssets(path, value.content, read, link) }
    }).then(value => {
      if (!cancelled && mounted.current && loadedResource.current === resource && revision >= loadedRevision.current) {
        loadedRevision.current = revision
        setImageFailure(undefined)
        setData(value)
      }
    }).catch(error => {
      if (!cancelled && mounted.current && loadedResource.current === resource && revision >= loadedRevision.current) {
        loadedRevision.current = revision
        setData({ path, kind: 'unavailable', loadError: `${previewErrorDetail(error)}${path ? `\n路径：${path}` : ''}` })
      }
      cancelled = true
      resourceUrls.forEach(url => clientFiles.releaseResource(url))
    })
    return () => { cancelled = true; window.clearTimeout(retryTimer); resourceUrls.forEach(url => clientFiles.releaseResource(url)) }
  }, [sessionId, node.type, path, previewPath, composite, revision, htmlDraft, reload, agentRunning])
  useEffect(() => {
    if (data?.kind !== 'unavailable' && !imageFailure) return
    return onConnection(connected => {
      if (connected) { setData(undefined); setImageFailure(undefined); setReload(value => value + 1) }
    })
  }, [data?.kind, imageFailure])
  useEffect(() => {
    // 写文件不一定改变画布版本；生成期间短暂缺失可恢复，但不无限轮询真实错误。
    if (!agentRunning || data?.kind !== 'unavailable' || !(data.reason === 'missing' || /\b(?:missing|workspace_missing|ENOENT)\b/.test(data.loadError ?? '')) || automaticRetries.current >= 5) return
    const timer = window.setTimeout(() => { automaticRetries.current++; setReload(value => value + 1) }, 1000)
    return () => window.clearTimeout(timer)
  }, [agentRunning, data])
  if (node.type === 'video') return generationActive ? <CanvasGenerationSurface label={statusText ?? '视频生成中'} showStatus={false} /> : <VideoNodeContent sessionId={sessionId} designPath={designPath} path={path} node={node} previewWatermark={previewWatermark} subtitleEditor={subtitleEditor} viewScale={viewScale} onIntrinsicSize={onVideoIntrinsicSize} />
  if (node.type === 'audio') return <AudioNodeContent sessionId={sessionId} path={path!} node={node} />
  if (node.type === 'media-project') return <MediaProjectNodeContent sessionId={sessionId} designPath={designPath} node={node} />
  if (node.type === 'text') return <TextNodeCard node={node} />
  if (node.type === 'image' && node.compositeError) return <CanvasNodeFailure title="合成失败" detail={node.compositeError} />
  if (generationActive) return <CanvasGenerationSurface label={statusText ?? '产物生成中'} />
  if (htmlDraft) return <div className="design-canvas-image-placeholder design-canvas-empty-html-placeholder"><strong>产物尚未完成</strong><span>在对话中继续生成</span></div>
  if (!data) return statusText ? <CanvasGenerationSurface label={statusText} /> : <CanvasNodePlaceholder active label="加载中" />
  if (node.type === 'html' && data.kind === 'unavailable' && statusText) return <CanvasGenerationSurface label={statusText} />
  if (data.kind === 'unavailable') return <CanvasNodeFailure title={node.type === 'image' ? '图片加载失败' : '内容加载失败'} detail={data.loadError ?? unavailableDetail(data)} onRetry={retry} />
  if (imageFailure) return <CanvasNodeFailure title="图片加载失败" detail={imageFailure} onRetry={retry} />
  if (data.kind === 'image' && data.imageUrl) {
    const crop = node.type === 'image' ? node.crop ?? { x: 0, y: 0, width: 1, height: 1 } : { x: 0, y: 0, width: 1, height: 1 }
    const style: CSSProperties = { position: 'absolute', left: `${-crop.x * 100 / crop.width}%`, top: `${-crop.y * 100 / crop.height}%`, width: `${100 / crop.width}%`, height: `${100 / crop.height}%`, maxWidth: 'none' }
    const onImageError = () => {
      if (previewPath && data.path === previewPath) setFailedPreview(previewIdentity)
      else setImageFailure('图片文件损坏或无法解码')
    }
    return node.type === 'image' && node.empty === true
      ? <><img src={data.imageUrl} alt="" draggable={false} style={style} onError={onImageError} /><div className={'design-canvas-image-placeholder' + (node.markups?.length ? ' is-marked' : '')}>{!node.markups?.length && <><strong>空白图片容器</strong><span>选中后，在对话中描述想放入的内容</span></>}</div></>
      : <img src={data.imageUrl} alt={node.title ?? ''} draggable={false} style={style} onLoad={event => { if (node.title === '合成海报' && imageIsVisuallyBlank(event.currentTarget)) setImageFailure('合成结果为空白，请重新合成') }} onError={onImageError} />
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
      ? <HtmlElementEditor disabled={textDisabled} sessionId={sessionId} nodeId={node.id} content={html} rawContent={data.rawContent ?? data.content ?? ''} frameStyle={frameStyle} forwardCanvasWheel={designType === 'prototype' && node.slideIndex === undefined} onDone={onDone} />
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
  onOpenDeliveryPreview?(path: string): void
  onOpenMediaProject?(nodeId: string): void
  onSendTextPrompt?(prompt: string): Promise<void>
  onPptxRepairBatch?(prompt: string, signal: AbortSignal): Promise<void>
  onSendProductionRequest?(prompt: string): Promise<void>
  productionRequestDisabled?: boolean
  onOpenProduction?(): void
  textWorkflowDisabled?: boolean
  onClose?(): void
}

export function DesignCanvas({ sessionId, cwd, designPath, models = [], designType, agentRunning = false, allowComposition = true, onComposeSelection, onRegenerateImage, onRegenerateVideo, onPreview, onOpenDeliveryPreview, onOpenMediaProject, onSendTextPrompt, onPptxRepairBatch, onSendProductionRequest, productionRequestDisabled = false, onOpenProduction, textWorkflowDisabled = false, onOpenSettings, onOpenFeedback, onClose }: DesignCanvasProps) {
  const imagesOnly = useDesignImagesOnly()
  const viewport = useRef<HTMLDivElement>(null)
  const breadcrumb = useRef<HTMLElement>(null)
  const composerElement = useRef<HTMLElement>(null)
  const composerRef = useCallback((element: HTMLElement | null) => { composerElement.current = element }, [])
  const [viewportSize, setViewportSize] = useState({ width: 1, height: 1 })
  const [composerSize, setComposerSize] = useState({ key: '', height: COMPOSER_HEIGHT })
  useLayoutEffect(() => {
    const element = viewport.current
    if (!element) return
    const update = () => setViewportSize(current => {
      const width = element.clientWidth, height = element.clientHeight
      return width === current.width && height === current.height ? current : { width, height }
    })
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [sessionId])
  const importing = useRef(false)
  const [dropActive, setDropActive] = useState(false)
  const [externalSequenceTarget, setExternalSequenceTarget] = useState<{ nodeId: string; reason?: string }>()
  const [sequenceDrop, setSequenceDrop] = useState<{ nodeId: string; images: ImageSequenceInput[] }>()
  const [importBusy, setImportBusy] = useState(false)
  const [localGenerating, setLocalGenerating] = useState<Record<string, true>>({})
  const imageFeatures = useImageProcessing(sessionId)
  const imageDisabled = imageFeatures.disabled
  const document = useDesignCanvas(state => state.documents[sessionId])
  // 会话类型只决定默认形态；画布上真实的页序才是“这是演示文稿”的证据。
  // 通用工作区里按页序建出来的幻灯片同样需要分页布局、预览与导出入口。
  const deckMode = designType === 'slide_deck' || (document?.nodes.some(node => node.type === 'html' && node.slideIndex !== undefined) ?? false)
  const loading = useDesignCanvas(state => state.loading[sessionId])
  const processing = useDesignCanvas(state => state.processing[sessionId])
  const generating = useDesignCanvas(state => state.generating?.[sessionId])
  const activity = useDesignCanvas(state => state.activity?.[sessionId])
  const agentProcessing = useDesignCanvas(state => state.agentProcessing?.[sessionId])
  const videoGenerationTasks = useDesignCanvas(state => state.videoGenerationTasks?.[sessionId])
  const error = useDesignCanvas(state => state.errors[sessionId])
  const selection = useDesignCanvas(state => state.selected[sessionId]) ?? { nodeIds: [] }
  const selected = selection.focusedNodeId
  const { load, apply, duplicate, media, erase, undo, redo, select, syncSelection, dismissSplitFailure } = useDesignCanvas.getState()
  const [appearance, setAppearance] = useState<CanvasAppearance>(() => readCanvasAppearance(sessionId))
  const [offset, setOffset] = useState<Point>({ x: 0, y: 0 })
  const [scale, setScale] = useState(1)
  const viewAnimation = useRef<number | null>(null)
  const viewGeneration = useRef(0)
  const animateViewToRef = useRef<(targetOffset: Point, duration: number, targetScale?: number) => void>(() => {})
  const subtitleCameraSession = useRef<{ session: string; width: number; height: number } | null>(null)
  const cancelViewAnimation = useCallback(() => {
    viewGeneration.current += 1
    if (viewAnimation.current !== null) cancelAnimationFrame(viewAnimation.current)
    viewAnimation.current = null
  }, [])
  useEffect(() => cancelViewAnimation, [cancelViewAnimation])
  const [zoomMode, setZoomMode] = useState<'fit' | 'custom'>('fit')
  const [fitRevision, setFitRevision] = useState(0)
  const [groupLocation, setGroupLocation] = useState<{ sessionId: string; id: string }>()
  const activeGroupId = groupLocation?.sessionId === sessionId ? groupLocation.id : undefined
  const activeGroup = document?.nodes.find(node => node.id === activeGroupId && node.type === 'group')
  const [breadcrumbAvoidance, setBreadcrumbAvoidance] = useState<{ minLeft: number; maxWidth: number } | null>(null)
  const breadcrumbNaturalWidth = useRef(0)
  useLayoutEffect(() => {
    const crumb = breadcrumb.current
    const frame = viewport.current
    breadcrumbNaturalWidth.current = 0
    if (!activeGroup || !crumb || !frame) {
      setBreadcrumbAvoidance(current => current === null ? current : null)
      return
    }
    const scope = crumb.closest('.session-workspace-tools') ?? crumb.closest('.design-canvas') ?? crumb.ownerDocument
    const apply = () => {
      const nav = breadcrumb.current
      const box = viewport.current
      if (!nav || !box) return
      const frameBox = box.getBoundingClientRect()
      const navBox = nav.getBoundingClientRect()
      if (frameBox.width <= 0 || navBox.width <= 0) return
      const title = nav.querySelector('strong span')
      const titleClipped = title instanceof HTMLElement && title.scrollWidth > title.clientWidth + 1
      if (!nav.classList.contains('is-avoiding-surface') || !titleClipped) breadcrumbNaturalWidth.current = navBox.width
      const naturalWidth = breadcrumbNaturalWidth.current
      if (naturalWidth <= 0) return
      const obstacles: GroupBreadcrumbObstacle[] = []
      for (const element of scope.querySelectorAll<HTMLElement>('.design-surface-switch:not([hidden]), .design-canvas-navigation')) {
        const bounds = element.getBoundingClientRect()
        obstacles.push({ kind: element.classList.contains('design-surface-switch') ? 'switch' : 'navigation', top: bounds.top, bottom: bounds.bottom, left: bounds.left - frameBox.left, right: bounds.right - frameBox.left, width: bounds.width, height: bounds.height })
      }
      const edges = groupBreadcrumbChromeEdges(frameBox.width, navBox.top, navBox.bottom, obstacles)
      const avoidance = groupBreadcrumbAvoidance({ frameWidth: frameBox.width, naturalWidth, switchRight: edges.switchRight, rightLimit: edges.rightLimit })
      setBreadcrumbAvoidance(current => {
        if (!avoidance) return current === null ? current : null
        return current && current.minLeft === avoidance.minLeft && current.maxWidth === avoidance.maxWidth ? current : avoidance
      })
    }
    apply()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(apply)
    observer.observe(frame)
    observer.observe(crumb)
    for (const element of scope.querySelectorAll<HTMLElement>('.design-surface-switch:not([hidden]), .design-canvas-navigation')) observer.observe(element)
    return () => observer.disconnect()
  }, [activeGroup?.id])
  const scopeNodes = useMemo(() => canvasScopeNodes(document?.nodes ?? [], activeGroupId), [document, activeGroupId])
  const scopeInput = activeGroupId ? { groupId: activeGroupId } : {}
  const parentGroupView = useRef<{ sessionId: string; offset: Point; scale: number } | null>(null)
  const [groupDelete, setGroupDelete] = useState<{ nodeIds: string[] }>()
  const [groupMove, setGroupMove] = useState<{ nodeIds: string[]; target?: string }>()
  const [groupMoveBusy, setGroupMoveBusy] = useState(false)
  const watermarkCameraSession = useRef('')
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
  const [markupTool, setMarkupTool] = useState<MarkupTool>('brush')
  const [markupColor, setMarkupColor] = useState('#E23D3D')
  const [markupStrokeSize, setMarkupStrokeSize] = useState(5)
  const [markupTextSize, setMarkupTextSize] = useState(18)
  const [markupSelectionId, setMarkupSelectionId] = useState<string | null>(null)
  const [markupLive, setMarkupLive] = useState(false)
  const [markupDraftEpoch, setMarkupDraftEpoch] = useState(0)
  const [eraseSize, setEraseSize] = useState(40)
  const [eraseStrokes, setEraseStrokes] = useState<EraseStroke[]>([])
  const [eraseDraft, setEraseDraft] = useState<EraseStroke | null>(null)
  const eraseDraftRef = useRef<EraseStroke | null>(null)
  const [eraseCursor, setEraseCursor] = useState<{ nodeId: string; point: Point } | null>(null)
  const updateEraseDraft = (stroke: EraseStroke | null) => { eraseDraftRef.current = stroke; setEraseDraft(stroke) }
  const clearEraseSelection = () => { updateEraseDraft(null); setEraseStrokes([]) }
  const [downloading, setDownloading] = useState(false)
  const [deliveryBusy, setDeliveryBusy] = useState(false)
  const [pptxRepairStatus, setPptxRepairStatus] = useState<string | null>(null)
  const [repairingPptx, setRepairingPptx] = useState(false)
  const pptxRepair = useRef<AbortController | null>(null)
  useEffect(() => () => { pptxRepair.current?.abort() }, [sessionId])
  const [pptxProgress, setPptxProgress] = useState<PptxExportProgress | null>(null)
  const pptxProgressLabel = pptxProgress?.phase === 'rendering'
    ? (pptxProgress.completed ? `正在渲染 ${pptxProgress.completed}/${pptxProgress.total}` : '准备渲染…')
    : pptxProgress?.phase === 'saving' ? '正在保存 PPTX…'
    : pptxProgress?.phase === 'preparing' ? '正在准备预览…' : pptxProgress?.phase === 'validating' ? '整稿导出并校验中…' : pptxProgress ? '正在生成 PPTX…' : null
  const [requestingComposition, setRequestingComposition] = useState(false)
  const [compositionMode, setCompositionMode] = useState(false)
  const [compositeMode, setCompositeMode] = useState<CanvasCompositeMode>('current')
  const [editingHtmlId, setEditingHtmlId] = useState<string>()
  const [editingNodeId, setEditingNodeId] = useState<string>()
  const [textEditingId, setTextEditingId] = useState<string>()
  const productionLaunching = useRef(false)
  const [productionSending, setProductionSending] = useState(false)
  const [sourceChangesId, setSourceChangesId] = useState<string>()
  const sourceChangesRoot = document?.nodes.find((node): node is TextCanvasNode => node.id === sourceChangesId && node.type === 'text' && Boolean(node.production))
  const continueProductionVideo = async (nodeId: string) => {
    if (!onSendTextPrompt || textWorkflowDisabled || agentRunning || productionLaunching.current) return
    productionLaunching.current = true; setProductionSending(true)
    try {
      const current = useDesignCanvas.getState().documents[sessionId]
      const segment = current && productionSegment(current, nodeId)
      if (!segment || current?.nodes.find(node => node.id === nodeId)?.locked) throw new Error('片段归属已变化或已锁定，请重新检查')
      const job = segment.root.production!.jobs.find(job => job.id === segment.jobId)
      if (job?.nodeId !== nodeId) throw new Error('视频版本已变化，请重新查询旧版本')
      // 查询原请求不依赖当前文稿、参考素材或新生成参数是否仍然可用。
      const root = segment.root
      if (committedSessionId.current !== sessionId) return
      onOpenProduction?.()
      await onSendTextPrompt(productionSegmentPrompt(root, segment.jobId))
    } catch (error) { notifyError(error, '视频任务恢复失败') }
    finally { productionLaunching.current = false; setProductionSending(false) }
  }
  const createVideoProject = async (nodeIds: string[]) => {
    const projectId = crypto.randomUUID()
    const updated = await useDesignCanvas.getState().production(sessionId, { root_id: nodeIds[0], action: 'create_project', project_id: projectId, node_ids: nodeIds })
    if (!updated.nodes.some(node => node.id === projectId && node.type === 'media-project')) throw new Error('工程尚未保存')
    if (committedSessionId.current === sessionId) onOpenMediaProject?.(projectId)
  }
  const startProduction = async (nodeId: string) => {
    if (!onSendTextPrompt || textWorkflowDisabled || agentRunning || productionLaunching.current) return
    productionLaunching.current = true; setProductionSending(true)
    try {
      const current = useDesignCanvas.getState().documents[sessionId]
      if (!current) throw new Error('画布尚未加载')
      const source = current.nodes.find((node): node is TextCanvasNode => node.id === nodeId && node.type === 'text')
      if (!source || !productionManuscriptAction(source, current)) throw new Error('请选择来源文稿')
      if (source.locked || current.nodes.find(node => node.id === nodeId)?.locked || !source.content.trim()) throw new Error('制作来源为空或已锁定')
      const operationId = crypto.randomUUID()
      const updated = await useDesignCanvas.getState().production(sessionId, { root_id: source.id, action: 'create_storyboards', operation_id: operationId, expected_source_content: source.content })
      const operation = updated.nodes.find((node): node is TextCanvasNode => node.id === operationId && node.type === 'text')
      if (!operation?.production || operation.production.kind !== 'storyboard') throw new Error('创作操作尚未保存')
      if (committedSessionId.current !== sessionId) return
      onOpenProduction?.()
      await onSendTextPrompt(productionPrompt(operation))
    } catch (error) { notifyError(error, '启动创作操作失败') }
    finally { productionLaunching.current = false; setProductionSending(false) }
  }
  const generateVideoPlan = async (groupId: string) => {
    if (!onSendTextPrompt || textWorkflowDisabled || agentRunning || productionLaunching.current) return
    productionLaunching.current = true; setProductionSending(true)
    try {
      const current = useDesignCanvas.getState().documents[sessionId]
      if (!current) throw new Error('画布尚未加载')
      const scope = productionStoryboardPlanScope(current, groupId)
      if (!scope.root || scope.blockedReason) throw new Error(scope.blockedReason || '分镜归属已变化')
      if (isNodeLocked(current.nodes.find(node => node.id === groupId)!)) throw new Error('分镜组正在处理或已锁定')
      const updated = await useDesignCanvas.getState().production(sessionId, { root_id: scope.root.id, group_id: groupId, action: 'prepare_video_plan', expected_revision: scope.root.production!.revision })
      const root = updated.nodes.find((node): node is TextCanvasNode => node.id === scope.root!.id && node.type === 'text')
      if (root?.production?.kind !== 'storyboard' || !root.production.jobs.some(job => job.kind === 'plan' && job.storyboardGroupId === groupId)) throw new Error('视频制作方案请求尚未保存')
      if (committedSessionId.current !== sessionId) return
      onOpenProduction?.()
      await onSendTextPrompt(productionVideoPlanPrompt(root, groupId))
    } catch (error) { notifyError(error, '启动视频制作方案失败') }
    finally { productionLaunching.current = false; setProductionSending(false) }
  }
  const queryProductionVersion = async (nodeId: string, versionNodeId: string) => {
    if (productionLaunching.current || productionRequestDisabled || !onSendProductionRequest) return
    productionLaunching.current = true; setProductionSending(true)
    try {
      const current = useDesignCanvas.getState().documents[sessionId]
      if (!current) throw new Error('画布尚未加载')
      const root = current.nodes.find((node): node is TextCanvasNode => node.id === nodeId && node.type === 'text')
      if (!root) throw new Error('片段归属已变化，请重新选择')
      if (committedSessionId.current !== sessionId) return
      onOpenProduction?.()
      await onSendProductionRequest(`用户仅要求查询旧视频版本，root_id=${JSON.stringify(root.id)}，node_id=${JSON.stringify(versionNodeId)}。先read，核对recovery.submitted_tasks中的原node_id，再resume_task(node_id)查询原任务；不得POST新请求、修改当前版本、取消旧任务或重新授权生成。`)
    } catch (error) { notifyError(error, '提交片段请求失败') }
    finally { productionLaunching.current = false; setProductionSending(false) }
  }
  const [textPreviewId, setTextPreviewId] = useState<string>()
  const [layerPanelOpen, setLayerPanelOpen] = useState(false)
  const [assetPanel, setAssetPanel] = useState<AssetPanelMode | null>(null)
  const [containerMenu, setContainerMenu] = useState<ContainerMenu>()
  const [nodeContextMenu, setNodeContextMenu] = useState<NodeContextMenu>()
  const [renamingNode, setRenamingNode] = useState<{ nodeId: string; value: string }>()
  const [audioVideoId, setAudioVideoId] = useState<string>()
  const [audioSaving, setAudioSaving] = useState(false)
  const [trimmingVideoId, setTrimmingVideoId] = useState<string>()
  const [coloringVideoId, setColoringVideoId] = useState<string>()
  const [trimmingAudioId, setTrimmingAudioId] = useState<string>()
  const [timelineVideoId, setTimelineVideoId] = useState<string>()
  const [gifTimelineInfo, setGifTimelineInfo] = useState<GifTimelineInfo>()
  const [gifExpanding, setGifExpanding] = useState<Record<string, boolean>>({})
  const [watermarkingVideoId, setWatermarkingVideoId] = useState<string>()
  const [watermarkPreview, setWatermarkPreview] = useState<VideoWatermark>()
  const [subtitleDraft, setSubtitleDraft] = useState<{ sessionId: string; nodeId: string; source: string; original: VideoSubtitle[]; subtitles: VideoSubtitle[]; selectedId?: string; previewTiming?: boolean }>()
  const [subtitleSaving, setSubtitleSaving] = useState(false)
  const [extractingAudio, setExtractingAudio] = useState<Record<string, boolean>>({})
  const [capturingFrame, setCapturingFrame] = useState<Record<string, boolean>>({})
  const [frameVideoId, setFrameVideoId] = useState<string>()
  const [previewVideoId, setPreviewVideoId] = useState<string>()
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
    setGroupLocation(undefined)
    setGroupDelete(undefined)
    setGroupMove(undefined)
    setGroupMoveBusy(false)
    setSequenceDrop(undefined)
    setExternalSequenceTarget(undefined)
    setTimelineVideoId(undefined)
    setAudioVideoId(undefined)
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
      const parent = activeGroupId && parentGroupView.current?.sessionId === sessionId ? parentGroupView.current : undefined
      if (parent && element) {
        writeSessionUiState(sessionId, { canvasView: { mode: 'custom', scale: parent.scale, centerX: (element.clientWidth / 2 - parent.offset.x) / parent.scale, centerY: (element.clientHeight / 2 - parent.offset.y) / parent.scale } })
        return
      }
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
  }, [activeGroupId, offset, scale, sessionId, zoomMode])
  const enterGroup = (nodeId: string) => {
    if (activeGroupId || !document?.nodes.some(node => node.id === nodeId && node.type === 'group')) return
    cancelViewAnimation()
    parentGroupView.current = { sessionId, offset: { ...offset }, scale }
    setGroupLocation({ sessionId, id: nodeId })
    select(sessionId)
    setInteraction(null); interactionRef.current = null; setPointer(null)
    setEditingNodeId(undefined); setEditingHtmlId(undefined); setTextEditingId(undefined); setTextPreviewId(undefined)
    setContainerMenu(undefined); setNodeContextMenu(undefined); setAssetPanel(null)
    setTool('select'); setCompositionMode(false)
    setZoomMode('fit'); setFitRevision(value => value + 1)
  }
  const leaveGroup = useCallback(() => {
    cancelViewAnimation()
    const parent = parentGroupView.current
    setGroupLocation(undefined)
    select(sessionId)
    setInteraction(null); interactionRef.current = null; setPointer(null)
    setEditingNodeId(undefined); setEditingHtmlId(undefined); setTextEditingId(undefined); setTextPreviewId(undefined)
    setContainerMenu(undefined); setNodeContextMenu(undefined); setAssetPanel(null)
    setTool('select'); setCompositionMode(false)
    if (parent?.sessionId === sessionId) { setOffset(parent.offset); setScale(parent.scale); setZoomMode('custom') }
  }, [cancelViewAnimation, select, sessionId])
  useEffect(() => { if (activeGroupId && document && !activeGroup) leaveGroup() }, [activeGroupId, activeGroup, document, leaveGroup])
  const selectedNode = scopeNodes.find(node => node.id === selected)
  const setGenerating = (nodeId: string, active: boolean) => setLocalGenerating(current => {
    const next = { ...current }, key = `${sessionId}:${nodeId}`
    if (active) next[key] = true
    else delete next[key]
    return next
  })
  const isGenerating = useCallback((node: CanvasNode) => Boolean(generating?.[node.id] || localGenerating[`${sessionId}:${node.id}`] || activity?.tasks.some(task => task.nodeId === node.id && task.kind === 'generating')), [activity, generating, localGenerating, sessionId])
  const isNodeLocked = useCallback((node: CanvasNode | undefined) => {
    if (!node) return false
    const state = useDesignCanvas.getState()
    const latest = state.documents[sessionId]?.nodes.find(item => item.id === node.id)
    const family = latest?.type === 'group' ? [latest, ...(state.documents[sessionId]?.nodes.filter(item => item.groupId === latest.id) ?? [])] : latest ? [latest] : []
    return !latest || family.some(item => Boolean(item.locked || item.type === 'html' && item.draft || state.isNodeBusy?.(sessionId, item.id) || state.processing[sessionId]?.[item.id] || isGenerating(item) || activity?.tasks.some(task => task.nodeId === item.id) || agentProcessing?.[item.id]))
  }, [activity, agentProcessing, isGenerating, processing, sessionId])
  useEffect(() => { setLocalGenerating({}) }, [sessionId])
  useEffect(() => {
    if (interaction?.node && [interaction.node.id, ...(interaction.moveMembers?.map(member => member.id) ?? [])].some(id => !document?.nodes.some(node => node.id === id) || isNodeLocked(document.nodes.find(node => node.id === id)))) {
      interactionRef.current = null
      setInteraction(null)
      setPointer(null)
      eraseDraftRef.current = null
      setEraseDraft(null)
      setEraseStrokes([])
      setEraseCursor(null)
    }
  }, [document, editingHtmlId, interaction, isNodeLocked])
  const selectedImage = selectedNode?.type === 'image' ? selectedNode : undefined

  const cropImage = useCallback((node: ImageCanvasNode, selection: { crop?: ImageCanvasNode['crop']; mask?: Point[] }) => {
    const state = useDesignCanvas.getState()
    if (isNodeLocked(node) || state.processing[sessionId]?.[node.id]) return
    void media(sessionId, { nodeId: node.id, action: 'crop', ...selection }).then(() => {
      setTool('select')
      toast.success('裁切完成，新图片已放到原图旁边')
    }).catch(error => notifyError(error, '图片裁切失败'))
  }, [isNodeLocked, media, sessionId])
  const penCutoutImage = useCallback((node: ImageCanvasNode) => {
    const state = useDesignCanvas.getState()
    if (!penClosed || penAnchors.length < 3 || isNodeLocked(node) || state.processing[sessionId]?.[node.id]) return
    void media(sessionId, { nodeId: node.id, action: 'pen_cutout', path: penAnchors }).then(() => {
      setPenAnchors([]); setPenClosed(false); setTool('select')
      toast.success('钢笔抠图完成，新图片已放到原图旁边')
    }).catch(error => notifyError(error, '钢笔抠图失败'))
  }, [isNodeLocked, media, penAnchors, penClosed, sessionId])
  const sliceImage = useCallback((node: ImageCanvasNode) => {
    const state = useDesignCanvas.getState()
    if (isNodeLocked(node) || state.processing[sessionId]?.[node.id]) return
    void media(sessionId, { nodeId: node.id, action: 'grid_slice', columns: gridColumns, rows: gridRows }).then(() => {
      setTool('select')
      toast.success('宫格切图完成，原图已保留')
    }).catch(error => notifyError(error, '宫格切图失败'))
  }, [isNodeLocked, gridColumns, gridRows, media, sessionId])
  const selectedNodeLocked = isNodeLocked(selectedNode)
  useEffect(() => { setTool('select'); setTextEditingId(undefined); setTextPreviewId(undefined) }, [sessionId])
  useEffect(() => { setTool(current => current === 'hand' ? current : 'select'); setCropDraft({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 }); setCropRatio('自定义'); setPenAnchors([]); setPenClosed(false); setGridColumns([0.5]); setGridRows([0.5]); clearEraseSelection(); setEditingNodeId(compositionMode || selectedNodeLocked ? undefined : selected) }, [compositionMode, selected, selectedNodeLocked, sessionId])
  useEffect(() => {
    if (tool !== 'pen') { setPenAnchors([]); setPenClosed(false) }
    if (tool === 'erase') return
    eraseDraftRef.current = null
    setEraseDraft(null)
    setEraseStrokes([])
    setEraseCursor(null)
  }, [tool])
  const deleteNodes = useCallback(async (nodes: CanvasNode[], confirmed = false) => {
    const state = useDesignCanvas.getState()
    const groups = new Set(nodes.filter(node => node.type === 'group').map(node => node.id))
    const uniqueNodes = [...new Map(nodes.filter(node => !node.groupId || !groups.has(node.groupId)).map(node => [node.id, node])).values()]
    if (!uniqueNodes.length || uniqueNodes.some(node => isNodeLocked(node) || state.processing[sessionId]?.[node.id])) return
    const members = state.documents[sessionId]?.nodes.filter(node => node.groupId && groups.has(node.groupId)) ?? []
    if (groups.size && !confirmed) { setGroupDelete({ nodeIds: uniqueNodes.map(node => node.id) }); return }
    const deletedIds = new Set([...uniqueNodes, ...members].map(node => node.id))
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
  }, [apply, isNodeLocked, select, sessionId])
  const deleteImage = useCallback((node: CanvasNode) => deleteNodes([node]), [deleteNodes])
  const downloadImage = async (node: CanvasNode, format: ImageExportFormat) => {
    if (downloading) return
    setDownloading(true)
    try {
      const agent = await connect()
      const compositeSource = node.type === 'html' && node.preview
        ? document?.nodes.find((candidate): candidate is ImageCanvasNode => candidate.type === 'image' && Boolean(candidate.compositeKey) && candidate.preview === node.preview)?.source
        : undefined
      await downloadCanvasImage(node, [], designPath, async path => {
        const originalPath = compositeSource ? `${designPath}/${compositeSource}` : path
        return clientFiles.readBlob(agent, { sessionId, path: originalPath })
      }, format)
    } catch (error) { notifyError(error, '下载图片失败') }
    finally { setDownloading(false) }
  }
  const expandGifTimeline = async (nodeId: string, startMs?: number) => {
    const taskKey = `${sessionId}:${nodeId}`
    setGifExpanding(current => ({ ...current, [taskKey]: true }))
    try {
      const result = await useDesignCanvas.getState().expandGifTimeline(sessionId, { nodeId, ...(startMs === undefined ? {} : { startMs }) })
      if (committedSessionId.current === sessionId) setGifTimelineInfo(current => current?.nodeId === nodeId ? undefined : current)
      toast.success(`已展开为 ${result.frameCount} 帧 · ${(result.durationMs / 1000).toFixed(1)} 秒${result.sampled ? '（已智能抽帧）' : ''}`)
    } catch (error) { notifyError(error, 'GIF 分帧失败') }
    finally { setGifExpanding(current => { const next = { ...current }; delete next[taskKey]; return next }) }
  }
  const openGifTimeline = async (node: ImageCanvasNode) => {
    const taskKey = `${sessionId}:${node.id}`
    if (isNodeLocked(node) || gifExpanding[taskKey]) return
    setGifExpanding(current => ({ ...current, [taskKey]: true }))
    try {
      const info = await designCall<{ frameCount: number; durationMs: number; loopCount: number }>('canvas_inspect_gif', { sessionId, nodeId: node.id })
      if (info.durationMs <= 10_000) await expandGifTimeline(node.id)
      else if (committedSessionId.current === sessionId) setGifTimelineInfo({ nodeId: node.id, frameCount: info.frameCount, durationMs: info.durationMs, loopCount: info.loopCount, startMs: 0 })
    } catch (error) { notifyError(error, '读取 GIF 信息失败') }
    finally { setGifExpanding(current => { const next = { ...current }; delete next[taskKey]; return next }) }
  }
  const exportVideoGif = async (node: VideoCanvasNode) => {
    if (downloading || !node.clips?.length) return
    setDownloading(true)
    try {
      const result = await designCall<{ source: string }>('canvas_export_video_gif', { sessionId, nodeId: node.id })
      const agent = await connect()
      const blobUrl = URL.createObjectURL(await clientFiles.readBlob(agent, { sessionId, path: `${designPath}/${result.source}` }))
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
      const original = await clientFiles.readBlob(agent, { sessionId, path: `${designPath}/${node.source}` })
      const blob = node.audioTracks?.length
        ? await (await import('./video-audio-export')).exportVideoWithAudio(sessionId, designPath, node, original)
        : hasColorGrading(node.colorGrading) || Boolean(node.subtitles?.length)
        ? await (await import('./color-grading-export')).exportColorGradedVideo(original, node)
        : original
      const blobUrl = URL.createObjectURL(blob)
      const extension = blob.type === 'video/webm' ? 'webm' : blob.type === 'video/mp4' ? 'mp4' : node.source.match(/\.([a-z0-9]{2,8})(?:[?#]|$)/i)?.[1]?.toLowerCase() ?? 'mp4'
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
  const slideNodes = () => document?.nodes.filter((node): node is HtmlCanvasNode => node.type === 'html' && node.slideIndex !== undefined && !node.hidden) ?? []
  const previewDelivery = async () => {
    if (downloading || pptxRepair.current || !deckMode) return
    if (agentRunning) {
      toast.warning('PPT 设计任务仍在执行中，请等待任务结束后再预览。当前已生成的页面可在画布中查看。')
      return
    }
    if (slideNodes().some(node => node.draft)) {
      toast.warning('还有页面尚未完成，暂时无法生成 PPT 预览。请先继续完成设计任务，已生成的页面可在画布中查看。')
      return
    }
    setDownloading(true)
    setDeliveryBusy(true)
    setPptxProgress(null)
    try {
      await exportSlideDeck({ sessionId, designPath, nodes: slideNodes(), title: document?.title, mode: 'editable', saveDialog: false, reuseExisting: true, onProgress: setPptxProgress })
      if (committedSessionId.current !== sessionId) return
      onOpenDeliveryPreview?.(DELIVERY_PPTX)
    } catch (error) { if (committedSessionId.current === sessionId) notifyError(new Error(pptxExportError(error)), '无法打开交付预览') }
    finally { setDownloading(false); setDeliveryBusy(false); setPptxProgress(null) }
  }
  const repairPptxLayout = async () => {
    if (downloading || pptxRepair.current || !deckMode || textWorkflowDisabled || agentRunning || !onPptxRepairBatch) return
    const controller = new AbortController()
    pptxRepair.current = controller
    setRepairingPptx(true)
    setPptxRepairStatus(null)
    try {
      await repairSlideLayout({
        signal: controller.signal,
        validate: async () => {
          const result = await exportSlideDeck({ sessionId, designPath, nodes: slideNodes(), title: document?.title, mode: 'editable', saveDialog: false })
          if (!result.validation) throw new Error('pptx_layout_validation_unavailable')
          return result.validation
        },
        repairBatch: onPptxRepairBatch,
        onStatus: (message, kind) => {
          if (controller.signal.aborted || committedSessionId.current !== sessionId) return
          if (kind === 'progress') setPptxRepairStatus(message)
          else toast[kind](message)
        },
      })
    } catch (error) {
      if (!controller.signal.aborted && committedSessionId.current === sessionId) notifyError(new Error(pptxExportError(error)), '排版校对已停止')
    } finally {
      if (pptxRepair.current === controller) { pptxRepair.current = null; setRepairingPptx(false); setPptxRepairStatus(null) }
    }
  }
  const downloadPptx = async (mode: PptxExportMode) => {
    if (downloading || pptxRepair.current || !deckMode) return
    setDownloading(true)
    setPptxProgress(null)
    try {
      if (mode === 'editable') {
        setPptxProgress({ phase: 'saving', completed: 0, total: 0 })
        const result = await downloadSlideDeck({ sessionId, title: document?.title })
        if (committedSessionId.current !== sessionId) return
        if (result.saved) toast.success('已保存当前 PPTX')
      } else {
        const result = await exportSlideDeck({ sessionId, designPath, nodes: slideNodes(), title: document?.title, mode, onProgress: setPptxProgress })
        toast.success(result.saved ? `已导出 ${result.slideCount} 页 PPTX（不可编辑版）` : `已生成 ${result.slideCount} 页 PPTX（不可编辑版），保存在工作区的 presentation.pptx`)
      }
    } catch (error) { if (committedSessionId.current === sessionId) notifyError(new Error(mode === 'editable' ? pptxDownloadError(error) : pptxExportError(error)), mode === 'editable' ? '保存 PPTX 失败' : '导出 PPTX 失败') }
    finally { setDownloading(false); setPptxProgress(null) }
  }
  const requestComposition = async (primaryNodeId: string) => {
    if (requestingComposition || !onComposeSelection || selection.nodeIds.some(id => isNodeLocked(document?.nodes.find(node => node.id === id)))) return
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
  const applyCropRatio = (ratio: CropRatio) => {
    if (!selectedCanvasImage) return
    setCropRatio(ratio)
    if (ratio === '适应（原始）') {
      setCropDraft({ x: 0, y: 0, width: 1, height: 1 })
      return
    }
    setCropDraft(fitCrop(cropDraft, cropDraft.width, cropDraft.height, cropRatios[ratio] * selectedCanvasImage.height / selectedCanvasImage.width))
  }

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (viewport.current?.closest('[hidden]')) return
      const activeTool = viewport.current?.closest<HTMLElement>('.workbench-grid')?.dataset.activeTool
      if (activeTool && activeTool !== 'canvas') return
      const target = event.target instanceof Element ? event.target : null
      if (event.defaultPrevented || target?.closest('.workbench-pane-header, .workbench-layout-toolbar, .workbench-resize, .workbench-tool-buttons')) return
      if (groupMove) { if (event.key === 'Escape') { event.preventDefault(); if (!groupMoveBusy) setGroupMove(undefined) } return }
      if (event.key === 'Escape' && interactionRef.current?.kind === 'move') { event.preventDefault(); releaseGesture(interactionRef.current.pointerId); return }
      if (groupDelete) { if (event.key === 'Escape') { event.preventDefault(); setGroupDelete(undefined) } return }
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
      if (coloringVideoId || subtitleDraft) return
      const typing = Boolean(target?.closest('input, textarea, select, [contenteditable="true"], [role="slider"]'))
      if (!typing && (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (tool === 'pen' && !event.shiftKey && penAnchors.length) { undoPenAnchor(); return }
        setMarkupDraftEpoch(value => value + 1)
        void (event.shiftKey ? redo(sessionId) : undo(sessionId))
        return
      }
      if (!typing && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'y') {
        event.preventDefault()
        setMarkupDraftEpoch(value => value + 1)
        void redo(sessionId)
        return
      }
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
      // 聚焦到按钮/按钮语义的控件时不触发画布快捷键：分组卡片标题是 <strong role="button">，删掉选择会让改名用户误删容器。
      if (typing || target?.closest('button, [role="button"]')) return
      if (!event.metaKey && !event.ctrlKey && !event.altKey && (event.key === '+' || event.key === '=' || event.key === '-' || event.key === '_')) {
        event.preventDefault()
        const bounds = viewport.current?.getBoundingClientRect()
        if (bounds) zoomByRef.current(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2, event.key === '-' || event.key === '_' ? 1 / 1.25 : 1.25)
        return
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && tool === 'pen' && penAnchors.length) { event.preventDefault(); undoPenAnchor(); return }
      if ((event.key === 'Delete' || event.key === 'Backspace') && tool === 'markup') {
        event.preventDefault()
        if (markupSelectionId && selectedImage?.markups?.some(mark => mark.id === markupSelectionId)) {
          const markups = selectedImage.markups.filter(mark => mark.id !== markupSelectionId)
          setMarkupSelectionId(null)
          void apply(sessionId, { type: 'node.update', nodeId: selectedImage.id, patch: { type: 'image', markups: markups.length ? markups : null } })
        }
        return
      }
      const selectedNodesForDelete = scopeNodes.filter(node => selection.nodeIds.includes(node.id))
      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedNodesForDelete.length && selectedNodesForDelete.every(node => !node.locked)) { event.preventDefault(); void deleteNodes(selectedNodesForDelete); return }
      const next = ({ v: 'select', h: 'hand', c: 'crop', p: 'pen', e: 'erase', m: 'markup' } as const)[event.key.toLowerCase() as 'v' | 'h' | 'c' | 'p' | 'e' | 'm']
      if (next) {
        if (next === 'erase' && selectedImage && isGifImage(selectedImage)) return
        if (next === 'markup' && !selectedImage) return
        setTool(next)
        if (next === 'hand') { setEditingNodeId(undefined); setEditingHtmlId(undefined) }
      }
      if (event.key === 'Escape' && activeGroupId && !editingHtmlId && !textEditingId && !editingNodeId && !selection.nodeIds.length) { event.preventDefault(); leaveGroup(); return }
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
  }, [activeGroupId, apply, coloringVideoId, subtitleDraft, compositionMode, containerMenu, cropImage, cropDraft, deleteNodes, document, editingHtmlId, editingNodeId, groupDelete, groupMove, groupMoveBusy, leaveGroup, markupSelectionId, nodeContextMenu, penAnchors.length, penCutoutImage, redo, renamingNode, scopeNodes, select, selectedImage, selection.nodeIds, sessionId, sliceImage, textEditingId, tool, undo, undoPenAnchor])

  const worldPoint = (event: Pick<ReactPointerEvent, 'clientX' | 'clientY'>, view = { offset, scale }): Point => {
    const bounds = viewport.current?.getBoundingClientRect()
    return { x: (event.clientX - (bounds?.left ?? 0) - view.offset.x) / view.scale, y: (event.clientY - (bounds?.top ?? 0) - view.offset.y) / view.scale }
  }
  const viewCenter = (): Point => {
    const bounds = viewport.current?.getBoundingClientRect()
    return bounds ? { x: (bounds.width / 2 - offset.x) / scale, y: (bounds.height / 2 - offset.y) / scale } : { x: 80, y: 80 }
  }
  const blankContainerInput = (kind: BlankContainerKind, origin: Point) => {
    const bounds = viewport.current?.getBoundingClientRect()
    if (!bounds) return { ...origin, width: 1, height: 1 }
    const type = kind === 'slide' ? 'html' : kind === 'video-project' || kind === 'audio-project' ? 'media-project' : kind
    const longEdge = useDesignCanvas.getState().documents[sessionId]?.containerLongEdges?.[type]
    return blankContainerPlacement({ kind, origin, viewport: bounds, offset, scale, longEdge })
  }
  const importDataUrl = async (name: string, dataUrl: string, origin: Point) => {
    if (!/^data:image\/(png|jpeg|webp|gif);base64,/i.test(dataUrl)) throw new Error('仅支持 PNG、JPG、WebP、GIF 图片')
    await useDesignCanvas.getState().importImage(sessionId, { ...scopeInput, name, dataUrl, x: origin.x, y: origin.y })
  }
  const commitSequenceImages = async (nodeId: string, images: ImageSequenceInput[]) => {
    const node = useDesignCanvas.getState().documents[sessionId]?.nodes.find(item => item.id === nodeId)
    if (!node || node.type !== 'video') return
    const reason = imageSequenceTargetReason(node, isNodeLocked(node))
    if (reason) { toast.info(reason); return }
    importing.current = true; setImportBusy(true)
    try {
      await useDesignCanvas.getState().appendVideoImages(sessionId, { nodeId, images })
      if (committedSessionId.current !== sessionId) return
      setSequenceDrop(undefined)
      toast.success('已添加到图片序列，原图保持不变')
      if (!node.clips?.length && beginVideoEditor('timeline')) setTimelineVideoId(nodeId)
    } catch (error) { notifyError(error, '添加图片序列失败；请检查总帧数（最多 120 帧）及图片大小') }
    finally { importing.current = false; setImportBusy(false) }
  }
  const queueSequenceImages = async (nodeId: string, images: ImageSequenceInput[], hasGif: boolean) => {
    if (sequenceDrop) { toast.info('请先确认或取消当前 GIF 添加'); return }
    if (hasGif) setSequenceDrop({ nodeId, images })
    else await commitSequenceImages(nodeId, images)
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
            const { durationMs } = await readVideoMetadata(file)
            await withCanvasMediaFile('canvas_append_media_project', sessionId, file, file.type, new AbortController().signal, uploadId => useDesignCanvas.getState().appendMediaProject(sessionId, { nodeId: node.id, kind: 'video', name: file.name, uploadId, durationMs }))
          } else if (canonicalAudioMime(file)) {
            if (file.size > 30 * 1024 * 1024) throw new Error('每段音频不能超过 30 MB')
            const mimeType = canonicalAudioMime(file)!
            const durationMs = await readAudioDuration(file)
            await withCanvasMediaFile('canvas_append_media_project', sessionId, file, mimeType, new AbortController().signal, uploadId => useDesignCanvas.getState().appendMediaProject(sessionId, { nodeId: node.id, kind: 'audio', name: file.name, uploadId, durationMs }))
          } else throw new Error(node.projectKind === 'video' ? '视频工程仅支持 MP4、WebM、MP3、WAV、M4A' : '音频工程仅支持 MP3、WAV、M4A')
          appended++
        } catch (error) { notifyError(error, `添加 ${file.name} 失败`) }
      }
      if (appended) toast.success(`已添加 ${appended} 个片段到${node.projectKind === 'video' ? '视频' : '音频'}工程`)
    } finally { importing.current = false; setImportBusy(false) }
  }
  const importLocalFiles = async (files: File[], origin: Point) => {
    if (!files.length || importing.current) return
    if (files.length > 20) { toast.error('一次最多导入 20 个媒体文件'); return }
    importing.current = true; setImportBusy(true)
    let imported = 0
    try {
      for (const [index, file] of files.entries()) {
        try {
          const position = { x: origin.x + index * 32, y: origin.y + index * 32 }
          if (['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
            requireDesignTool('canvas_import_image')
            if (file.size > 10 * 1024 * 1024) throw new Error('每张图片不能超过 10 MB')
            const dataUrl = await readFileDataUrl(file)
            await importDataUrl(file.name, dataUrl, position)
          } else if (['video/mp4', 'video/webm'].includes(file.type)) {
            requireDesignTool('canvas_import_video')
            if (file.size > 30 * 1024 * 1024) throw new Error('每段视频不能超过 30 MB')
            const { width, height, durationMs } = await readVideoMetadata(file)
            await withCanvasMediaFile('canvas_import_video', sessionId, file, file.type, new AbortController().signal, uploadId => useDesignCanvas.getState().importVideo(sessionId, { ...scopeInput, name: file.name, uploadId, ...position, width, height, durationMs }))
          } else if (canonicalAudioMime(file)) {
            requireDesignTool('canvas_import_audio')
            if (file.size > 30 * 1024 * 1024) throw new Error('每段音频不能超过 30 MB')
            const mimeType = canonicalAudioMime(file)!
            const durationMs = await readAudioDuration(file)
            await withCanvasMediaFile('canvas_import_audio', sessionId, file, mimeType, new AbortController().signal, uploadId => useDesignCanvas.getState().importAudio(sessionId, { ...scopeInput, name: file.name, uploadId, ...position, durationMs }))
          } else throw new Error('仅支持 PNG、JPG、WebP、GIF 图片，MP4、WebM 视频及 MP3、WAV、M4A 音频')
          imported++
        } catch (error) { notifyError(error, `导入 ${file.name} 失败`) }
      }
      if (imported) toast.success(`已导入 ${imported} 个媒体文件`)
    } finally { importing.current = false; setImportBusy(false) }
  }
  const openTextEditor = (node: TextCanvasNode, event: ReactMouseEvent) => {
    if (isNodeLocked(node) || tool !== 'select' || spacePanRef.current || zoomHoldRef.current || compositionMode || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return
    event.preventDefault(); event.stopPropagation()
    select(sessionId, [node.id], node.id); setTextEditingId(node.id)
  }
  const openContainerMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('[data-canvas-node], button, input, textarea, select, iframe, [contenteditable], [role="menu"], [role="toolbar"], .is-html-editing')) return
    // Pointer capture can retarget dblclick to the viewport even when both clicks hit a node.
    const point = worldPoint(event)
    const hit = [...nodes].reverse().sort((a, b) => b.zIndex - a.zIndex).find(node => {
      if (node.hidden) return false
      const angle = (node.type === 'image' ? node.rotation ?? 0 : 0) * Math.PI / 180
      const dx = point.x - node.x - node.width / 2, dy = point.y - node.y - node.height / 2
      return Math.abs(dx * Math.cos(angle) + dy * Math.sin(angle)) <= node.width / 2
        && Math.abs(-dx * Math.sin(angle) + dy * Math.cos(angle)) <= node.height / 2
    })
    if (hit) { if (hit.type === 'text') openTextEditor(hit, event); return }
    event.preventDefault()
    event.stopPropagation()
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
      await useDesignCanvas.getState().createImage(sessionId, { ...input, ...scopeInput })
      toast.success('已创建图片容器')
    } catch (error) { notifyError(error, '创建图片容器失败') }
  }
  const createVideoContainer = async () => {
    if (!containerMenu) return
    const input = blankContainerInput('video', containerMenu.origin)
    setContainerMenu(undefined)
    try {
      await useDesignCanvas.getState().createVideo(sessionId, { ...input, ...scopeInput })
      toast.success('已创建视频容器')
    } catch (error) { notifyError(error, '创建视频容器失败') }
  }
  const createTextContainer = async () => {
    if (!containerMenu) return
    const input = blankContainerInput('text', containerMenu.origin)
    setContainerMenu(undefined)
    try {
      const nodeId = await useDesignCanvas.getState().createText(sessionId, { ...input, ...scopeInput, fontSize: Math.min(500, 14 / Math.max(scale, 0.01)) })
      if (nodeId) setEditingNodeId(nodeId)
      toast.success('已创建文本容器')
    } catch (error) { notifyError(error, '创建文本容器失败') }
  }
  const createMediaProjectContainer = async (projectKind: 'video' | 'audio') => {
    if (!containerMenu) return
    const input = blankContainerInput(projectKind === 'video' ? 'video-project' : 'audio-project', containerMenu.origin)
    setContainerMenu(undefined)
    try {
      await useDesignCanvas.getState().createMediaProject(sessionId, { ...input, ...scopeInput, projectKind })
      toast.success(`已创建${projectKind === 'video' ? '视频' : '音频'}工程`)
    } catch (error) { notifyError(error, `创建${projectKind === 'video' ? '视频' : '音频'}工程失败`) }
  }
  const createHtmlContainer = async () => {
    if (!containerMenu) return
    const input = blankContainerInput(deckMode ? 'slide' : 'html', containerMenu.origin)
    setContainerMenu(undefined)
    try {
      await useDesignCanvas.getState().createHtml(sessionId, { ...input, ...scopeInput })
      toast.success('已创建 HTML 容器')
    } catch (error) { notifyError(error, '创建 HTML 容器失败') }
  }
  const placeAsset = async (path: string, name: string) => {
    if (importing.current) return
    importing.current = true; setImportBusy(true)
    try {
      const agent = await connect()
      const preview = await clientFiles.preview(agent, { sessionId, path })
      if (preview.kind !== 'image' || !preview.imageUrl) throw new Error('仅支持 PNG、JPG、WebP、GIF 图片')
      await importDataUrl(name, preview.imageUrl, viewCenter())
      toast.success('已添加到画布')
    } catch (error) { notifyError(error, `导入 ${name} 失败`) }
    finally { importing.current = false; setImportBusy(false) }
  }
  const toggleAssetPanel = (mode: AssetPanelMode) => setAssetPanel(current => current === mode ? null : mode)
  const dropImages = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault(); event.stopPropagation(); setDropActive(false); setExternalSequenceTarget(undefined)
    if (importing.current) return
    const origin = worldPoint(event)
    const targetId = (event.target as HTMLElement).closest<HTMLElement>('[data-canvas-node]')?.dataset.canvasNode
    const targetVideo = nodes.find((node): node is VideoCanvasNode => node.id === targetId && node.type === 'video')
    const targetProject = nodes.find((node): node is MediaProjectCanvasNode => node.id === targetId && node.type === 'media-project')
    try {
      if (targetVideo) requireDesignTool('canvas_append_video_images')
      if (targetProject) requireDesignTool('canvas_append_media_project')
    } catch (error) { notifyError(error, '导入素材失败'); return }
    if (targetVideo) {
      const reason = imageSequenceTargetReason(targetVideo, isNodeLocked(targetVideo))
      if (reason) { toast.info(reason); return }
    } else if (isNodeLocked(targetProject)) { toast.info('目标容器正在处理或已锁定，请稍后添加素材'); return }
    const workspaceImage = parseWorkspaceImageDrag(event.dataTransfer.getData(WORKSPACE_IMAGE_DRAG_TYPE))
    if (workspaceImage) {
      if (workspaceImage.sessionId !== sessionId) { toast.error('只能拖入当前会话的图片'); return }
      importing.current = true; setImportBusy(true)
      try {
        const agent = await connect()
        const preview = await clientFiles.preview(agent, { sessionId, path: workspaceImage.path })
        if (preview.kind !== 'image' || !preview.imageUrl) throw new Error('仅支持 PNG、JPG、WebP、GIF 图片')
        if (committedSessionId.current !== sessionId) return
        if (targetVideo) {
          await queueSequenceImages(targetVideo.id, [{ name: workspaceImage.name, dataUrl: preview.imageUrl }], /\.gif$/i.test(workspaceImage.name) || /^data:image\/gif;/i.test(preview.imageUrl))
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
      try {
        if (files.some(file => !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type))) throw new Error('图片序列仅支持 PNG、JPG、WebP、GIF 图片')
        if (files.some(file => file.size > 10 * 1024 * 1024)) throw new Error('每张图片不能超过 10 MB')
        if (files.reduce((sum, file) => sum + file.size, 0) > 14 * 1024 * 1024) throw new Error('单次添加图片的总大小不能超过 14 MB，请分批添加')
        const images: ImageSequenceInput[] = []
        for (const file of [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) images.push({ name: file.name, dataUrl: await readFileDataUrl(file) })
        if (committedSessionId.current === sessionId) await queueSequenceImages(targetVideo.id, images, files.some(file => file.type === 'image/gif'))
      } catch (error) { notifyError(error, '添加图片序列失败') }
      finally { importing.current = false; setImportBusy(false) }
      return
    }
    await importLocalFiles(files, origin)
  }
  const zoomAt = (clientX: number, clientY: number, factor: number) => {
    const bounds = viewport.current?.getBoundingClientRect(); if (!bounds) return
    cancelViewAnimation()
    const next = clamp(scale * factor, Math.min(0.01, scale), 4), cursor = { x: clientX - bounds.left, y: clientY - bounds.top }, world = { x: (cursor.x - offset.x) / scale, y: (cursor.y - offset.y) / scale }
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
    if (node && isNodeLocked(node) && actualKind !== 'pan') {
      select(sessionId, [node.id], node.id)
      return
    }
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
    if (actualKind === 'move' && (document?.nodes ?? []).some(candidate => moveNodeIds.includes(candidate.id) && isNodeLocked(candidate))) return
    const moveMembers = actualKind === 'move' ? (document?.nodes ?? []).filter(candidate => moveNodeIds.includes(candidate.id) && !isNodeLocked(candidate)).map(candidate => ({ id: candidate.id, x: candidate.x, y: candidate.y })) : undefined
    const movingSelection = (moveMembers?.length ?? 0) > 1
    const fromLabel = event.target instanceof Element && Boolean(event.target.closest('.design-canvas-node-label'))
    // A press on an HTML page may be a click into content edit or a drag of the container.
    // Do not enter edit or start moving until the pointer actually travels.
    const htmlBodyPress = Boolean(node?.type === 'html' && actualKind === 'move' && activeTool !== 'hand' && !fromLabel)
    const groupBodyPress = Boolean(node?.type === 'group' && actualKind === 'move' && !fromLabel)
    const gestureKind = groupBodyPress ? 'group-press' : htmlBodyPress ? 'html-press' : actualKind
    if (node && actualKind !== 'pan' && activeTool !== 'hand' && !htmlBodyPress) {
      if (movingSelection) { setEditingNodeId(undefined); setEditingHtmlId(undefined) }
      else beginEditing(node)
    } else if (!node && actualKind === 'marquee' && !additive) select(sessionId)
    if (htmlBodyPress && node && !movingSelection) select(sessionId, [node.id], node.id)
    // Capture on the stable viewport rather than the node: the node is re-rendered
    // on every move while showing the live preview.
    viewport.current?.setPointerCapture(event.pointerId)
    if (actualKind === 'erase' && node?.type === 'image') updateEraseDraft({ points: [imagePoint(node, point)], size: eraseSize })
    setPointer(gestureKind === 'pan' || gestureKind === 'html-press' || gestureKind === 'group-press' ? null : point)
    const origin = actualKind === 'pan' ? offset
      : actualKind === 'move' ? { x: node!.x, y: node!.y }
        : actualKind === 'rotate' ? { x: node!.type === 'image' ? node!.rotation ?? 0 : 0, y: angleFromCenter(node!, point) }
          : actualKind === 'marquee' ? point
            : { x: node!.width, y: node!.height }
    const nextInteraction: Interaction = { kind: gestureKind, pointerId: event.pointerId, start: point, origin, node, moveMembers, selectionBase, clientStart: htmlBodyPress || groupBodyPress ? { x: event.clientX, y: event.clientY } : undefined, viewStart: gestureKind === 'resize' ? { offset, scale } : undefined }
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
    if (['move', 'resize', 'rotate'].includes(current.kind)) setZoomMode('custom')
    // pointerup inside the editing iframe never reaches the viewport. Commit the last
    // observed drag point rather than dropping the live preview or using a later hover point.
    if (event.buttons === 0) {
      if (current.lastClient && ['move', 'resize', 'rotate'].includes(current.kind)) finishRef.current({ pointerId: event.pointerId, clientX: current.lastClient.x, clientY: current.lastClient.y })
      else releaseGesture(event.pointerId)
      return
    }
    const tracked = { ...current, lastClient: { x: event.clientX, y: event.clientY } }
    interactionRef.current = tracked
    if (current.kind === 'html-press' || current.kind === 'group-press') {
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
    const point = worldPoint(event, current.kind === 'resize' ? current.viewStart : undefined)
    if (current.kind === 'erase' && current.node?.type === 'image') {
      const draft = eraseDraftRef.current
      const next = imagePoint(current.node, point), previous = draft?.points.at(-1)
      const selectedPoints = eraseStrokes.reduce((total, stroke) => total + stroke.points.length, 0)
      if (draft && (!previous || selectedPoints + draft.points.length < 512 && Math.hypot((next.x - previous.x) * current.node.width, (next.y - previous.y) * current.node.height) >= 2 / scale)) updateEraseDraft({ ...draft, points: [...draft.points, next] })
      setEraseCursor({ nodeId: current.node.id, point: next })
    }
    setPointer(point)
  }
  const dropSequenceAt = (current: Interaction, point: Point) => {
    if (current.kind !== 'move' || !current.node || Math.hypot(point.x - current.start.x, point.y - current.start.y) * scale < 4) return
    const element = viewport.current
    const x = offset.x + point.x * scale, y = offset.y + point.y * scale
    if (!element || x < 0 || y < 0 || x > element.clientWidth || y > element.clientHeight) return
    const memberIds = current.moveMembers?.length ? current.moveMembers.map(member => member.id) : [current.node.id]
    return imageSequenceDropTarget(useDesignCanvas.getState().documents[sessionId]?.nodes ?? [], memberIds, point, activeGroupId)
  }
  const dropMediaProjectAt = (current: Interaction, point: Point) => {
    if (current.kind !== 'move' || !current.node || Math.hypot(point.x - current.start.x, point.y - current.start.y) * scale < 4) return
    const element = viewport.current
    const x = offset.x + point.x * scale, y = offset.y + point.y * scale
    if (!element || x < 0 || y < 0 || x > element.clientWidth || y > element.clientHeight) return
    const memberIds = current.moveMembers?.length ? current.moveMembers.map(member => member.id) : [current.node.id]
    return canvasMediaProjectDropTarget(useDesignCanvas.getState().documents[sessionId]?.nodes ?? [], memberIds, point, isNodeLocked, activeGroupId)
  }
  const dropGroupAt = (current: Interaction, point: Point) => {
    if (activeGroupId || current.kind !== 'move' || !current.node || Math.hypot(point.x - current.start.x, point.y - current.start.y) * scale < 4) return
    const element = viewport.current
    const x = offset.x + point.x * scale, y = offset.y + point.y * scale
    if (!element || x < 0 || y < 0 || x > element.clientWidth || y > element.clientHeight) return
    const memberIds = current.moveMembers?.length ? current.moveMembers.map(member => member.id) : [current.node.id]
    return canvasGroupDropTarget(useDesignCanvas.getState().documents[sessionId]?.nodes ?? [], memberIds, point, isNodeLocked)
  }
  const groupLeaveZone = (): CanvasRect | undefined => {
    const element = viewport.current, nav = breadcrumb.current
    if (!activeGroupId || !element || !nav) return
    const bounds = nav.getBoundingClientRect(), frame = element.getBoundingClientRect()
    if (!bounds.width || !bounds.height) return
    const padding = 10 / scale
    return { x: (bounds.left - frame.left - offset.x) / scale - padding, y: (bounds.top - frame.top - offset.y) / scale - padding, width: bounds.width / scale + padding * 2, height: bounds.height / scale + padding * 2 }
  }
  const dropLeaveAt = (current: Interaction, point: Point) => {
    if (current.kind !== 'move' || !current.node || !activeGroupId || Math.hypot(point.x - current.start.x, point.y - current.start.y) * scale < 4) return
    const memberIds = current.moveMembers?.length ? current.moveMembers.map(member => member.id) : [current.node.id]
    return canvasGroupLeaveTarget(useDesignCanvas.getState().documents[sessionId]?.nodes ?? [], memberIds, activeGroupId, point, groupLeaveZone(), isNodeLocked)
  }
  const moveIntoGroup = async (nodeIds: string[], groupId: string) => {
    const current = useDesignCanvas.getState().documents[sessionId]?.nodes ?? []
    const target = current.find(node => node.id === groupId && node.type === 'group')
    const members = nodeIds.map(id => current.find(node => node.id === id))
    if (!target || isNodeLocked(target) || members.some(node => !node || isNodeLocked(node) || node.groupId && isNodeLocked(current.find(group => group.id === node.groupId)))) throw new Error('canvas_node_busy')
    await apply(sessionId, moveCanvasNodesToGroup(current, nodeIds, groupId))
    if (committedSessionId.current !== sessionId) return
    const selectedIds = useDesignCanvas.getState().selected[sessionId]?.nodeIds ?? []
    if (selectedIds.length === nodeIds.length && selectedIds.every(id => nodeIds.includes(id))) {
      select(sessionId, activeGroupId ? [] : [groupId], activeGroupId ? undefined : groupId)
      setEditingNodeId(undefined); setEditingHtmlId(undefined)
    }
    toast.success(`已移入「${target.title || '未命名分组'}」`)
  }
  const leaveGroupNodes = async (nodeIds: string[], groupId: string) => {
    const current = useDesignCanvas.getState().documents[sessionId]?.nodes ?? []
    const group = current.find(node => node.id === groupId && node.type === 'group')
    const members = nodeIds.map(id => current.find(node => node.id === id))
    if (!group || isNodeLocked(group) || members.some(node => !node || isNodeLocked(node))) throw new Error('canvas_node_busy')
    await apply(sessionId, removeCanvasNodesFromGroup(current, nodeIds, groupId))
    if (committedSessionId.current !== sessionId) return
    // 移出的容器已经不在当前层级，选中状态必须清掉，否则会停留在不可见的层级上
    select(sessionId)
    setEditingNodeId(undefined); setEditingHtmlId(undefined)
    toast.success(`已移出「${group.title || '未命名分组'}」到主画布`)
  }
  const finish = (event: Pick<ReactPointerEvent, 'pointerId' | 'clientX' | 'clientY'> & { type?: string }) => {
    const current = interactionRef.current
    if (!current || current.pointerId !== event.pointerId) return
    interactionRef.current = null
    if (viewport.current?.hasPointerCapture(event.pointerId)) viewport.current.releasePointerCapture(event.pointerId)
    const point = current.kind === 'pan' ? null : worldPoint(event, current.kind === 'resize' ? current.viewStart : undefined), preview = current.node && point ? effectiveNode(current.node, current, point) : undefined
    setInteraction(null); setPointer(null)
    if (current.kind === 'group-press') return
    if (current.kind === 'html-press') {
      if (current.node?.type === 'html' && editingHtmlId === current.node.id && current.node.slideIndex !== undefined) forwardSlideClick(current.node.id, event.clientX, event.clientY)
      else if (current.node) beginEditing(current.node)
      return
    }
    if (current.kind === 'marquee' && point) {
      const left = Math.min(current.start.x, point.x), top = Math.min(current.start.y, point.y)
      const right = Math.max(current.start.x, point.x), bottom = Math.max(current.start.y, point.y)
      const hits = nodes.filter(node => !node.hidden && node.x < right && node.x + node.width > left && node.y < bottom && node.y + node.height > top).map(node => node.id)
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
    const latestNodes = useDesignCanvas.getState().documents[sessionId]?.nodes ?? []
    if ([current.node?.id, ...(current.moveMembers?.map(member => member.id) ?? [])].some(id => id && (!latestNodes.some(node => node.id === id) || isNodeLocked(latestNodes.find(node => node.id === id))))) return
    if (current.kind === 'move') {
      const dx = point.x - current.start.x, dy = point.y - current.start.y
      const members = current.moveMembers?.length ? current.moveMembers : [{ id: preview.id, x: current.origin.x, y: current.origin.y }]
      // pointercancel 是浏览器接管手势：并入序列/工程的落点整体作废（既不并入也不把容器留在半路），
      // 分组入组与空地移动则按最后一次有效位置提交，既不回弹也不采用中断坐标。
      const cancelled = event.type === 'pointercancel'
      const sequence = dropSequenceAt(current, point)
      const project = sequence ? undefined : dropMediaProjectAt(current, point)
      if (cancelled && (sequence || project)) return
      if (sequence) {
        const reason = imageSequenceTargetReason(sequence, isNodeLocked(sequence))
        if (reason) { toast.info(reason); return }
        if (importing.current) { toast.info('图片正在添加，请稍后重试'); return }
        const images = sortSequenceImages(members.map(member => latestNodes.find(node => node.id === member.id) as ImageCanvasNode))
        void queueSequenceImages(sequence.id, images.map(image => ({ imageNodeId: image.id })), images.some(isGifImage))
        return
      }
      if (project) {
        let tracks = project.tracks
        for (const member of members) {
          const source = projectSourceFromNode(latestNodes.find(node => node.id === member.id)!)
          if (source) tracks = appendProjectSource(tracks, source, undefined, { separateVideoTrack: true })
        }
        void apply(sessionId, { type: 'node.update', nodeId: project.id, patch: { type: 'media-project', tracks, durationMs: mediaProjectDuration(tracks) } }).then(() => toast.success(`已添加 ${members.length} 个素材到${project.projectKind === 'video' ? '视频' : '音频'}工程`)).catch(error => notifyError(error, '添加工程素材失败'))
        return
      }
      const target = cancelled ? undefined : dropGroupAt(current, point)
      if (target) {
        void moveIntoGroup(members.map(member => member.id), target.id).catch(error => notifyError(error, '移入分组失败'))
        return
      }
      const leave = cancelled ? undefined : dropLeaveAt(current, point)
      if (leave) {
        void leaveGroupNodes(members.map(member => member.id), leave.id).catch(error => notifyError(error, '移出分组失败'))
        return
      }
      const operations: Exclude<CanvasOperation, { type: 'node.batch' }>[] = members.map(member => ({ type: 'node.move', nodeId: member.id, x: member.x + dx, y: member.y + dy }))
      void apply(sessionId, { type: 'node.batch', operations }).catch(error => notifyError(error, '更新图层容器失败'))
    }
    if (current.kind === 'resize') {
      void apply(sessionId, { type: 'node.batch', operations: [{ type: 'node.resize', nodeId: preview.id, width: preview.width, height: preview.height, userInitiated: event.type !== 'pointercancel' }] }).catch(error => notifyError(error, '更新图层容器失败'))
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
  const zoom = (event: WheelEvent) => {
    if (event.defaultPrevented || !canHandleCanvasWheel(event.target, event.currentTarget)) return
    event.preventDefault()
    cancelViewAnimation()
    if (event.ctrlKey || event.metaKey || zoomHoldRef.current) zoomAt(event.clientX, event.clientY, Math.exp(-event.deltaY * 0.002))
    else { setZoomMode('custom'); setOffset(current => ({ x: current.x - event.deltaX, y: current.y - event.deltaY })) }
  }
  const forwardSlideClick = (nodeId: string, clientX: number, clientY: number) => {
    const frame = viewport.current?.querySelector(`[data-canvas-node="${nodeId}"] iframe`)
    if (!(frame instanceof HTMLIFrameElement) || !frame.contentDocument) return
    const rect = frame.getBoundingClientRect()
    const point = iframeViewportPoint(frame, rect, clientX, clientY)
    const target = frame.contentDocument.elementFromPoint(point.x, point.y)
    target?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y }))
  }
  const imagePointerDown = (event: ReactPointerEvent, node: CanvasNode) => {
    if (tool === 'grid' || tool === 'pen' || tool === 'markup') { event.stopPropagation(); return }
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
  const commitMarkups = (node: ImageCanvasNode, markups: ImageCanvasNode['markups'], selectId?: string | null) => {
    if (isNodeLocked(node) || processing?.[node.id]) return
    if (selectId !== undefined) setMarkupSelectionId(selectId)
    void apply(sessionId, { type: 'node.update', nodeId: node.id, patch: { type: 'image', markups: markups?.length ? markups : null } }).catch(error => notifyError(error, '标注没有保存'))
  }
  const selectMarkup = (node: ImageCanvasNode, id: string | null) => {
    setMarkupSelectionId(id)
    const mark = node.markups?.find(item => item.id === id)
    if (!mark) return
    setMarkupColor(mark.color)
    const nextSize = Math.round(markupSizePx(mark, node.width, node.height))
    if (mark.kind === 'text') setMarkupTextSize(nextSize)
    else setMarkupStrokeSize(nextSize)
  }
  const nodes = useMemo(() => scopeNodes.map(node => effectiveNode(node, interaction, pointer)).filter(node => !node.hidden && !(node.type === 'html' && node.draft && node.slideIndex !== undefined)), [scopeNodes, interaction, pointer])
  const dropMediaProject = interaction && pointer ? dropMediaProjectAt(interaction, pointer) : undefined
  const dropSequence = interaction && pointer ? dropSequenceAt(interaction, pointer) : undefined
  const sequenceDropTarget = dropSequence ? { nodeId: dropSequence.id, reason: imageSequenceTargetReason(dropSequence, isNodeLocked(dropSequence)) } : externalSequenceTarget
  const dropGroup = !dropSequence && !dropMediaProject && interaction && pointer ? dropGroupAt(interaction, pointer) : undefined
  const leaveGroupDrop = interaction && pointer ? dropLeaveAt(interaction, pointer) : undefined
  // 拖动中的容器要压在其他容器之上，否则会被不透明的目标分组卡片遮住，看不到正在拖的对象
  const liftedZIndex = nodes.reduce((max, node) => Math.max(max, node.zIndex), -1) + 1
  const movingNodeIds = interaction?.kind === 'move' ? new Set([interaction.node?.id, ...(interaction.moveMembers ?? []).map(member => member.id)].filter(id => Boolean(id))) : undefined
  const navigationNodes = useMemo(() => scopeNodes.filter(node => !(node.type === 'html' && node.draft && node.slideIndex !== undefined) || agentRunning), [agentRunning, scopeNodes])
  const initialContent = useRef<{ sessionId: string; populated: boolean } | null>(null)
  useEffect(() => {
    // Wait for a loaded document: an existing scene must retain its saved manual view.
    if (!document) return
    const populated = navigationNodes.some(node => !node.hidden)
    const previous = initialContent.current
    if (!previous || previous.sessionId !== sessionId) {
      initialContent.current = { sessionId, populated }
      return
    }
    if (previous.populated || !populated) return
    previous.populated = true
    // Empty-canvas navigation cannot frame content that did not exist yet.
    if (agentRunning) setZoomMode('fit')
  }, [agentRunning, document, navigationNodes, sessionId])
  const minimapActiveNodeIds = useMemo(() => {
    const runningTasks = Object.values(splitting ?? {}).filter(task => task.status === 'running').map(task => task.nodeId)
    return new Set([
      ...(runningTasks.length ? runningTasks : Object.keys(processing ?? {})),
      ...Object.keys(generating ?? {}),
      ...Object.keys(localGenerating).filter(key => key.startsWith(`${sessionId}:`)).map(key => key.slice(sessionId.length + 1)),
      ...(activity?.tasks.map(task => task.nodeId) ?? []),
      ...Object.keys(agentProcessing ?? {}),
      ...(agentRunning ? navigationNodes.filter(node => node.type === 'html' && node.draft).map(node => node.id) : []),
    ])
  }, [activity, agentProcessing, agentRunning, generating, localGenerating, navigationNodes, processing, sessionId, splitting])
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
  const canCompose = selectedHtmlNodes.length === 1 && selectedImageNodes.length > 0 && selectedNodes.every(node => !isNodeLocked(node))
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
  const trimmingVideo = nodes.find((node): node is VideoCanvasNode => node.id === trimmingVideoId && node.type === 'video')
  const coloringVideo = nodes.find((node): node is VideoCanvasNode => node.id === coloringVideoId && node.type === 'video')
  const trimmingAudio = nodes.find((node): node is AudioCanvasNode => node.id === trimmingAudioId && node.type === 'audio')
  const timelineVideo = nodes.find((node): node is VideoCanvasNode => node.id === timelineVideoId && node.type === 'video')
  const frameVideo = nodes.find((node): node is VideoCanvasNode => node.id === frameVideoId && node.type === 'video')
  const audioVideo = nodes.find((node): node is VideoCanvasNode => node.id === audioVideoId && node.type === 'video')
  const previewVideo = nodes.find((node): node is VideoCanvasNode => node.id === previewVideoId && node.type === 'video')
  const watermarkingVideo = nodes.find((node): node is VideoCanvasNode => node.id === watermarkingVideoId && node.type === 'video')
  const subtitlingVideo = nodes.find((node): node is VideoCanvasNode => node.type === 'video' && node.id === subtitleDraft?.nodeId && node.source === subtitleDraft.source && subtitleDraft.sessionId === sessionId)
  const subtitleEditor: VideoSubtitleEditor | undefined = subtitleDraft && subtitlingVideo ? {
    subtitles: subtitleDraft.subtitles, selectedId: subtitleDraft.selectedId, disabled: subtitleSaving || isNodeLocked(subtitlingVideo),
    previewTiming: subtitleDraft.previewTiming,
    onPreview: previewTiming => setSubtitleDraft(current => current && current.previewTiming !== previewTiming ? { ...current, previewTiming } : current),
    onSelect: id => setSubtitleDraft(current => current ? { ...current, selectedId: id, previewTiming: false } : current),
    onChange: subtitles => setSubtitleDraft(current => current ? { ...current, subtitles } : current),
  } : undefined
  useEffect(() => {
    if (subtitleDraft && !subtitlingVideo && !subtitleSaving) setSubtitleDraft(undefined)
  }, [subtitleDraft, subtitlingVideo, subtitleSaving])
  const watermarkNodeResizing = interaction?.kind === 'resize' && interaction.node?.id === watermarkingVideo?.id
  useLayoutEffect(() => {
    if (!watermarkingVideo || viewportSize.width < 64 || viewportSize.height < 64) { watermarkCameraSession.current = ''; return }
    if (watermarkNodeResizing) { cancelViewAnimation(); return }
    const key = `${sessionId}:${watermarkingVideo.id}`
    const view = fitSideEditorView(nodeBounds(watermarkingVideo), viewportSize)
    if (watermarkCameraSession.current !== key) {
      animateViewToRef.current(view.offset, 460, view.scale)
      const frame = requestAnimationFrame(() => { watermarkCameraSession.current = key })
      return () => cancelAnimationFrame(frame)
    }
    updateView(view.offset, view.scale, 'custom')
  }, [watermarkingVideo?.id, watermarkingVideo?.width, watermarkingVideo?.height, watermarkNodeResizing, sessionId, viewportSize.width, viewportSize.height, cancelViewAnimation, updateView])
  const subtitleNodeResizing = interaction?.kind === 'resize' && interaction.node?.id === subtitlingVideo?.id
  useLayoutEffect(() => {
    if (!subtitlingVideo || viewportSize.width < 64 || viewportSize.height < 64) {
      subtitleCameraSession.current = null
      return
    }
    const session = `${sessionId}:${subtitlingVideo.id}`
    const cameraSession = { session, width: viewportSize.width, height: viewportSize.height }
    // 手动缩放期间及松手后都保留镜头，否则自动适配会抵消容器的视觉尺寸变化。
    if (subtitleNodeResizing) {
      subtitleCameraSession.current = cameraSession
      cancelViewAnimation()
      return
    }
    const previous = subtitleCameraSession.current
    const opening = previous?.session !== session
    if (!opening && previous?.width === viewportSize.width && previous.height === viewportSize.height) return
    const view = fitSubtitleEditorView(nodeBounds(subtitlingVideo), viewportSize)
    // 仅打开或视口变化时适配；会话标记延后一帧，避免开发环境重放布局效果时取消缓动。
    if (opening) {
      animateViewToRef.current(view.offset, 460, view.scale)
      const frame = requestAnimationFrame(() => { subtitleCameraSession.current = cameraSession })
      return () => cancelAnimationFrame(frame)
    }
    subtitleCameraSession.current = cameraSession
    updateView(view.offset, view.scale, 'custom')
  }, [subtitlingVideo?.id, subtitlingVideo?.width, subtitlingVideo?.height, subtitleNodeResizing, sessionId, viewportSize.width, viewportSize.height, updateView, cancelViewAnimation])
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
    if (operations.some(operation => 'nodeId' in operation && isNodeLocked(nodes.find(node => node.id === operation.nodeId)))) return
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
    if (operations.some(operation => 'nodeId' in operation && isNodeLocked(nodes.find(node => node.id === operation.nodeId)))) return
    if (operations.length) void apply(sessionId, { type: 'node.batch', operations }).catch(error => notifyError(error, '调整图层顺序失败'))
  }
  const animateViewTo = (targetOffset: Point, duration: number, targetScale = scale) => {
    const startOffset = offset
    const startScale = scale
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
    cancelViewAnimation()
    const generation = viewGeneration.current
    setZoomMode('custom')
    if (reduceMotion) {
      setOffset(targetOffset)
      setScale(targetScale)
      return
    }
    const startedAt = performance.now()
    const animate = (now: number) => {
      if (generation !== viewGeneration.current) return
      const progress = Math.min(1, (now - startedAt) / duration)
      const eased = progress * progress * progress * (progress * (progress * 6 - 15) + 10)
      setOffset({
        x: startOffset.x + (targetOffset.x - startOffset.x) * eased,
        y: startOffset.y + (targetOffset.y - startOffset.y) * eased,
      })
      setScale(startScale + (targetScale - startScale) * eased)
      if (generation !== viewGeneration.current) return
      if (progress < 1) viewAnimation.current = requestAnimationFrame(animate)
      else viewAnimation.current = null
    }
    viewAnimation.current = requestAnimationFrame(animate)
  }
  animateViewToRef.current = animateViewTo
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
  const focusFromMinimap = (node: CanvasNode, fitResult = false, selectResult = true) => {
    const element = viewport.current
    if (element && element.clientWidth >= 64 && element.clientHeight >= 64) {
      const size = { width: element.clientWidth, height: element.clientHeight }
      const targetScale = fitResult ? Math.min(1, fitView([nodeBounds(node)], size, { top: 72, bottom: 96, left: 24, right: 24 }).scale) : scale
      animateViewTo(centerRect(nodeBounds(node), size, targetScale, fitResult ? { top: 72, bottom: 96, left: 24, right: 24 } : {}), 560, targetScale)
    }
    if (!selectResult) return
    setCompositionMode(false)
    setTool('select')
    setEditingHtmlId(undefined)
    if (!isNodeLocked(node)) setEditingNodeId(node.id)
    select(sessionId, [node.id], node.id)
  }
  const locateCanvasResult = (resultId: string, fitResult = false, selectResult = true) => {
    const result = useDesignCanvas.getState().documents[sessionId]?.nodes.find(candidate => candidate.id === resultId && !candidate.hidden)
    if (!result) { toast.info('结果已被移除'); return }
    if (result.groupId !== activeGroupId) {
      if (!activeGroupId && result.groupId) parentGroupView.current = { sessionId, offset: { ...offset }, scale }
      setGroupLocation(result.groupId ? { sessionId, id: result.groupId } : undefined)
    }
    focusFromMinimap(result, fitResult, selectResult)
  }
  const beginVideoEditor = (keep: 'audio' | 'subtitle' | 'watermark' | 'color' | 'trim' | 'timeline' | 'frame' | 'preview') => {
    if (subtitleSaving && keep !== 'subtitle' || audioSaving && keep !== 'audio') return false
    if (keep !== 'audio') setAudioVideoId(undefined)
    if (keep !== 'watermark') { setWatermarkingVideoId(undefined); setWatermarkPreview(undefined) }
    if (keep !== 'subtitle') setSubtitleDraft(undefined)
    if (keep !== 'color') setColoringVideoId(undefined)
    if (keep !== 'trim') setTrimmingVideoId(undefined)
    if (keep !== 'timeline') setTimelineVideoId(undefined)
    if (keep !== 'frame') setFrameVideoId(undefined)
    if (keep !== 'preview') setPreviewVideoId(undefined)
    return true
  }
  const openVideoPreview = (node: VideoCanvasNode) => {
    if (!beginVideoEditor('preview')) return
    // 画布上同一容器可能正在播放，先停下，避免预览和画布两路声音叠在一起。
    viewport.current?.querySelector<HTMLVideoElement>(`[data-canvas-node="${node.id}"] video`)?.pause()
    setPreviewVideoId(node.id)
  }
  const openVideoFrame = (node: VideoCanvasNode) => {
    if (!beginVideoEditor('frame')) return
    setFrameVideoId(node.id)
  }
  const openVideoWatermark = (node: VideoCanvasNode) => {
    if (!beginVideoEditor('watermark')) return
    setWatermarkPreview(node.watermark ?? DEFAULT_VIDEO_WATERMARK)
    setWatermarkingVideoId(node.id)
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
  const selectedNodeProcessing = isNodeLocked(toolbarNode)
  const selectedNodeTop = toolbarNode ? offset.y + toolbarNode.y * scale : 0
  const stickyWebToolbar = designType === 'prototype' && toolbarNode?.type === 'html' && toolbarNode.slideIndex === undefined && viewportSize.height >= 64 && toolbarNode.height * scale > viewportSize.height - 72
  const containerToolbarBelow = Boolean(toolbarNode && !stickyWebToolbar && selectedNodeTop < 58 && toolbarNode.id !== subtitlingVideo?.id)
  const containerToolbarStyle: CSSProperties | undefined = toolbarNode ? (() => {
    const rect = nodeBounds(toolbarNode)
    const left = offset.x + rect.x * scale, top = offset.y + rect.y * scale
    const offscreen = viewportSize.width >= 64 && viewportSize.height >= 64 && (
      left + rect.width * scale <= 0 || left >= viewportSize.width ||
      top + rect.height * scale <= 0 || top >= viewportSize.height
    )
    // 长网页滚动时保留工具栏；其他容器继续跟随边缘，完全离屏后均隐藏。
    return {
      left: offset.x + (toolbarNode.x + toolbarNode.width / 2) * scale,
      top: stickyWebToolbar ? Math.max(58, selectedNodeTop) : containerToolbarBelow ? selectedNodeTop + toolbarNode.height * scale : selectedNodeTop,
      visibility: offscreen ? 'hidden' : undefined,
    }
  })() : undefined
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
  const showImageComposer = Boolean(selectedCanvasImage && !multiSelection && tool === 'select' && !imagePromptComposer)
  const showVideoComposer = Boolean(selectedCanvasVideo && !selectedCanvasVideo.clips?.length && !multiSelection && tool === 'select')
  const hideVideoComposer = Boolean(selectedCanvasVideo && (isGenerating(selectedCanvasVideo) || selectedCanvasVideo.id === subtitlingVideo?.id || selectedCanvasVideo.id === watermarkingVideo?.id))
  const composerKey = showImagePromptComposer ? `${selected}:action` : showImageComposer || showVideoComposer && !hideVideoComposer ? `${selected}:generate` : ''
  const composerHeight = composerSize.key === composerKey ? composerSize.height : showImagePromptComposer ? 130 : COMPOSER_HEIGHT
  useLayoutEffect(() => {
    const wrapper = composerElement.current
    if (!wrapper || !composerKey) return
    const element = wrapper.matches('form') ? wrapper : wrapper.firstElementChild
    if (!(element instanceof HTMLElement)) return
    const update = () => {
      const { height } = element.getBoundingClientRect()
      if (height <= 0) return
      setComposerSize(current => current.key === composerKey && current.height === height ? current : { key: composerKey, height })
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [composerKey])
  // Reserve media input space before selection; opening the editor must not change the zoom.
  const fitComposerHeight = Math.max(nodes.some(node => node.type === 'image' || node.type === 'video') ? COMPOSER_HEIGHT : 0, composerKey ? composerHeight : 0)
  const fitInsets = nodes.length > 0 && nodes.every(node => node.type === 'html' && node.slideIndex === undefined)
    ? htmlViewportInsets(viewportSize)
    : nodes.length > 0 && nodes.every(node => node.type === 'video')
      ? videoViewportInsets(viewportSize, fitComposerHeight)
      : nodes.length > 0 && nodes.every(node => node.type === 'image')
        ? imageViewportInsets(viewportSize.height, fitComposerHeight)
        : editorViewportInsets(viewportSize.height, fitComposerHeight)
  const composerStyleForNode = (node: CanvasNode, action = false): CSSProperties => {
    const placement = composerPlacement({ x: offset.x + node.x * scale, y: offset.y + node.y * scale, width: node.width * scale, height: node.height * scale }, viewportSize, {
      width: action ? Math.min(420, Math.max(320, node.width * scale)) : Math.min(620, Math.max(520, node.width * scale)),
      toolbarBelow: containerToolbarBelow,
    })
    return {
      left: placement.left, top: placement.top, width: placement.width,
      transform: 'translateX(-50%)',
      '--canvas-composer-max-height': `${placement.maxHeight}px`,
      '--canvas-composer-max-width': `${placement.availableWidth}px`,
    } as CSSProperties
  }
  const imagePromptComposerStyle = showImagePromptComposer && toolbarNode ? composerStyleForNode(toolbarNode, true) : undefined
  const imageComposerStyle = showImageComposer && selectedCanvasImage ? composerStyleForNode(selectedCanvasImage) : undefined
  const videoComposerStyle = showVideoComposer && selectedCanvasVideo ? composerStyleForNode(selectedCanvasVideo) : undefined
  const subtitleDialogStyle: CSSProperties | undefined = subtitlingVideo && (() => {
    const panel = subtitleEditorPanelPlacement({ x: offset.x + subtitlingVideo.x * scale, y: offset.y + subtitlingVideo.y * scale, width: subtitlingVideo.width * scale, height: subtitlingVideo.height * scale }, viewportSize)
    return { left: panel.x, top: panel.y, width: panel.width, height: panel.height }
  })()
  const subtitleTimelineStyle: CSSProperties | undefined = subtitlingVideo && (() => {
    const timeline = subtitleTimelinePlacement({ x: offset.x + subtitlingVideo.x * scale, y: offset.y + subtitlingVideo.y * scale, width: subtitlingVideo.width * scale, height: subtitlingVideo.height * scale }, viewportSize)
    return { left: timeline.x, top: timeline.y, width: timeline.width, height: timeline.height }
  })()
  const watermarkDialogStyle: CSSProperties | undefined = watermarkingVideo && (() => {
    const panel = sideEditorPanelPlacement({ x: offset.x + watermarkingVideo.x * scale, y: offset.y + watermarkingVideo.y * scale, width: watermarkingVideo.width * scale, height: watermarkingVideo.height * scale }, viewportSize)
    return { left: panel.x, top: panel.y, width: panel.width, height: panel.height }
  })()

  const applyVideoTimeline = async (node: VideoCanvasNode, clips: VideoTimelineClip[], loopCount = node.loopCount ?? 0, canvas?: VideoSequenceCanvas) => {
    const latest = useDesignCanvas.getState().documents[sessionId]?.nodes.find(item => item.id === node.id)
    if (!latest || latest.type !== 'video' || isNodeLocked(latest)) throw new Error('容器当前不可编辑，请稍后重试')
    if (latest.source !== node.source || JSON.stringify(latest.clips ?? []) !== JSON.stringify(node.clips ?? []) || latest.loopCount !== node.loopCount || JSON.stringify(latest.sequenceCanvas) !== JSON.stringify(node.sequenceCanvas)) throw new Error('图片序列已变更，请重新打开编辑器')
    const durationMs = Math.max(0, ...clips.map(clip => clip.startMs + clip.durationMs))
    const edge = Math.max(latest.width, latest.height)
    const displayScale = canvas ? edge / Math.max(canvas.width, canvas.height) : 1
    const width = canvas ? canvas.width * displayScale : latest.width, height = canvas ? canvas.height * displayScale : latest.height
    await apply(sessionId, { type: 'node.update', nodeId: node.id, patch: { type: 'video', clips, durationMs: durationMs || null, loopCount: clips.length ? loopCount : null, empty: clips.length || latest.source ? null : true, ...(canvas ? { sequenceCanvas: canvas, width, height, x: latest.x + (latest.width - width) / 2, y: latest.y + (latest.height - height) / 2 } : {}) } })
    if (committedSessionId.current === sessionId) setTimelineVideoId(undefined)
  }
  const applyVideoTrim = (node: VideoCanvasNode, startMs: number, endMs: number) => {
    if (!node.source || isNodeLocked(node) || endMs <= startMs) return
    if (startMs === (node.trimStartMs ?? 0) && endMs === (node.trimEndMs ?? node.durationMs)) { setTrimmingVideoId(undefined); return }
    const previousAction = (node.trimStartMs ?? 0) > 0 || node.durationMs !== undefined && node.trimEndMs !== undefined && node.trimEndMs < node.durationMs ? 'trimmed' as const : 'generated' as const
    const version = { id: crypto.randomUUID(), source: node.source, createdAt: Date.now(), action: previousAction, ...(node.durationMs === undefined ? {} : { durationMs: node.durationMs }), ...(node.trimStartMs === undefined ? {} : { trimStartMs: node.trimStartMs }), ...(node.trimEndMs === undefined ? {} : { trimEndMs: node.trimEndMs }), ...(node.parameters === undefined ? {} : { parameters: node.parameters }), ...(node.colorGrading ? { colorGrading: node.colorGrading } : {}), ...(node.subtitles ? { subtitles: node.subtitles } : {}), ...(node.audioTracks ? { audioTracks: node.audioTracks } : {}) }
    void apply(sessionId, { type: 'node.update', nodeId: node.id, patch: { type: 'video', trimStartMs: startMs, trimEndMs: endMs, versions: [...(node.versions ?? []), version].slice(-50) } })
      .then(() => { setTrimmingVideoId(undefined); toast.success('剪辑已应用，原版本已保留') })
      .catch(error => notifyError(error, '视频剪辑失败'))
  }
  const applyAudioTrim = (node: AudioCanvasNode, startMs: number, endMs: number) => {
    if (isNodeLocked(node) || endMs <= startMs) return
    if (startMs === (node.trimStartMs ?? 0) && endMs === (node.trimEndMs ?? node.durationMs)) { setTrimmingAudioId(undefined); return }
    void apply(sessionId, { type: 'node.update', nodeId: node.id, patch: { type: 'audio', trimStartMs: startMs, trimEndMs: endMs } })
      .then(() => { setTrimmingAudioId(undefined); toast.success('音频剪辑已应用') })
      .catch(error => notifyError(error, '音频剪辑失败'))
  }
  const restoreVideoVersion = (node: VideoCanvasNode, version: NonNullable<VideoCanvasNode['versions']>[number]) => {
    if (isNodeLocked(node)) return
    const current = node.source ? { id: crypto.randomUUID(), source: node.source, createdAt: Date.now(), action: 'restored' as const, ...(node.durationMs === undefined ? {} : { durationMs: node.durationMs }), ...(node.trimStartMs === undefined ? {} : { trimStartMs: node.trimStartMs }), ...(node.trimEndMs === undefined ? {} : { trimEndMs: node.trimEndMs }), ...(node.parameters === undefined ? {} : { parameters: node.parameters }), ...(node.colorGrading ? { colorGrading: node.colorGrading } : {}), ...(node.subtitles ? { subtitles: node.subtitles } : {}), ...(node.audioTracks ? { audioTracks: node.audioTracks } : {}) } : undefined
    void apply(sessionId, { type: 'node.update', nodeId: node.id, patch: { type: 'video', source: version.source, empty: null, durationMs: version.durationMs ?? null, trimStartMs: version.trimStartMs ?? null, trimEndMs: version.trimEndMs ?? null, parameters: version.parameters ?? null, colorGrading: version.colorGrading ?? null, subtitles: version.subtitles ?? null, audioTracks: version.audioTracks ?? null, versions: [...(node.versions ?? []), ...(current ? [current] : [])].slice(-50) } })
      .then(() => toast.success('已恢复历史视频版本'))
      .catch(error => notifyError(error, '恢复视频版本失败'))
  }
  const saveVideoAudio = async (tracks: VideoAudioTrack[], original: VideoCanvasNode) => {
    const latest = useDesignCanvas.getState().documents[sessionId]?.nodes.find(node => node.id === original.id)
    if (!latest || latest.type !== 'video' || isNodeLocked(latest)) throw new Error('视频当前不可编辑，请稍后重试')
    if (latest.source !== original.source || latest.trimStartMs !== original.trimStartMs || latest.trimEndMs !== original.trimEndMs || latest.durationMs !== original.durationMs || JSON.stringify(latest.audioTracks ?? []) !== JSON.stringify(original.audioTracks ?? [])) throw new Error('视频或音轨已在其它位置修改，请重新打开音轨设置')
    setAudioSaving(true)
    try {
      await apply(sessionId, { type: 'node.update', nodeId: latest.id, patch: { type: 'video', audioTracks: tracks.length ? tracks : null } })
      if (committedSessionId.current === sessionId) setAudioVideoId(current => current === original.id ? undefined : current)
      toast.success(tracks.length ? '音轨已应用，原视频已保留' : '附加音轨已移除')
    } finally { setAudioSaving(false) }
  }
  const openVideoSubtitles = (node: VideoCanvasNode) => {
    if (!node.source || node.empty || node.clips?.length || isNodeLocked(node) || subtitleSaving || !beginVideoEditor('subtitle')) return
    const original = structuredClone(node.subtitles ?? [])
    const subtitles = original.length ? structuredClone(original) : [createVideoSubtitle()]
    setSubtitleDraft({ sessionId, nodeId: node.id, source: node.source, original, subtitles, selectedId: subtitles[0]?.id })
  }
  const saveVideoSubtitles = async () => {
    if (!subtitleDraft || subtitleSaving) return
    const latest = useDesignCanvas.getState().documents[sessionId]?.nodes.find(node => node.id === subtitleDraft.nodeId)
    if (!latest || latest.type !== 'video' || isNodeLocked(latest)) throw new Error('视频当前不可编辑，请稍后重试')
    if (latest.source !== subtitleDraft.source) throw new Error('视频源已变更，请重新打开字幕设置')
    if (JSON.stringify(latest.subtitles ?? []) !== JSON.stringify(subtitleDraft.original)) throw new Error('字幕已在其它位置修改，请重新打开字幕设置')
    setSubtitleSaving(true)
    try {
      const subtitles = subtitleDraft.subtitles.map(item => ({ ...item, text: item.text.trim() }))
      await apply(sessionId, { type: 'node.update', nodeId: latest.id, patch: { type: 'video', subtitles: subtitles.length ? subtitles : null } })
      setSubtitleDraft(undefined)
      toast.success(subtitles.length ? '字幕已应用，原视频已保留' : '字幕已移除')
    } finally { setSubtitleSaving(false) }
  }
  const applyVideoWatermark = (node: VideoCanvasNode, watermark: VideoWatermark | null) => {
    if (isNodeLocked(node)) return
    void apply(sessionId, { type: 'node.update', nodeId: node.id, patch: { type: 'video', watermark } })
      .then(() => { setWatermarkingVideoId(undefined); setWatermarkPreview(undefined); toast.success(watermark ? '水印已应用' : '水印已移除') })
      .catch(error => notifyError(error, '水印设置失败'))
  }
  const extractVideoAudio = async (node: VideoCanvasNode) => {
    const taskKey = `${sessionId}:${node.id}`
    if (!node.source || node.empty || isNodeLocked(node) || extractingAudio[taskKey]) return
    setExtractingAudio(current => ({ ...current, [taskKey]: true }))
    try {
      const agent = await connect()
      const original = await clientFiles.readBlob(agent, { sessionId, path: `${designPath}/${node.source}` })
      const result = await extractAudioFromVideo(original, {
        name: node.title || node.source.split('/').at(-1),
        startMs: node.trimStartMs,
        endMs: node.trimEndMs,
      })
      if (result.audioFile.size > 30 * 1024 * 1024) throw new Error('分离后的音频超过 30 MB')
      if (result.videoFile.size > 30 * 1024 * 1024) throw new Error('分离后的无声视频超过 30 MB')
      const outputX = node.x + node.width + 96
      const signal = new AbortController().signal
      await withCanvasMediaFile('canvas_import_extracted_media', sessionId, result.videoFile, result.videoFile.type, signal, videoUploadId =>
        withCanvasMediaFile('canvas_import_extracted_media', sessionId, result.audioFile, 'audio/wav', signal, audioUploadId =>
          useDesignCanvas.getState().importExtractedMedia(sessionId, {
            ...scopeInput,
            video: { uploadId: videoUploadId, name: result.videoFile.name },
            audio: { uploadId: audioUploadId, name: result.audioFile.name },
            x: outputX, y: node.y, width: node.width, height: node.height, durationMs: result.durationMs,
          })))
      toast.success('已保留原视频，并分离出无声视频和独立音频')
    } catch (error) { notifyError(error, '音频分离失败') }
    finally { setExtractingAudio(current => { const next = { ...current }; delete next[taskKey]; return next }) }
  }
  const grabVideoFrame = async (node: VideoCanvasNode, timeMs: number) => {
    const taskKey = `${sessionId}:${node.id}`
    if (!node.source || node.empty || isNodeLocked(node) || capturingFrame[taskKey]) return
    setCapturingFrame(current => ({ ...current, [taskKey]: true }))
    let resourceUrl: string | undefined
    try {
      const agent = await connect()
      resourceUrl = await clientFiles.resourceUrl(agent, { sessionId, path: `${designPath}/${node.source}` })
      await useDesignCanvas.getState().importImage(sessionId, {
        ...scopeInput,
        name: `${node.title?.trim() || '视频'}-截帧.jpg`,
        dataUrl: await captureVideoFrame(resourceUrl, timeMs),
        x: node.x + node.width + 96,
        y: node.y,
        // 新图片容器沿用它所属视频容器当时的宽高，画面不会因为图片自身像素尺寸而换一个大小。
        width: node.width,
        height: node.height,
      })
      if (committedSessionId.current === sessionId) setFrameVideoId(current => current === node.id ? undefined : current)
      toast.success('已把选中画面截取为图片容器')
    } catch (error) { notifyError(error, '截帧失败') }
    finally { if (resourceUrl) clientFiles.releaseResource(resourceUrl); setCapturingFrame(current => { const next = { ...current }; delete next[taskKey]; return next }) }
  }
  const resizeNodeToAspectRatio = (node: ImageCanvasNode | VideoCanvasNode, aspectRatio: string, failureMessage: string) => {
    if (isNodeLocked(node)) return
    const [widthPart, heightPart] = aspectRatio.split(':').map(Number)
    if (!widthPart || !heightPart) return
    const area = node.width * node.height
    const width = Math.round(Math.sqrt(area * widthPart / heightPart))
    const height = Math.round(Math.sqrt(area * heightPart / widthPart))
    if (width === node.width && height === node.height) return
    const x = Math.round(node.x + (node.width - width) / 2)
    const y = Math.round(node.y + (node.height - height) / 2)
    void apply(sessionId, { type: 'node.batch', operations: [
      { type: 'node.move', nodeId: node.id, x, y },
      { type: 'node.resize', nodeId: node.id, width, height },
    ] }).then(() => setFitRevision(value => value + 1)).catch(error => notifyError(error, failureMessage))
  }
  const resizeVideoToAspectRatio = (node: VideoCanvasNode, aspectRatio: string) => {
    if (isNodeLocked(node) || aspectRatio === 'adaptive') return
    const [widthPart, heightPart] = aspectRatio.split(':').map(Number)
    if (!widthPart || !heightPart) return
    const target = widthPart / heightPart
    const boxMatches = Number.isFinite(node.width / node.height) && Math.abs(node.width / node.height - target) / target < 0.015
    const paramMatches = node.parameters?.aspectRatio === aspectRatio
    if (boxMatches && paramMatches) return
    const area = node.width * node.height
    const width = boxMatches ? node.width : Math.max(1, Math.round(Math.sqrt(area * widthPart / heightPart)))
    const height = boxMatches ? node.height : Math.max(1, Math.round(Math.sqrt(area * heightPart / widthPart)))
    const x = boxMatches ? node.x : Math.round(node.x + (node.width - width) / 2)
    const y = boxMatches ? node.y : Math.round(node.y + (node.height - height) / 2)
    void apply(sessionId, { type: 'node.batch', operations: [
      { type: 'node.move', nodeId: node.id, x, y },
      { type: 'node.resize', nodeId: node.id, width, height },
      { type: 'node.update', nodeId: node.id, patch: { type: 'video', parameters: { ...node.parameters, aspectRatio } } },
    ] }).then(() => { if (!boxMatches) setFitRevision(value => value + 1) }).catch(error => notifyError(error, '调整视频容器比例失败'))
  }
  const fitVideoNodeToMedia = (node: VideoCanvasNode, mediaWidth: number, mediaHeight: number) => {
    const selected = node.parameters?.aspectRatio
    if (selected && selected !== 'adaptive') {
      resizeVideoToAspectRatio(node, selected)
      return
    }
    if (node.clips?.length || !(mediaWidth > 0) || !(mediaHeight > 0)) return
    resizeNodeToAspectRatio(node, `${mediaWidth}:${mediaHeight}`, '调整视频容器比例失败')
  }
  useEffect(() => {
    if (interactionRef.current?.kind === 'resize') return
    for (const node of nodes) {
      if (node.type !== 'video' || isNodeLocked(node) || node.clips?.length) continue
      const ratio = node.parameters?.aspectRatio
      if (ratio) resizeVideoToAspectRatio(node, ratio)
    }
  }, [nodes])
  const resizeImageToAspectRatio = (node: ImageCanvasNode, aspectRatio: string) => resizeNodeToAspectRatio(node, aspectRatio, '调整图片容器比例失败')

  // 移出分组只对组内的非分组容器开放；高度估算和菜单项用同一判断，避免多算一项
  const canLeaveIds = (ids: string[]) => {
    const picked = nodes.filter(node => ids.includes(node.id))
    return Boolean(activeGroupId) && picked.length > 0 && picked.every(node => node.type !== 'group')
  }
  const contextNodes = nodeContextMenu?.nodeIds.flatMap(id => nodes.find(node => node.id === id) ?? []) ?? []
  const contextActionsDisabled = contextNodes.some(isNodeLocked)
  const contextGroup = contextNodes.length === 1 && contextNodes[0]?.type === 'group' ? contextNodes[0] : undefined
  const canGroupContext = !activeGroupId && contextNodes.length >= 2 && contextNodes.every(node => node.type !== 'group' && !node.groupId)
  const destinationGroups = (document?.nodes ?? []).filter(node => node.type === 'group' && !node.hidden && node.id !== activeGroupId)
  const canMoveContext = contextNodes.length > 0 && contextNodes.every(node => node.type !== 'group') && destinationGroups.length > 0
  const canLeaveContext = canLeaveIds(nodeContextMenu?.nodeIds ?? [])
  // 组成员忙碌时整组锁定，和「取消分组」一样不能只挪走一部分
  const activeGroupLocked = Boolean(activeGroup && isNodeLocked(activeGroup))
  const submitGroupMove = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const groupId = groupMove?.target
    if (!groupMove || groupMoveBusy || !groupId) return
    setGroupMoveBusy(true)
    try {
      await moveIntoGroup(groupMove.nodeIds, groupId)
      if (committedSessionId.current === sessionId) setGroupMove(undefined)
    } catch (error) { notifyError(error, '移入分组失败') }
    finally { if (committedSessionId.current === sessionId) setGroupMoveBusy(false) }
  }
  const groupContextNodes = async () => {
    if (!canGroupContext || contextActionsDisabled) return
    const id = crypto.randomUUID()
    setNodeContextMenu(undefined)
    try {
      await apply(sessionId, createCanvasGroup(useDesignCanvas.getState().documents[sessionId]?.nodes ?? [], contextNodes.map(node => node.id), scale, id))
      select(sessionId, [id], id)
      setEditingNodeId(undefined); setEditingHtmlId(undefined)
      toast.success('已分组，点击卡片进入组内')
    } catch (error) { notifyError(error, '分组失败') }
  }
  const arrangeGroup = async (node: CanvasNode) => {
    if (node.type !== 'group' || isNodeLocked(node)) return
    try {
      const operation = arrangeCanvasGroup(useDesignCanvas.getState().documents[sessionId]?.nodes ?? [], node.id)
      if (!operation) return
      await apply(sessionId, operation)
      toast.success('已按容器名称整理排布')
    } catch (error) { notifyError(error, '整理排布失败') }
  }
  const ungroupContextNodes = async () => {
    if (!contextGroup || contextActionsDisabled) return
    setNodeContextMenu(undefined)
    try {
      const current = useDesignCanvas.getState().documents[sessionId]?.nodes ?? []
      const members = current.filter(node => node.groupId === contextGroup.id)
      await apply(sessionId, ungroupCanvasNodes(current, contextGroup.id))
      select(sessionId, members.map(node => node.id), members.at(-1)?.id)
      toast.success('已取消分组，容器内容与排布已保留')
    } catch (error) { notifyError(error, '取消分组失败') }
  }
  const leaveContextNodes = async () => {
    if (!canLeaveContext || !activeGroupId || contextActionsDisabled || activeGroupLocked) return
    setNodeContextMenu(undefined)
    try { await leaveGroupNodes(contextNodes.map(node => node.id), activeGroupId) }
    catch (error) { notifyError(error, '移出分组失败') }
  }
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
    const menuHeight = (node.type === 'group' ? 264 : nodeIds.length === 1 ? 188 : 148) + (destinationGroups.length && node.type !== 'group' ? 36 : 0) + (canLeaveIds(nodeIds) ? 36 : 0)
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
    if (windowTarget()?.transport === 'relay') { toast.info('文件位于远程电脑，请从工作区下载后在本机打开'); return }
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
    if (!node || !title || isNodeLocked(node)) return
    try {
      await apply(sessionId, { type: 'node.update', nodeId: node.id, patch: { type: node.type, title } })
      setRenamingNode(undefined)
      toast.success('已重命名容器')
    } catch (error) { notifyError(error, '重命名容器失败') }
  }
  // 卡片标题的就地重命名与右键菜单走同一条更新，锁定/处理中的组保持只读。
  const renameGroupCard = async (nodeId: string, value: string) => {
    const node = nodes.find(candidate => candidate.id === nodeId && candidate.type === 'group')
    const title = value.trim()
    if (!node || !title || title === (node.title?.trim() ?? '') || isNodeLocked(node)) return
    try {
      await apply(sessionId, { type: 'node.update', nodeId, patch: { type: 'group', title } })
      toast.success('已重命名分组')
    } catch (error) { notifyError(error, '重命名分组失败') }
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
    const group = node.type === 'group' ? node : undefined
    const task = splitting?.[node.id]
    const videoGenerationTask = video ? videoGenerationTasks?.[node.id] : undefined
    const productionFeedback = video && document && !videoGenerationTask ? productionMediaFeedback(document, node.id) : undefined
    const generationActive = isGenerating(node) || Boolean(node.type === 'html' && node.draft && agentRunning)
    const generationLabel = videoGenerationTask?.status === 'checking' ? '正在查询视频状态'
      : videoGenerationTask?.status === 'waiting' ? '查询超时，等待复查'
        : generationStatusText(deckMode ? 'slide_deck' : designType, node.type)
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
    const failureStyle = {
      '--design-failure-inverse-scale': 1 / scale,
      '--design-failure-max-width': `${Math.max(60, node.width * scale - 16)}px`,
    } as CSSProperties
    const failureMessage = task?.status === 'failed' && task.error ? friendlyError(task.error, (key, options) => String(i18next.t(key, options))) : undefined
    const editingHtml = node.type === 'html' && editingHtmlId === node.id
    const editingNode = editingNodeId === node.id
    const slide = node.type === 'html' && node.slideIndex !== undefined
    const nodeLabel = canvasNodeLabel(node)
    const labelScale = 1 / Math.max(scale, 0.2)
    const labelStackLevel = labelStackLevels.get(node.id) ?? 0
    const nodeLabelStyle = { transform: `scale(${labelScale})`, transformOrigin: 'left bottom', bottom: `calc(100% + ${(3 + labelStackLevel * 18) * labelScale}px)` } as CSSProperties
    const sideTagStyle = { transform: `scale(${labelScale})`, transformOrigin: 'right top', right: `calc(100% + ${8 * labelScale}px)`, top: 0 } as CSSProperties
    const nodeLabelElement = <div className="design-canvas-node-label" style={project ? undefined : nodeLabelStyle} hidden={(slide && isNodeSelected(node)) || (selected === node.id && !multiSelection)} onPointerDown={event => { event.stopPropagation(); if (tool === 'hand' || spacePanRef.current) { imagePointerDown(event, node); return } if (compositionMode && !isNodeLocked(node)) { toggleCompositionNode(node); return } if (selection.nodeIds.includes(node.id)) imagePointerDown(event, node); else { beginEditing(node); setLayerPanelOpen(false) } }}>{!isNodeSelected(node) && <ContainerTypeTag node={node} designType={designType} />}<span className="design-canvas-node-label-text">{nodeLabel}</span></div>
    return <div key={node.id} data-canvas-node={node.id} className={'design-canvas-node' + (image ? ' is-image' : '') + (video ? ' is-video' : '') + (audio ? ' is-audio' : '') + (project ? ' is-media-project' : '') + (dropMediaProject?.id === node.id ? ' is-media-project-drop-target' : '') + (sequenceDropTarget?.nodeId === node.id ? sequenceDropTarget.reason ? ' is-sequence-drop-rejected' : ' is-sequence-drop-target' : '') + (text ? ' is-text' : '') + (group ? ' is-group' : '') + (dropGroup?.id === node.id ? ' is-group-drop-target' : '') + (video?.empty ? ' is-empty' : '') + (slide ? ' is-slide' : '') + (node.type === 'html' && node.passThrough ? ' is-pass-through' : '') + (editingHtml ? ' is-html-editing' : '') + (isNodeSelected(node) ? ' is-selected' : '') + (editingNode ? ' is-node-editing' : '') + (watermarkingVideoId === node.id ? ' is-watermark-editing' : '') + (nodeLocked ? ' is-locked' : '')} aria-disabled={nodeLocked} title={nodeLocked ? node.locked ? '容器已锁定' : '此容器正在处理，完成后即可编辑' : undefined} style={{ left: node.x, top: node.y, width: node.width, height: node.height, zIndex: movingNodeIds?.has(node.id) ? liftedZIndex + 1 : dropGroup?.id === node.id ? liftedZIndex : node.zIndex, transform: image ? `rotate(${image.rotation ?? 0}deg) scale(${image.flipX ? -1 : 1}, ${image.flipY ? -1 : 1})` : undefined }} onDoubleClick={event => { event.preventDefault(); event.stopPropagation(); if (project && !nodeLocked) onOpenMediaProject?.(project.id); else if (text) openTextEditor(text, event) }} onContextMenu={event => openNodeContextMenu(event, node)} onPointerDown={event => { if (!editingHtml || spacePanRef.current || slide) imagePointerDown(event, node) }} onPointerMove={event => { if (tool === 'erase' && image && selected === node.id && !nodeLocked) setEraseCursor({ nodeId: node.id, point: imagePoint(image, worldPoint(event)) }) }} onPointerLeave={() => { if (interactionRef.current?.kind !== 'erase') setEraseCursor(null) }}>
      {dropMediaProject?.id === node.id && <div className="media-project-drop-hint" role="status">松手添加到{dropMediaProject.projectKind === 'video' ? '视频' : '音频'}工程</div>}
      {sequenceDropTarget?.nodeId === node.id && <div className="image-sequence-drop-hint" role="status">{sequenceDropTarget.reason || '松手添加到图片序列 · 原图保留'}</div>}
      {isNodeSelected(node) && <ContainerTypeTag node={node} designType={designType} side style={sideTagStyle} />}
      {project ? <div className="media-project-node-heading" style={{ ...nodeLabelStyle, width: node.width / labelScale }}>
        {nodeLabelElement}
        {(multiSelection || toolbarNode?.id !== node.id || !containerToolbarStyle) && <MediaProjectExportStatus sessionId={sessionId} nodeId={node.id} availableWidth={node.width / labelScale} onLocateResult={locateCanvasResult} />}
      </div> : nodeLabelElement}
      <div className={'design-canvas-node-content' + (editingHtml ? ' is-html-editing' : '') + (task?.status === 'running' || generationActive ? ' is-processing' : '')} style={image ? { opacity: image.opacity ?? 1, ...(mask ? { clipPath: `polygon(${mask})` } : {}) } : undefined}>
        {group ? <CanvasGroupCard node={group} dropActive={dropGroup?.id === group.id} members={document?.nodes.filter(member => member.groupId === group.id) ?? []} renameDisabled={nodeLocked} onGenerateVideoPlan={onSendTextPrompt ? () => void generateVideoPlan(group.id) : undefined} videoPlanDisabledReason={nodeLocked ? '分镜组正在处理或已锁定' : productionSending ? '正在启动方案生成，请勿重复点击' : agentRunning ? '请等待当前执行结束' : textWorkflowDisabled ? '请先处理待回答问题或等待会话就绪' : document ? productionStoryboardPlanScope(document, group.id).blockedReason : '画布尚未加载'} onRename={title => void renameGroupCard(group.id, title)} onEnter={() => enterGroup(group.id)} /> : <NodeContent viewScale={scale} sessionId={sessionId} designPath={designPath} designType={deckMode ? 'slide_deck' : designType} node={node} revision={document?.updatedAt ?? 0} agentRunning={agentRunning} editing={editingHtml || node.type === 'text' && editingNode} statusText={task?.status === 'running' ? processingText : generationActive ? generationLabel : node.type === 'html' && agentProcessing?.[node.id] ? '正在更新网页' : undefined} generationActive={generationActive} previewWatermark={watermarkingVideoId === node.id ? watermarkPreview : undefined} subtitleEditor={subtitlingVideo?.id === node.id ? subtitleEditor : undefined} onVideoIntrinsicSize={node.type === 'video' ? (width, height) => { if (node.type === 'video') fitVideoNodeToMedia(node, width, height) } : undefined} onDone={() => setEditingHtmlId(undefined)} textDisabled={nodeLocked} />}
      </div>
      {videoGenerationTask && ['failed', 'unconfirmed'].includes(videoGenerationTask.status) && !generationActive && <div className="design-video-generation-feedback is-failed" role="alert" onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}><div><strong>{videoGenerationTask.status === 'unconfirmed' ? '暂未确认生成结果' : '视频生成失败'}</strong><p>{videoGenerationTask.error}</p><button type="button" disabled={nodeLocked || Boolean(processing?.[node.id])} onClick={() => void useDesignCanvas.getState().retryVideoGeneration(sessionId, node.id).catch(error => notifyError(error, '视频任务查询或重试失败'))}>{videoGenerationTask.status === 'unconfirmed' ? '继续查询' : '重试生成'}</button></div></div>}
      {productionFeedback && !generationActive && <div className="design-video-generation-feedback is-failed" role="alert" onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}><div><strong>{productionFeedback.status === 'unconfirmed' ? '暂未确认生成结果' : '视频生成失败'}</strong><p>{productionFeedback.error}</p><button type="button" disabled={productionFeedback.versionNodeId ? productionRequestDisabled || productionSending || !onSendProductionRequest : nodeLocked || !onSendTextPrompt || textWorkflowDisabled || agentRunning || productionSending} onClick={() => void (productionFeedback.versionNodeId ? queryProductionVersion(productionFeedback.rootId, productionFeedback.versionNodeId) : continueProductionVideo(node.id))}>{productionFeedback.versionNodeId ? '查询旧版本' : '继续查询'}</button></div></div>}
      {generationActive && video && <div className="design-video-generation-feedback is-retrying" role="status" aria-live="polite"><div><strong>{generationLabel}</strong>{videoGenerationTask?.progress && <p>{videoGenerationTask.progress}</p>}</div></div>}
      {task?.status === 'running' && node.type === 'image' && <div className="design-image-processing is-running" role="status" aria-live="polite" aria-label={`${processingText}…`}><div className={'design-image-processing-pill' + (compactProcessing ? ' is-compact' : '')} style={processingPillStyle}><span className="design-image-processing-spinner" aria-hidden="true" /><span>{compactProcessing ? compactProcessingText : `${processingText}…`}</span></div></div>}
      {task?.status === 'failed' && <div className={'design-image-failure' + (node.width * scale < 180 ? ' is-compact' : '')} style={failureStyle} role="alert" aria-label={failureMessage ?? '图片处理未完成'} title={failureMessage} onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}><span className="design-image-failure-label">{task.action === 'extract_layers' ? '图层分离失败' : task.action === 'remove_background' ? '主体分离未完成' : '图片处理失败'}</span>{task.action !== 'erase' && <button className="design-image-failure-retry" type="button" disabled={nodeLocked} title="重新处理图片" aria-label="重试图片处理" onClick={() => retrySplitImage(node.id, task.action)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M12.6 5.5A5 5 0 1 0 13 9M12.6 2v3.5H9" /></svg><span>重试</span></button>}<button className="design-image-failure-close" type="button" title="关闭提示，保留图片" aria-label="关闭图片处理提示" onClick={() => dismissSplitFailure(sessionId, node.id)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 4.5 7 7m0-7-7 7" /></svg></button></div>}
      {selected === node.id && !multiSelection && !nodeLocked && tool === 'select' && <button type="button" aria-label="调整节点尺寸" className="design-canvas-resize" onPointerDown={event => begin(event, 'resize', node)} />}
      {selected === node.id && !multiSelection && image && !nodeLocked && tool === 'select' && <button type="button" aria-label="旋转图片容器" className="design-canvas-rotate" onPointerDown={event => begin(event, 'rotate', node)} />}
      {image && !generationActive && (image.markups?.length || selected === node.id && tool === 'markup') && <ImageMarkupLayer node={image} scale={scale} draftEpoch={markupDraftEpoch} interactive={selected === node.id && tool === 'markup' && !nodeLocked && !processing?.[node.id]} tool={markupTool} color={markupColor} size={markupTool === 'text' ? markupTextSize : markupStrokeSize} selectedId={selected === node.id ? markupSelectionId : null} liveStyle={markupLive && selected === node.id ? { color: markupColor, size: markupTool === 'text' || image.markups?.find(mark => mark.id === markupSelectionId)?.kind === 'text' ? markupTextSize : markupStrokeSize } : undefined} pointAt={event => imagePoint(image, worldPoint(event), false)} onSelect={id => selectMarkup(image, id)} onCommit={(markups, selectId) => commitMarkups(image, markups, selectId)} />}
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

  const editingText = nodes.find((node): node is TextCanvasNode => node.type === 'text' && node.id === textEditingId)
  const previewText = nodes.find((node): node is TextCanvasNode => node.type === 'text' && node.id === textPreviewId)
  const groupDeleteCount = document?.nodes.filter(node => node.type !== 'group' && (groupDelete?.nodeIds.includes(node.id) || node.groupId && groupDelete?.nodeIds.includes(node.groupId))).length ?? 0
  return <section className="design-canvas" aria-label="设计画布" tabIndex={-1}>
    <ImageProcessingNotice sessionId={sessionId} view={imageFeatures} />
    {previewText && <TextWhiteboardPreview key={`${sessionId}:${previewText.id}`} node={previewText} onClose={() => setTextPreviewId(undefined)} />}
    {editingText && <TextWhiteboardEditor key={`${sessionId}:${editingText.id}`} node={editingText} disabled={isNodeLocked(editingText)} onClose={() => setTextEditingId(undefined)} onSave={async content => {
      await apply(sessionId, { type: 'node.update', nodeId: editingText.id, patch: { type: 'text', content, contentFormat: 'markdown' } })
    }} />}
    <div className="design-canvas-body">
      <div ref={viewport} tabIndex={-1} data-canvas-pattern={appearance.pattern} style={canvasBackgroundVars(appearance) as CSSProperties} onDoubleClick={openContainerMenu} onDragOver={event => { if (event.dataTransfer.types.includes('Files') || event.dataTransfer.types.includes(WORKSPACE_IMAGE_DRAG_TYPE)) {
        event.preventDefault(); event.stopPropagation(); setDropActive(true)
        const targetId = (event.target as HTMLElement).closest<HTMLElement>('[data-canvas-node]')?.dataset.canvasNode
        const target = useDesignCanvas.getState().documents[sessionId]?.nodes.find(node => node.id === targetId)
        const reason = target?.type === 'video' ? imageSequenceTargetReason(target, isNodeLocked(target)) : undefined
        setExternalSequenceTarget(target?.type === 'video' ? { nodeId: target.id, reason } : undefined)
        event.dataTransfer.dropEffect = reason ? 'none' : 'copy'
      } }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) { setDropActive(false); setExternalSequenceTarget(undefined) } }} onDrop={event => void dropImages(event)} className={`design-canvas-viewport tool-${tool}${compositionMode ? ' is-composing' : ''}${spacePan ? ' is-space-panning' : ''}${zoomHold ? ' is-zoom-holding' : ''}${interaction?.kind === 'pan' ? ' is-panning' : ''}`} onPointerDownCapture={event => {
        if (!(event.target as HTMLElement).closest('input, textarea, select, button, iframe, [contenteditable], .is-html-editing')) event.currentTarget.focus()
      }} onPointerDown={event => {
          // Pointer events from the editing iframe reach the canvas viewport as well;
          // do not interpret them as clicking empty canvas and close the editor.
          if ((event.target as HTMLElement).closest('iframe, .is-html-editing')) return
          setContainerMenu(undefined)
          setNodeContextMenu(undefined)
          begin(event, 'marquee')
        }} onPointerMove={move} onPointerUp={finish} onPointerCancel={event => { const current = interactionRef.current; if (current?.pointerId === event.pointerId && current.lastClient && ['move', 'resize', 'rotate'].includes(current.kind)) finish({ type: 'pointercancel', pointerId: event.pointerId, clientX: current.lastClient.x, clientY: current.lastClient.y }); else releaseGesture(event.pointerId) }} onWheel={zoom}>
        {activeGroup && <nav ref={breadcrumb} className={'design-canvas-group-breadcrumb' + (leaveGroupDrop ? ' is-group-leave-target' : '') + (breadcrumbAvoidance ? ' is-avoiding-surface' : '')} style={breadcrumbAvoidance ? { '--group-breadcrumb-min-left': `${breadcrumbAvoidance.minLeft}px`, '--group-breadcrumb-max-width': `${breadcrumbAvoidance.maxWidth}px` } as CSSProperties : undefined} aria-label="分组导航" onPointerDown={event => event.stopPropagation()}>
          <button type="button" onClick={leaveGroup} title="返回主画布">主画布</button>
          <span className="design-canvas-group-breadcrumb-separator" aria-hidden="true">/</span>
          <strong aria-current="location" title={activeGroup.title || '未命名分组'}><HugeiconsIcon icon={FolderOpenIcon} size={16} strokeWidth={1.7} aria-hidden="true" /><span>{activeGroup.title || '未命名分组'}</span></strong>
          {leaveGroupDrop && <span className="design-canvas-group-leave-label" role="status">松手移出分组</span>}
        </nav>}
        {(dropActive || importBusy) && <div className="design-canvas-drop-hint" role="status">{importBusy ? '正在导入媒体…' : externalSequenceTarget ? externalSequenceTarget.reason || '松手添加图片序列 · 原图保留' : '松手添加图片 / GIF / 视频 / 音频到画布'}</div>}
        {!loading && !error && document && nodes.length === 0 && !containerMenu && <div className="design-canvas-create-hint"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 3.5 19 9.2l-6.1 2.1-2.2 6.2L4.5 3.5Z" /></svg><span><strong>双击画布</strong><span>自由创建容器</span></span></div>}
        <div className="design-canvas-world" style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`, '--selection-outline-width': `${1 / scale}px`, '--selection-dash-width': `${1.5 / scale}px`, '--selection-dash-length': `${8 / scale}px`, '--selection-dash-cycle': `${14 / scale}px`, '--resize-handle-size': `${10 / scale}px`, '--resize-handle-offset': `${-5 / scale}px`, '--rotate-handle-size': `${10 / scale}px`, '--rotate-handle-offset': `${-26 / scale}px`, '--rotate-connector-right': `${9 / scale}px`, '--rotate-connector-width': `${16 / scale}px`, '--control-border-width': `${1 / scale}px`, '--placeholder-gap': `${8 / scale}px`, '--placeholder-icon-size': `${24 / scale}px`, '--placeholder-font-size': `${14 / scale}px`, '--placeholder-hint-font-size': `${12 / scale}px`, '--image-placeholder-font-size': `${22 / scale}px`, '--image-placeholder-hint-font-size': `${16 / scale}px`, '--image-placeholder-padding': `${12 / scale}px` } as CSSProperties}>
          {nodes.map(renderNode)}
          {multiSelectionBounds && <div className={'design-canvas-multi-selection' + (multiSelectionDragNode ? '' : ' is-disabled')} style={{ left: multiSelectionBounds.x, top: multiSelectionBounds.y, width: multiSelectionBounds.width, height: multiSelectionBounds.height }} role="group" aria-label={`移动选中的 ${selectedNodes.length} 个容器`} aria-disabled={!multiSelectionDragNode} onPointerDown={event => { if (multiSelectionDragNode) begin(event, 'move', multiSelectionDragNode) }} onContextMenu={event => { if (multiSelectionDragNode) openNodeContextMenu(event, multiSelectionDragNode) }} />}
          {marqueeStyle && <div className="design-canvas-marquee" style={marqueeStyle} aria-hidden="true" />}
        </div>
        {containerMenu && <div className="design-canvas-create-menu" role="menu" aria-label="选择容器类型" style={{ left: containerMenu.left, top: containerMenu.top }} onPointerDown={event => event.stopPropagation()}>
          <div className="design-canvas-create-menu-title">创建容器</div>
          <button disabled={imageDisabled} type="button" role="menuitem" onClick={() => void createImageContainer()}><span className="design-canvas-create-menu-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m4 18 5-5 4 4 2-2 5 5" /></svg></span><span><strong>图片容器</strong><small>创建空白图片容器</small></span></button>
          {!imagesOnly && <>
          <button type="button" role="menuitem" onClick={() => void createVideoContainer()}><span className="design-canvas-create-menu-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><rect x="3" y="5" width="14" height="14" rx="2" /><path d="m17 10 4-2v8l-4-2z" /><path d="m9 9 4 3-4 3z" /></svg></span><span><strong>视频容器</strong><small>创建空白视频容器</small></span></button>
          <button type="button" role="menuitem" onClick={() => void createMediaProjectContainer('video')}><span className="design-canvas-create-menu-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 9h10M7 13h10M7 17h6" /></svg></span><span><strong>视频工程</strong><small>多轨视频、音频与字幕</small></span></button>
          <button type="button" role="menuitem" disabled title="暂不可用"><span className="design-canvas-create-menu-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M4 12h2l2-6 3 12 3-9 2 6 2-3h2" /></svg></span><span><strong>音频工程</strong><small>多轨配音、音乐与音效</small></span></button>
          <button type="button" role="menuitem" onClick={() => void createTextContainer()}><span className="design-canvas-create-menu-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M5 6h14M12 6v12M8 18h8" /></svg></span><span><strong>文本容器</strong><small>记录备忘、灵感与剧本</small></span></button>
          <button type="button" role="menuitem" onClick={() => void createHtmlContainer()}><span className="design-canvas-create-menu-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="m9 8-4 4 4 4M15 8l4 4-4 4M14 5l-4 14" /></svg></span><span><strong>网页原型容器</strong><small>创建透明网页原型容器</small></span></button>
          </>}
        </div>}
        {nodeContextMenu && contextNodes.length > 0 && <div className="design-canvas-context-menu" role="menu" aria-label="容器操作" style={{ left: nodeContextMenu.left, top: nodeContextMenu.top }} onPointerDown={event => event.stopPropagation()}>
          {canGroupContext && <button type="button" role="menuitem" disabled={contextActionsDisabled} onClick={() => void groupContextNodes()}><HugeiconsIcon icon={Folder01Icon} size={17} strokeWidth={1.7} aria-hidden="true" /><span>分组</span></button>}
          {canMoveContext && <button type="button" role="menuitem" disabled={contextActionsDisabled} onClick={() => { setGroupMove({ nodeIds: contextNodes.map(node => node.id) }); setNodeContextMenu(undefined) }}><HugeiconsIcon icon={FolderOpenIcon} size={17} strokeWidth={1.7} aria-hidden="true" /><span>移入分组…</span></button>}
          {canLeaveContext && <button type="button" role="menuitem" disabled={contextActionsDisabled || activeGroupLocked} onClick={() => void leaveContextNodes()}><HugeiconsIcon icon={FolderExportIcon} size={17} strokeWidth={1.7} aria-hidden="true" /><span>移出分组</span></button>}
          {contextGroup && <><button type="button" role="menuitem" onClick={() => enterGroup(contextGroup.id)}><HugeiconsIcon icon={FolderOpenIcon} size={17} strokeWidth={1.7} aria-hidden="true" /><span>进入分组</span></button><button type="button" role="menuitem" disabled={contextActionsDisabled} onClick={() => void ungroupContextNodes()}><HugeiconsIcon icon={Layers01Icon} size={17} strokeWidth={1.7} aria-hidden="true" /><span>取消分组</span></button></>}
          <button type="button" role="menuitem" disabled={contextActionsDisabled} onClick={() => void copyContextNodes()}><HugeiconsIcon icon={Copy01Icon} size={17} strokeWidth={1.7} aria-hidden="true" /><span>复制</span></button>
          {canvasContextActions(contextNodes.length).includes('rename') && <button type="button" role="menuitem" disabled={contextActionsDisabled} onClick={() => { const node = contextNodes[0]!; setNodeContextMenu(undefined); setRenamingNode({ nodeId: node.id, value: node.title?.trim() || (node.type === 'group' ? '分组' : node.type === 'html' ? 'HTML' : node.type === 'video' ? '视频' : node.type === 'audio' ? '音频' : node.type === 'text' ? '文本' : node.type === 'media-project' ? node.projectKind === 'video' ? '视频工程' : '音频工程' : '图片') }) }}><HugeiconsIcon icon={Edit02Icon} size={17} strokeWidth={1.7} aria-hidden="true" /><span>重命名</span></button>}
          {canvasContextActions(contextNodes.length).includes('reveal') && <button type="button" role="menuitem" disabled={host.kind !== 'electron' || !canvasNodeFile(contextNodes[0]!)} title={host.kind === 'electron' && canvasNodeFile(contextNodes[0]!) ? undefined : '暂不支持'} onClick={() => void revealContextNode()}><HugeiconsIcon icon={FolderOpenIcon} size={17} strokeWidth={1.7} aria-hidden="true" /><span>{revealContainerLabel(host.platform)}</span></button>}
          <div className="design-canvas-context-menu-separator" role="separator" />
          <button type="button" role="menuitem" className="is-danger" disabled={contextActionsDisabled} onClick={deleteContextNodes}><HugeiconsIcon icon={Delete02Icon} size={17} strokeWidth={1.7} aria-hidden="true" /><span>删除</span></button>
        </div>}
        {groupDelete && <div className="design-canvas-rename-backdrop" onPointerDown={() => setGroupDelete(undefined)}><div className="design-canvas-rename-dialog" role="dialog" aria-modal="true" aria-labelledby="design-group-delete-title" onPointerDown={event => event.stopPropagation()}><h2 id="design-group-delete-title">删除分组及其内容？</h2><p>将同时删除选中的分组及其包含的 {groupDeleteCount} 个容器，可通过撤销恢复。仅收回到主画布请使用「取消分组」。</p><div><button type="button" autoFocus onClick={() => setGroupDelete(undefined)}>取消</button><button type="button" className="is-primary" onClick={() => { const targets = scopeNodes.filter(node => groupDelete.nodeIds.includes(node.id)); setGroupDelete(undefined); void deleteNodes(targets, true) }}>删除分组及内容</button></div></div></div>}
        {groupMove && <div className="design-canvas-rename-backdrop" onPointerDown={() => { if (!groupMoveBusy) setGroupMove(undefined) }}><form className="design-canvas-rename-dialog design-canvas-group-move-dialog" role="dialog" aria-modal="true" aria-labelledby="design-group-move-title" onPointerDown={event => event.stopPropagation()} onSubmit={event => void submitGroupMove(event)}><h2 id="design-group-move-title">移入分组</h2><p>将 {groupMove.nodeIds.length} 个容器移入所选分组，保留内容和相对排布。</p><SelectField label="目标分组" value={groupMove.target ?? ''} autoFocus disabled={groupMoveBusy} options={[{ value: '', label: '选择目标分组', disabled: true }, ...destinationGroups.map(group => ({ value: group.id, label: `${group.title || '未命名分组'}${isNodeLocked(group) ? '（已锁定或处理中）' : ''}`, disabled: isNodeLocked(group) }))]} onChange={target => setGroupMove(current => current && { ...current, target })} /><div><button type="button" disabled={groupMoveBusy} onClick={() => setGroupMove(undefined)}>取消</button><button type="submit" className="is-primary" disabled={groupMoveBusy || !groupMove.target || !destinationGroups.some(group => !isNodeLocked(group))}>{groupMoveBusy ? '正在移入…' : '移入分组'}</button></div></form></div>}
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
          const disabled = imageDisabled || selectedNodeProcessing || selectedCanvasImageIsGif || toolbarNode.locked
          return <div ref={composerRef} className="conversation-composer design-image-composer-position" data-canvas-layout style={imagePromptComposerStyle} onPointerDown={event => event.stopPropagation()}>
            <form className="composer-frame design-background-composer" aria-label={label} onSubmit={event => { event.preventDefault(); if (disabled) return; const failed = splitting?.[toolbarNode.id]?.status === 'failed' && splitting[toolbarNode.id]?.action === action; splitImage(toolbarNode.id, failed, action, imagePromptDraft.trim() || undefined); setImagePromptComposer(undefined); setImagePromptDraft('') }}>
              <textarea ref={imagePromptRef} aria-label={inputLabel} placeholder={placeholder} value={imagePromptDraft} rows={3} maxLength={2000} disabled={disabled} onChange={event => setImagePromptDraft(event.target.value)} onKeyDown={submitOnEnter} />
              <div className="design-background-composer-bar">
                <span className="design-background-composer-action"><HugeiconsIcon icon={icon} size={15} strokeWidth={1.7} aria-hidden="true" /><span>{label}</span></span>
                <Button type="submit" size="icon-sm" className="composer-send" aria-label={`开始${label}`} title={`开始${label}`} disabled={disabled}><HugeiconsIcon icon={ArrowUp02Icon} size={19} strokeWidth={2} aria-hidden="true" /></Button>
              </div>
            </form>
          </div>
        })()}
        {selectedCanvasImage && imageComposerStyle && <div ref={composerRef} className="design-image-composer-position" style={imageComposerStyle}><ImagePromptComposer unavailable={imageDisabled} key={selectedCanvasImage.id} sessionId={sessionId} node={selectedCanvasImage} models={models} disabled={selectedNodeLocked || selectedCanvasImageIsGif} onAspectRatioChange={aspectRatio => resizeImageToAspectRatio(selectedCanvasImage, aspectRatio)} onSubmit={onRegenerateImage ? async (prompt, parameters) => { setGenerating(selectedCanvasImage.id, true); try { await onRegenerateImage(selectedCanvasImage, prompt, parameters) } finally { setGenerating(selectedCanvasImage.id, false) } } : undefined} /></div>}
        {selectedCanvasVideo && videoComposerStyle && <div ref={composerRef} className="design-video-composer-position" hidden={hideVideoComposer} style={videoComposerStyle}><VideoPromptComposer key={selectedCanvasVideo.id} sessionId={sessionId} node={selectedCanvasVideo} models={models} mediaOptions={document?.nodes.flatMap(item => item.id !== selectedCanvasVideo.id && (item.type === 'audio' || item.type === 'video' && !item.empty) && item.source ? [{ id: item.id, title: item.title?.trim() || (item.type === 'audio' ? '音频' : '视频'), sourcePath: `${designPath}/${item.source}`, role: item.type === 'audio' ? 'reference_audio' as const : 'reference_video' as const }] : [])} frameOptions={document?.nodes.flatMap(item => item.type === 'image' && !item.empty ? [{ id: item.id, title: item.title?.trim() || '图片', sourcePath: `${designPath}/${item.source}` }] : [])} textOptions={document?.nodes.flatMap(item => item.type === 'text' && item.content.trim() ? [{ id: item.id, title: item.title?.trim() || '文本', content: item.content }] : [])} disabled={selectedNodeLocked} onAspectRatioChange={aspectRatio => resizeVideoToAspectRatio(selectedCanvasVideo, aspectRatio)} onSubmit={onRegenerateVideo ? async (prompt, parameters, generation) => { setGenerating(selectedCanvasVideo.id, true); try { await onRegenerateVideo(selectedCanvasVideo, prompt, parameters, generation) } finally { setGenerating(selectedCanvasVideo.id, false) } } : undefined} /></div>}
        {showNodeDownload && toolbarNode && nodeDownloadStyle && (toolbarNode.type === 'video'
          ? <button type="button" className="design-canvas-node-download" style={nodeDownloadStyle} aria-label={toolbarNode.clips?.length ? '导出 GIF' : '下载视频'} title={toolbarNode.clips?.length ? '导出 GIF' : '下载视频'} disabled={downloading || toolbarNode.empty || !toolbarNode.source && !toolbarNode.clips?.length} onPointerDown={event => event.stopPropagation()} onClick={() => void (toolbarNode.clips?.length ? exportVideoGif(toolbarNode) : downloadVideo(toolbarNode))}><HugeiconsIcon icon={Download01Icon} size={16} strokeWidth={1.4} aria-hidden="true" /></button>
          : <DropdownMenu>
            <DropdownMenuTrigger className="design-canvas-node-download" style={nodeDownloadStyle} aria-label="下载容器" title="下载" disabled={downloading || toolbarNode.type === 'html' && !toolbarNode.preview} onPointerDown={event => event.stopPropagation()}><HugeiconsIcon icon={Download01Icon} size={16} strokeWidth={1.4} aria-hidden="true" /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={6} className="design-container-menu" onPointerDown={event => event.stopPropagation()}>
              {canDownloadSvg(toolbarNode) && <DropdownMenuItem title="下载原始 SVG 文件（不包含画布上的裁切、旋转、标注等编辑）" onClick={() => void downloadImage(toolbarNode, 'svg')}>SVG 源文件</DropdownMenuItem>}
              {(['png', 'jpg', 'webp'] as const).map(format => <DropdownMenuItem key={format} onClick={() => void downloadImage(toolbarNode, format)}>{format.toUpperCase()}</DropdownMenuItem>)}
              {toolbarNode.type === 'html' && deckMode && <><DropdownMenuSeparator /><DropdownMenuItem disabled={!canExportSlideDeck} title="元素可继续编辑，但不能保证格式与原稿完全一致" onClick={() => void downloadPptx('editable')}>PPTX（可编辑版）</DropdownMenuItem><DropdownMenuItem disabled={!canExportSlideDeck} title="每页以整张图片导出，不可编辑，但可保证格式" onClick={() => void downloadPptx('image')}>PPTX（不可编辑版）</DropdownMenuItem></>}
            </DropdownMenuContent>
          </DropdownMenu>)}
        {toolbarNode && !multiSelection && toolbarNode.type === 'image' && containerToolbarStyle && <div className={'design-canvas-image-toolbar' + (containerToolbarBelow ? ' is-below' : '') } style={containerToolbarStyle} role="toolbar" aria-label="容器工具" onPointerDown={event => event.stopPropagation()}>
          <ToolbarIdentity node={toolbarNode} />
          <span className="design-canvas-image-toolbar-divider" />
          {onPreview && <button type="button" title={toolbarNode.empty ? '暂不支持' : toolbarNode.markups?.length ? '在浏览器中预览原图，不含标注' : '在浏览器中预览图片'} disabled={toolbarNode.empty} onClick={() => onPreview(toolbarNode.id)}>预览</button>}
          {editingNodeId === toolbarNode.id && tool === 'select' && <button type="button" className="is-exit" onClick={() => exitEditing()}>完成</button>}
          {selectedCanvasImage && (tool === 'grid' ? <>
            <GridSizePicker columns={gridColumns.length + 1} rows={gridRows.length + 1} disabled={selectedNodeProcessing} onChange={(columns, rows) => {
              setGridColumns(Array.from({ length: columns - 1 }, (_, index) => (index + 1) / columns))
              setGridRows(Array.from({ length: rows - 1 }, (_, index) => (index + 1) / rows))
            }} />
            <span className="design-canvas-image-toolbar-divider" />
            <button type="button" disabled={selectedNodeProcessing} onClick={() => setTool('select')}>取消</button>
            <button type="button" className="design-crop-confirm" disabled={imageDisabled || selectedNodeProcessing || selectedCanvasImage.locked} onClick={() => sliceImage(selectedCanvasImage)}>{selectedNodeProcessing ? '切图中…' : '生成切图'}</button>
          </> : tool === 'pen' ? <>
            <span className="design-pen-toolbar-status" title={penClosed ? '路径已闭合。拖直角锚点拉出手柄，按住 Alt 移动锚点；已有手柄时直接拖是移动，Alt 调整手柄' : '点击添加直角点；贴着或略超出图片边缘会落到边上。拖动新点拉出手柄，点击首个节点闭合'}>{penAnchors.length} 点 · {penClosed ? '已闭合' : '未闭合'}</span>
            <span className="design-canvas-image-toolbar-divider" />
            <button type="button" disabled={!penAnchors.length || selectedNodeProcessing} title="回退上个节点（⌘/Ctrl+Z 或 Backspace）" aria-label="回退上个节点" onClick={undoPenAnchor}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M5.5 4 2.5 7l3 3" /><path d="M3 7h5.5a4 4 0 0 1 4 4v1" /></svg><span>回退</span></button>
            <button type="button" disabled={!penAnchors.length || selectedNodeProcessing} title="清空全部节点" aria-label="清空全部节点" onClick={() => { setPenAnchors([]); setPenClosed(false) }}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M3.5 4.5h9M6 2.5h4M5 4.5l.5 8h5l.5-8" /><path d="M7 6.5v4M9 6.5v4" /></svg><span>清空</span></button>
            <span className="design-canvas-image-toolbar-divider" />
            <button type="button" title="取消钢笔抠图" onClick={() => setTool('select')}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg><span>取消</span></button>
            <button type="button" className="design-crop-confirm" title="按当前闭合路径生成透明图片" disabled={imageDisabled || !penClosed || penAnchors.length < 3 || selectedNodeProcessing || selectedCanvasImage.locked} onClick={() => penCutoutImage(selectedCanvasImage)}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3.5 8 3 3 6-6" /></svg><span>{selectedNodeProcessing ? '生成中…' : '完成'}</span></button>
          </> : tool === 'crop' ? <>
            <DropdownMenu>
              <DropdownMenuTrigger className="design-crop-ratio-trigger" aria-label="裁剪比例" disabled={selectedNodeProcessing}>{cropRatio}<HugeiconsIcon icon={ArrowDown01Icon} size={14} aria-hidden="true" /></DropdownMenuTrigger>
              <DropdownMenuContent className="design-crop-ratio-menu" align="start" sideOffset={8} onPointerDown={event => event.stopPropagation()}>
                <DropdownMenuRadioGroup value={cropRatio} onValueChange={value => applyCropRatio(value as CropRatio)}>
                  {CROP_RATIO_GROUPS.map((group, groupIndex) => <Fragment key={groupIndex}>
                    {groupIndex > 0 && <DropdownMenuSeparator />}
                    {group.map(ratio => <DropdownMenuRadioItem key={ratio} value={ratio} className={`design-crop-ratio-option${cropRatio === ratio ? ' is-selected' : ''}`}>
                      <span>{ratio}</span>
                      {cropRatioPreviewStyle(ratio) && <i className="design-crop-ratio-preview" style={cropRatioPreviewStyle(ratio)} aria-hidden="true" />}
                    </DropdownMenuRadioItem>)}
                  </Fragment>)}
                </DropdownMenuRadioGroup>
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
            <button type="button" className="design-crop-confirm" disabled={imageDisabled || selectedNodeProcessing || selectedCanvasImage.locked} onClick={() => cropImage(selectedCanvasImage, { crop: cropDraft })}>{selectedNodeProcessing ? '裁剪中…' : '裁剪'}</button>
          </> : tool === 'erase' ? <>
            <InlineSlider compact className="design-erase-size" label="橡皮擦" aria-label="橡皮擦大小" min={8} max={160} step={4} value={eraseSize} format={value => `${value}px`} snapToStops={false} disabled={selectedNodeProcessing} onValueChange={setEraseSize} />
            <button type="button" disabled={!eraseStrokes.length} onClick={clearEraseSelection}>清除</button>
            <button type="button" onClick={() => { clearEraseSelection(); setTool('select') }}>取消</button>
            <button type="button" className="design-crop-confirm" disabled={imageDisabled || !eraseStrokes.length || selectedNodeProcessing || selectedCanvasImage.locked || selectedCanvasImageIsGif} onClick={() => startErase(selectedCanvasImage)}>开始消除</button>
          </> : tool === 'markup' ? <ImageMarkupToolbar tool={markupTool} color={markupColor} size={markupTool === 'text' || selectedCanvasImage.markups?.find(mark => mark.id === markupSelectionId)?.kind === 'text' ? markupTextSize : markupStrokeSize} sizingText={markupTool === 'text' || selectedCanvasImage.markups?.find(mark => mark.id === markupSelectionId)?.kind === 'text'} disabled={selectedNodeProcessing || selectedCanvasImage.locked} canDelete={Boolean(markupSelectionId)} canClear={Boolean(selectedCanvasImage.markups?.length)} onTool={setMarkupTool} onColor={value => { setMarkupColor(value); if (markupSelectionId) setMarkupLive(true) }} onColorCommit={value => { setMarkupColor(value); setMarkupLive(false); const mark = selectedCanvasImage.markups?.find(item => item.id === markupSelectionId); if (mark) commitMarkups(selectedCanvasImage, selectedCanvasImage.markups!.map(item => item.id === mark.id ? applyMarkupStyle(item, value, markupSizePx(item, selectedCanvasImage.width, selectedCanvasImage.height), selectedCanvasImage.width, selectedCanvasImage.height) : item)) }} onSize={value => { if (markupTool === 'text' || selectedCanvasImage.markups?.find(mark => mark.id === markupSelectionId)?.kind === 'text') setMarkupTextSize(value); else setMarkupStrokeSize(value); if (markupSelectionId) setMarkupLive(true) }} onSizeCommit={nextSize => { setMarkupLive(false); const mark = selectedCanvasImage.markups?.find(item => item.id === markupSelectionId); if (mark) commitMarkups(selectedCanvasImage, selectedCanvasImage.markups!.map(item => item.id === mark.id ? applyMarkupStyle(item, item.color, nextSize, selectedCanvasImage.width, selectedCanvasImage.height) : item)) }} onDelete={() => { if (!markupSelectionId || !selectedCanvasImage.markups) return; const markups = selectedCanvasImage.markups.filter(mark => mark.id !== markupSelectionId); setMarkupSelectionId(null); commitMarkups(selectedCanvasImage, markups, null) }} onClear={() => { setMarkupSelectionId(null); commitMarkups(selectedCanvasImage, [], null) }} onDone={() => setTool('select')} /> : <>
            {!imagesOnly && selectedCanvasImageIsGif && <button type="button" title="将 GIF 分帧后放入相邻时间轴" disabled={selectedNodeProcessing || gifExpanding[`${sessionId}:${selectedCanvasImage.id}`]} onClick={() => void openGifTimeline(selectedCanvasImage)}><HugeiconsIcon icon={Layers01Icon} size={16} strokeWidth={1.7} aria-hidden="true" /><span>{gifExpanding[`${sessionId}:${selectedCanvasImage.id}`] ? '分帧中…' : '时间轴编辑'}</span></button>}
            <button type="button" title={selectedCanvasImageIsGif ? '暂不支持处理 GIF 图片' : '涂抹图片中需要消除的区域（快捷键 E）'} disabled={imageDisabled || selectedNodeProcessing || selectedCanvasImage.locked || selectedCanvasImageIsGif} onClick={() => setTool('erase')}><HugeiconsIcon icon={Eraser01Icon} size={16} strokeWidth={1.7} aria-hidden="true" /><span>橡皮擦</span></button>
            <button type="button" title={selectedCanvasImageIsGif ? '暂不支持处理 GIF 图片' : '在容器下方描述要保留的主体，留空则自动识别'} disabled={imageDisabled || selectedNodeProcessing || selectedCanvasImageIsGif} onClick={() => { setImagePromptComposer({ nodeId: selectedCanvasImage.id, action: 'remove_background' }); setImagePromptDraft('') }}><HugeiconsIcon icon={AiBackgroundEraserIcon} size={16} strokeWidth={1.7} aria-hidden="true" /><span>消除背景</span></button>
            {!imagesOnly && <button type="button" title={selectedCanvasImageIsGif ? '暂不支持处理 GIF 图片' : '描述期望的分层数量和内容，再生成可独立移动的透明图层'} disabled={imageDisabled || selectedNodeProcessing || selectedCanvasImageIsGif} onClick={() => { setImagePromptComposer({ nodeId: selectedCanvasImage.id, action: 'extract_layers' }); setImagePromptDraft('') }}><HugeiconsIcon icon={Layers01Icon} size={16} strokeWidth={1.7} aria-hidden="true" /><span>图像分层</span></button>}
            <button type="button" title={selectedCanvasImageIsGif ? '暂不支持处理 GIF 图片' : '描述要重点修复的区域，再生成修复副本'} disabled={imageDisabled || selectedNodeProcessing || selectedCanvasImageIsGif} onClick={() => { setImagePromptComposer({ nodeId: selectedCanvasImage.id, action: 'repair' }); setImagePromptDraft('') }}><HugeiconsIcon icon={RepairIcon} size={16} strokeWidth={1.7} aria-hidden="true" /><span>修复</span></button>
            <button type="button" title={selectedCanvasImageIsGif ? '暂不支持处理 GIF 图片' : '复制图片容器，在副本中生成 2K 高清版本'} disabled={imageDisabled || selectedNodeProcessing || selectedCanvasImageIsGif} onClick={() => splitImage(selectedCanvasImage.id, false, 'upscale')}><HugeiconsIcon icon={SparklesIcon} size={16} strokeWidth={1.7} aria-hidden="true" /><span>高清</span></button>
          </>)}
          {selectedCanvasImage && tool !== 'grid' && tool !== 'pen' && tool !== 'markup' && <DropdownMenu>
            <DropdownMenuTrigger className="design-container-more" aria-label="更多容器操作" title="更多">
              <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><circle cx="4" cy="9" r="1.6" /><circle cx="9" cy="9" r="1.6" /><circle cx="14" cy="9" r="1.6" /></svg>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={8} className="design-container-menu" onPointerDown={event => event.stopPropagation()}>
              <>
                <label className="flex flex-col gap-2 px-2 py-2 text-xs" onKeyDown={event => event.stopPropagation()}>
                  <span>透明度 {Math.round((selectedCanvasImage.opacity ?? 1) * 100)}%</span>
                  <input aria-label="透明度" type="range" min="0" max="1" step="0.05" disabled={selectedNodeProcessing || selectedCanvasImage.locked} value={selectedCanvasImage.opacity ?? 1} onChange={event => setImage({ opacity: Number(event.target.value) })} />
                </label>
                <DropdownMenuItem title="在图片上画笔、放图形和写文字（快捷键 M）" disabled={selectedNodeProcessing || selectedCanvasImage.locked} onClick={() => setTool('markup')}>标注</DropdownMenuItem>
                <DropdownMenuItem disabled={imageDisabled || selectedNodeProcessing || selectedCanvasImage.locked} onClick={() => setTool('crop')}>裁剪</DropdownMenuItem>
                <DropdownMenuItem title="用钢笔路径精确保留图片区域（快捷键 P）" disabled={imageDisabled || selectedNodeProcessing || selectedCanvasImage.locked} onClick={() => setTool('pen')}>钢笔抠图</DropdownMenuItem>
                <DropdownMenuItem disabled={imageDisabled || selectedNodeProcessing || selectedCanvasImage.locked} onClick={() => setTool('grid')}>宫格切图</DropdownMenuItem>
                <DropdownMenuItem disabled={selectedNodeProcessing || selectedCanvasImage.locked} onClick={() => setImage({ flipX: !selectedCanvasImage.flipX })}>翻转</DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
              <DropdownMenuItem variant="destructive" disabled={selectedNodeProcessing || toolbarNode.locked} onClick={() => void deleteImage(toolbarNode)}>删除</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>}
        </div>}
        {toolbarNode && !multiSelection && toolbarNode.type === 'video' && containerToolbarStyle && <div className={'design-canvas-image-toolbar design-canvas-video-toolbar' + (containerToolbarBelow ? ' is-below' : '') } style={containerToolbarStyle} role="toolbar" aria-label="视频容器工具" onPointerDown={event => event.stopPropagation()}>
          <ToolbarIdentity node={toolbarNode} />
          <span className="design-canvas-image-toolbar-divider" />
          <button type="button" disabled={toolbarNode.empty || !toolbarNode.source && !toolbarNode.clips?.length} title={videoPreviewTitle(toolbarNode)} onClick={() => openVideoPreview(toolbarNode)}><svg className="design-video-tool-icon is-preview" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 12S6 6.5 12 6.5 21.5 12 21.5 12 18 17.5 12 17.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="2.25" /></svg><span>预览</span></button>
          <button type="button" disabled={!toolbarNode.source && !toolbarNode.clips?.length || isNodeLocked(toolbarNode)} onClick={() => { if (!beginVideoEditor(toolbarNode.clips?.length ? 'timeline' : 'trim')) return; if (toolbarNode.clips?.length) setTimelineVideoId(toolbarNode.id); else setTrimmingVideoId(toolbarNode.id) }}><svg className="design-video-tool-icon is-trim" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="m8.2 8.2 12 12M8.2 15.8 20.2 3.8M14 12h2m3 0h2" /></svg><span>{toolbarNode.clips?.length ? '编辑序列' : '剪辑'}</span></button>
          {!toolbarNode.clips?.length && <><button type="button" disabled={!toolbarNode.source || toolbarNode.empty || Boolean(toolbarNode.clips?.length) || isNodeLocked(toolbarNode) || subtitleSaving} aria-pressed={Boolean(toolbarNode.subtitles?.length)} onClick={() => openVideoSubtitles(toolbarNode)}><span className="design-video-tool-icon is-subtitle" aria-hidden="true" /><span>字幕</span></button>
          <button type="button" disabled={!toolbarNode.source || toolbarNode.empty || !toolbarNode.durationMs || isNodeLocked(toolbarNode)} aria-pressed={Boolean(toolbarNode.audioTracks?.length)} onClick={() => { if (!beginVideoEditor('audio')) return; viewport.current?.querySelector<HTMLVideoElement>(`[data-canvas-node="${toolbarNode.id}"] video`)?.pause(); setAudioVideoId(toolbarNode.id) }}><svg className="design-video-tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M9 18V5l12-2v13M9 9l12-2" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></svg><span>音轨</span></button>
          <button type="button" disabled={!toolbarNode.source || toolbarNode.empty || Boolean(toolbarNode.clips?.length) || isNodeLocked(toolbarNode)} aria-pressed={hasColorGrading(toolbarNode.colorGrading)} onClick={() => { if (beginVideoEditor('color')) setColoringVideoId(toolbarNode.id) }}><span className="design-video-tool-icon is-color" aria-hidden="true" /><span>调色</span></button>
          <button type="button" disabled={!toolbarNode.source || toolbarNode.empty || selectedNodeProcessing || extractingAudio[`${sessionId}:${toolbarNode.id}`]} onClick={() => void extractVideoAudio(toolbarNode)}><svg className="design-video-tool-icon is-audio" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 4H5v5m0 6v5h3m8-16h3v5m0 6v5h-3M10 15V8l5-1v7" /><ellipse cx="8" cy="16" rx="2" ry="1.5" /><ellipse cx="13" cy="15" rx="2" ry="1.5" /></svg><span>{extractingAudio[`${sessionId}:${toolbarNode.id}`] ? '分离中…' : '音频分离'}</span></button></>}
          {Boolean(toolbarNode.clips?.length) && <button type="button" disabled={downloading} onClick={() => void exportVideoGif(toolbarNode)}><HugeiconsIcon icon={Download01Icon} size={16} strokeWidth={1.7} aria-hidden="true" /><span>{downloading ? '导出中…' : '导出 GIF'}</span></button>}
          {Boolean(toolbarNode.clips?.length) && <span className="image-sequence-toolbar-summary">{toolbarNode.clips!.length} 帧 · {((toolbarNode.durationMs ?? 0) / 1000).toFixed(2)} 秒</span>}
          <DropdownMenu>
            <DropdownMenuTrigger className="design-container-more" aria-label="更多视频操作" title="更多"><svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><circle cx="4" cy="9" r="1.6" /><circle cx="9" cy="9" r="1.6" /><circle cx="14" cy="9" r="1.6" /></svg></DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={8} className="design-container-menu design-video-history-menu" onPointerDown={event => event.stopPropagation()}>
              <DropdownMenuItem disabled={isNodeLocked(toolbarNode) || Boolean(toolbarNode.clips?.length)} title={toolbarNode.clips?.length ? '图片序列暂不支持水印' : undefined} onClick={() => openVideoWatermark(toolbarNode)}><span className="flex items-center gap-2"><svg className="design-video-tool-icon is-watermark" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6a3 3 0 0 1 6 0c0 2-1 3-1 5v2h3a2 2 0 0 1 2 2v2H5v-2a2 2 0 0 1 2-2h3v-2c0-2-1-3-1-5ZM3 21h18" /></svg><span>水印</span></span></DropdownMenuItem>
              <DropdownMenuItem disabled={!toolbarNode.source || toolbarNode.empty || Boolean(toolbarNode.clips?.length) || isNodeLocked(toolbarNode)} title={videoFrameGrabTitle(toolbarNode, isNodeLocked(toolbarNode))} onClick={() => openVideoFrame(toolbarNode)}><span className="flex items-center gap-2"><svg className="design-video-tool-icon is-frame" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 4H5.5A1.5 1.5 0 0 0 4 5.5V8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16" /><circle cx="12" cy="12" r="2.25" /></svg><span>截帧</span></span></DropdownMenuItem>
              <DropdownMenuSeparator />
              {!toolbarNode.clips?.length && (toolbarNode.versions?.length ?? 0) > 0 ? <><div className="design-video-history-title">历史版本</div>{toolbarNode.versions!.slice().reverse().map((version, index) => <DropdownMenuItem key={version.id} disabled={selectedNodeProcessing} onClick={() => restoreVideoVersion(toolbarNode, version)}><span>版本 {toolbarNode.versions!.length - index}</span><small>{new Date(version.createdAt).toLocaleString()}</small></DropdownMenuItem>)}<DropdownMenuSeparator /></> : null}
              <DropdownMenuItem variant="destructive" disabled={selectedNodeProcessing} onClick={() => void deleteImage(toolbarNode)}>删除</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>}
        {toolbarNode && !multiSelection && toolbarNode.type === 'audio' && containerToolbarStyle && <div className={'design-canvas-image-toolbar design-canvas-audio-toolbar' + (containerToolbarBelow ? ' is-below' : '') } style={containerToolbarStyle} role="toolbar" aria-label="音频容器工具" onPointerDown={event => event.stopPropagation()}>
          <ToolbarIdentity node={toolbarNode} />
          <span className="design-canvas-image-toolbar-divider" />
          <button type="button" disabled={selectedNodeProcessing} onClick={() => setTrimmingAudioId(toolbarNode.id)}><svg className="design-video-tool-icon is-trim" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="m8.2 8.2 12 12M8.2 15.8 20.2 3.8M14 12h2m3 0h2" /></svg><span>剪辑</span></button>
          <DropdownMenu>
            <DropdownMenuTrigger className="design-container-more" aria-label="更多音频操作" title="更多"><svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><circle cx="4" cy="9" r="1.6" /><circle cx="9" cy="9" r="1.6" /><circle cx="14" cy="9" r="1.6" /></svg></DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={8} className="design-container-menu" onPointerDown={event => event.stopPropagation()}><DropdownMenuItem variant="destructive" disabled={selectedNodeProcessing} onClick={() => void deleteImage(toolbarNode)}>删除</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu>
        </div>}
        {toolbarNode && !multiSelection && toolbarNode.type === 'media-project' && containerToolbarStyle && <div className={'design-canvas-image-toolbar media-project-toolbar' + (containerToolbarBelow ? ' is-below' : '') } style={containerToolbarStyle} role="toolbar" aria-label={`${toolbarNode.projectKind === 'video' ? '视频' : '音频'}工程工具`} onPointerDown={event => event.stopPropagation()}>
          <ToolbarIdentity node={toolbarNode} />
          <span className="design-canvas-image-toolbar-divider" />
          <button type="button" disabled={selectedNodeProcessing} onClick={() => onOpenMediaProject?.(toolbarNode.id)}>打开工程</button>
          <button type="button" className="media-project-toolbar-export" disabled={!toolbarNode.durationMs || selectedNodeProcessing} onClick={() => onOpenMediaProject?.(toolbarNode.id)}>导出</button>
          <span className="media-project-toolbar-tracks">{toolbarNode.tracks.length} 条轨道</span>
          <MediaProjectExportStatus sessionId={sessionId} nodeId={toolbarNode.id} availableWidth={240} onLocateResult={locateCanvasResult} />
          <DropdownMenu><DropdownMenuTrigger className="design-container-more" aria-label="更多工程操作" title="更多"><svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><circle cx="4" cy="9" r="1.6" /><circle cx="9" cy="9" r="1.6" /><circle cx="14" cy="9" r="1.6" /></svg></DropdownMenuTrigger><DropdownMenuContent align="end" sideOffset={8} className="design-container-menu" onPointerDown={event => event.stopPropagation()}><DropdownMenuItem variant="destructive" disabled={selectedNodeProcessing} onClick={() => void deleteImage(toolbarNode)}>删除</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
        </div>}
        {toolbarNode && !multiSelection && toolbarNode.type === 'group' && containerToolbarStyle && <div className={'design-canvas-image-toolbar' + (containerToolbarBelow ? ' is-below' : '')} style={containerToolbarStyle} role="toolbar" aria-label="分组容器工具" onPointerDown={event => event.stopPropagation()}>
          <ToolbarIdentity node={toolbarNode} />
          <span className="design-canvas-image-toolbar-divider" />
          <button type="button" title="按容器名称排序，以统一间距排列组内容器，保留原尺寸" disabled={selectedNodeProcessing || (document?.nodes.filter(node => node.groupId === toolbarNode.id).length ?? 0) < 2} onClick={() => void arrangeGroup(toolbarNode)}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></svg><span>分组排布</span></button>
        </div>}
        {toolbarNode && !multiSelection && toolbarNode.type === 'text' && containerToolbarStyle && <div className={'design-canvas-image-toolbar design-canvas-text-toolbar' + (containerToolbarBelow ? ' is-below' : '') } style={containerToolbarStyle} role="toolbar" aria-label="文本容器工具" onPointerDown={event => event.stopPropagation()}>
          <ToolbarIdentity node={toolbarNode} />
          <span className="design-canvas-image-toolbar-divider" />
          <button type="button" title="只读预览完整文本" onClick={() => setTextPreviewId(toolbarNode.id)}>预览</button>
          {toolbarNode.production && document && <button type="button" onClick={() => setSourceChangesId(toolbarNode.id)}>{productionState(toolbarNode, document).sourceUpdates.length ? '来源已变化 · 查看差异' : '查看来源版本'}</button>}
          {onSendTextPrompt && productionManuscriptAction(toolbarNode, document) && <button type="button" disabled={selectedNodeLocked || textWorkflowDisabled || agentRunning || productionSending || !toolbarNode.content.trim()} onClick={() => void startProduction(toolbarNode.id)}>{productionSending ? '正在启动…' : productionManuscriptAction(toolbarNode, document)?.label}</button>}
        </div>}
        {toolbarNode && !multiSelection && toolbarNode.type === 'html' && containerToolbarStyle && <div className={'design-canvas-editing-toolbar' + (containerToolbarBelow ? ' is-below' : '') } style={containerToolbarStyle} role="toolbar" aria-label="容器工具" onPointerDown={event => event.stopPropagation()}>
          <ToolbarIdentity node={toolbarNode} />
          <span className="design-canvas-image-toolbar-divider" />
          {!deckMode && onPreview && <button type="button" title={supportsBrowserPreview(designType, [toolbarNode]) ? '在浏览器中预览当前画布' : '暂不支持'} disabled={!supportsBrowserPreview(designType, [toolbarNode])} onClick={() => onPreview(toolbarNode.id)}>预览</button>}
          {designType === 'image' && toolbarNode.preview && !toolbarNode.passThrough && <button type="button" title="从旧海报的预览图生成可独立移动的图层" disabled={selectedNodeProcessing} onClick={() => splitImage(toolbarNode.id)}><HugeiconsIcon icon={Layers01Icon} size={16} strokeWidth={1.7} aria-hidden="true" /><span>图像分层</span></button>}
          {editingHtmlId === toolbarNode.id
            ? <button type="button" className="is-exit" onClick={() => exitEditing()}>完成</button>
            : <button type="button" disabled={selectedNodeProcessing} onClick={() => beginEditing(toolbarNode)}>编辑</button>}
          <DropdownMenu>
            <DropdownMenuTrigger className="design-container-more" aria-label="更多容器操作" title="更多" disabled={selectedNodeProcessing}>
              <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><circle cx="4" cy="9" r="1.6" /><circle cx="9" cy="9" r="1.6" /><circle cx="14" cy="9" r="1.6" /></svg>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={8} className="design-container-menu" onPointerDown={event => event.stopPropagation()}>
              <DropdownMenuItem variant="destructive" disabled={selectedNodeProcessing || toolbarNode.locked} onClick={() => void deleteImage(toolbarNode)}>删除</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>}
        {gifTimelineInfo && <div className="video-trim-backdrop" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget && !gifExpanding[`${sessionId}:${gifTimelineInfo.nodeId}`]) setGifTimelineInfo(undefined) }}>
          <section className="video-trim-dialog gif-timeline-dialog" role="dialog" aria-modal="true" aria-labelledby="gif-timeline-title" onPointerDown={event => event.stopPropagation()}>
            <header><div><h2 id="gif-timeline-title">选择 GIF 编辑区间</h2><p>GIF 共 {gifTimelineInfo.frameCount} 帧 · {(gifTimelineInfo.durationMs / 1000).toFixed(1)} 秒；一次最多展开 10 秒</p></div><button type="button" aria-label="关闭 GIF 区间选择" disabled={Boolean(gifExpanding[`${sessionId}:${gifTimelineInfo.nodeId}`])} onClick={() => setGifTimelineInfo(undefined)}>×</button></header>
            <div className="gif-timeline-range">
              <label><span>开始时间</span><strong>{(gifTimelineInfo.startMs / 1000).toFixed(1)}s</strong></label>
              <input aria-label="GIF 编辑开始时间" type="range" min="0" max={Math.max(0, gifTimelineInfo.durationMs - 10_000)} step="100" value={gifTimelineInfo.startMs} disabled={Boolean(gifExpanding[`${sessionId}:${gifTimelineInfo.nodeId}`])} onChange={event => setGifTimelineInfo(current => current ? { ...current, startMs: Number(event.target.value) } : current)} />
              <div><span>0s</span><span>结束 {(Math.min(gifTimelineInfo.durationMs, gifTimelineInfo.startMs + 10_000) / 1000).toFixed(1)}s</span><span>{(gifTimelineInfo.durationMs / 1000).toFixed(1)}s</span></div>
            </div>
            <footer><button type="button" disabled={Boolean(gifExpanding[`${sessionId}:${gifTimelineInfo.nodeId}`])} onClick={() => setGifTimelineInfo(undefined)}>取消</button><button type="button" className="is-primary" disabled={Boolean(gifExpanding[`${sessionId}:${gifTimelineInfo.nodeId}`])} onClick={() => void expandGifTimeline(gifTimelineInfo.nodeId, gifTimelineInfo.startMs)}>{gifExpanding[`${sessionId}:${gifTimelineInfo.nodeId}`] ? '分帧中…' : '展开到时间轴'}</button></footer>
          </section>
        </div>}
        {sequenceDrop && <div className="video-trim-backdrop" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget && !importBusy) setSequenceDrop(undefined) }}>
          <section className="video-trim-dialog image-sequence-gif-dialog" role="dialog" aria-modal="true" aria-labelledby="sequence-gif-title" onPointerDown={event => event.stopPropagation()} onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape' && !importBusy) setSequenceDrop(undefined) }}>
            <header><div><h2 id="sequence-gif-title">展开 GIF 动画帧？</h2><p>保留原 GIF，将动画帧按原有时长追加到图片序列，不会只取第一帧。</p></div></header>
            <p className="image-sequence-gif-description">每个 GIF 取前 10 秒，超过 120 帧时抽帧；整条序列最多 120 帧。可在编辑序列中调整顺序、时长和循环。</p>
            <footer><button type="button" autoFocus disabled={importBusy} onClick={() => setSequenceDrop(undefined)}>取消</button><button type="button" className="is-primary" disabled={importBusy} onClick={() => void commitSequenceImages(sequenceDrop.nodeId, sequenceDrop.images.map(image => ({ ...image, expandGif: true })))}>{importBusy ? '分帧中…' : '展开动画帧并添加'}</button></footer>
          </section>
        </div>}
        {timelineVideo && <VideoTimelineDialog key={`${sessionId}:${timelineVideo.id}`} sessionId={sessionId} designPath={designPath} node={timelineVideo} onClose={() => setTimelineVideoId(undefined)} onConfirm={(clips, loopCount, original, canvas) => applyVideoTimeline(original ?? timelineVideo, clips, loopCount, canvas)} />}
        {coloringVideo && <VideoColorDialog key={`${sessionId}:${coloringVideo.id}`} sessionId={sessionId} designPath={designPath} node={coloringVideo} onClose={() => setColoringVideoId(undefined)} onConfirm={async (colorGrading, source) => {
          const latest = useDesignCanvas.getState().documents[sessionId]?.nodes.find(node => node.id === coloringVideo.id)
          if (!latest || latest.type !== 'video' || isNodeLocked(latest)) throw new Error('视频当前不可编辑，请稍后重试')
          if (latest.source !== source) throw new Error('视频源已变更，请重新打开调色工具')
          await apply(sessionId, { type: 'node.update', nodeId: latest.id, patch: { type: 'video', colorGrading } })
          setColoringVideoId(undefined)
          toast.success(colorGrading ? '调色已应用，原视频已保留' : '调色已重置')
        }} />}
        {frameVideo && <VideoFrameDialog sessionId={sessionId} designPath={designPath} node={frameVideo} busy={Boolean(capturingFrame[`${sessionId}:${frameVideo.id}`])} onClose={() => setFrameVideoId(undefined)} onConfirm={timeMs => void grabVideoFrame(frameVideo, timeMs)} />}
        {audioVideo && <VideoAudioDialog key={`${sessionId}:${audioVideo.id}`} sessionId={sessionId} designPath={designPath} node={audioVideo} sources={nodes.flatMap(node => node.type === 'audio' ? [projectSourceFromNode(node)].filter((source): source is NonNullable<typeof source> => Boolean(source)) : [])} disabled={isNodeLocked(audioVideo)} onClose={() => { if (!audioSaving) setAudioVideoId(undefined) }} onConfirm={saveVideoAudio} />}
        {previewVideo && <VideoPreviewDialog sessionId={sessionId} designPath={designPath} node={previewVideo} onClose={() => setPreviewVideoId(undefined)} />}
        {trimmingVideo && <VideoTrimDialog sessionId={sessionId} designPath={designPath} node={trimmingVideo} onClose={() => setTrimmingVideoId(undefined)} onConfirm={(startMs, endMs) => applyVideoTrim(trimmingVideo, startMs, endMs)} />}
        {trimmingAudio && <AudioTrimDialog sessionId={sessionId} designPath={designPath} node={trimmingAudio} onClose={() => setTrimmingAudioId(undefined)} onConfirm={(startMs, endMs) => applyAudioTrim(trimmingAudio, startMs, endMs)} />}
        {watermarkingVideo && <VideoWatermarkDialog node={watermarkingVideo} style={watermarkDialogStyle} onPreview={setWatermarkPreview} onClose={() => { setWatermarkingVideoId(undefined); setWatermarkPreview(undefined) }} onConfirm={watermark => applyVideoWatermark(watermarkingVideo, watermark)} onRemove={() => applyVideoWatermark(watermarkingVideo, null)} />}
        {subtitlingVideo && subtitleEditor && <VideoSubtitleTimeline key={`timeline:${sessionId}:${subtitlingVideo.id}:${subtitlingVideo.source}`} node={subtitlingVideo} editor={subtitleEditor} videoRoot={viewport} style={subtitleTimelineStyle} onClose={() => { if (!subtitleSaving) setSubtitleDraft(undefined) }} onConfirm={saveVideoSubtitles} />}
        {subtitlingVideo && subtitleEditor && <VideoSubtitlePanel key={`${sessionId}:${subtitlingVideo.id}:${subtitlingVideo.source}`} node={subtitlingVideo} editor={subtitleEditor} style={subtitleDialogStyle} onClose={() => { if (!subtitleSaving) setSubtitleDraft(undefined) }} />}
        {compositionMode && <div className={'design-canvas-compose-hint' + (canCompose ? ' is-ready' : '')} role="status">{selectedNodes.length === 0 ? '请选择要合成的图片和文字容器，可点击或框选' : compositionHint}<span>Esc 取消</span></div>}
        {assetPanel && <CanvasAssetSidebar sessionId={sessionId} designType={deckMode ? 'slide_deck' : designType} mode={assetPanel} layers={canvasLayerItems} selectedId={selected} refreshKey={document?.updatedAt ?? 0} onModeChange={setAssetPanel} onFocus={nodeId => { const node = document?.nodes.find(item => item.id === nodeId); if (node) focusLayer(node) }} onReorder={reorderLayer} onMove={moveLayer} onPlace={(path, name) => void placeAsset(path, name)} onUpload={files => void importLocalFiles(files, viewCenter())} onClose={() => setAssetPanel(null)} />}
        <div className="design-canvas-global-toolbar" role="toolbar" aria-label="画布工具" onPointerDown={event => event.stopPropagation()}>
          <div className="design-global-toolbar-group">
            <button type="button" className="design-global-icon-button" aria-label="画布" title="画布上的文件" aria-pressed={assetPanel === 'canvas'} aria-expanded={assetPanel === 'canvas'} onClick={() => toggleAssetPanel('canvas')}><HugeiconsIcon icon={CanvasIcon} size={16} strokeWidth={1.5} aria-hidden="true" /></button>
            <button type="button" className="design-global-icon-button" aria-label="素材" title="可添加到画布的图片素材" aria-pressed={assetPanel === 'workspace'} aria-expanded={assetPanel === 'workspace'} onClick={() => toggleAssetPanel('workspace')}><HugeiconsIcon icon={Folder01Icon} size={16} strokeWidth={1.5} aria-hidden="true" /></button>
            {selectedNodes.length > 0 && selectedNodes.every(node => node.type === 'video' && !node.empty && node.source) && <button type="button" disabled={selectedNodes.some(node => isNodeLocked(node)) || productionSending} onClick={() => void createVideoProject(selectedNodes.map(node => node.id)).catch(error => notifyError(error, '创建工程失败'))}>创建所选视频工程</button>}
          </div>
          <div className="design-global-toolbar-group">
          <DropdownMenu>
            <DropdownMenuTrigger className="design-global-tool-picker" aria-label={tool === 'hand' || spacePan ? '移动画布，快捷键 H，按住空格临时移动' : '选择画布工具，快捷键 V'} aria-keyshortcuts={tool === 'hand' || spacePan ? 'H Space' : 'V'} data-tip={tool === 'hand' || spacePan ? '快捷键 H，按住空格临时移动' : '快捷键 V'}>
              {tool === 'hand' || spacePan ? <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M5.3 7V3.8a1 1 0 0 1 2 0V7 3a1 1 0 0 1 2 0v4-2.4a1 1 0 0 1 2 0V7l.3-.9a1 1 0 0 1 1.9.6l-1 3.5A4 4 0 0 1 8.7 13H8a4 4 0 0 1-3.5-2.1L2.7 7.6a1 1 0 0 1 1.7-1L5.3 8V7Z" /></svg> : <HugeiconsIcon icon={Cursor01Icon} size={16} strokeWidth={1.5} aria-hidden="true" />}
              <span>{tool === 'hand' || spacePan ? '移动' : '选择'}</span><HugeiconsIcon className="design-global-tool-chevron" icon={ArrowDown01Icon} size={12} strokeWidth={1.5} aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" sideOffset={10} className="design-tool-menu" onPointerDown={event => event.stopPropagation()}>
              <DropdownMenuItem className={tool === 'select' && !spacePan ? 'is-active' : undefined} title="快捷键 V" aria-keyshortcuts="V" onClick={() => selectTool('select')}><span className="design-tool-menu-check">{tool === 'select' && !spacePan ? '✓' : ''}</span><HugeiconsIcon icon={Cursor01Icon} size={16} strokeWidth={1.5} aria-hidden="true" /><span>选择</span></DropdownMenuItem>
              <DropdownMenuItem className={tool === 'hand' || spacePan ? 'is-active' : undefined} title="快捷键 H" aria-keyshortcuts="H" onClick={() => selectTool('hand')}><span className="design-tool-menu-check">{tool === 'hand' || spacePan ? '✓' : ''}</span><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M5.3 7V3.8a1 1 0 0 1 2 0V7 3a1 1 0 0 1 2 0v4-2.4a1 1 0 0 1 2 0V7l.3-.9a1 1 0 0 1 1.9.6l-1 3.5A4 4 0 0 1 8.7 13H8a4 4 0 0 1-3.5-2.1L2.7 7.6a1 1 0 0 1 1.7-1L5.3 8V7Z" /></svg><span>移动</span></DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          </div>
          {activeGroup && <div className="design-global-toolbar-group">
          <button type="button" aria-label="分组排布" title="按容器名称排序，以统一间距排列当前组的全部容器，保留原尺寸" disabled={activeGroupLocked || scopeNodes.length < 2} onClick={() => void arrangeGroup(activeGroup)}><HugeiconsIcon icon={GridViewIcon} size={16} strokeWidth={1.5} aria-hidden="true" /><span>分组排布</span></button>
          </div>}
          {!activeGroup && allowComposition && <div className="design-global-toolbar-group">
          <div className="design-global-compose-group">
            <button type="button" className="design-global-compose" aria-pressed={compositionMode} disabled={requestingComposition || (compositionMode && !canCompose)} title={compositionMode ? compositionHint : '选择多个容器并合成为新的图片容器'} onClick={() => compositionMode ? compositeNode && void requestComposition(compositeNode.id) : activateComposition()}><HugeiconsIcon icon={MagicWand01Icon} size={16} strokeWidth={1.5} aria-hidden="true" /><span>{requestingComposition ? '正在合成…' : compositionMode ? canCompose ? `${compositeMode === 'current' ? '按当前效果合成' : '自动对齐合成'} · ${selectedNodes.length}` : '请选择容器' : '合成图片'}</span></button>
            <DropdownMenu>
              <DropdownMenuTrigger className="design-global-compose-menu" aria-label="选择合成模式" disabled={requestingComposition} onClick={() => { if (!compositionMode) activateComposition() }}><HugeiconsIcon icon={ArrowDown01Icon} size={12} strokeWidth={1.5} aria-hidden="true" /></DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top" sideOffset={10} className="design-compose-mode-menu">
                <DropdownMenuRadioGroup value={compositeMode} onValueChange={value => setCompositeMode(value as CanvasCompositeMode)}>
                  <DropdownMenuRadioItem value="current"><span><strong>按当前效果合成</strong><small>保留位置、旋转、裁剪和透明度</small></span></DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="align"><span><strong>自动对齐后合成</strong><small>以图片容器为基准精确重叠</small></span></DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          </div>}
          {deckMode && <div className="design-global-toolbar-group">
          <button type="button" disabled={downloading || repairingPptx || textWorkflowDisabled || agentRunning || !onPptxRepairBatch || !canExportSlideDeck} title="检查整稿并批量修正排版问题，每轮统一复检，最多 3 轮" onClick={() => void repairPptxLayout()}><HugeiconsIcon icon={TextCheckIcon} size={16} strokeWidth={1.5} aria-hidden="true" /><span>{repairingPptx ? (pptxRepairStatus ?? '校对排版中…') : '校对排版'}</span></button>
          <button type="button" aria-label="预览 PPT" title="预览整份可编辑 PPTX；页面内容未变时复用已有文件" disabled={downloading || repairingPptx || !canExportSlideDeck} onClick={() => void previewDelivery()}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></svg>
            <span>{deliveryBusy ? (pptxProgressLabel ?? '正在准备预览…') : '预览 PPT'}</span>
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger disabled={downloading || repairingPptx || !canExportSlideDeck} title="另存已有 PPTX；图片版单独生成"><HugeiconsIcon icon={Download01Icon} size={16} strokeWidth={1.5} aria-hidden="true" /><span>{deliveryBusy ? '下载' : (pptxProgressLabel ?? (downloading ? '正在导出…' : '下载'))}</span></DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top" sideOffset={10} className="design-container-menu design-compose-mode-menu">
              <DropdownMenuItem title="将已导出的 PPTX 复制到所选位置，不重新生成或校对" onClick={() => void downloadPptx('editable')}><span><strong>可编辑 PPTX</strong><small>保存当前交付文件，不重复生成</small></span></DropdownMenuItem>
              <DropdownMenuItem title="每页以整张图片导出，不可编辑，但可保证格式" onClick={() => void downloadPptx('image')}><span><strong>不可编辑版本（图片）</strong><small>不可单独编辑，可保证格式</small></span></DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          </div>}
          <CanvasHelpMenu onOpenSettings={onOpenSettings} onOpenFeedback={onOpenFeedback} shortcutContext={{ tool, nodeTypes: scopeNodes.map(node => node.type), selectedTypes: scopeNodes.filter(node => selection.nodeIds.includes(node.id)).map(node => node.type), textEditing: Boolean(editingText), composition: compositionMode, inGroup: Boolean(activeGroupId) }} />
        </div>
        <CanvasRecentResults key={`recent:${sessionId}`} document={document} activeGroupId={activeGroupId} offset={offset} scale={scale} size={viewportSize} onLocate={nodeId => locateCanvasResult(nodeId, true)} followTextResults={agentRunning && !interaction && !editingText && !previewText} onReveal={nodeId => locateCanvasResult(nodeId, true, false)} />
        <CanvasNavigation key={sessionId} viewport={viewport} nodes={navigationNodes} offset={offset} scale={scale} fitMode={zoomMode === 'fit'} fitRevision={fitRevision} followNodeChanges={agentRunning} fitWebPages={designType === 'prototype'} fitInsets={fitInsets} focusedNodeId={selected} activeNodeIds={minimapActiveNodeIds} completedNodeIds={minimapCompletedNodeIds} appearance={appearance} onAppearance={next => { setAppearance(next); writeCanvasAppearance(sessionId, next) }} onView={updateView} onFocusNode={nodeId => { const node = document?.nodes.find(item => item.id === nodeId && !item.hidden); if (node) focusFromMinimap(node) }} onClose={onClose} />
        {interaction?.kind === 'crop' && pointer && interaction.node && <div className="design-canvas-crop-hint">拖动框选保留区域</div>}
        {tool === 'erase' && selectedCanvasImage && !interaction && <div className="design-canvas-crop-hint">在图片上涂抹要消除的区域</div>}
        {toolbarNode && layerPanelStyle && <div className={'design-canvas-layer-panel' + (layerPanelOpen ? ' is-open' : '')} style={layerPanelStyle} onPointerDown={event => event.stopPropagation()} onMouseEnter={() => setLayerPanelOpen(true)} onMouseLeave={() => setLayerPanelOpen(false)}>
          <button type="button" className="design-canvas-layer-panel-trigger" aria-label={`${toolbarNode.title || '当前容器'}的图层列表`} aria-expanded={layerPanelOpen} onClick={() => setLayerPanelOpen(open => !open)}><HugeiconsIcon icon={Layers01Icon} size={15} strokeWidth={1.7} aria-hidden="true" /><span>{containerLayers.length} 个图层</span></button>
          {layerPanelOpen && <div className="design-canvas-layer-panel-list" role="listbox" aria-label={`${toolbarNode.title || '当前容器'}的图层列表`}>
            {containerLayers.map(candidate => <button key={candidate.id} type="button" role="option" aria-selected={selected === candidate.id} className={selected === candidate.id ? 'is-active' : ''} onClick={() => beginEditing(candidate)}><span className="design-layer-kind">{candidate.layerKind === 'background' ? '背景' : candidate.layerKind === 'text' ? '文字' : candidate.layerKind === 'effect' ? '效果' : '对象'}</span><span className="design-layer-name">{candidate.title || candidate.id.slice(0, 6)}</span></button>)}
          </div>}
        </div>}
        {document && sourceChangesRoot && <ProductionSourceChanges root={sourceChangesRoot} document={document} disabled={productionSending || agentRunning || Boolean(textWorkflowDisabled)} onClose={() => setSourceChangesId(undefined)} onCreate={sourceChangesRoot.production!.kind === 'storyboard' ? () => { const root = sourceChangesRoot; setSourceChangesId(undefined); void startProduction(root.production!.source.nodeId) } : undefined} />}
        {error && !document && <div className="design-canvas-overlay is-error">{error}</div>}
      </div>
    </div>
  </section>
}

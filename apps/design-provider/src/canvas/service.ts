/**
 * [INPUT]: 依赖设计会话、CanvasStore、媒体资源、图片工具与宿主注入的 fetch。
 * [OUTPUT]: 导出 DesignCanvasService，读写画布节点、导入资源并保存可信目录预览。
 * [POS]: 画布操作服务；持久化交给存储层，远程预览沿用设计进程的网络策略。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import { isAbsolute, join, relative, sep } from 'node:path'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import sharp, { type Metadata } from 'sharp'
import { RequestError } from '@agentclientprotocol/sdk'
import { MAX_CANVAS_BATCH_OPERATIONS, videoSequenceCanvas, videoSequenceCrop } from '@monkeyai/protocol'
import type { CanvasExtractedMediaImport, CanvasExportUploadRequest, CanvasMediaImportSource, AudioCanvasNode, CanvasApplyResponse, CanvasAtomicOperation, CanvasCompositeMode, CanvasDocument, CanvasGetResponse, CanvasNode, CanvasOperation, CanvasPreviewLayer, CanvasSelection, HtmlCanvasNode, ImageCanvasNode, MediaProjectCanvasNode, MediaProjectMediaClip, MediaProjectTrack, TextCanvasNode, VideoCanvasNode, VideoGenerationParameters, VideoTimelineClip } from '@monkeyai/protocol'
import { CanvasError, CanvasStore, parseCanvasOperation } from './store.ts'
import { CanvasActivity } from './activity.ts'
import { composeMediaProject, type CompositionInput } from './composition.ts'
import { planStoryGroup, type StoryGroupInput } from './story-groups.ts'
import { avoidContainerOverlap, placementNear, placementText, textPlacementNear, visiblePlacementSource } from './source-placement.ts'
import { CanvasExportUploads } from './export-uploads.ts'
import type { CanvasBezierAnchor, CanvasCrop, CanvasPoint } from '@monkeyai/protocol'
import { MediaArtifactStore, isSafeSvg } from '../media/artifacts.ts'
import { cropCanvasImage, sliceCanvasImage, validateGridLines } from '../media/crop.ts'
import { assignImageMarkups } from './image-markups.ts'
import { compositeMarkedImage } from './markup-view.ts'
import { layerBounds } from '../media/layer-bounds.ts'
import type { DesignSessions } from '../sessions.ts'
import { designState } from '../task/task.ts'

/** 合成预览只用于查看，高清原图保留在画布资源和输出文件中。 */
const MAX_COMPOSITE_PREVIEW_EDGE = 1024

/**
 * HarmonyOS 上 libvips 的 JPEG 编码器不可用：mozjpeg 走 Emscripten 的 MEMFS，
 * wbuffer_write 失败后进程直接 SIGSEGV（catch 进不去）。实测按尺寸不稳定
 * （8px/32px/512px 崩，256px/1024px 正常），只能整体绕开。
 * 只影响「需要重编码」的路径；原始 JPEG 不经重编码时会原样保留。
 */
// Node 的 Platform 类型不含 'ohos'（鸿蒙运行时确实返回 'ohos'），用 string 比较绕过收窄
const jpegEncoderUnavailable = (process.platform as string) === 'ohos'

const MAX_COMPOSITE_PREVIEW_BYTES = 2 * 1024 * 1024
const groupMembership = (groupId?: string): { groupId?: string } => groupId === undefined ? {} : { groupId }

function preferredContainerSize(document: CanvasDocument, type: Exclude<CanvasNode['type'], 'group'>, width: number, height: number, fallbackLongEdge?: number) {
  const longEdge = document.containerLongEdges?.[type] ?? fallbackLongEdge
  const scale = longEdge === undefined ? 1 : longEdge / Math.max(width, height)
  return { width: width * scale, height: height * scale }
}

async function normalizeImportedImage(data: Buffer, metadata: Metadata) {
  // 不需要纠正 EXIF 方向时保留原始编码，避免 JPEG/WebP 转 PNG 膨胀或重复有损压缩。
  if (metadata.format !== 'gif' && (!metadata.orientation || metadata.orientation === 1)) {
    return { data, mimeType: `image/${metadata.format}`, width: metadata.width!, height: metadata.height! }
  }
  const image = sharp(data, { limitInputPixels: 20_000_000 }).rotate()
  // 鸿蒙上 JPEG 编码不可用，重编码一律出 PNG（体积比 JPEG 大，但只影响需要纠正 EXIF 方向的导入）。
  if (metadata.format === 'jpeg') {
    if (jpegEncoderUnavailable) image.png()
    else image.jpeg({ quality: 95, chromaSubsampling: '4:4:4' })
  } else if (metadata.format === 'gif') image.png()
  const output = await image.toBuffer({ resolveWithObject: true })
  return { data: output.data, mimeType: `image/${output.info.format}`, width: output.info.width, height: output.info.height }
}

const rotatedSize = (width: number, height: number, rotation = 0) => {
  const radians = rotation * Math.PI / 180
  return { width: Math.abs(width * Math.cos(radians)) + Math.abs(height * Math.sin(radians)), height: Math.abs(width * Math.sin(radians)) + Math.abs(height * Math.cos(radians)) }
}

const normalizedPrototypeHtml = (value: string) => value
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/>\s+</g, '><')
  .replace(/\s+/g, ' ')
  .trim()

const hasInheritedDeckStyle = (workspace: string) => ['DESIGN.md', 'EDIT_PLAN.json'].every(file => {
  const path = join(workspace, file)
  return existsSync(path) && lstatSync(path).isFile() && lstatSync(path).size > 0
})

const visualBounds = (node: CanvasNode) => {
  const rotated = rotatedSize(node.width, node.height, node.type === 'image' ? node.rotation : 0)
  const centerX = node.x + node.width / 2, centerY = node.y + node.height / 2
  return { left: centerX - rotated.width / 2, top: centerY - rotated.height / 2, right: centerX + rotated.width / 2, bottom: centerY + rotated.height / 2 }
}

const previewLayer = (node: ImageCanvasNode | HtmlCanvasNode, x: number, y: number, width = node.width, height = node.height, rotation = node.type === 'image' ? node.rotation : undefined): CanvasPreviewLayer => ({
  nodeId: node.id,
  type: node.type,
  path: '',
  x,
  y,
  width,
  height,
  zIndex: node.zIndex,
  ...(rotation ? { rotation } : {}),
  ...(node.type === 'image' && node.flipX ? { flipX: true } : {}),
  ...(node.type === 'image' && node.flipY ? { flipY: true } : {}),
  ...(node.type === 'image' && node.opacity !== undefined ? { opacity: node.opacity } : {}),
  ...(node.type === 'image' && node.crop ? { crop: node.crop } : {}),
  ...(node.type === 'image' && node.mask ? { mask: node.mask } : {}),
  ...(node.type === 'html' && node.contentWidth ? { contentWidth: node.contentWidth } : {}),
  ...(node.type === 'html' && node.contentHeight ? { contentHeight: node.contentHeight } : {}),
})

function reducedAspectRatio(width: number, height: number) {
  let a = Math.round(width), b = Math.round(height)
  while (b) { const next = a % b; a = b; b = next }
  const divisor = Math.max(1, a)
  return `${Math.round(width) / divisor}:${Math.round(height) / divisor}`
}

function concreteAspectParts(value: string | undefined) {
  if (!value || value === 'adaptive') return undefined
  const [width, height] = value.split(':').map(Number)
  if (!width || !height || !Number.isFinite(width) || !Number.isFinite(height)) return undefined
  return { width, height }
}

const canAutoTitleVideo = (node?: VideoCanvasNode) => node?.titleSource !== 'user' && (node?.titleSource === 'prompt' || !node?.title?.trim() || ['视频', '视频容器'].includes(node.title.trim()))

function boundedVideoTitle(title: string): string {
  const phrase = title.trim().replace(/\s+/gu, ' ')
  const segments = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(phrase)]
  return segments.length > 32 ? `${segments.slice(0, 31).map(part => part.segment).join('')}…` : phrase
}

function videoPromptTitle(prompt: string): string {
  return boundedVideoTitle(prompt.split(/[\r\n，,。.!！?？;；]+/u).map(part => part.trim()).find(Boolean) ?? '')
}

/** 按目标比例重排容器，保留面积和中心。比例已对齐时不改位置，避免无意义的 1px 抖动。 */
function fittedVideoFrame(frame: { x: number; y: number; width: number; height: number }, mediaWidth: number, mediaHeight: number, exact = false) {
  const aspect = mediaWidth / mediaHeight
  const current = frame.width / frame.height
  if (!Number.isFinite(aspect) || aspect <= 0 || !Number.isFinite(current) || Math.abs(current - aspect) / aspect < (exact ? 1e-10 : 0.015)) return frame
  const area = frame.width * frame.height
  const width = exact ? Math.sqrt(area * aspect) : Math.max(1, Math.round(Math.sqrt(area * aspect)))
  const height = exact ? width / aspect : Math.max(1, Math.round(area / width))
  const x = frame.x + (frame.width - width) / 2, y = frame.y + (frame.height - height) / 2
  return { x: exact ? x : Math.round(x), y: exact ? y : Math.round(y), width, height }
}

// 画布的业务规则：节点读写、选区、预览、评审、媒体结果入画布。会话的工作目录与画布身份来自 DesignSessions。
export class DesignCanvasService {
  readonly activity = new CanvasActivity()
  private readonly sessions: DesignSessions
  private readonly canvases: CanvasStore
  private readonly selections = new Map<string, CanvasSelection>()
  private readonly exportUploads = new CanvasExportUploads()

  private readonly trustedPreview: (url: string) => Promise<boolean>
  private readonly fetch: typeof globalThis.fetch

  constructor(sessions: DesignSessions, canvases = new CanvasStore(), trustedPreview: (url: string) => Promise<boolean> = async url => new URL(url).hostname === 'storage.baizhi.cloud', fetch = globalThis.fetch) {
    this.sessions = sessions
    this.canvases = canvases
    this.trustedPreview = trustedPreview
    this.fetch = fetch
  }

  /** 会话删除：丢掉它的选区 */
  forget(sessionId: string): void {
    this.selections.delete(sessionId)
    this.activity.forget(sessionId)
  }

  async styleChoice(sessionId: string): Promise<{ designType?: string; inheritedStyle?: true; decision?: 'selected' | 'skipped'; styleRef?: unknown }> {
    const context = await this.sessions.context(sessionId)
    const design = designState(context)
    return { ...(design.designType ? { designType: design.designType } : {}), ...(design.designType === 'slide_deck' && hasInheritedDeckStyle(context.cwd) ? { inheritedStyle: true as const } : {}), ...(design.styleDecision ? { decision: design.styleDecision } : {}), ...(design.styleRef ? { styleRef: design.styleRef } : {}) }
  }

  async cropImage(sessionId: string, nodeId: string, selection: { crop?: CanvasCrop; mask?: CanvasPoint[]; path?: CanvasBezierAnchor[] }) {
    const location = await this.location(sessionId)
    const target = await this.imageTarget(sessionId, nodeId)
    if (target.node.locked) throw RequestError.invalidParams({ reason: 'canvas_node_locked' })
    const media = new MediaArtifactStore(this.sessions)
    const source = await media.read(sessionId, target.sourcePath, { allowCanvasSvg: true })
    const cropped = await cropCanvasImage(source.data, target.node, selection)
    const penCutout = Boolean(selection.path)
    const artifact = await media.save(sessionId, { data: cropped.data, mimeType: 'image/png', model: penCutout ? 'local-pen-cutout' : 'local-crop', prompt: penCutout ? '本地钢笔抠图' : '本地裁切' })
    return this.wrap(() => {
      const document = this.canvases.get(location)
      const node: ImageCanvasNode = {
        id: randomUUID(), type: 'image', ...groupMembership(target.node.groupId), source: this.canvases.importImage(location, artifact.sourcePath).source,
        title: `${target.node.title ?? '图片'} · ${penCutout ? '钢笔抠图' : '裁切'}`, x: target.node.x + target.node.width + 32, y: target.node.y,
        width: cropped.width, height: cropped.height, zIndex: Math.max(0, ...document.nodes.map(item => item.zIndex)) + 1,
        rotation: target.node.rotation ?? 0, flipX: target.node.flipX ?? false, flipY: target.node.flipY ?? false, opacity: target.node.opacity ?? 1,
      }
      avoidContainerOverlap(document, node)
      const operation: CanvasOperation = { type: 'node.create', node }
      return { document: this.canvases.apply(location, operation), operation, node }
    })
  }

  async sliceImage(sessionId: string, nodeId: string, columns: unknown, rows: unknown) {
    const columnEdges = validateGridLines(columns), rowEdges = validateGridLines(rows)
    const location = await this.location(sessionId)
    const target = await this.imageTarget(sessionId, nodeId)
    if (target.node.locked) throw RequestError.invalidParams({ reason: 'canvas_node_locked' })
    const media = new MediaArtifactStore(this.sessions)
    const source = await media.read(sessionId, target.sourcePath, { allowCanvasSvg: true })
    const tiles = await sliceCanvasImage(source.data, target.node, columns as number[], rows as number[])
    const artifacts: Awaited<ReturnType<MediaArtifactStore['save']>>[] = []
    for (const tile of tiles) artifacts.push(await media.save(sessionId, { data: tile.data, mimeType: 'image/png', model: 'local-grid-slice', prompt: '本地宫格切图' }))
    return this.wrap(() => {
      const document = this.canvases.get(location)
      const original = target.node
      const bounds = visualBounds(original)
      const gap = 12
      const zIndex = Math.max(0, ...document.nodes.map(item => item.zIndex)) + 1
      const nodes: ImageCanvasNode[] = tiles.map((tile, index) => {
        const col = original.flipX ? columnEdges.length - 2 - tile.col : tile.col
        const row = original.flipY ? rowEdges.length - 2 - tile.row : tile.row
        return { id: randomUUID(), type: 'image', ...groupMembership(original.groupId), source: this.canvases.importImage(location, artifacts[index]!.sourcePath).source,
          title: `${original.title ?? '图片'} · ${tile.row + 1}-${tile.col + 1}`,
          x: bounds.right + 32 + (original.flipX ? original.width - tile.x * original.width - tile.width : tile.x * original.width) + col * gap,
          y: bounds.top + (original.flipY ? original.height - tile.y * original.height - tile.height : tile.y * original.height) + row * gap,
          width: tile.width, height: tile.height, zIndex: zIndex + index,
          flipX: original.flipX ?? false, flipY: original.flipY ?? false, opacity: original.opacity ?? 1 }
      })
      const operation: CanvasOperation = { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) }
      return { document: this.canvases.apply(location, operation), operation, nodes }
    })
  }

  async saveCatalogPreview(sessionId: string, previewUrl: string): Promise<string> {
    await this.location(sessionId)
    const url = new URL(previewUrl)
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || !(await this.trustedPreview(url.href))) throw new Error('invalid_catalog_preview_url')
    const response = await this.fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
    if (!response.ok || !response.body || Number(response.headers.get('content-length') ?? 0) > 5 * 1024 * 1024) throw new Error('catalog_preview_unavailable')
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
      if (total > 5 * 1024 * 1024) { await reader.cancel(); throw new Error('catalog_preview_too_large') }
      chunks.push(value)
    }
    const bytes = Buffer.concat(chunks)
    const image = sharp(bytes, { limitInputPixels: 20_000_000 })
    const metadata = await image.metadata()
    if (!['png', 'jpeg', 'webp'].includes(metadata.format ?? '') || (metadata.pages ?? 1) > 1) throw new Error('invalid_catalog_preview_image')
    const output = await normalizeImportedImage(bytes, metadata)
    const artifact = await new MediaArtifactStore(this.sessions).save(sessionId, { data: output.data, mimeType: output.mimeType, model: 'catalog-preview', prompt: 'Logo template reference image' })
    return artifact.sourcePath
  }

  async importImage(sessionId: string, input: { groupId?: string; name: string; dataUrl: string; x: number; y: number; width?: number; height?: number }) {
    await this.location(sessionId)
    if (!Number.isFinite(input.x) || !Number.isFinite(input.y) || input.name.length > 255 || input.dataUrl.length > 14 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'invalid_canvas_image_import' })
    // 调用方可以指定容器的显示尺寸（例如截帧沿用视频容器当时的宽高）；只给一边没有意义，两边要么都给要么都不给。
    const sized = input.width === undefined && input.height === undefined ? undefined : { width: Number(input.width), height: Number(input.height) }
    if (sized && (!Number.isFinite(sized.width) || !Number.isFinite(sized.height) || sized.width <= 0 || sized.height <= 0 || sized.width > 16_384 || sized.height > 16_384)) throw RequestError.invalidParams({ reason: 'invalid_canvas_image_import' })
    const display = sized ? { width: Math.round(sized.width), height: Math.round(sized.height) } : undefined
    const match = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.dataUrl)
    if (!match) throw RequestError.invalidParams({ reason: 'invalid_canvas_image_import' })
    const bytes = Buffer.from(match[2]!, 'base64')
    if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'canvas_image_too_large' })
    try {
      const metadata = await sharp(bytes, { limitInputPixels: 20_000_000 }).metadata()
      if (!['png', 'jpeg', 'webp', 'gif'].includes(metadata.format ?? '') || !metadata.width || !metadata.height) throw new Error('unsupported_image')
      if (metadata.format === 'gif') {
        const pages = metadata.pages ?? 1
        if (pages > 500 || metadata.width * metadata.height * pages > 100_000_000) throw new Error('animated_image_too_large')
        const artifact = await new MediaArtifactStore(this.sessions).save(sessionId, { data: bytes, mimeType: 'image/gif', model: 'local-import', prompt: '拖入 GIF' })
        return this.createImage(sessionId, { sourcePath: artifact.sourcePath, title: input.name, ...groupMembership(input.groupId), x: input.x, y: input.y, width: display?.width ?? metadata.width, height: display?.height ?? metadata.pageHeight ?? metadata.height })
      }
      if ((metadata.pages ?? 1) > 1) throw new Error('unsupported_image')
      const output = await normalizeImportedImage(bytes, metadata)
      const artifact = await new MediaArtifactStore(this.sessions).save(sessionId, { data: output.data, mimeType: output.mimeType, model: 'local-import', prompt: '拖入图片' })
      return this.createImage(sessionId, { sourcePath: artifact.sourcePath, title: input.name, ...groupMembership(input.groupId), x: input.x, y: input.y, width: display?.width ?? output.width, height: display?.height ?? output.height })
    } catch (error) {
      if (error instanceof RequestError) throw error
      throw RequestError.invalidParams({ reason: 'invalid_canvas_image_import' })
    }
  }

  /** 仅保存本地解码得到的真实视频帧；调用方把图片节点与用户确认原子提交。 */
  async saveProductionFrame(sessionId: string, dataUrl: unknown) {
    if (typeof dataUrl !== 'string' || dataUrl.length > 14 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'invalid_production_video_frame' })
    const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl)
    if (!match) throw RequestError.invalidParams({ reason: 'invalid_production_video_frame' })
    const bytes = Buffer.from(match[2]!, 'base64')
    if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'canvas_image_too_large' })
    const metadata = await sharp(bytes, { limitInputPixels: 20_000_000 }).metadata()
    if (!metadata.width || !metadata.height || !['png', 'jpeg'].includes(metadata.format ?? '') || (metadata.pages ?? 1) > 1) throw RequestError.invalidParams({ reason: 'invalid_production_video_frame' })
    const artifact = await new MediaArtifactStore(this.sessions).save(sessionId, { data: bytes, mimeType: metadata.format === 'png' ? 'image/png' : 'image/jpeg', model: 'local-video-frame', prompt: '本地解码的实际视频帧，不调用生成模型' })
    const imported = this.canvases.importImage(await this.location(sessionId), artifact.sourcePath)
    return { ...imported, width: metadata.width, height: metadata.height }
  }

  private async gifTarget(sessionId: string, nodeId: string) {
    const location = await this.location(sessionId)
    const document = this.wrap(() => this.canvases.get(location))
    const node = document.nodes.find((item): item is ImageCanvasNode => item.id === nodeId && item.type === 'image')
    if (!node || !/\.gif$/i.test(node.source)) throw new CanvasError('invalid_canvas_gif_target')
    const path = join(location.workspace, '.monkeyai/design', location.canvasId, node.source)
    const metadata = await sharp(path, { animated: true, limitInputPixels: 100_000_000 }).metadata()
    const frameCount = metadata.pages ?? 1
    const frameHeight = metadata.pageHeight ?? metadata.height
    if (metadata.format !== 'gif' || frameCount < 2 || !metadata.width || !frameHeight || frameCount > 500 || metadata.width * frameHeight * frameCount > 100_000_000) throw new CanvasError('invalid_canvas_gif_target')
    const sourceDelays = Array.isArray(metadata.delay) ? metadata.delay : []
    const delays = Array.from({ length: frameCount }, (_, index) => Math.max(20, Math.round(sourceDelays[index] ?? sourceDelays.at(-1) ?? 100)))
    return { location, document, node, path, width: metadata.width, height: frameHeight, frameCount, delays, durationMs: delays.reduce((sum, delay) => sum + delay, 0), loopCount: metadata.loop ?? 0 }
  }

  async inspectGif(sessionId: string, nodeId: string) {
    const target = await this.gifTarget(sessionId, nodeId)
    return { frameCount: target.frameCount, durationMs: target.durationMs, width: target.width, height: target.height, loopCount: target.loopCount, maxDurationMs: 10_000, maxFrames: 120 }
  }

  private async gifTimelineFrames(sessionId: string, target: Pick<Awaited<ReturnType<DesignCanvasService['gifTarget']>>, 'location' | 'width' | 'height' | 'frameCount' | 'delays' | 'durationMs'> & { path: string | Buffer }, startMs = 0) {
    const selectionStart = Math.min(Math.round(startMs), Math.max(0, target.durationMs - 20))
    const selectionEnd = Math.min(target.durationMs, selectionStart + 10_000)
    const selectedDuration = selectionEnd - selectionStart
    if (selectedDuration < 20) throw new CanvasError('invalid_canvas_gif_range')

    const sourceFrames: Array<{ page: number; startMs: number; endMs: number }> = []
    let cursor = 0
    for (let page = 0; page < target.frameCount; page++) {
      const endMs = cursor + target.delays[page]!
      sourceFrames.push({ page, startMs: cursor, endMs })
      cursor = endMs
    }
    let segments = sourceFrames
      .filter(frame => frame.endMs > selectionStart && frame.startMs < selectionEnd)
      .map(frame => ({ page: frame.page, durationMs: Math.min(frame.endMs, selectionEnd) - Math.max(frame.startMs, selectionStart) }))
    const originalSelectedFrameCount = segments.length
    if (segments.length > 120) {
      const sampled: Array<{ page: number; durationMs: number }> = []
      for (let index = 0; index < 120; index++) {
        const startMs = selectionStart + selectedDuration * index / 120
        const endMs = selectionStart + selectedDuration * (index + 1) / 120
        const sampleMs = (startMs + endMs) / 2
        const page = sourceFrames.find(frame => frame.startMs <= sampleMs && frame.endMs > sampleMs)?.page ?? sourceFrames.at(-1)!.page
        const durationMs = Math.max(20, Math.round(endMs) - Math.round(startMs))
        const previous = sampled.at(-1)
        if (previous?.page === page) previous.durationMs += durationMs
        else sampled.push({ page, durationMs })
      }
      segments = sampled
    } else {
      const compact: Array<{ page: number; durationMs: number }> = []
      let carry = 0
      for (const segment of segments) {
        const durationMs = segment.durationMs + carry
        carry = 0
        if (durationMs < 20) carry = durationMs
        else compact.push({ page: segment.page, durationMs })
      }
      if (carry && compact.length) compact[compact.length - 1]!.durationMs += carry
      segments = compact
    }

    const scale = Math.min(1, 800 / target.width, 800 / target.height)
    const outputWidth = Math.max(1, Math.round(target.width * scale))
    const outputHeight = Math.max(1, Math.round(target.height * scale))
    if (outputWidth * outputHeight * target.frameCount > 60_000_000) throw new CanvasError('canvas_gif_timeline_too_large')
    const raw = await sharp(target.path, { animated: true, limitInputPixels: 100_000_000 }).resize(outputWidth, outputHeight, { fit: 'fill' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const frameBytes = outputWidth * outputHeight * 4
    if (raw.info.channels !== 4 || raw.data.length < frameBytes * target.frameCount) throw new CanvasError('invalid_canvas_gif_frames')
    const sourceByPage = new Map<number, string>()
    const artifacts = new MediaArtifactStore(this.sessions)
    for (const page of new Set(segments.map(segment => segment.page))) {
      const frame = raw.data.subarray(page * frameBytes, (page + 1) * frameBytes)
      const png = await sharp(frame, { raw: { width: outputWidth, height: outputHeight, channels: 4 } }).png().toBuffer()
      const artifact = await artifacts.save(sessionId, { data: png, mimeType: 'image/png', model: 'local-gif-frames', prompt: 'GIF 分帧' })
      sourceByPage.set(page, this.canvases.importImage(target.location, artifact.sourcePath).source)
    }

    const clips: VideoTimelineClip[] = []
    cursor = 0
    let rawCursor = 0
    for (const [index, segment] of segments.entries()) {
      rawCursor += segment.durationMs
      const durationMs = Math.max(20, Math.round(rawCursor / 10) * 10 - cursor)
      clips.push({ id: randomUUID(), source: sourceByPage.get(segment.page)!, title: `帧 ${index + 1}`, startMs: cursor, durationMs })
      cursor += durationMs
    }
    return { clips, durationMs: cursor, sampled: originalSelectedFrameCount > 120 }
  }

  async expandGifTimeline(sessionId: string, input: { nodeId: string; startMs?: number }) {
    const target = await this.gifTarget(sessionId, input.nodeId)
    if (target.node.locked || input.startMs !== undefined && (!Number.isFinite(input.startMs) || input.startMs < 0)) throw new CanvasError('invalid_canvas_gif_range')
    const { clips, durationMs, sampled } = await this.gifTimelineFrames(sessionId, target, input.startMs)
    const node: VideoCanvasNode = {
      id: randomUUID(), type: 'video', ...groupMembership(target.node.groupId), title: `${target.node.title?.trim() || 'GIF'} · 时间轴`,
      x: target.node.x + target.node.width + 40, y: target.node.y, width: target.node.width, height: target.node.height,
      zIndex: Math.max(-1, ...target.document.nodes.map(item => item.zIndex)) + 1,
      durationMs, clips, loopCount: target.loopCount,
      parameters: { aspectRatio: `${target.width}:${target.height}`, durationSeconds: durationMs / 1000 }, versions: [],
    }
    const operation = parseCanvasOperation({ type: 'node.create', node })
    const document = this.canvases.apply(target.location, operation)
    return { operation, document, node, originalFrameCount: target.frameCount, frameCount: clips.length, durationMs, sampled }
  }

  async appendVideoImage(sessionId: string, input: { nodeId: string; name: string; dataUrl: string; durationMs?: number }) {
    const result = await this.appendVideoImages(sessionId, { nodeId: input.nodeId, images: [{ name: input.name, dataUrl: input.dataUrl }], durationMs: input.durationMs })
    return { ...result, clip: result.node.clips!.at(-1)! }
  }

  async appendVideoImages(sessionId: string, input: { nodeId: string; images: Array<{ imageNodeId?: string; name?: string; dataUrl?: string; expandGif?: boolean }>; durationMs?: number }) {
    const location = await this.location(sessionId)
    if (!input.nodeId || !Array.isArray(input.images) || !input.images.length || input.images.length > 20 || input.durationMs !== undefined && (!Number.isFinite(input.durationMs) || input.durationMs < 20 || input.durationMs > 60_000)) throw new CanvasError('invalid_canvas_video_clip')
    if (input.images.some(image => !image || typeof image !== 'object' || (typeof image.imageNodeId === 'string') === (typeof image.dataUrl === 'string') || image.name !== undefined && (typeof image.name !== 'string' || image.name.length > 255) || image.expandGif !== undefined && typeof image.expandGif !== 'boolean')) throw new CanvasError('invalid_canvas_video_clip')
    if (input.images.reduce((size, image) => size + (image.dataUrl?.length ?? 0), 0) > 19 * 1024 * 1024) throw new CanvasError('canvas_image_too_large')
    const document = this.canvases.get(location)
    const getTarget = (doc: CanvasDocument) => {
      const node = doc.nodes.find((item): item is VideoCanvasNode => item.id === input.nodeId && item.type === 'video')
      if (!node || node.locked || node.source || node.groupId && doc.nodes.some(group => group.id === node.groupId && group.locked)) throw new CanvasError('invalid_canvas_video_target')
      if (node.groupId) this.activity.assertIdle(sessionId, [node.groupId])
      return node
    }
    const target = getTarget(document)
    const originalClips = JSON.stringify(target.clips ?? [])
    const added: VideoTimelineClip[] = []
    let loopCount = target.loopCount ?? 0
    const frameDuration = Math.max(20, Math.round((input.durationMs ?? 100) / 10) * 10)
    for (const image of input.images) {
      let source: string | undefined
      let bytes: Buffer | undefined
      let metadata: Metadata | undefined
      let title = image.name?.trim() || '图片'
      if (image.imageNodeId) {
        const node = document.nodes.find((item): item is ImageCanvasNode => item.id === image.imageNodeId && item.type === 'image')
        if (!node || node.empty || node.locked || !node.source || node.groupId !== target.groupId) throw new CanvasError('invalid_canvas_video_clip')
        this.activity.assertIdle(sessionId, [node.id, ...(node.groupId ? [node.groupId] : [])])
        source = node.source
        title = node.title?.trim() || title
        if (/\.gif$/i.test(source)) {
          bytes = readFileSync(join(location.workspace, '.monkeyai/design', location.canvasId, source))
          metadata = await sharp(bytes, { animated: true, limitInputPixels: 100_000_000 }).metadata()
        }
      } else {
        const match = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(image.dataUrl!)
        if (!match) throw new CanvasError('invalid_canvas_video_clip')
        bytes = Buffer.from(match[2]!, 'base64')
        if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw new CanvasError('canvas_image_too_large')
        metadata = await sharp(bytes, { animated: true, limitInputPixels: 100_000_000 }).metadata()
        if (!['png', 'jpeg', 'webp', 'gif'].includes(metadata.format ?? '') || !metadata.width || !metadata.height) throw new CanvasError('invalid_canvas_video_clip')
      }
      if (metadata?.format === 'gif' && (metadata.pages ?? 1) > 1) {
        if (!image.expandGif) throw new CanvasError('canvas_gif_expansion_required')
        const frameCount = metadata.pages!, width = metadata.width!, height = metadata.pageHeight ?? metadata.height!
        if (frameCount > 500 || width * height * frameCount > 100_000_000) throw new CanvasError('canvas_gif_timeline_too_large')
        const delays = Array.from({ length: frameCount }, (_, index) => Math.max(20, Math.round(metadata!.delay?.[index] ?? 100)))
        const frames = await this.gifTimelineFrames(sessionId, { location, path: bytes!, width, height, frameCount, delays, durationMs: delays.reduce((sum, delay) => sum + delay, 0) })
        if (!target.clips?.length && !added.length) loopCount = metadata.loop ?? 0
        added.push(...frames.clips.map(clip => ({ ...clip, title: `${title} · ${clip.title}`.slice(0, 255) })))
      } else {
        if (metadata && ((metadata.pages ?? 1) > 1 || metadata.width! * metadata.height! > 20_000_000)) throw new CanvasError('invalid_canvas_video_clip')
        if (!source) {
          const output = await normalizeImportedImage(bytes!, metadata!)
          const artifact = await new MediaArtifactStore(this.sessions).save(sessionId, { data: output.data, mimeType: output.mimeType, model: 'local-video-timeline', prompt: '图片序列' })
          source = this.canvases.importImage(location, artifact.sourcePath).source
        }
        added.push({ id: randomUUID(), source, title, startMs: 0, durationMs: frameDuration })
      }
      if ((target.clips?.length ?? 0) + added.length > 120) throw new CanvasError('invalid_canvas_video_clips')
    }
    return this.wrap(() => {
      const latest = getTarget(this.canvases.get(location))
      if (JSON.stringify(latest.clips ?? []) !== originalClips || latest.loopCount !== target.loopCount) throw new CanvasError('canvas_video_timeline_changed')
      const clips = [...(latest.clips ?? [])]
      let durationMs = clips.reduce((end, clip) => Math.max(end, clip.startMs + clip.durationMs), 0)
      for (const clip of added) { clips.push({ ...clip, startMs: durationMs }); durationMs += clip.durationMs }
      const operation = parseCanvasOperation({ type: 'node.update', nodeId: target.id, patch: { type: 'video', clips, durationMs, loopCount, empty: null } })
      const next = this.canvases.apply(location, operation)
      return { operation, document: next, node: next.nodes.find(node => node.id === target.id) as VideoCanvasNode }
    })
  }

  async exportVideoGif(sessionId: string, nodeId: string) {
    const location = await this.location(sessionId)
    const document = this.wrap(() => this.canvases.get(location))
    const node = document.nodes.find((item): item is VideoCanvasNode => item.id === nodeId && item.type === 'video')
    if (!node?.clips?.length) throw new CanvasError('video_timeline_empty')
    const canvas = videoSequenceCanvas(node)
    const { width, height } = canvas
    if (width * height > 2_000_000) throw new CanvasError('video_gif_too_large')
    const boundaries = [...new Set([0, ...node.clips.flatMap(clip => [clip.startMs, clip.startMs + clip.durationMs])])].sort((a, b) => a - b)
    if (boundaries.length - 1 > 200 || width * height * (boundaries.length - 1) > 60_000_000) throw new CanvasError('video_gif_too_many_frames')
    const frames: Buffer[] = [], delays: number[] = []
    for (let index = 0; index < boundaries.length - 1; index++) {
      const start = boundaries[index]!, end = boundaries[index + 1]!
      if (end <= start) continue
      const active = [...node.clips].reverse().find(clip => clip.startMs <= start && clip.startMs + clip.durationMs > start)
      let frame: Buffer
      if (active) {
        const image = sharp(join(location.workspace, '.monkeyai/design', location.canvasId, active.source), { limitInputPixels: 20_000_000 })
        if (canvas.fit === 'cover') {
          const metadata = await image.metadata()
          const rotated = (metadata.orientation ?? 1) >= 5
          const crop = videoSequenceCrop(rotated ? metadata.height! : metadata.width!, rotated ? metadata.width! : metadata.height!, canvas)
          frame = await image.rotate().extract(crop).resize(width, height, { fit: 'cover' }).ensureAlpha().raw().toBuffer()
        } else frame = await image.rotate().resize(width, height, { fit: 'contain', background: '#00000000' }).ensureAlpha().raw().toBuffer()
      } else frame = Buffer.alloc(width * height * 4)
      frames.push(frame)
      delays.push(Math.max(10, Math.min(60_000, Math.round(end - start))))
    }
    if (!frames.length || frames.length > 200) throw new CanvasError('video_gif_too_many_frames')
    const data = await sharp(Buffer.concat(frames), { raw: { width, height: height * frames.length, channels: 4, pageHeight: height } }).gif({ delay: delays, loop: node.loopCount ?? 0 }).toBuffer()
    const artifact = await new MediaArtifactStore(this.sessions).save(sessionId, { data, mimeType: 'image/gif', model: 'local-video-timeline', prompt: '视频时间轴导出 GIF' })
    const imported = this.canvases.importImage(location, artifact.sourcePath)
    return { source: imported.source, bytes: data.length, width, height }
  }

  async exportUpload(sessionId: string, input: CanvasExportUploadRequest) {
    const location = await this.location(sessionId)
    if (input.action === 'begin') {
      this.canvases.get(location)
      return { uploadId: this.exportUploads.begin(sessionId, location, input.format, input.bytes, input.purpose) }
    }
    if (input.action === 'append') return { receivedBytes: this.exportUploads.append(sessionId, location, input.uploadId, input.offset, input.data) }
    if (input.action !== 'cancel') throw RequestError.invalidParams({ reason: 'invalid_canvas_export_upload' })
    this.exportUploads.cancel(sessionId, location, input.uploadId)
    return { cancelled: true }
  }

  async appendUploadBytes(sessionId: string, uploadId: string, offset: number, bytes: Buffer) {
    const location = await this.location(sessionId)
    return { receivedBytes: this.exportUploads.appendBytes(sessionId, location, uploadId, offset, bytes) }
  }

  async importVideo(sessionId: string, input: { groupId?: string; name: string; x: number; y: number; width: number; height: number; durationMs: number } & CanvasMediaImportSource) {
    const location = await this.location(sessionId)
    if (!Number.isFinite(input.x) || !Number.isFinite(input.y) || !Number.isFinite(input.width) || !Number.isFinite(input.height) || !Number.isFinite(input.durationMs) || input.width <= 0 || input.height <= 0 || input.width > 16_384 || input.height > 16_384 || input.durationMs <= 0 || input.durationMs > 24 * 60 * 60 * 1000 || input.name.length > 255) throw RequestError.invalidParams({ reason: 'invalid_canvas_video_import' })
    const place = (sourcePath: string) => {
      const scale = Math.min(1, 800 / input.width, 600 / input.height)
      return this.createVideo(sessionId, { sourcePath, title: input.name, ...groupMembership(input.groupId), x: input.x, y: input.y, width: Math.max(1, Math.round(input.width * scale)), height: Math.max(1, Math.round(input.height * scale)), durationMs: input.durationMs })
    }
    if (input.uploadId !== undefined) {
      if (input.dataUrl !== undefined) throw RequestError.invalidParams({ reason: 'invalid_canvas_video_import' })
      return this.exportUploads.consume(sessionId, location, input.uploadId, 'video', place)
    }
    if (typeof input.dataUrl !== 'string' || input.dataUrl.length > 42 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'invalid_canvas_video_import' })
    const match = /^data:video\/(mp4|webm);base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.dataUrl)
    if (!match) throw RequestError.invalidParams({ reason: 'invalid_canvas_video_import' })
    const bytes = Buffer.from(match[2]!, 'base64')
    if (!bytes.length || bytes.length > 30 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'canvas_video_too_large' })
    const mimeType = `video/${match[1]}` as 'video/mp4' | 'video/webm'
    const validSignature = mimeType === 'video/mp4'
      ? bytes.length >= 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp'
      : bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
    if (!validSignature) throw RequestError.invalidParams({ reason: 'invalid_canvas_video_import' })
    const artifact = await new MediaArtifactStore(this.sessions).save(sessionId, { data: bytes, mimeType, model: 'local-import', prompt: '拖入视频' })
    return place(artifact.sourcePath)
  }

  async importAudio(sessionId: string, input: { groupId?: string; name: string; x: number; y: number; durationMs: number } & CanvasMediaImportSource) {
    const location = await this.location(sessionId)
    if (!Number.isFinite(input.x) || !Number.isFinite(input.y) || !Number.isFinite(input.durationMs) || input.durationMs <= 0 || input.durationMs > 24 * 60 * 60 * 1000 || input.name.length > 255) throw RequestError.invalidParams({ reason: 'invalid_canvas_audio_import' })
    const place = async (sourcePath: string) => this.wrap(() => {
      const document = this.canvases.get(location)
      const imported = this.canvases.importAudio(location, sourcePath)
      const display = preferredContainerSize(document, 'audio', 480, 112)
      const node: AudioCanvasNode = { id: randomUUID(), type: 'audio', ...groupMembership(input.groupId), source: imported.source, title: input.name.trim() || '音频', x: input.x, y: input.y, ...display, zIndex: document.nodes.length, durationMs: input.durationMs }
      avoidContainerOverlap(this.canvases.get(location), node)
      const operation = parseCanvasOperation({ type: 'node.create', node })
      return { operation, node, document: this.canvases.apply(location, operation) }
    })
    if (input.uploadId !== undefined) {
      if (input.dataUrl !== undefined) throw RequestError.invalidParams({ reason: 'invalid_canvas_audio_import' })
      return this.exportUploads.consume(sessionId, location, input.uploadId, 'audio', place)
    }
    if (typeof input.dataUrl !== 'string' || input.dataUrl.length > 42 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'invalid_canvas_audio_import' })
    const match = /^data:audio\/(mpeg|wav|mp4);base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.dataUrl)
    if (!match) throw RequestError.invalidParams({ reason: 'invalid_canvas_audio_import' })
    const bytes = Buffer.from(match[2]!, 'base64')
    if (!bytes.length || bytes.length > 30 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'canvas_audio_too_large' })
    const mimeType = `audio/${match[1]}` as 'audio/mpeg' | 'audio/wav' | 'audio/mp4'
    const validSignature = mimeType === 'audio/mpeg'
      ? bytes.subarray(0, 3).toString('ascii') === 'ID3' || bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0
      : mimeType === 'audio/wav'
        ? bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WAVE'
        : bytes.length >= 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp'
    if (!validSignature) throw RequestError.invalidParams({ reason: 'invalid_canvas_audio_import' })
    const artifact = await new MediaArtifactStore(this.sessions).save(sessionId, { data: bytes, mimeType, model: 'local-import', prompt: '拖入音频' })
    return place(artifact.sourcePath)
  }

  async importExtractedMedia(sessionId: string, input: CanvasExtractedMediaImport) {
    const location = await this.location(sessionId)
    if ([input.x, input.y, input.width, input.height, input.durationMs].some(value => !Number.isFinite(value)) || input.width <= 0 || input.height <= 0 || input.width > 16_384 || input.height > 16_384 || input.durationMs <= 0 || input.durationMs > 24 * 60 * 60 * 1000 || typeof input.video?.name !== 'string' || typeof input.audio?.name !== 'string' || input.video.name.length > 255 || input.audio.name.length > 255) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
    return this.exportUploads.consume(sessionId, location, input.video.uploadId, 'video', videoPath =>
      this.exportUploads.consume(sessionId, location, input.audio.uploadId, 'audio', async audioPath => this.wrap(() => {
        const document = this.canvases.get(location)
        const files: string[] = []
        try {
          const importedVideo = this.canvases.importVideo(location, videoPath)
          files.push(importedVideo.absolutePath)
          const importedAudio = this.canvases.importAudio(location, audioPath)
          files.push(importedAudio.absolutePath)
          const scale = Math.min(1, 800 / input.width, 600 / input.height)
          const video: VideoCanvasNode = { id: randomUUID(), type: 'video', ...groupMembership(input.groupId), source: importedVideo.source, title: input.video.name.trim() || '视频', titleSource: 'user', x: input.x, y: input.y, ...preferredContainerSize(document, 'video', input.width * scale, input.height * scale), zIndex: document.nodes.length, durationMs: input.durationMs, trimStartMs: 0, trimEndMs: input.durationMs, parameters: { durationSeconds: input.durationMs / 1000 }, versions: [] }
          avoidContainerOverlap(document, video)
          const audio: AudioCanvasNode = { id: randomUUID(), type: 'audio', ...groupMembership(input.groupId), source: importedAudio.source, title: input.audio.name.trim() || '音频', x: video.x, y: video.y + video.height + 96, ...preferredContainerSize(document, 'audio', 480, 112), zIndex: document.nodes.length + 1, durationMs: input.durationMs }
          avoidContainerOverlap({ ...document, nodes: [...document.nodes, video] }, audio)
          const operation = parseCanvasOperation({ type: 'node.batch', operations: [{ type: 'node.create', node: video }, { type: 'node.create', node: audio }] })
          let next: CanvasDocument
          try { next = this.canvases.apply(location, operation) }
          catch (error) {
            // 落盘后的清理也可能报错；先恢复写入日志，不能删除已被文档引用的媒体。
            next = this.canvases.get(location)
            if (![video.id, audio.id].every(id => next.nodes.some(node => node.id === id))) throw error
          }
          return { operation, document: next, nodeIds: [video.id, audio.id] }
        } catch (error) {
          let document: CanvasDocument | undefined
          try { document = this.canvases.get(location) } catch { /* 无法确定写入状态时保留资源供日志恢复。 */ }
          if (document) for (const path of files) {
            const referenced = document.nodes.some(node => (node.type === 'video' || node.type === 'audio') && node.source && join(location.workspace, '.monkeyai/design', location.canvasId, node.source) === path)
            if (!referenced && realpathSync(join(path, '..')) === join(path, '..')) rmSync(path, { force: true })
          }
          throw error
        }
      }), 30 * 1024 * 1024), 30 * 1024 * 1024)
  }

  async importProjectSource(sessionId: string, input: { nodeId: string; kind: 'video' | 'audio' | 'image' } & ({ sourcePath: string; dataUrl?: never; uploadId?: never; name?: never } | (CanvasMediaImportSource & { name: string; sourcePath?: never }))): Promise<{ source: string }> {
    const location = await this.location(sessionId)
    const checkTarget = () => {
      const target = this.canvases.get(location).nodes.find(node => node.id === input.nodeId)
      const accepted = target?.type === 'media-project' ? target.projectKind === 'video' || input.kind === 'audio' : target?.type === 'video' && !target.empty && Boolean(target.source) && !target.clips?.length && input.kind === 'audio'
      if (!target || target.locked || !accepted) throw new CanvasError('invalid_canvas_media_project_target')
      this.activity.assertIdle(sessionId, [target.id])
    }
    this.wrap(checkTarget)
    const place = async (sourcePath: string) => this.wrap(() => {
      checkTarget()
      // 只准备工程资产，不创建容器或提前保存时间轴草稿。
      const imported = input.kind === 'video' ? this.canvases.importVideo(location, sourcePath)
        : input.kind === 'audio' ? this.canvases.importAudio(location, sourcePath)
          : this.canvases.importImage(location, sourcePath)
      return { source: imported.source }
    })
    if (input.uploadId !== undefined) {
      if (input.kind === 'image' || input.dataUrl !== undefined || input.sourcePath !== undefined || input.name.length > 255) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
      return this.exportUploads.consume(sessionId, location, input.uploadId, input.kind, place, 30 * 1024 * 1024)
    }
    let sourcePath = input.sourcePath
    if (input.dataUrl !== undefined) {
      if (input.name.length > 255 || input.dataUrl.length > (input.kind === 'image' ? 14 : 42) * 1024 * 1024) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
      const match = /^data:(image\/(?:png|jpeg|webp|gif|svg\+xml)|video\/(?:mp4|webm)|audio\/(?:mpeg|wav|mp4));base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.dataUrl)
      if (!match || !match[1]!.startsWith(`${input.kind}/`)) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
      let data: Buffer = Buffer.from(match[2]!, 'base64')
      let mimeType = match[1]!
      if (!data.length || data.length > (input.kind === 'image' ? 10 : 30) * 1024 * 1024) throw RequestError.invalidParams({ reason: 'canvas_media_too_large' })
      if (input.kind === 'image' && mimeType === 'image/svg+xml') {
        // 图形素材只放行纯图形 SVG，脚本与外部引用会随 image/svg+xml 下发执行。
        if (!isSafeSvg(data)) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
      } else if (input.kind === 'image') {
        try {
          const metadata = await sharp(data, { limitInputPixels: 20_000_000 }).metadata()
          if (!['png', 'jpeg', 'webp', 'gif'].includes(metadata.format ?? '') || !metadata.width || !metadata.height) throw new Error('unsupported_image')
          const normalized = await normalizeImportedImage(data, metadata)
          data = normalized.data; mimeType = normalized.mimeType
        } catch { throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' }) }
      } else {
        const valid = mimeType.endsWith('/mp4') ? data.length >= 12 && data.subarray(4, 8).toString('ascii') === 'ftyp'
          : mimeType === 'video/webm' ? data.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
            : mimeType === 'audio/wav' ? data.length >= 12 && data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WAVE'
              : data.subarray(0, 3).toString('ascii') === 'ID3' || data.length >= 2 && data[0] === 0xff && (data[1]! & 0xe0) === 0xe0
        if (!valid) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
      }
      this.wrap(checkTarget)
      sourcePath = (await new MediaArtifactStore(this.sessions).save(sessionId, { data, mimeType, model: 'local-import', prompt: '本地上传工程素材' })).sourcePath
    }
    return place(sourcePath!)
  }

  async appendMediaProject(sessionId: string, input: { nodeId: string; kind: 'video' | 'audio'; name: string; durationMs: number } & CanvasMediaImportSource) {
    const location = await this.location(sessionId)
    if (!input.nodeId || !Number.isFinite(input.durationMs) || input.durationMs <= 0 || input.durationMs > 24 * 60 * 60 * 1000 || input.name.length > 255) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
    const place = async (sourcePath: string) => this.wrap(() => {
      const document = this.canvases.get(location)
      const target = document.nodes.find((node): node is MediaProjectCanvasNode => node.id === input.nodeId && node.type === 'media-project')
      if (!target || target.locked || target.projectKind === 'audio' && input.kind !== 'audio') throw new CanvasError('invalid_canvas_media_project_target')
      const imported = input.kind === 'video' ? this.canvases.importVideo(location, sourcePath) : this.canvases.importAudio(location, sourcePath)
      const tracks = target.tracks.map(track => ({ ...track, clips: [...track.clips] }))
      let track = tracks.find(candidate => candidate.kind === input.kind && !candidate.locked)
      if (!track) {
        if (tracks.length >= 16) throw new CanvasError('canvas_media_tracks_full')
        track = { id: randomUUID(), kind: input.kind, name: `${input.kind === 'video' ? '视频' : '音频'}轨道 ${tracks.filter(candidate => candidate.kind === input.kind).length + 1}`, clips: [] }
        tracks.push(track)
      }
      const startMs = track.clips.reduce((end, clip) => Math.max(end, clip.startMs + clip.durationMs), 0)
      const clip: MediaProjectMediaClip = { id: randomUUID(), kind: input.kind, source: imported.source, title: input.name.trim() || (input.kind === 'video' ? '视频' : '音频'), startMs, durationMs: input.durationMs, sourceStartMs: 0, sourceEndMs: input.durationMs, ...(input.kind === 'audio' ? { volume: 1 } : {}) }
      track.clips.push(clip)
      const durationMs = tracks.flatMap(candidate => candidate.clips).reduce((end, candidate) => Math.max(end, candidate.startMs + candidate.durationMs), 0)
      const operation = parseCanvasOperation({ type: 'node.update', nodeId: target.id, patch: { type: 'media-project', tracks, durationMs } })
      const next = this.canvases.apply(location, operation)
      return { operation, document: next, node: next.nodes.find(node => node.id === target.id) as MediaProjectCanvasNode, clip }
    })
    if (input.uploadId !== undefined) {
      if (input.dataUrl !== undefined) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
      return this.exportUploads.consume(sessionId, location, input.uploadId, input.kind, place, 30 * 1024 * 1024)
    }
    if (typeof input.dataUrl !== 'string' || input.dataUrl.length > 42 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
    const match = input.kind === 'video'
      ? /^data:video\/(mp4|webm);base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.dataUrl)
      : /^data:audio\/(mpeg|wav|mp4);base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.dataUrl)
    if (!match) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
    const bytes = Buffer.from(match[2]!, 'base64')
    if (!bytes.length || bytes.length > 30 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'canvas_media_too_large' })
    const subtype = match[1]!
    const validSignature = input.kind === 'video'
      ? subtype === 'mp4' ? bytes.length >= 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp' : bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
      : subtype === 'mpeg' ? bytes.subarray(0, 3).toString('ascii') === 'ID3' || bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0
        : subtype === 'wav' ? bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WAVE'
          : bytes.length >= 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp'
    if (!validSignature) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
    const mimeType = `${input.kind}/${subtype}` as 'video/mp4' | 'video/webm' | 'audio/mpeg' | 'audio/wav' | 'audio/mp4'
    const artifact = await new MediaArtifactStore(this.sessions).save(sessionId, { data: bytes, mimeType, model: 'local-import', prompt: `拖入${input.kind === 'video' ? '视频' : '音频'}工程` })
    return place(artifact.sourcePath)
  }

  async groupStoryAssets(sessionId: string, input: StoryGroupInput, boundGroupId?: string) {
    const location = await this.location(sessionId)
    return this.wrap(() => {
      const document = this.canvases.get(location)
      const result = planStoryGroup(document, input, boundGroupId)
      let next = document
      if (result.operation) {
        const groupId = result.group!.id
        const groupIds = new Set([groupId, ...document.nodes.filter(node => result.grouped_node_ids.includes(node.id) && node.groupId && node.groupId !== groupId).map(node => node.groupId!)])
        this.activity.assertIdle(sessionId, [...result.grouped_node_ids, ...groupIds, ...document.nodes.filter(node => node.groupId && groupIds.has(node.groupId)).map(node => node.id)])
        next = this.canvases.apply(location, parseCanvasOperation(result.operation))
      }
      const group = next.nodes.find(node => node.id === result.group?.id && node.type === 'group')
      const groupOnMainCanvas = Boolean(group && group.groupId === undefined)
      return { ...result, document: next, group_on_main_canvas: groupOnMainCanvas, grouping_complete: groupOnMainCanvas && input.node_ids.every(id => next.nodes.some(node => node.id === id && node.groupId === group!.id)) }
    })
  }

  async composeMediaProject(sessionId: string, input: CompositionInput) {
    const location = await this.location(sessionId)
    return this.wrap(() => {
      const document = this.canvases.get(location)
      const { node, sourceIds } = composeMediaProject(document, input)
      this.activity.assertIdle(sessionId, sourceIds)
      const root = realpathSync(join(location.workspace, '.monkeyai/design', location.canvasId))
      for (const clip of node.tracks.flatMap(track => track.clips)) {
        if (clip.kind === 'text') continue
        try {
          const path = realpathSync(join(root, clip.source))
          const local = relative(root, path)
          if (!local || local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local) || !lstatSync(path).isFile()) throw new Error('invalid_source')
        } catch { throw new CanvasError('canvas_composition_source_unavailable') }
      }
      avoidContainerOverlap(this.canvases.get(location), node)
      const operation = parseCanvasOperation({ type: 'node.create', node })
      return { operation, node, document: this.canvases.apply(location, operation), quality_verdict: 'not_assessed' as const }
    })
  }

  async createMediaProject(sessionId: string, input: { groupId?: string; projectKind: 'video' | 'audio'; x: number; y: number; width?: number; height?: number }) {
    const location = await this.location(sessionId)
    if ((input.projectKind !== 'video' && input.projectKind !== 'audio') || !Number.isFinite(input.x) || !Number.isFinite(input.y) || [input.width, input.height].some(value => value !== undefined && (!Number.isFinite(value) || value <= 0))) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_project_position' })
    return this.wrap(() => {
      const document = this.canvases.get(location)
      // 新建的工程只留一条同类轨道：其余音频、字幕轨道等真正用到时再由追加与文字面板按需新建，
      // 免得刚建好就摆出三条空轨道。
      const tracks: MediaProjectTrack[] = input.projectKind === 'video'
        ? [{ id: randomUUID(), kind: 'video', name: '视频轨道 1', clips: [] }]
        : [{ id: randomUUID(), kind: 'audio', name: '音频轨道 1', clips: [] }]
      const base = { width: Math.max(1, Math.round(input.width ?? (input.projectKind === 'video' ? 1440 : 560))), height: Math.max(1, Math.round(input.height ?? (input.projectKind === 'video' ? 900 : 180))) }
      const display = input.width === undefined && input.height === undefined ? preferredContainerSize(document, 'media-project', base.width, base.height) : base
      const node: MediaProjectCanvasNode = { id: randomUUID(), type: 'media-project', ...groupMembership(input.groupId), projectKind: input.projectKind, title: input.projectKind === 'video' ? '视频工程' : '音频工程', x: input.x, y: input.y, ...display, zIndex: document.nodes.length, durationMs: 0, tracks }
      avoidContainerOverlap(this.canvases.get(location), node)
      const operation = parseCanvasOperation({ type: 'node.create', node })
      return { operation, node, document: this.canvases.apply(location, operation) }
    })
  }

  async createText(sessionId: string, input: { groupId?: string; placementNodeId?: string; x?: number; y?: number; width?: number; height?: number; fontSize?: number; title?: string; content?: string; contentFormat?: 'plain' | 'markdown'; textRole?: TextCanvasNode['textRole']; sourceNodeId?: string }) {
    const location = await this.location(sessionId)
    if ((input.x === undefined) !== (input.y === undefined) || input.x === undefined && input.sourceNodeId === undefined || [input.x, input.y].some(value => value !== undefined && !Number.isFinite(value)) || [input.width, input.height].some(value => value !== undefined && (!Number.isFinite(value) || value <= 0))) throw RequestError.invalidParams({ reason: 'invalid_canvas_text_position' })
    return this.wrap(() => {
      const document = this.canvases.get(location)
      const source = input.sourceNodeId === undefined ? undefined : document.nodes.find(node => node.id === input.sourceNodeId)
      if (input.sourceNodeId !== undefined && source?.type !== 'text') throw RequestError.invalidParams({ reason: 'invalid_canvas_text_source' })
      const textSource = source?.type === 'text' ? source : undefined
      const display = !textSource && input.width === undefined && input.height === undefined ? preferredContainerSize(document, 'text', 280, 180) : { width: Math.max(1, Math.round(input.width ?? textSource?.width ?? 280)), height: Math.max(1, Math.round(input.height ?? textSource?.height ?? 180)) }
      const placement = placementText(document, input.placementNodeId) ?? textSource
      const groupId = input.groupId ?? (placement ? placement.groupId : textSource?.groupId)
      const position = input.x !== undefined && input.y !== undefined ? { x: input.x, y: input.y } : textPlacementNear(document, placement!, display, groupId)
      const node: TextCanvasNode = { id: randomUUID(), type: 'text', ...groupMembership(groupId), title: input.title ?? '文本容器', content: input.content ?? '', contentFormat: input.contentFormat ?? 'markdown', textRole: input.textRole ?? 'note', ...position, ...display, zIndex: document.nodes.length, fontFamily: textSource?.fontFamily ?? 'Arial', fontSize: input.fontSize ?? textSource?.fontSize ?? 14, fontWeight: textSource?.fontWeight ?? 400, color: textSource?.color ?? '#111111', textAlign: textSource?.textAlign ?? 'left', lineHeight: textSource?.lineHeight ?? 1.6, letterSpacing: textSource?.letterSpacing ?? 0, ...(textSource ? { sourceNodeId: textSource.id, sourceContent: textSource.content } : {}) }
      avoidContainerOverlap(this.canvases.get(location), node)
      const operation = parseCanvasOperation({ type: 'node.create', node })
      return { operation, node, document: this.canvases.apply(location, operation) }
    })
  }

  async prepareBlankImageSource(sessionId: string): Promise<string> {
    const location = await this.location(sessionId)
    const data = await sharp({ create: { width: 1, height: 1, channels: 4, background: '#00000000' } }).png().toBuffer()
    const artifact = await new MediaArtifactStore(this.sessions).save(sessionId, { data, mimeType: 'image/png', model: 'local-blank', prompt: '制作流程空白占位' })
    return this.wrap(() => this.canvases.importImage(location, artifact.sourcePath).source)
  }

  async createBlankImage(sessionId: string, input: { groupId?: string; x: number; y: number; width?: number; height?: number }) {
    const location = await this.location(sessionId)
    if (!Number.isFinite(input.x) || !Number.isFinite(input.y) || [input.width, input.height].some(value => value !== undefined && (!Number.isFinite(value) || value <= 0))) throw RequestError.invalidParams({ reason: 'invalid_canvas_image_position' })
    const width = Math.max(1, Math.round(input.width ?? 400)), height = Math.max(1, Math.round(input.height ?? 400))
    const display = input.width === undefined && input.height === undefined ? preferredContainerSize(this.canvases.get(location), 'image', width, height) : { width, height }
    const data = await sharp({ create: { width, height, channels: 4, background: '#00000000' } }).png().toBuffer()
    const artifact = await new MediaArtifactStore(this.sessions).save(sessionId, { data, mimeType: 'image/png', model: 'local-blank', prompt: '空白图片容器' })
    return this.createImage(sessionId, { sourcePath: artifact.sourcePath, title: '图片容器', ...groupMembership(input.groupId), x: input.x, y: input.y, ...display, empty: true })
  }

  async createBlankVideo(sessionId: string, input: { groupId?: string; x: number; y: number; width?: number; height?: number }) {
    const location = await this.location(sessionId)
    if (!Number.isFinite(input.x) || !Number.isFinite(input.y) || [input.width, input.height].some(value => value !== undefined && (!Number.isFinite(value) || value <= 0))) throw RequestError.invalidParams({ reason: 'invalid_canvas_video_position' })
    return this.wrap(() => {
      const document = this.canvases.get(location)
      const base = { width: Math.max(1, Math.round(input.width ?? 400)), height: Math.max(1, Math.round(input.height ?? 400)) }
      const { width, height } = input.width === undefined && input.height === undefined ? preferredContainerSize(document, 'video', base.width, base.height) : base
      const node: VideoCanvasNode = { id: randomUUID(), type: 'video', ...groupMembership(input.groupId), title: '视频容器', x: input.x, y: input.y, width, height, zIndex: document.nodes.length, empty: true, parameters: { aspectRatio: reducedAspectRatio(width, height), durationSeconds: 6 }, versions: [] }
      avoidContainerOverlap(this.canvases.get(location), node)
      const operation = parseCanvasOperation({ type: 'node.create', node })
      return { operation, node, document: this.canvases.apply(location, operation) }
    })
  }

  async get(sessionId: string): Promise<CanvasGetResponse> {
    const location = await this.location(sessionId)
    return this.wrap(() => {
      const document = this.migrateEmptyHtmlContainers(location, this.canvases.get(location))
      // 放置只发生在创建时；读取不能撤销避让结果或用户手动布局。
      return { document }
    })
  }

  async updateVideoPromptTitle(sessionId: string, nodeId: string, prompt: string, originalSource: string | undefined, generated?: { title: () => string | undefined; matches?: (node: VideoCanvasNode) => boolean }) {
    const location = await this.location(sessionId)
    return this.wrap(() => {
      const document = this.canvases.get(location)
      const node = document.nodes.find((item): item is VideoCanvasNode => item.id === nodeId && item.type === 'video')
      // 源校验与标题写入使用同一同步快照，避免接单等待期间替换的视频被旧任务改名。
      if (generated?.matches) {
        if (!node || !generated.matches(node)) return
      } else if (!node || node.source !== originalSource) throw new Error('canvas_generation_target_changed')
      if (node.locked || !canAutoTitleVideo(node)) return
      const title = boundedVideoTitle(generated?.title() ?? '') || videoPromptTitle(prompt)
      if (!title || node.title === title && node.titleSource === 'prompt') return
      // 普通标题补丁会标记为用户改名；和视频写回一样原位替换，保留 Host 管理的名称来源。
      const operation = parseCanvasOperation({ type: 'node.batch', operations: [
        { type: 'node.delete', nodeId },
        { type: 'node.create', node: { ...node, title, titleSource: 'prompt' } },
      ] })
      return { operation, document: this.canvases.apply(location, operation) }
    })
  }

  async apply(sessionId: string, value: CanvasOperation | unknown, prepare?: (document: CanvasDocument) => CanvasOperation): Promise<CanvasApplyResponse & { operation: CanvasOperation }> {
    const location = await this.location(sessionId)
    return this.wrap(() => {
      // Recovery must merge against the same synchronous snapshot that is written, not one read before an await.
      const document = this.canvases.get(location)
      const operation = parseCanvasOperation(prepare ? prepare(document) : value)
      const operations = operation.type === 'node.batch' ? operation.operations : [operation]
      const groups = new Set(operations.flatMap(item => item.type === 'node.move' || item.type === 'node.delete' || item.type === 'node.update' && (item.patch.x !== undefined || item.patch.y !== undefined) ? [item.nodeId] : []))
      for (const item of operations) {
        if (item.type !== 'node.update' || item.patch.groupId === undefined) continue
        // 只有归属真的变化才扩大保护范围；生成写回沿用原 groupId，不能因此被自身任务挡住。
        const source = document.nodes.find(node => node.id === item.nodeId)
        if (item.patch.groupId === source?.groupId) continue
        if (source?.groupId) groups.add(source.groupId)
        if (item.patch.groupId) groups.add(item.patch.groupId)
      }
      this.activity.assertIdle(sessionId, document.nodes.filter(node => node.groupId && groups.has(node.groupId)).map(node => node.id))
      return { operation, document: this.canvases.apply(location, operation) }
    })
  }

  async duplicate(sessionId: string, nodeIds: unknown) {
    const location = await this.location(sessionId)
    return this.wrap(() => {
      if (!Array.isArray(nodeIds) || nodeIds.length < 1 || nodeIds.length > 128 || nodeIds.some(id => typeof id !== 'string')) throw new CanvasError('invalid_canvas_selection')
      const ids = [...new Set(nodeIds as string[])]
      const document = this.canvases.get(location)
      if (ids.some(id => !document.nodes.some(node => node.id === id))) throw new CanvasError('canvas_node_not_found')
      const requestedNodes = ids.flatMap(id => {
        const node = document.nodes.find(node => node.id === id)!
        return node.type === 'group' ? [node, ...document.nodes.filter(member => member.groupId === node.id)] : [node]
      })
      const sourceNodes = [...new Map(requestedNodes.map(node => [node.id, node])).values()].sort((a, b) => Number(b.type === 'group') - Number(a.type === 'group'))
      if (sourceNodes.length > MAX_CANVAS_BATCH_OPERATIONS) throw new CanvasError('invalid_canvas_selection')
      this.activity.assertIdle(sessionId, sourceNodes.map(node => node.id))
      const copiedIds = new Map(sourceNodes.map(node => [node.id, randomUUID()]))
      const maxZIndex = Math.max(-1, ...document.nodes.map(node => node.zIndex))
      let nextSlideIndex = Math.max(0, ...document.nodes.flatMap(node => node.type === 'html' && node.slideIndex !== undefined ? [node.slideIndex] : []))
      let nextSlideX = Math.max(0, ...document.nodes.map(node => node.x + node.width)) + 48
      const copiedHtmlIds: string[] = []
      try {
        const nodes = sourceNodes.map((source, index): CanvasNode => {
          const node = source!
          const id = copiedIds.get(node.id)!
          const groupId = node.groupId && (copiedIds.get(node.groupId) ?? node.groupId)
          const grouped = { ...node, ...(groupId ? { groupId } : {}) }
          // 文稿副本不继承原制作的进度、产物绑定或付费授权。
          if (grouped.type === 'text') delete grouped.production
          const fallback = node.type === 'group' ? '分组' : node.type === 'html' ? 'HTML' : node.type === 'video' ? '视频' : node.type === 'audio' ? '音频' : node.type === 'text' ? '文本' : node.type === 'media-project' ? node.projectKind === 'video' ? '视频工程' : '音频工程' : '图片'
          const title = `${node.title?.trim() || fallback} 副本`
          if (node.type !== 'html') return { ...grouped, id, title, x: node.x + 24, y: node.y + 24, zIndex: maxZIndex + index + 1 }
          this.canvases.duplicateHtmlArtifact(location, node.id, id)
          copiedHtmlIds.push(id)
          if (node.slideIndex !== undefined && !node.groupId) {
            const x = nextSlideX
            nextSlideX += node.width + 48
            return { ...node, id, entry: `artifacts/${id}/index.html`, title, slideIndex: ++nextSlideIndex, x, y: 0, zIndex: maxZIndex + index + 1 }
          }
          return { ...grouped, type: 'html', id, entry: `artifacts/${id}/index.html`, title, ...(node.slideIndex === undefined ? {} : { slideIndex: ++nextSlideIndex }), x: node.x + 24, y: node.y + 24, zIndex: maxZIndex + index + 1 }
        })
        const operation: CanvasOperation = { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) }
        return { operation, nodes, document: this.canvases.apply(location, operation) }
      } catch (error) {
        for (const id of copiedHtmlIds) this.canvases.removeHtmlArtifact(location, id)
        throw error
      }
    })
  }

  async setSelection(sessionId: string, value: CanvasSelection): Promise<CanvasSelection> {
    const location = await this.location(sessionId)
    const document = this.wrap(() => this.canvases.get(location))
    if (!Array.isArray(value.nodeIds) || value.nodeIds.some(id => typeof id !== 'string') || new Set(value.nodeIds).size !== value.nodeIds.length) throw RequestError.invalidParams({ reason: 'invalid_canvas_selection' })
    if (value.focusedNodeId !== undefined && (typeof value.focusedNodeId !== 'string' || !value.nodeIds.includes(value.focusedNodeId))) throw RequestError.invalidParams({ reason: 'invalid_canvas_selection' })
    const existing = new Set(document.nodes.map(node => node.id))
    if (value.nodeIds.some(id => !existing.has(id))) throw RequestError.invalidParams({ reason: 'canvas_node_not_found' })
    const selection = { nodeIds: [...value.nodeIds], ...(value.focusedNodeId ? { focusedNodeId: value.focusedNodeId } : {}) }
    this.selections.set(sessionId, selection)
    return selection
  }

  async getSelection(sessionId: string): Promise<{ selection: CanvasSelection; nodes: Array<CanvasNode & { artifact_path?: string }> }> {
    const location = await this.location(sessionId)
    const document = this.wrap(() => this.migrateEmptyHtmlContainers(location, this.canvases.get(location)))
    const existing = new Set(document.nodes.map(node => node.id))
    const current = this.selections.get(sessionId) ?? { nodeIds: [] }
    const nodeIds = current.nodeIds.filter(id => existing.has(id))
    const selection = { nodeIds, ...(current.focusedNodeId && nodeIds.includes(current.focusedNodeId) ? { focusedNodeId: current.focusedNodeId } : {}) }
    this.selections.set(sessionId, selection)
    const selectedNodes = document.nodes.filter(node => nodeIds.includes(node.id) || node.groupId && nodeIds.includes(node.groupId))
    const nodes = await Promise.all(selectedNodes.map(async node => {
      if (node.type === 'html') return { ...node, artifact_path: join(location.workspace, '.monkeyai/design', location.canvasId, 'artifacts', node.id) }
      if (node.type !== 'image' || !node.markups?.length) return node
      const marked = await this.markedView(location, node)
      return marked ? { ...node, marked_source: marked.relativePath } : node
    }))
    return { selection, nodes }
  }

  /** 将当前选区中可作为模型输入的节点解析为附件源；有标注时附上叠好的可见图，不改原文件。 */
  async selectedAttachmentSources(sessionId: string): Promise<Array<{ name: string; path: string; canvasNodeId: string }>> {
    const location = await this.location(sessionId)
    const document = this.wrap(() => this.canvases.get(location))
    const selected = new Set(this.selections.get(sessionId)?.nodeIds ?? [])
    const images = document.nodes.filter((node): node is ImageCanvasNode => (selected.has(node.id) || node.groupId !== undefined && selected.has(node.groupId)) && node.type === 'image')
    return Promise.all(images.map(async node => {
      const sourcePath = join(location.workspace, '.monkeyai/design', location.canvasId, node.source)
      const marked = node.markups?.length ? await this.markedView(location, node) : undefined
      return { name: node.title?.trim() || '画布图片', path: marked?.path ?? sourcePath, canvasNodeId: node.id }
    }))
  }

  /** 模型要看的那一张。原图保持可编辑，标注只画在这份副本上。 */
  private async markedView(location: { workspace: string; canvasId: string }, node: ImageCanvasNode): Promise<{ path: string; relativePath: string } | undefined> {
    if (!node.markups?.length) return undefined
    const sourcePath = join(location.workspace, '.monkeyai/design', location.canvasId, node.source)
    if (!existsSync(sourcePath) || !lstatSync(sourcePath).isFile()) return undefined
    const source = lstatSync(sourcePath)
    const stamp = createHash('sha256').update(JSON.stringify({ mtimeMs: source.mtimeMs, size: source.size, markups: node.markups, crop: node.crop ?? null, mask: node.mask ?? null, rotation: node.rotation ?? 0, flipX: node.flipX ?? false, flipY: node.flipY ?? false })).digest('hex').slice(0, 16)
    const dir = join(location.workspace, '.monkeyai/design', location.canvasId, 'markup-views')
    const name = `${node.id}-${stamp}.png`
    const path = join(dir, name)
    try {
      if (!existsSync(path)) {
        mkdirSync(dir, { recursive: true })
        const png = await compositeMarkedImage(readFileSync(sourcePath), node)
        const temp = join(dir, `.${node.id}-${stamp}.${process.pid}.png`)
        writeFileSync(temp, png)
        renameSync(temp, path)
        for (const previous of readdirSync(dir)) {
          if (previous.startsWith(`${node.id}-`) && previous !== name) rmSync(join(dir, previous), { force: true })
        }
      }
      return { path, relativePath: relative(location.workspace, path).split(sep).join('/') }
    } catch {
      return undefined
    }
  }

  async imageTarget(sessionId: string, nodeId: string, visibleOnly = false): Promise<{ sourcePath: string; node: ImageCanvasNode }> {
    const location = await this.location(sessionId)
    const document = this.wrap(() => this.canvases.get(location))
    const node = document.nodes.find(candidate => candidate.id === nodeId)
    if (!node) throw RequestError.invalidParams({ reason: 'canvas_node_not_found' })
    if (node.type !== 'image') throw RequestError.invalidParams({ reason: 'canvas_node_type_mismatch' })
    const sourcePath = `.monkeyai/design/${location.canvasId}/${node.source}`
    if (visibleOnly && (node.crop || node.mask)) {
      const media = new MediaArtifactStore(this.sessions)
      const source = await media.read(sessionId, sourcePath)
      const visible = await cropCanvasImage(source.data, node, { crop: { x: 0, y: 0, width: 1, height: 1 } })
      const artifact = await media.save(sessionId, { data: visible.data, mimeType: 'image/png', model: 'local-crop', prompt: '图层可见区域' })
      return { sourcePath: artifact.sourcePath, node }
    }
    return { sourcePath, node }
  }

  async previewTarget(sessionId: string, nodeId: string, includeNodeIds: string[] = [], compositeMode: CanvasCompositeMode = 'current'): Promise<{ path: string; width: number; height: number; contentWidth?: number; contentHeight?: number; compositeMode?: CanvasCompositeMode; layers?: CanvasPreviewLayer[] }> {
    const location = await this.location(sessionId)
    if (includeNodeIds.length && (location.designType === 'prototype' || location.designType === 'slide_deck')) throw new Error('canvas_composite_not_allowed')
    const document = this.wrap(() => this.canvases.get(location))
    const node = document.nodes.find(candidate => candidate.id === nodeId)
    if (!node) throw RequestError.invalidParams({ reason: 'canvas_node_not_found' })
    if (node.type !== 'image' && node.type !== 'html') throw RequestError.invalidParams({ reason: 'canvas_preview_unsupported' })
    const path = node.type === 'html' ? node.entry : node.source
    const workspacePath = (relativePath: string) => `.monkeyai/design/${location.canvasId}/${relativePath}`
    if (!includeNodeIds.length) return { path: workspacePath(path), width: Math.round(node.width), height: Math.round(node.height), ...(node.type === 'html' ? { contentWidth: node.contentWidth ?? node.width, contentHeight: node.contentHeight ?? node.height } : {}) }
    const ids = [...new Set([nodeId, ...includeNodeIds])]
    if (ids.length > 32) throw RequestError.invalidParams({ reason: 'invalid_canvas_preview_layers' })
    const nodes = ids.map(id => document.nodes.find(candidate => candidate.id === id))
    if (nodes.some(candidate => !candidate || candidate.hidden)) throw RequestError.invalidParams({ reason: 'canvas_preview_node_not_found' })
    const visible = nodes as CanvasNode[]
    if (visible.some(candidate => candidate.type !== 'image' && candidate.type !== 'html')) throw RequestError.invalidParams({ reason: 'canvas_preview_unsupported' })
    const previewable = visible as Array<ImageCanvasNode | HtmlCanvasNode>
    let width: number, height: number, layers: CanvasPreviewLayer[]
    if (compositeMode === 'align') {
      const reference = previewable.filter((candidate): candidate is ImageCanvasNode => candidate.type === 'image').sort((a, b) => b.width * b.height - a.width * a.height)[0]
      if (!reference) throw RequestError.invalidParams({ reason: 'canvas_composite_image_required' })
      const rotated = rotatedSize(reference.width, reference.height, reference.rotation)
      width = rotated.width
      height = rotated.height
      const x = (width - reference.width) / 2, y = (height - reference.height) / 2
      layers = previewable.map(candidate => previewLayer(candidate, x, y, reference.width, reference.height, reference.rotation)).sort((a, b) => a.zIndex - b.zIndex)
    } else {
      const bounds = visible.map(visualBounds)
      const left = Math.min(...bounds.map(value => value.left)), top = Math.min(...bounds.map(value => value.top))
      const right = Math.max(...bounds.map(value => value.right)), bottom = Math.max(...bounds.map(value => value.bottom))
      width = right - left
      height = bottom - top
      layers = previewable.map(candidate => previewLayer(candidate, candidate.x - left, candidate.y - top)).sort((a, b) => a.zIndex - b.zIndex)
    }
    layers = layers.map((layer) => ({ ...layer, path: workspacePath(previewable.find(candidate => candidate.id === layer.nodeId)!.type === 'html' ? (previewable.find(candidate => candidate.id === layer.nodeId) as HtmlCanvasNode).entry : (previewable.find(candidate => candidate.id === layer.nodeId) as ImageCanvasNode).source) }))
    return { path: workspacePath(path), width: Math.round(width), height: Math.round(height), compositeMode, layers }
  }

  async savePreview(sessionId: string, nodeId: string, dataUrl: string, composite?: { width: number; height: number; sourceNodeIds: string[]; compositeMode: CanvasCompositeMode }): Promise<{ document: CanvasApplyResponse['document']; operation: CanvasOperation; previewPath: string; outputPath?: string; compositeNode?: ImageCanvasNode }> {
    const location = await this.location(sessionId)
    const match = /^data:image\/(jpeg|png);base64,([a-zA-Z0-9+/=]+)$/.exec(dataUrl)
    if (!match) throw RequestError.invalidParams({ reason: 'invalid_canvas_preview' })
    const data = Buffer.from(match[2]!, 'base64')
    if (!data.length || data.length > 20 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'invalid_canvas_preview' })
    const isPng = match[1] === 'png'
    let previewData = data
    // 缩略图重编码可能改变格式（鸿蒙上恒为 PNG），保存时扩展名要跟着实际内容走
    let previewIsPng = isPng
    if (isPng ? !data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) : data[0] !== 0xff || data[1] !== 0xd8 || data[2] !== 0xff) throw RequestError.invalidParams({ reason: 'invalid_canvas_preview' })
    if (composite) {
      try {
        const image = sharp(data, { limitInputPixels: 100_000_000 })
        const metadata = await image.metadata()
        const stats = await image.stats()
        const alpha = metadata.hasAlpha ? stats.channels.at(-1) : undefined
        const colorChannels = metadata.hasAlpha ? stats.channels.slice(0, -1) : stats.channels
        const flatColor = colorChannels.every(channel => channel.stdev < 0.5)
        if ((alpha?.max !== undefined && alpha.max <= 8) || flatColor) throw RequestError.invalidParams({ reason: 'canvas_preview_blank' })
        if (Math.max(metadata.width ?? 0, metadata.height ?? 0) > MAX_COMPOSITE_PREVIEW_EDGE || data.length > MAX_COMPOSITE_PREVIEW_BYTES) {
          for (let edge = MAX_COMPOSITE_PREVIEW_EDGE; ; edge = Math.max(1, Math.floor(edge * 0.75))) {
            const thumbnail = image.clone().resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
            // 非鸿蒙保持输入格式，鸿蒙只能出 PNG
            if (isPng || jpegEncoderUnavailable) {
              previewData = await thumbnail.png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer()
              previewIsPng = true
            } else {
              previewData = await thumbnail.jpeg({ quality: 85 }).toBuffer()
              previewIsPng = false
            }
            if (previewData.length <= MAX_COMPOSITE_PREVIEW_BYTES) break
            if (edge === 1) throw RequestError.invalidParams({ reason: 'invalid_canvas_preview' })
          }
        }
      } catch (error) {
        if (error instanceof RequestError) throw error
        throw RequestError.invalidParams({ reason: 'invalid_canvas_preview' })
      }
    }
    return this.wrap(() => {
      // previewData 可能被重编码（鸿蒙上恒为 PNG），而 composite 的源文件写的是原始 data，
      // 两者格式可能不同，扩展名必须各自对得上内容。
      const previewExtension = previewIsPng ? 'png' : 'jpg'
      const sourceExtension = isPng ? 'png' : 'jpg'
      const current = this.canvases.get(location)
      const node = current.nodes.find(candidate => candidate.id === nodeId)
      if (!node) throw new CanvasError('canvas_node_not_found')
      if (node.type !== 'image' && node.type !== 'html') throw new CanvasError('canvas_preview_unsupported')
      const compositeKey = composite ? `${composite.compositeMode}:${[...composite.sourceNodeIds].sort().join(',')}` : undefined
      const existing = compositeKey ? current.nodes.find((candidate): candidate is ImageCanvasNode => candidate.type === 'image' && candidate.compositeKey === compositeKey) : undefined
      const previewNodeId = composite ? existing?.id ?? randomUUID() : nodeId
      const saved = this.canvases.savePreview(location, previewNodeId, previewExtension, previewData)
      const operations: CanvasAtomicOperation[] = [{ type: 'node.update', nodeId, patch: { type: node.type, preview: saved.relativePath } }]
      let outputPath: string | undefined, compositeNode: ImageCanvasNode | undefined
      if (composite) {
        const sources = composite.sourceNodeIds.map(id => current.nodes.find(candidate => candidate.id === id))
        if (sources.some(candidate => !candidate)) throw new CanvasError('canvas_node_not_found')
        const compositeNodeId = previewNodeId
        const image = this.canvases.saveCompositeImage(location, compositeNodeId, sourceExtension, data)
        const visible = sources as typeof current.nodes
        const cleanExisting = existing ? Object.fromEntries(Object.entries(existing).filter(([key]) => key !== 'compositeError')) as unknown as ImageCanvasNode : undefined
        compositeNode = cleanExisting ? {
          ...cleanExisting,
          title: '合成海报',
          source: image.source,
          preview: saved.relativePath,
          width: composite.width,
          height: composite.height,
          compositeKey,
        } : {
          id: compositeNodeId,
          type: 'image',
          title: '合成海报',
          x: Math.max(...visible.map(candidate => candidate.x + candidate.width)) + 48,
          y: Math.min(...visible.map(candidate => candidate.y)),
          width: composite.width,
          height: composite.height,
          zIndex: Math.max(-1, ...current.nodes.map(candidate => candidate.zIndex)) + 1,
          source: image.source,
          preview: saved.relativePath,
          compositeKey,
        }
        operations.push(existing
          ? { type: 'node.update', nodeId: existing.id, patch: { type: 'image', title: '合成海报', source: image.source, preview: saved.relativePath, width: composite.width, height: composite.height, compositeKey, compositeError: null } }
          : { type: 'node.create', node: compositeNode })
        outputPath = image.outputAbsolutePath
      }
      const operation = parseCanvasOperation(operations.length === 1 ? operations[0]! : { type: 'node.batch', operations })
      return { operation, document: this.canvases.apply(location, operation), previewPath: saved.absolutePath, ...(outputPath ? { outputPath } : {}), ...(compositeNode ? { compositeNode } : {}) }
    })
  }

  async saveCompositeFailure(sessionId: string, input: { width: number; height: number; sourceNodeIds: string[]; compositeMode: CanvasCompositeMode; message: string }): Promise<{ document: CanvasApplyResponse['document']; operation: CanvasOperation; compositeNode: ImageCanvasNode }> {
    const location = await this.location(sessionId)
    return this.wrap(() => {
      const current = this.canvases.get(location)
      const sources = input.sourceNodeIds.map(id => current.nodes.find(candidate => candidate.id === id))
      if (sources.some(candidate => !candidate)) throw new CanvasError('canvas_node_not_found')
      const visible = sources as CanvasNode[]
      const fallback = visible.find((candidate): candidate is ImageCanvasNode => candidate.type === 'image')
      if (!fallback) throw new CanvasError('canvas_composite_image_required')
      const compositeKey = `${input.compositeMode}:${[...input.sourceNodeIds].sort().join(',')}`
      const existing = current.nodes.find((candidate): candidate is ImageCanvasNode => candidate.type === 'image' && candidate.compositeKey === compositeKey)
      const compositeNode: ImageCanvasNode = existing ? {
        ...existing,
        title: '合成失败',
        width: input.width,
        height: input.height,
        compositeError: input.message,
      } : {
        id: randomUUID(),
        type: 'image',
        title: '合成失败',
        x: Math.max(...visible.map(candidate => candidate.x + candidate.width)) + 48,
        y: Math.min(...visible.map(candidate => candidate.y)),
        width: input.width,
        height: input.height,
        zIndex: Math.max(-1, ...current.nodes.map(candidate => candidate.zIndex)) + 1,
        source: fallback.source,
        compositeKey,
        compositeError: input.message,
      }
      const operation = parseCanvasOperation(existing
        ? { type: 'node.update', nodeId: existing.id, patch: { type: 'image', title: '合成失败', width: input.width, height: input.height, compositeError: input.message } }
        : { type: 'node.create', node: compositeNode })
      return { operation, document: this.canvases.apply(location, operation), compositeNode }
    })
  }

  async submitJury(sessionId: string, input: { nodeId: string; round: number; reviews: unknown }): Promise<Record<string, unknown>> {
    const location = await this.location(sessionId)
    return this.wrap(() => {
      const document = this.canvases.get(location)
      if (input.round > 1 && !this.canvases.reviewExists(location, input.nodeId, input.round - 1)) throw new CanvasError('design_jury_previous_round_required')
      const node = document.nodes.find(candidate => candidate.id === input.nodeId)
      if (!node) throw new CanvasError('canvas_node_not_found')
      if ((node.type !== 'image' && node.type !== 'html') || !node.preview) throw new CanvasError('canvas_preview_required')
      if (!Array.isArray(input.reviews) || input.reviews.length !== 5) throw new CanvasError('invalid_design_jury_reviews')
      const roles = ['designer', 'critic', 'brand', 'accessibility', 'copy'] as const
      const weights: Record<string, number> = { designer: 0, critic: 0.4, brand: 0.2, accessibility: 0.2, copy: 0.2 }
      const seen = new Set<string>()
      let score = 0, mustFixCount = 0
      const reviews = input.reviews.map(value => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CanvasError('invalid_design_jury_reviews')
        const review = value as Record<string, unknown>
        if (typeof review.role !== 'string' || !roles.includes(review.role as typeof roles[number]) || seen.has(review.role)) throw new CanvasError('invalid_design_jury_reviews')
        if (typeof review.score !== 'number' || !Number.isFinite(review.score) || review.score < 0 || review.score > 10 || typeof review.summary !== 'string' || !Array.isArray(review.findings)) throw new CanvasError('invalid_design_jury_reviews')
        seen.add(review.role)
        score += review.score * weights[review.role]!
        const findings = review.findings.map(finding => {
          if (!finding || typeof finding !== 'object' || Array.isArray(finding)) throw new CanvasError('invalid_design_jury_reviews')
          const item = finding as Record<string, unknown>
          if (!['must_fix', 'should_fix', 'nice_to_have'].includes(String(item.severity)) || typeof item.message !== 'string' || typeof item.evidence !== 'string') throw new CanvasError('invalid_design_jury_reviews')
          if (item.severity === 'must_fix') mustFixCount += 1
          return { severity: item.severity, message: item.message, evidence: item.evidence }
        })
        return { role: review.role, score: review.score, summary: review.summary, findings }
      })
      if (seen.size !== roles.length) throw new CanvasError('invalid_design_jury_reviews')
      const composite = Math.round(score * 100) / 100
      const result = { schemaVersion: 1, nodeId: input.nodeId, round: input.round, preview: node.preview, reviews, composite, mustFixCount, passed: composite >= 8 && mustFixCount === 0, createdAt: Date.now() }
      const reviewPath = this.canvases.saveReview(location, input.nodeId, input.round, result)
      return { ...result, reviewPath }
    })
  }

  async createHtml(sessionId: string, input: { groupId?: string; title?: string; x?: number; y?: number; width?: number; height?: number; passThrough?: boolean; slideIndex?: number; styleSource?: 'inherited'; content?: string; empty?: boolean; draft?: boolean; freeform?: boolean; userInitiated?: boolean }): Promise<{ document: CanvasApplyResponse['document']; operation: CanvasOperation; node: HtmlCanvasNode; artifactPath: string }> {
    const location = await this.location(sessionId)
    const design = designState(await this.sessions.context(sessionId))
    return this.wrap(() => {
      const designType = design.designType
      const current = this.migrateEmptyHtmlContainers(location, this.canvases.get(location))
      const inheritedDeckStyle = (designType === 'slide_deck' || input.slideIndex !== undefined) && input.styleSource === 'inherited' && hasInheritedDeckStyle(location.workspace)
      if (!input.userInitiated && (designType === 'prototype' || designType === 'slide_deck') && !design?.styleDecision && !design?.styleRef && !inheritedDeckStyle
        && !current.nodes.some(node => node.type === 'html' && !node.empty)) throw new CanvasError(designType === 'slide_deck' ? 'slide_style_choice_required' : 'prototype_style_choice_required')
      const requestedSlideIndex = input.slideIndex
      if (requestedSlideIndex !== undefined && (!Number.isSafeInteger(requestedSlideIndex) || requestedSlideIndex < 1)) throw new Error('invalid_canvas_slide_index')
      const usedSlideIndexes = new Set(current.nodes.flatMap(node => node.type === 'html' && node.slideIndex !== undefined ? [node.slideIndex] : []))
      let nextSlideIndex = 1
      while (usedSlideIndexes.has(nextSlideIndex)) nextSlideIndex += 1
      // 演示文稿会话自动排页；通用工作区只有显式给出页码时才当作同一份演示文稿的一页，
      // 其余 HTML 仍按普通容器处理，避免网页原型被误编成幻灯片。
      const slideIndex = designType === 'slide_deck' || input.userInitiated && usedSlideIndexes.size > 0
        ? requestedSlideIndex ?? nextSlideIndex : requestedSlideIndex
      if (slideIndex !== undefined && usedSlideIndexes.has(slideIndex)) throw new Error('duplicate_canvas_slide_index')
      // 概念板会先建容器再制作素材；首次提交前不能把尚未写入的入口当成丢失文件。
      const draft = input.draft ?? (slideIndex !== undefined || !input.userInitiated && input.empty !== true && input.content === undefined ? true : undefined)
      const nodeId = randomUUID()
      const contentWidth = input.width ?? (designType === 'slide_deck' || slideIndex !== undefined ? 1920 : 1440)
      const contentHeight = input.height ?? (designType === 'slide_deck' || slideIndex !== undefined ? 1080 : 900)
      const { width, height } = input.width === undefined && input.height === undefined ? preferredContainerSize(current, 'html', contentWidth, contentHeight) : { width: contentWidth, height: contentHeight }
      const prototypePages = designType === 'prototype' ? current.nodes.filter((node): node is HtmlCanvasNode => node.type === 'html') : []
      const prototypeX = prototypePages.length ? Math.max(...prototypePages.map(node => node.x + node.width)) + 48 : 0
      // A poster's first HTML node is the transparent text overlay. Refuse the generic
      // single-HTML path so a missed workflow route cannot silently flatten the poster.
      const firstPosterHtml = !input.userInitiated && design.initialArtifactType === 'poster' && !current.nodes.some(node => node.type === 'html')
      const x = slideIndex ? (slideIndex - 1) * (width + 48) : designType === 'prototype' && !input.freeform ? prototypeX : input.x ?? 0
      const y = (slideIndex !== undefined || (designType === 'prototype' && !input.freeform)) ? 0 : input.y ?? 0
      if (firstPosterHtml) {
        if (input.passThrough !== true) throw new CanvasError('poster_text_layer_required')
        const background = current.nodes.some(node => node.type === 'image' && node.x === x && node.y === y && node.width === width && node.height === height)
        if (!background) throw new CanvasError('poster_background_required')
      }
      const node: HtmlCanvasNode = {
        id: nodeId,
        type: 'html',
        ...groupMembership(input.groupId),
        title: input.title?.trim() || 'HTML',
        // Multipage artifacts must remain individually visible on the infinite canvas.
        // Ignore model-supplied coordinates so repeated x/y values cannot stack pages.
        x,
        y,
        width,
        height,
        contentWidth,
        contentHeight,
        zIndex: this.canvases.get(location).nodes.length,
        ...(input.empty === undefined ? {} : { empty: input.empty }),
        ...(slideIndex === undefined ? {} : { slideIndex }),
        ...(draft === undefined ? {} : { draft }),
        entry: `artifacts/${nodeId}/index.html`,
        ...(input.passThrough === undefined ? {} : { passThrough: input.passThrough }),
      }
      const artifactPath = this.canvases.createHtmlArtifact(location, nodeId)
      if (input.content !== undefined) {
        if (!input.content.trim()) throw new CanvasError('invalid_canvas_html_content')
        this.canvases.updateHtmlArtifact(location, nodeId, input.content)
      }
      avoidContainerOverlap(this.canvases.get(location), node)
      const operation = parseCanvasOperation({ type: 'node.create', node })
      const document = this.canvases.apply(location, operation)
      return { document, operation, node, artifactPath }
    })
  }

  async addHtmlArtifactAsset(sessionId: string, nodeId: string, sourcePath: string): Promise<{ relativePath: string }> {
    const location = await this.location(sessionId)
    return this.wrap(() => {
      const node = this.canvases.get(location).nodes.find(candidate => candidate.id === nodeId)
      if (!node) throw new CanvasError('canvas_node_not_found')
      if (node.type !== 'html') throw new CanvasError('canvas_node_type_mismatch')
      const imported = this.canvases.importHtmlArtifactAsset(location, nodeId, sourcePath)
      return { relativePath: imported.relativePath }
    })
  }

  async createImage(sessionId: string, input: { groupId?: string; placementNodeId?: string; sourcePath: string; replaceNodeId?: string; placeBeside?: boolean; replaceOccupied?: boolean; title?: string; x?: number; y?: number; width?: number; height?: number; empty?: boolean; beforeApply?: (operation: CanvasOperation, target?: ImageCanvasNode) => void }): Promise<{ document: CanvasApplyResponse['document']; operation: CanvasOperation; node: ImageCanvasNode }> {
    const location = await this.location(sessionId)
    const posterTask = (await this.sessions.context(sessionId)).payload.initialArtifactType === 'poster'
    const prepared = this.wrap(() => {
      const document = this.canvases.get(location)
      const replaced = input.replaceNodeId ? document.nodes.find(node => node.id === input.replaceNodeId) : undefined
      if (input.replaceNodeId && (!replaced || replaced.type !== 'image' || replaced.locked || replaced.layerGroupId)) throw new CanvasError('invalid_canvas_layer_target')
      if (input.replaceNodeId && input.placementNodeId !== undefined) throw new CanvasError('invalid_canvas_placement_source')
      placementText(document, input.placementNodeId)
      return { replaced: replaced as ImageCanvasNode | undefined, imported: this.canvases.importImage(location, input.sourcePath) }
    })
    let defaultWidth = 1800, defaultHeight = 1350
    let naturalSize = { width: defaultWidth, height: defaultHeight }
    let hasNaturalSize = false
    if (prepared.replaced && !input.empty || !prepared.replaced && (input.width === undefined || input.height === undefined)) {
      try {
        const metadata = await sharp(prepared.imported.absolutePath, { limitInputPixels: 20_000_000 }).metadata()
        if (metadata.width && metadata.height) {
          const rotated = (metadata.orientation ?? 1) >= 5
          naturalSize = rotated ? { width: metadata.height, height: metadata.width } : { width: metadata.width, height: metadata.pageHeight ?? metadata.height }
          hasNaturalSize = true
          if (input.width === undefined && input.height === undefined) {
            const scale = Math.min(1, 1800 / naturalSize.width, 1350 / naturalSize.height)
            defaultWidth = Math.round(naturalSize.width * scale)
            defaultHeight = Math.round(naturalSize.height * scale)
          } else if (input.width !== undefined) {
            defaultHeight = Math.round(input.width * naturalSize.height / naturalSize.width)
          } else if (input.height !== undefined) {
            defaultWidth = Math.round(input.height * naturalSize.width / naturalSize.height)
          }
        }
      } catch { /* 已导入图片无法读取尺寸时沿用安全默认值。 */ }
    }
    return this.wrap(() => {
      const { replaced, imported } = prepared
      const document = this.canvases.get(location)
      const placement = placementText(document, input.placementNodeId)
      // 分镜只提供位置参考；不能把新媒体隐式塞进分镜收纳组。
      const anchor = placement?.textRole === 'storyboard' && input.groupId === undefined ? visiblePlacementSource(document, placement) : placement
      const groupId = replaced?.groupId ?? input.groupId ?? anchor?.groupId
      const display = !replaced && input.width === undefined && input.height === undefined && (document.containerLongEdges?.image !== undefined || placement) ? preferredContainerSize(document, 'image', naturalSize.width, naturalSize.height, placement ? Math.max(placement.width, placement.height) : undefined) : { width: defaultWidth, height: defaultHeight }
      const position = anchor ? placementNear(document, anchor, { width: input.width ?? display.width, height: input.height ?? display.height }, groupId) : undefined
      const fillsContainer = replaced?.empty === true || Boolean(replaced && input.replaceOccupied)
      const replacementScale = replaced && hasNaturalSize ? Math.max(replaced.width, replaced.height) / Math.max(naturalSize.width, naturalSize.height) : undefined
      const node: ImageCanvasNode = {
        id: fillsContainer ? replaced!.id : randomUUID(),
        type: 'image',
        ...groupMembership(groupId),
        title: input.title?.trim() || '图片',
        x: replaced ? replaced.x + (!fillsContainer && input.placeBeside ? replaced.width + 32 : 0) : input.x ?? position?.x ?? 0,
        y: replaced?.y ?? input.y ?? position?.y ?? 0,
        width: replacementScale === undefined ? replaced?.width ?? input.width ?? display.width : naturalSize.width * replacementScale,
        height: replacementScale === undefined ? replaced?.height ?? input.height ?? display.height : naturalSize.height * replacementScale,
        zIndex: fillsContainer ? replaced!.zIndex : replaced ? Math.max(0, ...document.nodes.map(item => item.zIndex)) + 1 : document.nodes.length,
        source: imported.source,
        ...(replaced && replaced.empty !== true ? { rotation: replaced.rotation ?? 0, flipX: replaced.flipX ?? false, flipY: replaced.flipY ?? false, opacity: replaced.opacity ?? 1 } : {}),
        ...(fillsContainer && replaced?.markups?.length ? { markups: replaced.markups } : {}),
        ...(input.empty ? { empty: true } : {}),
      }
      // 用户先建海报文字占位、后补底图时，透明层标记可能尚未写回。
      // 只豁免这一个严格同位同尺寸的空 HTML，其他容器仍正常避让。
      const posterText = posterTask && !replaced ? document.nodes.find(item => item.type === 'html' && item.empty
        && item.groupId === node.groupId && item.x === node.x && item.y === node.y && item.width === node.width && item.height === node.height) : undefined
      avoidContainerOverlap(posterText ? { ...document, nodes: document.nodes.filter(item => item.id !== posterText.id) } : document, node)
      const operation: CanvasOperation = fillsContainer
        ? { type: 'node.batch', operations: [{ type: 'node.delete', nodeId: replaced!.id }, { type: 'node.create', node }] }
        : parseCanvasOperation({ type: 'node.create', node })
      input.beforeApply?.(operation, replaced)
      return { operation, node, document: this.canvases.apply(location, operation) }
    })
  }

  async createVideo(sessionId: string, input: { groupId?: string; placementNodeId?: string; sourcePath: string; replaceNodeId?: string; title?: string; prompt?: string; generatedTitle?: () => string | undefined; x?: number; y?: number; width?: number; height?: number; durationMs: number; parameters?: VideoGenerationParameters; beforeApply?: (operation: CanvasOperation, target?: VideoCanvasNode) => void }): Promise<{ document: CanvasApplyResponse['document']; operation: CanvasOperation; node: VideoCanvasNode }> {
    const location = await this.location(sessionId)
    if (!Number.isFinite(input.durationMs) || input.durationMs <= 0 || [input.x, input.y, input.width, input.height].some(value => value !== undefined && !Number.isFinite(value)) || [input.width, input.height].some(value => value !== undefined && value <= 0)) throw RequestError.invalidParams({ reason: 'invalid_canvas_video_metadata' })
    return this.wrap(() => {
      const document = this.canvases.get(location)
      const replaced = input.replaceNodeId ? document.nodes.find(node => node.id === input.replaceNodeId) : undefined
      if (input.replaceNodeId && (!replaced || replaced.type !== 'video' || replaced.locked || replaced.clips?.length)) throw new CanvasError('invalid_canvas_video_target')
      const target = replaced as VideoCanvasNode | undefined
      if (target && input.placementNodeId !== undefined) throw new CanvasError('invalid_canvas_placement_source')
      const placement = placementText(document, input.placementNodeId)
      const anchor = placement?.textRole === 'storyboard' && input.groupId === undefined ? visiblePlacementSource(document, placement) : placement
      const groupId = target?.groupId ?? input.groupId ?? anchor?.groupId
      const imported = this.canvases.importVideo(location, input.sourcePath)
      const versions = [...(target?.versions ?? [])]
      if (target?.source) versions.push({
        id: randomUUID(), source: target.source, createdAt: Date.now(), action: (target.trimStartMs ?? 0) > 0 || target.durationMs !== undefined && target.trimEndMs !== undefined && target.trimEndMs < target.durationMs ? 'trimmed' : 'generated',
        ...(target.durationMs === undefined ? {} : { durationMs: target.durationMs }),
        ...(target.trimStartMs === undefined ? {} : { trimStartMs: target.trimStartMs }),
        ...(target.trimEndMs === undefined ? {} : { trimEndMs: target.trimEndMs }),
        ...(target.parameters === undefined ? {} : { parameters: target.parameters }),
        ...(target.colorGrading ? { colorGrading: target.colorGrading } : {}),
        ...(target.subtitles ? { subtitles: target.subtitles } : {}),
        ...(target.audioTracks ? { audioTracks: target.audioTracks } : {}),
      })
      const parameters = { ...target?.parameters, ...input.parameters, durationSeconds: input.durationMs / 1000 }
      // 成片实际像素比例优先；空容器的1:1只是占位，不能反过来裁切生成结果。
      const base = { x: target?.x ?? input.x ?? 0, y: target?.y ?? input.y ?? 0, width: target?.width ?? input.width ?? 640, height: target?.height ?? input.height ?? 360 }
      const selected = input.width !== undefined && input.height !== undefined ? { width: input.width, height: input.height } : concreteAspectParts(parameters.aspectRatio)
      const fitted = selected ? fittedVideoFrame(base, selected.width, selected.height, input.width !== undefined && input.height !== undefined) : base
      // 视频宽高是成片像素信息；新容器只取其比例，展示长边沿用手动偏好。
      const frame = !target && (document.containerLongEdges?.video !== undefined || placement)
        ? { ...base, ...preferredContainerSize(document, 'video', selected?.width ?? base.width, selected?.height ?? base.height, placement ? Math.max(placement.width, placement.height) : undefined) }
        : fitted
      const position = anchor ? placementNear(document, anchor, frame, groupId) : undefined
      const explicitTitle = input.title?.trim()
      // 用写回时的名称来源判断，避免覆盖生成等待期间的手动改名；旧文档的自定义名称也保留。
      const canAutoTitle = canAutoTitleVideo(target)
      const promptTitle = !explicitTitle && canAutoTitle ? boundedVideoTitle(input.generatedTitle?.() ?? '') || (input.prompt ? videoPromptTitle(input.prompt) : '') : ''
      const titleSource = explicitTitle ? 'user' : promptTitle ? 'prompt' : target?.titleSource
      const node: VideoCanvasNode = {
        id: target?.id ?? randomUUID(), type: 'video', ...groupMembership(groupId), source: imported.source,
        title: explicitTitle || promptTitle || target?.title || '视频',
        ...(titleSource ? { titleSource } : {}),
        x: placement ? input.x ?? position!.x : frame.x, y: placement ? input.y ?? position!.y : frame.y, width: frame.width, height: frame.height,
        zIndex: target?.zIndex ?? document.nodes.length,
        durationMs: input.durationMs, trimStartMs: 0, trimEndMs: input.durationMs,
        parameters, versions: versions.slice(-50), ...(target?.watermark ? { watermark: target.watermark } : {}),
        ...(target?.colorGrading ? { colorGrading: target.colorGrading } : {}),
      }
      avoidContainerOverlap(document, node)
      const operation: CanvasOperation = target
        ? { type: 'node.batch', operations: [{ type: 'node.delete', nodeId: target.id }, { type: 'node.create', node }] }
        : parseCanvasOperation({ type: 'node.create', node })
      input.beforeApply?.(operation, target)
      return { operation, node, document: this.canvases.apply(location, operation) }
    })
  }

  async createLayerGroup(sessionId: string, input: { replaceNodeId?: string; placeBeside?: boolean; replaceOccupied?: boolean; layers: Array<{ sourcePath: string; title: string; kind?: ImageCanvasNode['layerKind'] }>; x?: number; y?: number; width?: number; height?: number }): Promise<{ document: CanvasApplyResponse['document']; operation: CanvasOperation; nodes: ImageCanvasNode[]; groupId: string }> {
    const location = await this.location(sessionId)
    if (!input.layers.length || input.layers.length > 32) throw RequestError.invalidParams({ reason: 'invalid_canvas_layer_group' })
    const prepared: Array<{ layer: typeof input.layers[number]; source: string; crop: CanvasCrop }> = []
    for (const layer of input.layers) {
      try {
        const imported = this.wrap(() => this.canvases.importImage(location, layer.sourcePath))
        prepared.push({ layer, source: imported.source, crop: await layerBounds(imported.absolutePath) })
      } catch { /* 保留其他可用图层，单个空图层不应阻塞整组写入。 */ }
    }
    if (!prepared.length) throw RequestError.invalidParams({ reason: 'media_layer_extraction_failed' })
    return this.wrap(() => {
      const document = this.canvases.get(location)
      const target = input.replaceNodeId ? document.nodes.find(node => node.id === input.replaceNodeId) : undefined
      if (input.replaceNodeId && (!target || target.type !== 'image' || target.locked || target.layerGroupId)) throw new CanvasError('invalid_canvas_layer_target')
      const replaced = target as ImageCanvasNode | undefined
      const fillsContainer = replaced?.empty === true || Boolean(replaced && input.replaceOccupied)
      const groupId = input.replaceNodeId ?? randomUUID()
      const width = replaced?.width ?? input.width ?? 800, height = replaced?.height ?? input.height ?? 600
      const footprint: ImageCanvasNode = { id: fillsContainer ? replaced!.id : randomUUID(), type: 'image', source: prepared[0]!.source,
        ...groupMembership(replaced?.groupId), width, height,
        x: replaced ? replaced.x + (!fillsContainer && input.placeBeside ? replaced.width + 32 : 0) : input.x ?? 0,
        y: replaced?.y ?? input.y ?? 0, zIndex: 0 }
      avoidContainerOverlap(document, footprint)
      const baseX = footprint.x, baseY = footprint.y
      const baseZIndex = fillsContainer ? replaced!.zIndex : replaced ? Math.max(0, ...document.nodes.map(item => item.zIndex)) + 1 : document.nodes.length
      const keptMarkups = fillsContainer ? assignImageMarkups(replaced?.markups, prepared.map(item => item.crop), width, height) : []
      const nodes = prepared.map(({ layer, source, crop }, index): ImageCanvasNode => ({
        id: index === 0 && fillsContainer ? replaced!.id : randomUUID(), type: 'image', title: layer.title.trim() || '图层',
        x: baseX + crop.x * width, y: baseY + crop.y * height,
        width: crop.width * width, height: crop.height * height, zIndex: baseZIndex + index,
        source, crop, ...groupMembership(replaced?.groupId), layerGroupId: groupId, ...(layer.kind ? { layerKind: layer.kind } : {}),
        ...(keptMarkups[index]?.length ? { markups: keptMarkups[index] } : {}),
      }))
      const operation: CanvasOperation = { type: 'node.batch', operations: [...(fillsContainer ? [{ type: 'node.delete' as const, nodeId: replaced!.id }] : []), ...nodes.map(node => ({ type: 'node.create' as const, node }))] }
      return { operation, nodes, groupId, document: this.canvases.apply(location, operation) }
    })
  }

  async htmlImageTarget(sessionId: string, nodeId: string, assetPath: string): Promise<string> {
    const location = await this.location(sessionId)
    return this.wrap(() => {
      const node = this.canvases.get(location).nodes.find(candidate => candidate.id === nodeId)
      if (!node) throw new CanvasError('canvas_node_not_found')
      if (node.type !== 'html') throw new CanvasError('canvas_node_type_mismatch')
      if (node.locked) throw new CanvasError('canvas_node_locked')
      const absolute = this.canvases.htmlArtifactAsset(location, nodeId, assetPath)
      return relative(location.workspace, absolute).split(sep).join('/')
    })
  }

  async replaceHtmlImage(sessionId: string, nodeId: string, assetPath: string, sourcePath: string): Promise<{ document: CanvasApplyResponse['document']; operation: CanvasOperation }> {
    const location = await this.location(sessionId)
    return this.wrap(() => {
      const node = this.canvases.get(location).nodes.find(candidate => candidate.id === nodeId)
      if (!node) throw new CanvasError('canvas_node_not_found')
      if (node.type !== 'html') throw new CanvasError('canvas_node_type_mismatch')
      if (node.locked) throw new CanvasError('canvas_node_locked')
      this.canvases.replaceHtmlArtifactAsset(location, nodeId, assetPath, sourcePath)
      const operation = parseCanvasOperation({ type: 'node.update', nodeId, patch: { type: 'html', entry: node.entry, preview: null } })
      return { operation, document: this.canvases.apply(location, operation) }
    })
  }

  async updateHtml(sessionId: string, nodeId: string, content: string, expectedContent?: string): Promise<{ document: CanvasApplyResponse['document']; operation: CanvasOperation }> {
    const location = await this.location(sessionId)
    if (typeof content !== 'string' || !content.trim()) throw RequestError.invalidParams({ reason: 'invalid_canvas_html_content' })
    return this.wrap(() => {
      const node = this.canvases.get(location).nodes.find(candidate => candidate.id === nodeId)
      if (!node) throw new CanvasError('canvas_node_not_found')
      if (node.type !== 'html') throw new CanvasError('canvas_node_type_mismatch')
      if (node.locked) throw new CanvasError('canvas_node_locked')
      this.canvases.updateHtmlArtifact(location, nodeId, content, expectedContent)
      const operation = parseCanvasOperation({ type: 'node.update', nodeId, patch: { type: 'html', entry: node.entry, preview: null } })
      return { operation, document: this.canvases.apply(location, operation) }
    })
  }

  async preparePptx(sessionId: string): Promise<{ manifestPath: string; slideCount: number }> {
    const location = await this.location(sessionId)
    return this.wrap(() => {
      // 导出依据画布上真实的页序声明，而不是会话创建时的类型：通用工作区里显式编页
      // 的演示文稿同样可以导出，没有页序时仍然拒绝。
      const slides = this.canvases.get(location).nodes
        .filter((node): node is HtmlCanvasNode => node.type === 'html' && node.slideIndex !== undefined && !node.hidden)
        .sort((a, b) => a.slideIndex! - b.slideIndex!)
      if (!slides.length) throw new CanvasError('not_a_slide_deck')
      if (slides.some((node, index) => node.slideIndex !== index + 1)) throw new CanvasError('invalid_pptx_slide_order')
      if (slides.some(node => node.draft)) throw new CanvasError('pptx_slide_not_committed')
      const items = slides.map((node, index) => {
        const artifactPath = join(location.workspace, '.monkeyai/design', location.canvasId, 'artifacts', node.id)
        const file = join(artifactPath, 'index.html')
        if (!existsSync(file) || !lstatSync(file).isFile()) throw new CanvasError('pptx_slide_not_committed')
        return { slide_index: index + 1, artifact_path: artifactPath }
      })
      const manifestPath = join(location.workspace, '.monkeyai/design', location.canvasId, 'slide-manifest.json')
      writeFileSync(manifestPath, JSON.stringify({ workspace: location.workspace, slides: items }, null, 2))
      return { manifestPath, slideCount: slides.length }
    })
  }

  async preparePptxExport(sessionId: string): Promise<{ manifestPath: string; outputPath: string; slideCount: number }> {
    const prepared = await this.preparePptx(sessionId)
    const location = await this.location(sessionId)
    const manifestPath = relative(location.workspace, prepared.manifestPath).split(sep).join('/')
    if (!manifestPath || manifestPath.startsWith('..') || isAbsolute(manifestPath)) throw RequestError.invalidParams({ reason: 'invalid_pptx_manifest' })
    return { manifestPath, outputPath: 'presentation.pptx', slideCount: prepared.slideCount }
  }

  async commitHtml(sessionId: string, nodeId: string, allowDuplicate = false): Promise<{ document: CanvasApplyResponse['document']; operation: CanvasOperation }> {
    const location = await this.location(sessionId)
    const design = designState(await this.sessions.context(sessionId))
    return this.wrap(() => {
      const document = this.migrateEmptyHtmlContainers(location, this.canvases.get(location))
      const node = document.nodes.find(candidate => candidate.id === nodeId)
      if (!node) throw new CanvasError('canvas_node_not_found')
      if (node.type !== 'html') throw new CanvasError('canvas_node_type_mismatch')
      if (node.empty && (design.designType === undefined || design.designType === 'prototype' || design.designType === 'slide_deck') && !design.styleDecision && !design.styleRef
        && !(design.designType === 'slide_deck' && hasInheritedDeckStyle(location.workspace))) {
        throw new CanvasError(design.designType === 'slide_deck' ? 'slide_style_choice_required' : 'prototype_style_choice_required')
      }
      const entry = this.canvases.commitHtmlArtifact(location, nodeId)
      const firstHtml = document.nodes.find(candidate => candidate.type === 'html')
      if (design.initialArtifactType === 'poster' && firstHtml?.id === node.id) {
        if (!node.passThrough) throw new CanvasError('poster_text_layer_required')
        const background = document.nodes.some(candidate => candidate.type === 'image' && candidate.x === node.x && candidate.y === node.y && candidate.width === node.width && candidate.height === node.height)
        if (!background) throw new CanvasError('poster_background_required')
      }
      if (location.designType === 'prototype' && !allowDuplicate) {
        const content = normalizedPrototypeHtml(readFileSync(entry, 'utf8'))
        const duplicate = document.nodes.find(candidate => {
          if (candidate.id === nodeId || candidate.type !== 'html' || candidate.draft) return false
          const candidateEntry = join(location.workspace, '.monkeyai/design', location.canvasId, candidate.entry)
          return existsSync(candidateEntry) && normalizedPrototypeHtml(readFileSync(candidateEntry, 'utf8')) === content
        })
        if (duplicate) throw new CanvasError('duplicate_prototype_html')
      }
      const operation = parseCanvasOperation({ type: 'node.update', nodeId, patch: { type: 'html', entry: node.entry, empty: null, draft: false, preview: null } })
      return { operation, document: this.canvases.apply(location, operation) }
    })
  }

  private async location(sessionId: string): Promise<{ workspace: string; canvasId: string; designType?: string }> {
    const { cwd, payload } = await this.sessions.context(sessionId)
    if (!payload.canvasId) throw RequestError.invalidParams({ reason: 'design_canvas_not_initialized' })
    return { workspace: cwd, canvasId: payload.canvasId, ...(payload.designType ? { designType: payload.designType } : {}) }
  }

  private migrateEmptyHtmlContainers(location: { workspace: string; canvasId: string }, document: CanvasApplyResponse['document']): CanvasApplyResponse['document'] {
    const operations = document.nodes.flatMap(node => {
      if (node.type !== 'html' || node.empty !== undefined) return []
      const entry = join(location.workspace, '.monkeyai/design', location.canvasId, node.entry)
      try {
        return existsSync(entry) && readFileSync(entry, 'utf8').includes('<!-- monkeyai-empty-container -->')
          ? [{ type: 'node.update' as const, nodeId: node.id, patch: { type: 'html' as const, empty: true } }]
          : []
      } catch {
        return []
      }
    })
    return operations.length ? this.canvases.apply(location, { type: 'node.batch', operations }) : document
  }

  private wrap<T>(run: () => T): T {
    try {
      return run()
    } catch (error) {
      if (error instanceof CanvasError) throw RequestError.invalidParams({ reason: error.reason })
      throw error
    }
  }
}

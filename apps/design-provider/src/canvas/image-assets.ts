/**
 * [INPUT]: 依赖画布服务注入的会话、存储与操作上下文。
 * [OUTPUT]: 空白图、裁剪图与钢笔抠图沿用调用方提供的标题。图片导入、派生图片与图层入画布；在产物修改前检查本地图片能力。
 * [POS]: 画布服务的具体协作者；上层保留调用接口，状态与持久化仍由原服务和 CanvasStore 持有。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

import { imageProcessing } from '../media/image-processing.ts'
import { randomUUID } from 'node:crypto'

import { RequestError } from '@agentclientprotocol/sdk'
import { imageCapabilityFailure } from '@monkeyai/protocol'
import type { CanvasApplyResponse, CanvasOperation, ImageCanvasNode } from '@monkeyai/protocol'
import { CanvasError, parseCanvasOperation } from './store.ts'

import { avoidContainerOverlap, placementNear, placementText, visiblePlacementSource } from './source-placement.ts'

import type { CanvasBezierAnchor, CanvasCrop, CanvasPoint } from '@monkeyai/protocol'
import { MediaArtifactStore } from '../media/artifacts.ts'
import { cropCanvasImage, sliceCanvasImage, validateGridLines } from '../media/crop.ts'
import { assignImageMarkups } from './image-markups.ts'

import { layerBounds } from '../media/layer-bounds.ts'

import { groupMembership, preferredContainerSize, visualBounds } from './media-layout.ts'
import { normalizeImportedImage } from './image-format.ts'
import type { CanvasServiceContext } from './service-context.ts'

export class CanvasImageAssets {
  private readonly context: CanvasServiceContext
  constructor(context: CanvasServiceContext) { this.context = context }

  async cropImage(sessionId: string, nodeId: string, selection: { crop?: CanvasCrop; mask?: CanvasPoint[]; path?: CanvasBezierAnchor[] }, resultTitle?: string) {
    const location = await this.context.location(sessionId)
    const target = await this.context.imageTarget(sessionId, nodeId)
    if (target.node.locked) throw RequestError.invalidParams({ reason: 'canvas_node_locked' })
    const media = new MediaArtifactStore(this.context.sessions)
    const source = await media.read(sessionId, target.sourcePath, { allowCanvasSvg: true })
    const cropped = await cropCanvasImage(source.data, target.node, selection)
    const penCutout = Boolean(selection.path)
    const artifact = await media.save(sessionId, { data: cropped.data, mimeType: 'image/png', model: penCutout ? 'local-pen-cutout' : 'local-crop', prompt: penCutout ? '本地钢笔抠图' : '本地裁切' })
    return this.context.wrap(() => {
      const document = this.context.canvases.get(location)
      const node: ImageCanvasNode = {
        id: randomUUID(), type: 'image', ...groupMembership(target.node.groupId), source: this.context.canvases.importImage(location, artifact.sourcePath).source,
        title: resultTitle?.trim() || `${target.node.title ?? '图片'} · ${penCutout ? '钢笔抠图' : '裁切'}`, x: target.node.x + target.node.width + 32, y: target.node.y,
        width: cropped.width, height: cropped.height, zIndex: Math.max(0, ...document.nodes.map(item => item.zIndex)) + 1,
        rotation: target.node.rotation ?? 0, flipX: target.node.flipX ?? false, flipY: target.node.flipY ?? false, opacity: target.node.opacity ?? 1,
      }
      avoidContainerOverlap(document, node)
      const operation: CanvasOperation = { type: 'node.create', node }
      return { document: this.context.canvases.apply(location, operation), operation, node }
    })
  }

  async sliceImage(sessionId: string, nodeId: string, columns: unknown, rows: unknown) {
    const columnEdges = validateGridLines(columns), rowEdges = validateGridLines(rows)
    const location = await this.context.location(sessionId)
    const target = await this.context.imageTarget(sessionId, nodeId)
    if (target.node.locked) throw RequestError.invalidParams({ reason: 'canvas_node_locked' })
    const media = new MediaArtifactStore(this.context.sessions)
    const source = await media.read(sessionId, target.sourcePath, { allowCanvasSvg: true })
    const tiles = await sliceCanvasImage(source.data, target.node, columns as number[], rows as number[])
    const artifacts: Awaited<ReturnType<MediaArtifactStore['save']>>[] = []
    for (const tile of tiles) artifacts.push(await media.save(sessionId, { data: tile.data, mimeType: 'image/png', model: 'local-grid-slice', prompt: '本地宫格切图' }))
    return this.context.wrap(() => {
      const document = this.context.canvases.get(location)
      const original = target.node
      const bounds = visualBounds(original)
      const gap = 12
      const zIndex = Math.max(0, ...document.nodes.map(item => item.zIndex)) + 1
      const nodes: ImageCanvasNode[] = tiles.map((tile, index) => {
        const col = original.flipX ? columnEdges.length - 2 - tile.col : tile.col
        const row = original.flipY ? rowEdges.length - 2 - tile.row : tile.row
        return { id: randomUUID(), type: 'image', ...groupMembership(original.groupId), source: this.context.canvases.importImage(location, artifacts[index]!.sourcePath).source,
          title: `${original.title ?? '图片'} · ${tile.row + 1}-${tile.col + 1}`,
          x: bounds.right + 32 + (original.flipX ? original.width - tile.x * original.width - tile.width : tile.x * original.width) + col * gap,
          y: bounds.top + (original.flipY ? original.height - tile.y * original.height - tile.height : tile.y * original.height) + row * gap,
          width: tile.width, height: tile.height, zIndex: zIndex + index,
          flipX: original.flipX ?? false, flipY: original.flipY ?? false, opacity: original.opacity ?? 1 }
      })
      const operation: CanvasOperation = { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) }
      return { document: this.context.canvases.apply(location, operation), operation, nodes }
    })
  }

  async saveCatalogPreview(sessionId: string, previewUrl: string): Promise<string> {
    await this.context.location(sessionId)
    const url = new URL(previewUrl)
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || !(await this.context.trustedPreview(url.href))) throw new Error('invalid_catalog_preview_url')
    const response = await this.context.fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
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
    const image = (await imageProcessing.require())(bytes, { limitInputPixels: 20_000_000 })
    const metadata = await image.metadata()
    if (!['png', 'jpeg', 'webp'].includes(metadata.format ?? '') || (metadata.pages ?? 1) > 1) throw new Error('invalid_catalog_preview_image')
    const output = await normalizeImportedImage(bytes, metadata)
    const artifact = await new MediaArtifactStore(this.context.sessions).save(sessionId, { data: output.data, mimeType: output.mimeType, model: 'catalog-preview', prompt: 'Logo template reference image' })
    return artifact.sourcePath
  }

  async importImage(sessionId: string, input: { groupId?: string; name: string; dataUrl: string; x: number; y: number; width?: number; height?: number }) {
    await this.context.location(sessionId)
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
      const metadata = await (await imageProcessing.require())(bytes, { limitInputPixels: 20_000_000 }).metadata()
      if (!['png', 'jpeg', 'webp', 'gif'].includes(metadata.format ?? '') || !metadata.width || !metadata.height) throw new Error('unsupported_image')
      if (metadata.format === 'gif') {
        const pages = metadata.pages ?? 1
        if (pages > 500 || metadata.width * metadata.height * pages > 100_000_000) throw new Error('animated_image_too_large')
        const artifact = await new MediaArtifactStore(this.context.sessions).save(sessionId, { data: bytes, mimeType: 'image/gif', model: 'local-import', prompt: '拖入 GIF' })
        return this.createImage(sessionId, { sourcePath: artifact.sourcePath, title: input.name, ...groupMembership(input.groupId), x: input.x, y: input.y, width: display?.width ?? metadata.width, height: display?.height ?? metadata.pageHeight ?? metadata.height })
      }
      if ((metadata.pages ?? 1) > 1) throw new Error('unsupported_image')
      const output = await normalizeImportedImage(bytes, metadata)
      const artifact = await new MediaArtifactStore(this.context.sessions).save(sessionId, { data: output.data, mimeType: output.mimeType, model: 'local-import', prompt: '拖入图片' })
      return this.createImage(sessionId, { sourcePath: artifact.sourcePath, title: input.name, ...groupMembership(input.groupId), x: input.x, y: input.y, width: display?.width ?? output.width, height: display?.height ?? output.height })
    } catch (error) {
      if (error instanceof RequestError || imageCapabilityFailure(error)) throw error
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
    const metadata = await (await imageProcessing.require())(bytes, { limitInputPixels: 20_000_000 }).metadata()
    if (!metadata.width || !metadata.height || !['png', 'jpeg'].includes(metadata.format ?? '') || (metadata.pages ?? 1) > 1) throw RequestError.invalidParams({ reason: 'invalid_production_video_frame' })
    const artifact = await new MediaArtifactStore(this.context.sessions).save(sessionId, { data: bytes, mimeType: metadata.format === 'png' ? 'image/png' : 'image/jpeg', model: 'local-video-frame', prompt: '本地解码的实际视频帧，不调用生成模型' })
    const imported = this.context.canvases.importImage(await this.context.location(sessionId), artifact.sourcePath)
    return { ...imported, width: metadata.width, height: metadata.height }
  }

  async prepareBlankImageSource(sessionId: string): Promise<string> {
    const location = await this.context.location(sessionId)
    const data = await (await imageProcessing.require())({ create: { width: 1, height: 1, channels: 4, background: '#00000000' } }).png().toBuffer()
    const artifact = await new MediaArtifactStore(this.context.sessions).save(sessionId, { data, mimeType: 'image/png', model: 'local-blank', prompt: '制作流程空白占位' })
    return this.context.wrap(() => this.context.canvases.importImage(location, artifact.sourcePath).source)
  }

  async createBlankImage(sessionId: string, input: { groupId?: string; title?: string; x: number; y: number; width?: number; height?: number }) {
    const location = await this.context.location(sessionId)
    if (!Number.isFinite(input.x) || !Number.isFinite(input.y) || [input.width, input.height].some(value => value !== undefined && (!Number.isFinite(value) || value <= 0))) throw RequestError.invalidParams({ reason: 'invalid_canvas_image_position' })
    const width = Math.max(1, Math.round(input.width ?? 400)), height = Math.max(1, Math.round(input.height ?? 400))
    const display = input.width === undefined && input.height === undefined ? preferredContainerSize(this.context.canvases.get(location), 'image', width, height) : { width, height }
    const data = await (await imageProcessing.require())({ create: { width, height, channels: 4, background: '#00000000' } }).png().toBuffer()
    const artifact = await new MediaArtifactStore(this.context.sessions).save(sessionId, { data, mimeType: 'image/png', model: 'local-blank', prompt: '空白图片容器' })
    return this.createImage(sessionId, { sourcePath: artifact.sourcePath, title: input.title ?? '图片容器', ...groupMembership(input.groupId), x: input.x, y: input.y, ...display, empty: true })
  }

  async createImage(sessionId: string, input: { groupId?: string; placementNodeId?: string; sourcePath: string; replaceNodeId?: string; placeBeside?: boolean; replaceOccupied?: boolean; title?: string; x?: number; y?: number; width?: number; height?: number; empty?: boolean; beforeApply?: (operation: CanvasOperation, target?: ImageCanvasNode) => void }): Promise<{ document: CanvasApplyResponse['document']; operation: CanvasOperation; node: ImageCanvasNode }> {
    const location = await this.context.location(sessionId)
    const replaced = this.context.wrap(() => {
      const document = this.context.canvases.get(location)
      const replaced = input.replaceNodeId ? document.nodes.find(node => node.id === input.replaceNodeId) : undefined
      if (input.replaceNodeId && (!replaced || replaced.type !== 'image' || replaced.locked || replaced.layerGroupId)) throw new CanvasError('invalid_canvas_layer_target')
      if (input.replaceNodeId && input.placementNodeId !== undefined) throw new CanvasError('invalid_canvas_placement_source')
      placementText(document, input.placementNodeId)
      return replaced as ImageCanvasNode | undefined
    })
    const needsMetadata = Boolean(replaced && !input.empty || !replaced && (input.width === undefined || input.height === undefined))
    if (needsMetadata) await imageProcessing.require()
    const prepared = { replaced, imported: this.context.wrap(() => this.context.canvases.importImage(location, input.sourcePath)) }
    let defaultWidth = 1800, defaultHeight = 1350
    let naturalSize = { width: defaultWidth, height: defaultHeight }
    let hasNaturalSize = false
    if (needsMetadata) {
      try {
        const metadata = await (await imageProcessing.require())(prepared.imported.absolutePath, { limitInputPixels: 20_000_000 }).metadata()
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
      } catch (error) { if (imageCapabilityFailure(error)) throw error; /* 已导入图片无法读取尺寸时沿用安全默认值。 */ }
    }
    return this.context.wrap(() => {
      const { replaced, imported } = prepared
      const document = this.context.canvases.get(location)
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
      avoidContainerOverlap(document, node)
      const operation: CanvasOperation = fillsContainer
        ? { type: 'node.batch', operations: [{ type: 'node.delete', nodeId: replaced!.id }, { type: 'node.create', node }] }
        : parseCanvasOperation({ type: 'node.create', node })
      input.beforeApply?.(operation, replaced)
      return { operation, node, document: this.context.canvases.apply(location, operation) }
    })
  }

  async createLayerGroup(sessionId: string, input: { replaceNodeId?: string; placeBeside?: boolean; replaceOccupied?: boolean; layers: Array<{ sourcePath: string; title: string; kind?: ImageCanvasNode['layerKind'] }>; x?: number; y?: number; width?: number; height?: number }): Promise<{ document: CanvasApplyResponse['document']; operation: CanvasOperation; nodes: ImageCanvasNode[]; groupId: string }> {
    await imageProcessing.require()
    const location = await this.context.location(sessionId)
    if (!input.layers.length || input.layers.length > 32) throw RequestError.invalidParams({ reason: 'invalid_canvas_layer_group' })
    const prepared: Array<{ layer: typeof input.layers[number]; source: string; crop: CanvasCrop }> = []
    for (const layer of input.layers) {
      try {
        const imported = this.context.wrap(() => this.context.canvases.importImage(location, layer.sourcePath))
        prepared.push({ layer, source: imported.source, crop: await layerBounds(imported.absolutePath) })
      } catch (error) { if (imageCapabilityFailure(error)) throw error; /* 保留其他可用图层，单个空图层不应阻塞整组写入。 */ }
    }
    if (!prepared.length) throw RequestError.invalidParams({ reason: 'media_layer_extraction_failed' })
    return this.context.wrap(() => {
      const document = this.context.canvases.get(location)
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
      return { operation, nodes, groupId, document: this.context.canvases.apply(location, operation) }
    })
  }
}

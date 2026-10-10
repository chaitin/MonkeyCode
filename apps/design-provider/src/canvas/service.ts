import { randomUUID } from 'node:crypto'
import { isAbsolute, join, relative, sep } from 'node:path'
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import sharp from 'sharp'
import { RequestError } from '@agentclientprotocol/sdk'
import type { CanvasApplyResponse, CanvasAtomicOperation, CanvasCompositeMode, CanvasGetResponse, CanvasNode, CanvasOperation, CanvasPreviewLayer, CanvasSelection, HtmlCanvasNode, ImageCanvasNode, VideoCanvasNode, VideoGenerationParameters } from '@monkeyai/protocol'
import { CanvasError, CanvasStore, parseCanvasOperation } from './store.ts'
import type { CanvasBezierAnchor, CanvasCrop, CanvasPoint } from '@monkeyai/protocol'
import { MediaArtifactStore } from '../media/artifacts.ts'
import { cropCanvasImage, sliceCanvasImage, validateGridLines } from '../media/crop.ts'
import { layerBounds } from '../media/layer-bounds.ts'
import type { DesignSessions } from '../sessions.ts'
import { designState } from '../task/task.ts'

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

// 画布的业务规则：节点读写、选区、预览、评审、媒体结果入画布。会话的工作目录与画布身份来自 DesignSessions。
export class DesignCanvasService {
  private readonly sessions: DesignSessions
  private readonly canvases: CanvasStore
  private readonly selections = new Map<string, CanvasSelection>()

  constructor(sessions: DesignSessions, canvases = new CanvasStore()) {
    this.sessions = sessions
    this.canvases = canvases
  }

  /** 会话删除：丢掉它的选区 */
  forget(sessionId: string): void {
    this.selections.delete(sessionId)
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
        id: randomUUID(), type: 'image', source: this.canvases.importImage(location, artifact.sourcePath).source,
        title: `${target.node.title ?? '图片'} · ${penCutout ? '钢笔抠图' : '裁切'}`, x: target.node.x + target.node.width + 32, y: target.node.y,
        width: cropped.width, height: cropped.height, zIndex: Math.max(0, ...document.nodes.map(item => item.zIndex)) + 1,
        rotation: target.node.rotation ?? 0, flipX: target.node.flipX ?? false, flipY: target.node.flipY ?? false, opacity: target.node.opacity ?? 1,
      }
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
        return { id: randomUUID(), type: 'image', source: this.canvases.importImage(location, artifacts[index]!.sourcePath).source,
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
    if (url.protocol !== 'https:' || url.hostname !== 'storage.baizhi.cloud' || url.port || url.username || url.password) throw new Error('invalid_catalog_preview_url')
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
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
    const png = await image.rotate().png().toBuffer()
    const artifact = await new MediaArtifactStore(this.sessions).save(sessionId, { data: png, mimeType: 'image/png', model: 'catalog-preview', prompt: 'Logo template reference image' })
    return artifact.sourcePath
  }

  async importImage(sessionId: string, input: { name: string; dataUrl: string; x: number; y: number }) {
    await this.location(sessionId)
    if (!Number.isFinite(input.x) || !Number.isFinite(input.y) || input.name.length > 255 || input.dataUrl.length > 14 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'invalid_canvas_image_import' })
    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.dataUrl)
    if (!match) throw RequestError.invalidParams({ reason: 'invalid_canvas_image_import' })
    const bytes = Buffer.from(match[2]!, 'base64')
    if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'canvas_image_too_large' })
    let output
    try {
      const metadata = await sharp(bytes, { limitInputPixels: 20_000_000 }).metadata()
      if (!['png', 'jpeg', 'webp'].includes(metadata.format ?? '') || (metadata.pages ?? 1) > 1) throw new Error('unsupported_image')
      output = await sharp(bytes, { limitInputPixels: 20_000_000 }).rotate().png().toBuffer({ resolveWithObject: true })
    } catch { throw RequestError.invalidParams({ reason: 'invalid_canvas_image_import' }) }
    const artifact = await new MediaArtifactStore(this.sessions).save(sessionId, { data: output.data, mimeType: 'image/png', model: 'local-import', prompt: '拖入图片' })
    return this.createImage(sessionId, { sourcePath: artifact.sourcePath, title: input.name, x: input.x, y: input.y, width: output.info.width, height: output.info.height })
  }

  async createBlankImage(sessionId: string, input: { x: number; y: number }) {
    await this.location(sessionId)
    if (!Number.isFinite(input.x) || !Number.isFinite(input.y)) throw RequestError.invalidParams({ reason: 'invalid_canvas_image_position' })
    const width = 800, height = 600
    const data = await sharp({ create: { width, height, channels: 4, background: '#00000000' } }).png().toBuffer()
    const artifact = await new MediaArtifactStore(this.sessions).save(sessionId, { data, mimeType: 'image/png', model: 'local-blank', prompt: '空白图片容器' })
    return this.createImage(sessionId, { sourcePath: artifact.sourcePath, title: '图片容器', x: input.x, y: input.y, width, height, empty: true })
  }

  async createBlankVideo(sessionId: string, input: { x: number; y: number }) {
    const location = await this.location(sessionId)
    if (!Number.isFinite(input.x) || !Number.isFinite(input.y)) throw RequestError.invalidParams({ reason: 'invalid_canvas_video_position' })
    return this.wrap(() => {
      const document = this.canvases.get(location)
      const node: VideoCanvasNode = { id: randomUUID(), type: 'video', title: '视频容器', x: input.x, y: input.y, width: 800, height: 450, zIndex: document.nodes.length, empty: true, parameters: { aspectRatio: '16:9', durationSeconds: 6 }, versions: [] }
      const operation = parseCanvasOperation({ type: 'node.create', node })
      return { operation, node, document: this.canvases.apply(location, operation) }
    })
  }

  async get(sessionId: string): Promise<CanvasGetResponse> {
    const location = await this.location(sessionId)
    return this.wrap(() => {
      const document = this.migrateEmptyHtmlContainers(location, this.canvases.get(location))
      // 旧的 slide deck 节点可能是在布局规则生效前创建的，仍然带有模型给出的
      // 重叠坐标。首次读取时迁移到稳定的横向分页布局，避免预览看起来像多张幻灯片叠在一起。
      if (location.designType === 'slide_deck') {
        const slides = document.nodes.filter((node): node is HtmlCanvasNode => node.type === 'html' && node.slideIndex !== undefined)
          .sort((a, b) => a.slideIndex! - b.slideIndex!)
        const operations = slides.flatMap((node, index) => {
          const x = index * (node.width + 48)
          return node.x === x && node.y === 0 ? [] : [{ type: 'node.move' as const, nodeId: node.id, x, y: 0 }]
        })
        if (operations.length) return { document: this.canvases.apply(location, { type: 'node.batch', operations }) }
      }
      return { document }
    })
  }

  async apply(sessionId: string, value: CanvasOperation | unknown): Promise<CanvasApplyResponse & { operation: CanvasOperation }> {
    const location = await this.location(sessionId)
    return this.wrap(() => {
      const operation = parseCanvasOperation(value)
      return { operation, document: this.canvases.apply(location, operation) }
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
    const nodes = document.nodes.filter(node => nodeIds.includes(node.id)).map(node => node.type === 'html'
      ? { ...node, artifact_path: join(location.workspace, '.monkeyai/design', location.canvasId, 'artifacts', node.id) }
      : node)
    return { selection, nodes }
  }

  /** 将当前选区中可作为模型输入的节点解析为附件源；其他节点类型在这里按需扩展。 */
  async selectedAttachmentSources(sessionId: string): Promise<Array<{ name: string; path: string; canvasNodeId: string }>> {
    const location = await this.location(sessionId)
    const document = this.wrap(() => this.canvases.get(location))
    const selected = new Set(this.selections.get(sessionId)?.nodeIds ?? [])
    return document.nodes
      .filter((node): node is ImageCanvasNode => selected.has(node.id) && node.type === 'image')
      .map(node => ({ name: node.title?.trim() || '画布图片', path: join(location.workspace, '.monkeyai/design', location.canvasId, node.source), canvasNodeId: node.id }))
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

  async previewTarget(sessionId: string, nodeId: string, includeNodeIds: string[] = [], compositeMode: CanvasCompositeMode = 'current'): Promise<{ path: string; width: number; height: number; compositeMode?: CanvasCompositeMode; layers?: CanvasPreviewLayer[] }> {
    const location = await this.location(sessionId)
    if (includeNodeIds.length && (location.designType === 'prototype' || location.designType === 'slide_deck')) throw new Error('canvas_composite_not_allowed')
    const document = this.wrap(() => this.canvases.get(location))
    const node = document.nodes.find(candidate => candidate.id === nodeId)
    if (!node) throw RequestError.invalidParams({ reason: 'canvas_node_not_found' })
    if (node.type === 'video') throw RequestError.invalidParams({ reason: 'canvas_preview_unsupported' })
    const path = node.type === 'html' ? node.entry : node.source
    const workspacePath = (relativePath: string) => `.monkeyai/design/${location.canvasId}/${relativePath}`
    if (!includeNodeIds.length) return { path: workspacePath(path), width: Math.round(node.width), height: Math.round(node.height) }
    const ids = [...new Set([nodeId, ...includeNodeIds])]
    if (ids.length > 32) throw RequestError.invalidParams({ reason: 'invalid_canvas_preview_layers' })
    const nodes = ids.map(id => document.nodes.find(candidate => candidate.id === id))
    if (nodes.some(candidate => !candidate || candidate.hidden)) throw RequestError.invalidParams({ reason: 'canvas_preview_node_not_found' })
    const visible = nodes as CanvasNode[]
    if (visible.some(candidate => candidate.type === 'video')) throw RequestError.invalidParams({ reason: 'canvas_preview_unsupported' })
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

  async savePreview(sessionId: string, nodeId: string, dataUrl: string, composite?: { width: number; height: number; sourceNodeIds: string[] }): Promise<{ document: CanvasApplyResponse['document']; operation: CanvasOperation; previewPath: string; outputPath?: string; compositeNode?: ImageCanvasNode }> {
    const location = await this.location(sessionId)
    return this.wrap(() => {
      const match = /^data:image\/(jpeg|png);base64,([a-zA-Z0-9+/=]+)$/.exec(dataUrl)
      if (!match) throw new CanvasError('invalid_canvas_preview')
      const data = Buffer.from(match[2]!, 'base64')
      if (!data.length || data.length > 20 * 1024 * 1024) throw new CanvasError('invalid_canvas_preview')
      const isPng = match[1] === 'png'
      if (isPng ? !data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) : data[0] !== 0xff || data[1] !== 0xd8 || data[2] !== 0xff) throw new CanvasError('invalid_canvas_preview')
      const extension = isPng ? 'png' : 'jpg'
      const current = this.canvases.get(location)
      const node = current.nodes.find(candidate => candidate.id === nodeId)
      if (!node) throw new CanvasError('canvas_node_not_found')
      if (node.type === 'video') throw new CanvasError('canvas_preview_unsupported')
      const saved = this.canvases.savePreview(location, nodeId, extension, data)
      const operations: CanvasAtomicOperation[] = [{ type: 'node.update', nodeId, patch: { type: node.type, preview: saved.relativePath } }]
      let outputPath: string | undefined, compositeNode: ImageCanvasNode | undefined
      if (composite) {
        const sources = composite.sourceNodeIds.map(id => current.nodes.find(candidate => candidate.id === id))
        if (sources.some(candidate => !candidate)) throw new CanvasError('canvas_node_not_found')
        const compositeNodeId = randomUUID()
        const image = this.canvases.saveCompositeImage(location, compositeNodeId, extension, data)
        const visible = sources as typeof current.nodes
        compositeNode = {
          id: compositeNodeId,
          type: 'image',
          title: '合成海报',
          x: Math.max(...visible.map(candidate => candidate.x + candidate.width)) + 48,
          y: Math.min(...visible.map(candidate => candidate.y)),
          width: composite.width,
          height: composite.height,
          zIndex: Math.max(-1, ...current.nodes.map(candidate => candidate.zIndex)) + 1,
          source: image.source,
        }
        operations.push({ type: 'node.create', node: compositeNode })
        outputPath = image.outputAbsolutePath
      }
      const operation = parseCanvasOperation(operations.length === 1 ? operations[0]! : { type: 'node.batch', operations })
      return { operation, document: this.canvases.apply(location, operation), previewPath: saved.absolutePath, ...(outputPath ? { outputPath } : {}), ...(compositeNode ? { compositeNode } : {}) }
    })
  }

  async submitJury(sessionId: string, input: { nodeId: string; round: number; reviews: unknown }): Promise<Record<string, unknown>> {
    const location = await this.location(sessionId)
    return this.wrap(() => {
      const document = this.canvases.get(location)
      if (input.round > 1 && !this.canvases.reviewExists(location, input.nodeId, input.round - 1)) throw new CanvasError('design_jury_previous_round_required')
      const node = document.nodes.find(candidate => candidate.id === input.nodeId)
      if (!node) throw new CanvasError('canvas_node_not_found')
      if (node.type === 'video' || !node.preview) throw new CanvasError('canvas_preview_required')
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

  async createHtml(sessionId: string, input: { title?: string; x?: number; y?: number; width?: number; height?: number; passThrough?: boolean; slideIndex?: number; styleSource?: 'inherited'; content?: string; empty?: boolean; draft?: boolean; freeform?: boolean; userInitiated?: boolean }): Promise<{ document: CanvasApplyResponse['document']; operation: CanvasOperation; node: HtmlCanvasNode; artifactPath: string }> {
    const location = await this.location(sessionId)
    const design = designState(await this.sessions.context(sessionId))
    return this.wrap(() => {
      const designType = design.designType
      const current = this.migrateEmptyHtmlContainers(location, this.canvases.get(location))
      const inheritedDeckStyle = designType === 'slide_deck' && input.styleSource === 'inherited' && hasInheritedDeckStyle(location.workspace)
      if (!input.userInitiated && (designType === 'prototype' || designType === 'slide_deck') && !design?.styleDecision && !design?.styleRef && !inheritedDeckStyle
        && !current.nodes.some(node => node.type === 'html' && !node.empty)) throw new CanvasError(designType === 'slide_deck' ? 'slide_style_choice_required' : 'prototype_style_choice_required')
      const requestedSlideIndex = input.slideIndex
      if (designType !== 'slide_deck' && requestedSlideIndex !== undefined) throw new Error('invalid_canvas_slide_index')
      if (requestedSlideIndex !== undefined && (!Number.isSafeInteger(requestedSlideIndex) || requestedSlideIndex < 1)) throw new Error('invalid_canvas_slide_index')
      const usedSlideIndexes = new Set(current.nodes.flatMap(node => node.type === 'html' && node.slideIndex !== undefined ? [node.slideIndex] : []))
      let nextSlideIndex = 1
      while (usedSlideIndexes.has(nextSlideIndex)) nextSlideIndex += 1
      const slideIndex = designType === 'slide_deck' ? requestedSlideIndex ?? nextSlideIndex : undefined
      if (slideIndex !== undefined && usedSlideIndexes.has(slideIndex)) throw new Error('duplicate_canvas_slide_index')
      const nodeId = randomUUID()
      const width = input.width ?? (designType === 'slide_deck' ? 1920 : 1440)
      const height = input.height ?? (designType === 'slide_deck' ? 1080 : 900)
      const prototypePages = designType === 'prototype' ? current.nodes.filter((node): node is HtmlCanvasNode => node.type === 'html') : []
      const prototypeX = prototypePages.length ? Math.max(...prototypePages.map(node => node.x + node.width)) + 48 : 0
      // A poster's first HTML node is the transparent text overlay. Refuse the generic
      // single-HTML path so a missed workflow route cannot silently flatten the poster.
      const firstPosterHtml = !input.userInitiated && design.initialArtifactType === 'poster' && !current.nodes.some(node => node.type === 'html')
      const x = designType === 'slide_deck' && slideIndex ? (slideIndex - 1) * (width + 48) : designType === 'prototype' && !input.freeform ? prototypeX : input.x ?? 0
      const y = (designType === 'slide_deck' || (designType === 'prototype' && !input.freeform)) ? 0 : input.y ?? 0
      if (firstPosterHtml) {
        if (input.passThrough !== true) throw new CanvasError('poster_text_layer_required')
        const background = current.nodes.some(node => node.type === 'image' && node.x === x && node.y === y && node.width === width && node.height === height)
        if (!background) throw new CanvasError('poster_background_required')
      }
      const node: HtmlCanvasNode = {
        id: nodeId,
        type: 'html',
        title: input.title?.trim() || 'HTML',
        // Multipage artifacts must remain individually visible on the infinite canvas.
        // Ignore model-supplied coordinates so repeated x/y values cannot stack pages.
        x,
        y,
        width,
        height,
        contentWidth: width,
        contentHeight: height,
        zIndex: this.canvases.get(location).nodes.length,
        ...(input.empty === undefined ? {} : { empty: input.empty }),
        ...(slideIndex === undefined ? {} : { slideIndex, draft: input.draft ?? true }),
        entry: `artifacts/${nodeId}/index.html`,
        ...(input.passThrough === undefined ? {} : { passThrough: input.passThrough }),
      }
      const artifactPath = this.canvases.createHtmlArtifact(location, nodeId)
      if (input.content !== undefined) {
        if (!input.content.trim() || Buffer.byteLength(input.content, 'utf8') > 2 * 1024 * 1024) throw new CanvasError('invalid_canvas_html_content')
        this.canvases.updateHtmlArtifact(location, nodeId, input.content)
      }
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

  async createImage(sessionId: string, input: { sourcePath: string; replaceNodeId?: string; placeBeside?: boolean; replaceOccupied?: boolean; title?: string; x?: number; y?: number; width?: number; height?: number; empty?: boolean }): Promise<{ document: CanvasApplyResponse['document']; operation: CanvasOperation; node: ImageCanvasNode }> {
    const location = await this.location(sessionId)
    const prepared = this.wrap(() => {
      const document = this.canvases.get(location)
      const replaced = input.replaceNodeId ? document.nodes.find(node => node.id === input.replaceNodeId) : undefined
      if (input.replaceNodeId && (!replaced || replaced.type !== 'image' || replaced.locked || replaced.layerGroupId)) throw new CanvasError('invalid_canvas_layer_target')
      return { document, replaced: replaced as ImageCanvasNode | undefined, imported: this.canvases.importImage(location, input.sourcePath) }
    })
    let defaultWidth = 800, defaultHeight = 600
    if (!prepared.replaced && (input.width === undefined || input.height === undefined)) {
      try {
        const metadata = await sharp(prepared.imported.absolutePath, { limitInputPixels: 20_000_000 }).metadata()
        if (metadata.width && metadata.height) {
          if (input.width === undefined && input.height === undefined) {
            const scale = Math.min(1, 800 / metadata.width, 600 / metadata.height)
            defaultWidth = Math.round(metadata.width * scale)
            defaultHeight = Math.round(metadata.height * scale)
          } else if (input.width !== undefined) {
            defaultHeight = Math.round(input.width * metadata.height / metadata.width)
          } else if (input.height !== undefined) {
            defaultWidth = Math.round(input.height * metadata.width / metadata.height)
          }
        }
      } catch { /* 已导入图片无法读取尺寸时沿用安全默认值。 */ }
    }
    return this.wrap(() => {
      const { document, replaced, imported } = prepared
      const fillsContainer = replaced?.empty === true || Boolean(replaced && input.replaceOccupied)
      const node: ImageCanvasNode = {
        id: fillsContainer ? replaced!.id : randomUUID(),
        type: 'image',
        title: input.title?.trim() || '图片',
        x: replaced ? replaced.x + (!fillsContainer && input.placeBeside ? replaced.width + 32 : 0) : input.x ?? 0,
        y: replaced?.y ?? input.y ?? 0,
        width: replaced?.width ?? input.width ?? defaultWidth,
        height: replaced?.height ?? input.height ?? defaultHeight,
        zIndex: fillsContainer ? replaced!.zIndex : replaced ? Math.max(0, ...document.nodes.map(item => item.zIndex)) + 1 : document.nodes.length,
        source: imported.source,
        ...(replaced && replaced.empty !== true ? { rotation: replaced.rotation ?? 0, flipX: replaced.flipX ?? false, flipY: replaced.flipY ?? false, opacity: replaced.opacity ?? 1 } : {}),
        ...(input.empty ? { empty: true } : {}),
      }
      const operation: CanvasOperation = fillsContainer
        ? { type: 'node.batch', operations: [{ type: 'node.delete', nodeId: replaced!.id }, { type: 'node.create', node }] }
        : parseCanvasOperation({ type: 'node.create', node })
      return { operation, node, document: this.canvases.apply(location, operation) }
    })
  }

  async createVideo(sessionId: string, input: { sourcePath: string; replaceNodeId?: string; title?: string; x?: number; y?: number; width?: number; height?: number; durationMs: number; parameters?: VideoGenerationParameters }): Promise<{ document: CanvasApplyResponse['document']; operation: CanvasOperation; node: VideoCanvasNode }> {
    const location = await this.location(sessionId)
    if (!Number.isFinite(input.durationMs) || input.durationMs <= 0 || [input.x, input.y, input.width, input.height].some(value => value !== undefined && !Number.isFinite(value)) || [input.width, input.height].some(value => value !== undefined && value <= 0)) throw RequestError.invalidParams({ reason: 'invalid_canvas_video_metadata' })
    return this.wrap(() => {
      const document = this.canvases.get(location)
      const replaced = input.replaceNodeId ? document.nodes.find(node => node.id === input.replaceNodeId) : undefined
      if (input.replaceNodeId && (!replaced || replaced.type !== 'video' || replaced.locked)) throw new CanvasError('invalid_canvas_video_target')
      const target = replaced as VideoCanvasNode | undefined
      const imported = this.canvases.importVideo(location, input.sourcePath)
      const versions = [...(target?.versions ?? [])]
      if (target?.source) versions.push({
        id: randomUUID(), source: target.source, createdAt: Date.now(), action: (target.trimStartMs ?? 0) > 0 || target.durationMs !== undefined && target.trimEndMs !== undefined && target.trimEndMs < target.durationMs ? 'trimmed' : 'generated',
        ...(target.durationMs === undefined ? {} : { durationMs: target.durationMs }),
        ...(target.trimStartMs === undefined ? {} : { trimStartMs: target.trimStartMs }),
        ...(target.trimEndMs === undefined ? {} : { trimEndMs: target.trimEndMs }),
        ...(target.parameters === undefined ? {} : { parameters: target.parameters }),
      })
      const parameters = { ...target?.parameters, ...input.parameters, durationSeconds: input.durationMs / 1000 }
      const node: VideoCanvasNode = {
        id: target?.id ?? randomUUID(), type: 'video', source: imported.source,
        title: input.title?.trim() || target?.title || '视频',
        x: target?.x ?? input.x ?? 0, y: target?.y ?? input.y ?? 0,
        width: target?.width ?? input.width ?? 800, height: target?.height ?? input.height ?? 450,
        zIndex: target?.zIndex ?? document.nodes.length,
        durationMs: input.durationMs, trimStartMs: 0, trimEndMs: input.durationMs,
        parameters, versions: versions.slice(-50),
      }
      const operation: CanvasOperation = target
        ? { type: 'node.batch', operations: [{ type: 'node.delete', nodeId: target.id }, { type: 'node.create', node }] }
        : parseCanvasOperation({ type: 'node.create', node })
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
      const baseX = replaced ? replaced.x + (!fillsContainer && input.placeBeside ? replaced.width + 32 : 0) : input.x ?? 0
      const baseY = replaced?.y ?? input.y ?? 0
      const baseZIndex = fillsContainer ? replaced!.zIndex : replaced ? Math.max(0, ...document.nodes.map(item => item.zIndex)) + 1 : document.nodes.length
      const nodes = prepared.map(({ layer, source, crop }, index): ImageCanvasNode => ({
        id: index === 0 && fillsContainer ? replaced!.id : randomUUID(), type: 'image', title: layer.title.trim() || '图层',
        x: baseX + crop.x * width, y: baseY + crop.y * height,
        width: crop.width * width, height: crop.height * height, zIndex: baseZIndex + index,
        source, crop, layerGroupId: groupId, ...(layer.kind ? { layerKind: layer.kind } : {}),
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

  async updateHtml(sessionId: string, nodeId: string, content: string): Promise<{ document: CanvasApplyResponse['document']; operation: CanvasOperation }> {
    const location = await this.location(sessionId)
    if (typeof content !== 'string' || !content.trim() || Buffer.byteLength(content, 'utf8') > 2 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'invalid_canvas_html_content' })
    return this.wrap(() => {
      const node = this.canvases.get(location).nodes.find(candidate => candidate.id === nodeId)
      if (!node) throw new CanvasError('canvas_node_not_found')
      if (node.type !== 'html') throw new CanvasError('canvas_node_type_mismatch')
      if (node.locked) throw new CanvasError('canvas_node_locked')
      this.canvases.updateHtmlArtifact(location, nodeId, content)
      const operation = parseCanvasOperation({ type: 'node.update', nodeId, patch: { type: 'html', entry: node.entry, preview: null } })
      return { operation, document: this.canvases.apply(location, operation) }
    })
  }

  async preparePptx(sessionId: string): Promise<{ manifestPath: string; slideCount: number }> {
    const location = await this.location(sessionId)
    if (location.designType !== 'slide_deck') throw new CanvasError('not_a_slide_deck')
    return this.wrap(() => {
      const slides = this.canvases.get(location).nodes
        .filter((node): node is HtmlCanvasNode => node.type === 'html' && node.slideIndex !== undefined && !node.hidden)
        .sort((a, b) => a.slideIndex! - b.slideIndex!)
      if (!slides.length || slides.some((node, index) => node.slideIndex !== index + 1)) throw new CanvasError('invalid_pptx_slide_order')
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

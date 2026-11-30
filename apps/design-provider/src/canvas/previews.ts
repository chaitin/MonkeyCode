/**
 * [INPUT]: 依赖画布服务注入的会话、存储与操作上下文。
 * [OUTPUT]: 合成重试保留已改名的节点。提供标注缓存、真实预览与评审记录；图片不可用不能回退为原图。
 * [POS]: 画布服务的具体协作者；上层保留调用接口，状态与持久化仍由原服务和 CanvasStore 持有。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

import { imageProcessing } from '../media/image-processing.ts'
import { randomUUID } from 'node:crypto'
import { join, relative, sep } from 'node:path'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'

import { RequestError } from '@agentclientprotocol/sdk'
import { imageCapabilityFailure } from '@monkeyai/protocol'
import type { CanvasApplyResponse, CanvasAtomicOperation, CanvasCompositeMode, CanvasNode, CanvasOperation, CanvasPreviewLayer, HtmlCanvasNode, ImageCanvasNode } from '@monkeyai/protocol'
import { CanvasError, parseCanvasOperation } from './store.ts'

import { compositeMarkedImage } from './markup-view.ts'

import { rotatedSize, visualBounds, previewLayer } from './media-layout.ts'
import { jpegEncoderUnavailable } from './image-format.ts'
import type { CanvasServiceContext } from './service-context.ts'

const MAX_COMPOSITE_PREVIEW_EDGE = 1024
const MAX_COMPOSITE_PREVIEW_BYTES = 2 * 1024 * 1024

export class CanvasPreviews {
  private readonly context: CanvasServiceContext
  constructor(context: CanvasServiceContext) { this.context = context }

  /** 模型要看的那一张。原图保持可编辑，标注只画在这份副本上。 */
  async markedView(location: { workspace: string; canvasId: string }, node: ImageCanvasNode): Promise<{ path: string; relativePath: string } | undefined> {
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
        await imageProcessing.require()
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
    } catch (error) {
      if (imageCapabilityFailure(error)) throw error
      return undefined
    }
  }

  async previewTarget(sessionId: string, nodeId: string, includeNodeIds: string[] = [], compositeMode: CanvasCompositeMode = 'current'): Promise<{ path: string; width: number; height: number; contentWidth?: number; contentHeight?: number; compositeMode?: CanvasCompositeMode; layers?: CanvasPreviewLayer[] }> {
    const location = await this.context.location(sessionId)
    if (includeNodeIds.length && (location.designType === 'prototype' || location.designType === 'slide_deck')) throw new Error('canvas_composite_not_allowed')
    const document = this.context.wrap(() => this.context.canvases.get(location))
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
    const location = await this.context.location(sessionId)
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
        const image = (await imageProcessing.require())(data, { limitInputPixels: 100_000_000 })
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
        if (error instanceof RequestError || imageCapabilityFailure(error)) throw error
        throw RequestError.invalidParams({ reason: 'invalid_canvas_preview' })
      }
    }
    return this.context.wrap(() => {
      // previewData 可能被重编码（鸿蒙上恒为 PNG），而 composite 的源文件写的是原始 data，
      // 两者格式可能不同，扩展名必须各自对得上内容。
      const previewExtension = previewIsPng ? 'png' : 'jpg'
      const sourceExtension = isPng ? 'png' : 'jpg'
      const current = this.context.canvases.get(location)
      const node = current.nodes.find(candidate => candidate.id === nodeId)
      if (!node) throw new CanvasError('canvas_node_not_found')
      if (node.type !== 'image' && node.type !== 'html') throw new CanvasError('canvas_preview_unsupported')
      const compositeKey = composite ? `${composite.compositeMode}:${[...composite.sourceNodeIds].sort().join(',')}` : undefined
      const existing = compositeKey ? current.nodes.find((candidate): candidate is ImageCanvasNode => candidate.type === 'image' && candidate.compositeKey === compositeKey) : undefined
      const previewNodeId = composite ? existing?.id ?? randomUUID() : nodeId
      const saved = this.context.canvases.savePreview(location, previewNodeId, previewExtension, previewData)
      const operations: CanvasAtomicOperation[] = [{ type: 'node.update', nodeId, patch: { type: node.type, preview: saved.relativePath } }]
      let outputPath: string | undefined, compositeNode: ImageCanvasNode | undefined
      if (composite) {
        const sources = composite.sourceNodeIds.map(id => current.nodes.find(candidate => candidate.id === id))
        if (sources.some(candidate => !candidate)) throw new CanvasError('canvas_node_not_found')
        const compositeNodeId = previewNodeId
        const image = this.context.canvases.saveCompositeImage(location, compositeNodeId, sourceExtension, data)
        const visible = sources as typeof current.nodes
        const cleanExisting = existing ? Object.fromEntries(Object.entries(existing).filter(([key]) => key !== 'compositeError')) as unknown as ImageCanvasNode : undefined
        compositeNode = cleanExisting ? {
          ...cleanExisting,
          title: existing?.compositeError && cleanExisting.title === '合成失败' ? '合成海报' : cleanExisting.title,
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
          ? { type: 'node.update', nodeId: existing.id, patch: { type: 'image', title: compositeNode.title, source: image.source, preview: saved.relativePath, width: composite.width, height: composite.height, compositeKey, compositeError: null } }
          : { type: 'node.create', node: compositeNode })
        outputPath = image.outputAbsolutePath
      }
      const operation = parseCanvasOperation(operations.length === 1 ? operations[0]! : { type: 'node.batch', operations })
      return { operation, document: this.context.canvases.apply(location, operation), previewPath: saved.absolutePath, ...(outputPath ? { outputPath } : {}), ...(compositeNode ? { compositeNode } : {}) }
    })
  }

  async saveCompositeFailure(sessionId: string, input: { width: number; height: number; sourceNodeIds: string[]; compositeMode: CanvasCompositeMode; message: string }): Promise<{ document: CanvasApplyResponse['document']; operation: CanvasOperation; compositeNode: ImageCanvasNode }> {
    const location = await this.context.location(sessionId)
    return this.context.wrap(() => {
      const current = this.context.canvases.get(location)
      const sources = input.sourceNodeIds.map(id => current.nodes.find(candidate => candidate.id === id))
      if (sources.some(candidate => !candidate)) throw new CanvasError('canvas_node_not_found')
      const visible = sources as CanvasNode[]
      const fallback = visible.find((candidate): candidate is ImageCanvasNode => candidate.type === 'image')
      if (!fallback) throw new CanvasError('canvas_composite_image_required')
      const compositeKey = `${input.compositeMode}:${[...input.sourceNodeIds].sort().join(',')}`
      const existing = current.nodes.find((candidate): candidate is ImageCanvasNode => candidate.type === 'image' && candidate.compositeKey === compositeKey)
      const compositeNode: ImageCanvasNode = existing ? {
        ...existing,
        title: existing.title === '合成海报' ? '合成失败' : existing.title,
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
        ? { type: 'node.update', nodeId: existing.id, patch: { type: 'image', title: compositeNode.title, width: input.width, height: input.height, compositeError: input.message } }
        : { type: 'node.create', node: compositeNode })
      return { operation, document: this.context.canvases.apply(location, operation), compositeNode }
    })
  }

  async submitJury(sessionId: string, input: { nodeId: string; round: number; reviews: unknown }): Promise<Record<string, unknown>> {
    const location = await this.context.location(sessionId)
    return this.context.wrap(() => {
      const document = this.context.canvases.get(location)
      if (input.round > 1 && !this.context.canvases.reviewExists(location, input.nodeId, input.round - 1)) throw new CanvasError('design_jury_previous_round_required')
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
      const reviewPath = this.context.canvases.saveReview(location, input.nodeId, input.round, result)
      return { ...result, reviewPath }
    })
  }
}

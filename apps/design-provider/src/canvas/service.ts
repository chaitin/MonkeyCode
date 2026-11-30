/**
 * [INPUT]: 依赖设计会话、注入的实时输入引用读取、CanvasStore 及图片、音视频、预览三个具体协作者。
 * [OUTPUT]: 新建视频与工程接受创建方命名。导出 DesignCanvasService，读写画布节点、导入资源、纯读快照、隔离观察选区；Agent 优先使用 runtime 已消费的引用；风格决定附带本地规范正文和准确位置。
 * [POS]: 画布操作组合根；保留上层接口和共享状态，将素材与预览职责委托给协作者。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

import { CanvasImageAssets } from './image-assets.ts'
import { CanvasMediaAssets } from './media-assets.ts'
import { CanvasPreviews } from './previews.ts'
import { groupMembership, preferredContainerSize, reducedAspectRatio, concreteAspectParts, canAutoTitleVideo, boundedVideoTitle, videoPromptTitle, fittedVideoFrame } from './media-layout.ts'
import type { CanvasServiceContext } from './service-context.ts'
import { randomUUID } from 'node:crypto'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'

import { RequestError } from '@agentclientprotocol/sdk'
import { MAX_CANVAS_BATCH_OPERATIONS } from '@monkeyai/protocol'
import type { CanvasApplyResponse, CanvasDocument, CanvasGetResponse, CanvasNode, CanvasOperation, CanvasSelection, HtmlCanvasNode, ImageCanvasNode, MediaProjectCanvasNode, MediaProjectTrack, TextCanvasNode, VideoCanvasNode, VideoGenerationParameters } from '@monkeyai/protocol'
import { CanvasError, CanvasStore, parseCanvasOperation } from './store.ts'
import { CanvasActivity } from './activity.ts'
import { composeMediaProject, type CompositionInput } from './composition.ts'
import { planStoryGroup, type StoryGroupInput } from './story-groups.ts'
import { avoidContainerOverlap, placementNear, placementText, textPlacementNear, visiblePlacementSource } from './source-placement.ts'
import { CanvasExportUploads } from './export-uploads.ts'

import { MediaArtifactStore } from '../media/artifacts.ts'
import { cropCanvasImage } from '../media/crop.ts'

import type { DesignSessions } from '../sessions.ts'
import { designState } from '../task/task.ts'

const normalizedPrototypeHtml = (value: string) => value
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/>\s+</g, '><')
  .replace(/\s+/g, ' ')
  .trim()

const hasInheritedDeckStyle = (workspace: string) => ['DESIGN.md', 'EDIT_PLAN.json'].every(file => {
  const path = join(workspace, file)
  return existsSync(path) && lstatSync(path).isFile() && lstatSync(path).size > 0
})

// 画布的业务规则：节点读写、选区、预览、评审、媒体结果入画布。会话的工作目录与画布身份来自 DesignSessions。
export class DesignCanvasService {
  private readonly images: CanvasImageAssets
  private readonly mediaAssets: CanvasMediaAssets
  private readonly previews: CanvasPreviews
  readonly activity = new CanvasActivity()
  private readonly sessions: DesignSessions
  private readonly canvases: CanvasStore
  private readonly readInputSelection?: (sessionId: string) => Promise<CanvasSelection | undefined>
  private readonly selections = new Map<string, CanvasSelection>()
  private readonly exportUploads = new CanvasExportUploads()

  constructor(sessions: DesignSessions, canvases = new CanvasStore(), trustedPreview: (url: string) => Promise<boolean> = async url => new URL(url).hostname === 'storage.baizhi.cloud', fetch = globalThis.fetch, readInputSelection?: (sessionId: string) => Promise<CanvasSelection | undefined>) {
    this.sessions = sessions
    this.canvases = canvases
    this.readInputSelection = readInputSelection
    const context: CanvasServiceContext = { sessions, canvases, activity: this.activity, exportUploads: this.exportUploads, trustedPreview, fetch,
      location: sessionId => this.location(sessionId), wrap: run => this.wrap(run),
      imageTarget: (sessionId, nodeId, visibleOnly) => this.imageTarget(sessionId, nodeId, visibleOnly),
      createVideo: (...args) => this.createVideo(...args),
    }
    this.images = new CanvasImageAssets(context)
    this.mediaAssets = new CanvasMediaAssets(context)
    this.previews = new CanvasPreviews(context)
  }

  /** 会话删除：丢掉它的选区 */
  forget(sessionId: string): void {
    this.inputSelections.delete(sessionId)
    for (const key of this.selections.keys()) if (key === sessionId || key.startsWith(sessionId + '\0')) this.selections.delete(key)
    this.activity.forget(sessionId)
  }

  async styleChoice(sessionId: string): Promise<{ designType?: string; inheritedStyle?: true; decision?: 'selected' | 'skipped'; styleRef?: unknown; style?: { name: string; description: string; path: string; content: string }; task_path?: string; guidance?: string }> {
    const context = await this.sessions.context(sessionId)
    const design = designState(context)
    const choice = { ...(design.designType ? { designType: design.designType } : {}), ...(design.designType === 'slide_deck' && hasInheritedDeckStyle(context.cwd) ? { inheritedStyle: true as const } : {}), ...(design.styleDecision ? { decision: design.styleDecision } : {}), ...(design.styleRef ? { styleRef: design.styleRef } : {}) }
    if (!design.styleRef || !design.localDesignPath) return choice
    const root = resolve(context.cwd, design.localDesignPath)
    const saved = JSON.parse(readFileSync(join(root, 'design-context.json'), 'utf8'))
    const resource = saved.styleResources
    if (!resource || resource.id !== design.styleRef.id || typeof resource.path !== 'string'
      || !/^resources\/styles\/[a-z0-9-]+_[a-f0-9]{24}$/.test(resource.path)) throw new Error('invalid_style_choice_resource')
    const path = join(root, resource.path, 'STYLE.md')
    const location = relative(realpathSync(root), realpathSync(path))
    if (location === '..' || location.startsWith('..' + sep) || isAbsolute(location)) throw new Error('invalid_style_choice_resource')
    const content = readFileSync(path, 'utf8')
    const name = content.match(/^# Selected Visual Style: (.+)$/m)?.[1]
    const description = content.match(/^- Direction: ([\s\S]*?)\n\n## Usage contract/m)?.[1].trim()
    if (!name || description === undefined) throw new Error('invalid_style_choice_description')
    return {
      ...choice,
      style: { name, description, path, content },
      task_path: join(root, 'DESIGN_TASK.md'),
      guidance: '这是用户已确认的视觉风格，不是模板。直接按 style.content 在当前轮次继续，不再等待补充指令，也不要用风格 ID 查询模板。',
    }
  }

  cropImage(...args: Parameters<CanvasImageAssets['cropImage']>): ReturnType<CanvasImageAssets['cropImage']> { return this.images.cropImage(...args) }

  sliceImage(...args: Parameters<CanvasImageAssets['sliceImage']>): ReturnType<CanvasImageAssets['sliceImage']> { return this.images.sliceImage(...args) }

  saveCatalogPreview(...args: Parameters<CanvasImageAssets['saveCatalogPreview']>): ReturnType<CanvasImageAssets['saveCatalogPreview']> { return this.images.saveCatalogPreview(...args) }

  importImage(...args: Parameters<CanvasImageAssets['importImage']>): ReturnType<CanvasImageAssets['importImage']> { return this.images.importImage(...args) }

  saveProductionFrame(...args: Parameters<CanvasImageAssets['saveProductionFrame']>): ReturnType<CanvasImageAssets['saveProductionFrame']> { return this.images.saveProductionFrame(...args) }

  inspectGif(...args: Parameters<CanvasMediaAssets['inspectGif']>): ReturnType<CanvasMediaAssets['inspectGif']> { return this.mediaAssets.inspectGif(...args) }

  expandGifTimeline(...args: Parameters<CanvasMediaAssets['expandGifTimeline']>): ReturnType<CanvasMediaAssets['expandGifTimeline']> { return this.mediaAssets.expandGifTimeline(...args) }

  appendVideoImage(...args: Parameters<CanvasMediaAssets['appendVideoImage']>): ReturnType<CanvasMediaAssets['appendVideoImage']> { return this.mediaAssets.appendVideoImage(...args) }

  appendVideoImages(...args: Parameters<CanvasMediaAssets['appendVideoImages']>): ReturnType<CanvasMediaAssets['appendVideoImages']> { return this.mediaAssets.appendVideoImages(...args) }

  exportVideoGif(...args: Parameters<CanvasMediaAssets['exportVideoGif']>): ReturnType<CanvasMediaAssets['exportVideoGif']> { return this.mediaAssets.exportVideoGif(...args) }

  exportUpload(...args: Parameters<CanvasMediaAssets['exportUpload']>): ReturnType<CanvasMediaAssets['exportUpload']> { return this.mediaAssets.exportUpload(...args) }

  appendUploadBytes(...args: Parameters<CanvasMediaAssets['appendUploadBytes']>): ReturnType<CanvasMediaAssets['appendUploadBytes']> { return this.mediaAssets.appendUploadBytes(...args) }

  importVideo(...args: Parameters<CanvasMediaAssets['importVideo']>): ReturnType<CanvasMediaAssets['importVideo']> { return this.mediaAssets.importVideo(...args) }

  importAudio(...args: Parameters<CanvasMediaAssets['importAudio']>): ReturnType<CanvasMediaAssets['importAudio']> { return this.mediaAssets.importAudio(...args) }

  importExtractedMedia(...args: Parameters<CanvasMediaAssets['importExtractedMedia']>): ReturnType<CanvasMediaAssets['importExtractedMedia']> { return this.mediaAssets.importExtractedMedia(...args) }

  importProjectSource(...args: Parameters<CanvasMediaAssets['importProjectSource']>): ReturnType<CanvasMediaAssets['importProjectSource']> { return this.mediaAssets.importProjectSource(...args) }

  appendMediaProject(...args: Parameters<CanvasMediaAssets['appendMediaProject']>): ReturnType<CanvasMediaAssets['appendMediaProject']> { return this.mediaAssets.appendMediaProject(...args) }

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

  async createMediaProject(sessionId: string, input: { groupId?: string; title?: string; initialTrackName?: string; projectKind: 'video' | 'audio'; x: number; y: number; width?: number; height?: number }) {
    const location = await this.location(sessionId)
    if ((input.projectKind !== 'video' && input.projectKind !== 'audio') || !Number.isFinite(input.x) || !Number.isFinite(input.y) || [input.width, input.height].some(value => value !== undefined && (!Number.isFinite(value) || value <= 0))) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_project_position' })
    return this.wrap(() => {
      const document = this.canvases.get(location)
      // 新建的工程只留一条同类轨道：其余音频、字幕轨道等真正用到时再由追加与文字面板按需新建，
      // 免得刚建好就摆出三条空轨道。
      const tracks: MediaProjectTrack[] = input.projectKind === 'video'
        ? [{ id: randomUUID(), kind: 'video', name: input.initialTrackName ?? '视频轨道 1', clips: [] }]
        : [{ id: randomUUID(), kind: 'audio', name: input.initialTrackName ?? '音频轨道 1', clips: [] }]
      const base = { width: Math.max(1, Math.round(input.width ?? (input.projectKind === 'video' ? 1440 : 560))), height: Math.max(1, Math.round(input.height ?? (input.projectKind === 'video' ? 900 : 180))) }
      const display = input.width === undefined && input.height === undefined ? preferredContainerSize(document, 'media-project', base.width, base.height) : base
      const node: MediaProjectCanvasNode = { id: randomUUID(), type: 'media-project', ...groupMembership(input.groupId), projectKind: input.projectKind, title: input.title ?? (input.projectKind === 'video' ? '视频工程' : '音频工程'), x: input.x, y: input.y, ...display, zIndex: document.nodes.length, durationMs: 0, tracks }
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

  prepareBlankImageSource(...args: Parameters<CanvasImageAssets['prepareBlankImageSource']>): ReturnType<CanvasImageAssets['prepareBlankImageSource']> { return this.images.prepareBlankImageSource(...args) }

  createBlankImage(...args: Parameters<CanvasImageAssets['createBlankImage']>): ReturnType<CanvasImageAssets['createBlankImage']> { return this.images.createBlankImage(...args) }

  async createBlankVideo(sessionId: string, input: { groupId?: string; title?: string; x: number; y: number; width?: number; height?: number }) {
    const location = await this.location(sessionId)
    if (!Number.isFinite(input.x) || !Number.isFinite(input.y) || [input.width, input.height].some(value => value !== undefined && (!Number.isFinite(value) || value <= 0))) throw RequestError.invalidParams({ reason: 'invalid_canvas_video_position' })
    return this.wrap(() => {
      const document = this.canvases.get(location)
      const base = { width: Math.max(1, Math.round(input.width ?? 400)), height: Math.max(1, Math.round(input.height ?? 400)) }
      const { width, height } = input.width === undefined && input.height === undefined ? preferredContainerSize(document, 'video', base.width, base.height) : base
      const node: VideoCanvasNode = { id: randomUUID(), type: 'video', ...groupMembership(input.groupId), title: input.title ?? '视频容器', x: input.x, y: input.y, width, height, zIndex: document.nodes.length, empty: true, parameters: { aspectRatio: reducedAspectRatio(width, height), durationSeconds: 6 }, versions: [] }
      avoidContainerOverlap(this.canvases.get(location), node)
      const operation = parseCanvasOperation({ type: 'node.create', node })
      return { operation, node, document: this.canvases.apply(location, operation) }
    })
  }

  async consumeImageUpload(sessionId: string, uploadId: string): Promise<string> {
    return this.exportUploads.consume(sessionId, await this.location(sessionId), uploadId, 'image', async path => {
      const type = path.endsWith('.svg') ? 'svg+xml' : path.slice(path.lastIndexOf('.') + 1)
      return 'data:image/' + type + ';base64,' + readFileSync(path).toString('base64')
    }, 30 * 1024 * 1024)
  }

  async uploadStatus(sessionId: string, uploadId: string) { return this.exportUploads.status(sessionId, await this.location(sessionId), uploadId) }

  async get(sessionId: string, readOnly = false): Promise<CanvasGetResponse> {
    const location = await this.location(sessionId)
    return this.wrap(() => {
      const current = this.canvases.get(location, readOnly)
      const document = readOnly ? current : this.migrateEmptyHtmlContainers(location, current)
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

  private readonly inputSelections = new Map<string, CanvasSelection>()
  async setInputSelection(sessionId: string, value: CanvasSelection): Promise<void> {
    this.inputSelections.set(sessionId, await this.setSelection(sessionId, value, '__input'))
  }

  async setSelection(sessionId: string, value: CanvasSelection, observer = ''): Promise<CanvasSelection> {
    const location = await this.location(sessionId)
    const document = this.wrap(() => this.canvases.get(location))
    if (!Array.isArray(value.nodeIds) || value.nodeIds.some(id => typeof id !== 'string') || new Set(value.nodeIds).size !== value.nodeIds.length) throw RequestError.invalidParams({ reason: 'invalid_canvas_selection' })
    if (value.focusedNodeId !== undefined && (typeof value.focusedNodeId !== 'string' || !value.nodeIds.includes(value.focusedNodeId))) throw RequestError.invalidParams({ reason: 'invalid_canvas_selection' })
    const existing = new Set(document.nodes.map(node => node.id))
    if (value.nodeIds.some(id => !existing.has(id))) throw RequestError.invalidParams({ reason: 'canvas_node_not_found' })
    const selection = { nodeIds: [...value.nodeIds], ...(value.focusedNodeId ? { focusedNodeId: value.focusedNodeId } : {}) }
    this.selections.set(observer ? sessionId + '\0' + observer : sessionId, selection)
    return selection
  }

  async getSelection(sessionId: string): Promise<{ selection: CanvasSelection; nodes: Array<CanvasNode & { artifact_path?: string }> }> {
    const input = await this.readInputSelection?.(sessionId)
    const location = await this.location(sessionId)
    const document = this.wrap(() => this.migrateEmptyHtmlContainers(location, this.canvases.get(location)))
    const existing = new Set(document.nodes.map(node => node.id))
    const current = input ?? this.inputSelections.get(sessionId) ?? this.selections.get(sessionId) ?? { nodeIds: [] }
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
  async selectedAttachmentSources(sessionId: string, nodeIds?: string[]): Promise<Array<{ name: string; path: string; relativePath: string; canvasNodeId: string }>> {
    const location = await this.location(sessionId)
    const document = this.wrap(() => this.canvases.get(location))
    const selected = new Set(nodeIds ?? this.selections.get(sessionId)?.nodeIds ?? [])
    if (selected.size > 128 || [...selected].some(id => typeof id !== 'string' || !document.nodes.some(node => node.id === id))) throw RequestError.invalidParams({ reason: 'invalid_canvas_selection' })
    const images = document.nodes.filter((node): node is ImageCanvasNode => (selected.has(node.id) || node.groupId !== undefined && selected.has(node.groupId)) && node.type === 'image')
    return Promise.all(images.map(async node => {
      const sourcePath = join(location.workspace, '.monkeyai/design', location.canvasId, node.source)
      const marked = node.markups?.length ? await this.markedView(location, node) : undefined
      const path = marked?.path ?? sourcePath
      return { name: node.title?.trim() || '画布图片', path, relativePath: relative(location.workspace, path).split(sep).join('/'), canvasNodeId: node.id }
    }))
  }

  private markedView(...args: Parameters<CanvasPreviews['markedView']>): ReturnType<CanvasPreviews['markedView']> { return this.previews.markedView(...args) }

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

  previewTarget(...args: Parameters<CanvasPreviews['previewTarget']>): ReturnType<CanvasPreviews['previewTarget']> { return this.previews.previewTarget(...args) }

  savePreview(...args: Parameters<CanvasPreviews['savePreview']>): ReturnType<CanvasPreviews['savePreview']> { return this.previews.savePreview(...args) }

  saveCompositeFailure(...args: Parameters<CanvasPreviews['saveCompositeFailure']>): ReturnType<CanvasPreviews['saveCompositeFailure']> { return this.previews.saveCompositeFailure(...args) }

  submitJury(...args: Parameters<CanvasPreviews['submitJury']>): ReturnType<CanvasPreviews['submitJury']> { return this.previews.submitJury(...args) }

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
      const x = slideIndex ? (slideIndex - 1) * (width + 48) : designType === 'prototype' && !input.freeform ? prototypeX : input.x ?? 0
      const y = (slideIndex !== undefined || (designType === 'prototype' && !input.freeform)) ? 0 : input.y ?? 0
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

  createImage(...args: Parameters<CanvasImageAssets['createImage']>): ReturnType<CanvasImageAssets['createImage']> { return this.images.createImage(...args) }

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

  createLayerGroup(...args: Parameters<CanvasImageAssets['createLayerGroup']>): ReturnType<CanvasImageAssets['createLayerGroup']> { return this.images.createLayerGroup(...args) }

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

/**
 * [INPUT]: 依赖画布、媒体服务、会话工作区与原子文件写入。
 * [OUTPUT]: 按任务阶段检查图片能力；持久化原图检查点和后处理阻塞原因，原图恢复不重复生成； 未知结果只允许查询已保存的原任务ID，不能当失败重新提交；支持制作流程显式图片参考节点，持久保存图片/视频任务关联，视频接单时回退命名并异步复用 AI 标题，校验任务身份与视频源，制作归档恢复还核对完整原请求且必须验证持久写回结果，区分重试和新生成，恢复时合并最新展示属性（包括收纳组归属）并释放失效绑定；显式新生成复用空占位时先归档旧终态记录，保留原供应商请求且不制造第二个空壳。
 * [POS]: 画布输入框生成的持久任务协调器；关联来源操作，远程纯读不恢复任务；不保存 API Key，不自动重提接单结果不明的请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { canvasCommandContext } from './command-context.ts'
import { randomUUID } from 'node:crypto'
import { imageCapabilityFailure, type ImageUnavailableReason } from '@monkeyai/protocol'
import { isImageArtifactCheckpoint } from '../media/image-artifact.ts'
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { CanvasDocument, CanvasGenerationInput, CanvasGenerationTask, CanvasMediaResponse, CanvasOperation, ImageCanvasNode, VideoCanvasNode } from '@monkeyai/protocol'
import { atomicWrite, safeDirectory } from '../media/artifacts.ts'
import type { MediaService } from '../media/media-service.ts'
import type { MediaTaskReference, ImageArtifactCheckpoint } from '../media/types.ts'
import type { DesignSessions } from '../sessions.ts'
import type { DesignCanvasService } from './service.ts'
import { parseCanvasOperation } from './store.ts'

interface SavedTask {
  originOperationId?: string
  schemaVersion: 1
  sessionId: string
  canvasId: string
  request: CanvasGenerationInput
  originalSource?: string
  titleRequest?: { id: string; started: boolean; value?: string }
  status: 'submitting' | 'running' | 'failed' | 'completed'
  task?: MediaTaskReference
  operation?: CanvasOperation
  writebackTarget?: ImageCanvasNode | VideoCanvasNode
  error?: string
  generatedArtifact?: ImageArtifactCheckpoint
  blocked?: { stage: 'postprocess'; reason: ImageUnavailableReason }
}
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/
const terminalFailure = (error: string) => /^media_(?:video_)?generation_(?:failed|expired)(?::|$)|^canvas_generation_(?:target_changed|writeback_conflict)$/.test(error)
const createdNodes = (operation: CanvasOperation) => (operation.type === 'node.batch' ? operation.operations : [operation]).flatMap(item => item.type === 'node.create' ? [item.node] : [])

function operationApplied(document: CanvasDocument, operation: CanvasOperation) {
  return createdNodes(operation).every(node => document.nodes.some(current =>
    current.id === node.id && current.type === node.type && 'source' in current && 'source' in node && current.source === node.source &&
    (current.type !== 'video' || node.type !== 'video' || isDeepStrictEqual(current.versions, node.versions)),
  ))
}

const presentationFields = new Set(['title', 'titleSource', 'x', 'y', 'width', 'height', 'zIndex', 'locked', 'hidden', 'groupId', 'rotation', 'flipX', 'flipY', 'opacity', 'watermark', 'colorGrading'])
function rebaseWriteback(saved: SavedTask, current: ImageCanvasNode | VideoCanvasNode, document: CanvasDocument): CanvasOperation {
  const baseline = saved.writebackTarget
  if (!baseline || baseline.id !== current.id || baseline.type !== current.type) throw new Error('canvas_generation_writeback_conflict')
  const before = baseline as unknown as Record<string, unknown>
  const latest = current as unknown as Record<string, unknown>
  const changed = [...new Set([...Object.keys(before), ...Object.keys(latest)])].filter(key => !isDeepStrictEqual(before[key], latest[key]))
  // Media/timeline edits cannot safely be copied onto a different generated clip.
  if (changed.some(key => !presentationFields.has(key))) throw new Error('canvas_generation_writeback_conflict')
  const operation = structuredClone(saved.operation!)
  for (const node of createdNodes(operation)) {
    const output = node as unknown as Record<string, unknown>
    for (const key of changed) {
      if (latest[key] === undefined) delete output[key]
      else output[key] = structuredClone(latest[key])
    }
    if (changed.some(key => ['width', 'height'].includes(key))) {
      Object.assign(node, { x: current.x, y: current.y, width: current.width, height: current.height })
    }
    if (node.id !== current.id) {
      // Image edits remain beside the original, even if it moved or resized while interrupted.
      node.x = current.x + current.width + 32
      node.y = current.y
      node.zIndex = Math.max(0, ...document.nodes.map(item => item.zIndex)) + 1
    }
  }
  return parseCanvasOperation(operation)
}

export class CanvasGenerationService {
  private readonly active = new Map<string, Promise<CanvasMediaResponse>>()
  private readonly canvas: DesignCanvasService
  private readonly media: MediaService
  private readonly sessions: DesignSessions
  private readonly changed: (sessionId: string, result: { document: CanvasMediaResponse['document']; operation: CanvasOperation }) => void

  private readonly generateTitle?: (sessionId: string, prompt: string, kind?: 'image') => Promise<string | undefined>

  constructor(canvas: DesignCanvasService, media: MediaService, sessions: DesignSessions, changed: CanvasGenerationService['changed'], generateTitle?: CanvasGenerationService['generateTitle']) {
    this.canvas = canvas
    this.media = media
    this.sessions = sessions
    this.changed = changed
    this.generateTitle = generateTitle
  }

  private key(sessionId: string, nodeId: string) { return `${sessionId}\0${nodeId}` }

  private async storage(sessionId: string, readOnly = false) {
    const context = await this.sessions.context(sessionId)
    const canvasId = context.payload.canvasId
    if (!ID.test(sessionId) || !canvasId || !ID.test(canvasId)) throw new Error('invalid_canvas_generation_storage')
    let root = realpathSync(context.cwd)
    for (const part of ['.monkeyai', 'design', canvasId, 'generation-tasks', sessionId]) {
      if (!readOnly) { root = safeDirectory(root, part); continue }
      root = join(root, part)
      let stat
      try { stat = lstatSync(root) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { root: '', canvasId }; throw error }
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('canvas_generation_storage_unsafe')
    }
    return { root, canvasId }
  }

  private read(root: string, nodeId: string, sessionId: string, canvasId: string): SavedTask | undefined {
    if (!ID.test(nodeId)) throw new Error('invalid_canvas_node_id')
    const path = join(root, `${nodeId}.json`)
    let stat
    try { stat = lstatSync(path) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('canvas_generation_storage_unsafe')
    const saved = JSON.parse(readFileSync(path, 'utf8')) as SavedTask
    if (saved.schemaVersion !== 1 || saved.sessionId !== sessionId || saved.canvasId !== canvasId || saved.request?.nodeId !== nodeId || !['image', 'video'].includes(saved.request.kind) || typeof saved.request.prompt !== 'string' || !['submitting', 'running', 'failed', 'completed'].includes(saved.status)) throw new Error('invalid_canvas_generation_record')
    if (saved.task && (typeof saved.task.id !== 'string' || !saved.task.id || typeof saved.task.baseUrl !== 'string' || typeof saved.task.modelId !== 'string' || typeof saved.task.providerModel !== 'string')) throw new Error('invalid_canvas_generation_record')
    if (saved.titleRequest && (typeof saved.titleRequest.id !== 'string' || !ID.test(saved.titleRequest.id) || typeof saved.titleRequest.started !== 'boolean' || saved.titleRequest.value !== undefined && typeof saved.titleRequest.value !== 'string')) throw new Error('invalid_canvas_generation_record')
    if (saved.operation) saved.operation = parseCanvasOperation(saved.operation)
    if (saved.generatedArtifact && (!saved.task || !isImageArtifactCheckpoint(saved.generatedArtifact))) throw new Error('invalid_canvas_generation_record')
    if (saved.blocked && (saved.blocked.stage !== 'postprocess' || !['unsupported_cpu', 'unsupported_platform', 'load_failed', 'probe_failed', 'runtime_failed'].includes(saved.blocked.reason))) throw new Error('invalid_canvas_generation_record')
    return saved
  }

  private write(root: string, saved: SavedTask) {
    // A title may resolve in another restored coordinator while media is running.
    if (saved.titleRequest && !saved.titleRequest.value) {
      const latest = this.read(root, saved.request.nodeId, saved.sessionId, saved.canvasId)
      if (latest?.titleRequest?.id === saved.titleRequest.id && latest.titleRequest.value) saved.titleRequest.value = latest.titleRequest.value
    }
    atomicWrite(join(root, `${saved.request.nodeId}.json`), Buffer.from(JSON.stringify(saved) + '\n'))
  }

  private resumable(saved: SavedTask) {
    return saved.status !== 'completed' && !terminalFailure(saved.error ?? '') && Boolean(saved.operation || saved.task)
  }

  async list(sessionId: string, document: CanvasDocument, readOnly = false): Promise<CanvasGenerationTask[]> {
    const { root, canvasId } = await this.storage(sessionId, readOnly)
    if (!root) return []
    return readdirSync(root).filter(name => name.endsWith('.json')).flatMap(name => {
      const saved = this.read(root, name.slice(0, -5), sessionId, canvasId)!
      if (saved.status === 'completed') return []
      const active = this.active.has(this.key(sessionId, saved.request.nodeId))
      if (!active && !readOnly) this.invalidateTarget(root, saved, document)
      const interrupted = saved.status === 'submitting' && !active
      return [{ request: saved.request, status: interrupted || saved.status === 'failed' ? 'failed' : 'running', resumable: active || this.resumable(saved), ...(saved.task ? { providerTask: { id: saved.task.id, modelId: saved.task.modelId } } : {}), ...(saved.blocked ? { blocked: saved.blocked } : {}), ...(saved.generatedArtifact ? { sourcePath: saved.generatedArtifact.sourcePath } : {}), ...(interrupted ? { error: 'media_task_submission_interrupted' } : saved.error ? { error: saved.error } : {}) }]
    })
  }

  generate(sessionId: string, input: CanvasGenerationInput, progress: (status: string, elapsedMs: number) => void, retry = false): Promise<CanvasMediaResponse> {
    const request = JSON.parse(JSON.stringify(input)) as CanvasGenerationInput
    const key = this.key(sessionId, request.nodeId)
    if (this.active.has(key)) return Promise.reject(new Error('canvas_generation_in_progress'))
    return this.track(key, async () => {
      const { root, canvasId } = await this.storage(sessionId)
      const previous = this.read(root, request.nodeId, sessionId, canvasId)
      const { document } = await this.canvas.get(sessionId)
      if (previous) {
        this.invalidateTarget(root, previous, document)
        if (retry && !isDeepStrictEqual(previous.request, request)) throw new Error('canvas_generation_retry_mismatch')
        if (retry && previous.status === 'completed') return this.execute(root, previous, progress)
        if (retry && /^canvas_generation_(?:target_changed|writeback_conflict)$/.test(previous.error ?? '')) throw new Error(previous.error)
        if (this.resumable(previous)) {
          if (!isDeepStrictEqual(previous.request, request)) throw new Error('canvas_generation_resume_required')
          return this.execute(root, previous, progress)
        }
      }
      const node = document.nodes.find(item => item.id === request.nodeId)
      if (!node || node.locked || node.type !== request.kind || (node.type !== 'image' && node.type !== 'video') || node.type === 'image' && node.layerGroupId) throw new Error('invalid_canvas_generation_target')
      if (request.kind === 'image') await this.media.ensureImageProcessing(false)
      if (previous) {
        // 复用同一空容器也必须保留旧请求；未知/可恢复任务已在上面拦截，不能借归档重提。
        const history = safeDirectory(safeDirectory(root, 'history'), request.nodeId)
        atomicWrite(join(history, `${randomUUID()}.json`), Buffer.from(JSON.stringify(previous) + '\n'))
      }
      const saved: SavedTask = { originOperationId: canvasCommandContext.getStore()?.operationId, schemaVersion: 1, sessionId, canvasId, request, originalSource: node.source, status: 'submitting', ...(request.kind === 'video' ? { titleRequest: previous?.request.prompt === request.prompt && previous.titleRequest ? previous.titleRequest : { id: randomUUID(), started: false } } : {}) }
      this.write(root, saved)
      return this.execute(root, saved, progress)
    })
  }

  resume(sessionId: string, nodeId: string, progress: (status: string, elapsedMs: number) => void, expectedRequest?: CanvasGenerationInput): Promise<CanvasMediaResponse> {
    if (expectedRequest) return (async () => {
      const { root, canvasId } = await this.storage(sessionId)
      const checkRequest = () => {
        const saved = this.read(root, nodeId, sessionId, canvasId)
        if (!saved || !isDeepStrictEqual(saved.request, expectedRequest)) throw new Error('canvas_generation_request_mismatch')
      }
      checkRequest()
      const result = await this.resume(sessionId, nodeId, progress)
      checkRequest()
      return result
    })()
    const key = this.key(sessionId, nodeId)
    const active = this.active.get(key)
    if (active) return active
    return this.track(key, async () => {
      const { root, canvasId } = await this.storage(sessionId)
      const saved = this.read(root, nodeId, sessionId, canvasId)
      if (!saved || !(saved.status === 'completed' ? saved.operation : this.resumable(saved))) throw new Error('canvas_generation_not_resumable')
      return this.execute(root, saved, progress)
    })
  }

  private invalidateTarget(root: string, saved: SavedTask, document: CanvasDocument) {
    if (saved.status === 'completed' || saved.operation && operationApplied(document, saved.operation)) return
    const node = document.nodes.find(item => item.id === saved.request.nodeId)
    if (node && node.type === saved.request.kind && (node.type === 'image' || node.type === 'video') && node.source === saved.originalSource) return
    saved.status = 'failed'
    saved.error = 'canvas_generation_target_changed'
    this.write(root, saved)
  }

  private track(key: string, run: () => Promise<CanvasMediaResponse>) {
    const promise = run().finally(() => { if (this.active.get(key) === promise) this.active.delete(key) })
    this.active.set(key, promise)
    return promise
  }

  private startVideoTitle(root: string, saved: SavedTask) {
    if (!this.generateTitle || saved.request.kind !== 'video' || !saved.request.prompt.trim()) return
    saved.titleRequest ??= { id: randomUUID(), started: false }
    if (saved.titleRequest.started) return
    saved.titleRequest.started = true
    this.write(root, saved)
    const id = saved.titleRequest.id
    const { sessionId, canvasId, request } = saved
    void (async () => {
      const title = (await this.generateTitle!(sessionId, request.prompt))?.trim()
      if (!title) return
      const latest = this.read(root, request.nodeId, sessionId, canvasId)
      if (latest?.titleRequest?.id !== id) return
      latest.titleRequest.value = title
      saved.titleRequest!.value = title
      this.write(root, latest)
      const result = await this.canvas.updateVideoPromptTitle(sessionId, request.nodeId, request.prompt, saved.originalSource, {
        title: () => title,
        matches: node => {
          const current = this.read(root, request.nodeId, sessionId, canvasId)
          if (current?.titleRequest?.id !== id || /^canvas_generation_(?:target_changed|writeback_conflict)$/.test(current.error ?? '')) return false
          const output = current.operation && createdNodes(current.operation).find(item => item.id === node.id)
          return node.source === current.originalSource || output?.type === 'video' && node.source === output.source
        },
      })
      if (result) this.changed(sessionId, result)
    })().catch(error => { console.warn('canvas video title generation failed', error) })
  }

  private async execute(root: string, saved: SavedTask, progress: (status: string, elapsedMs: number) => void): Promise<CanvasMediaResponse> {
    const { sessionId, request } = saved
    try {
      const { document } = await this.canvas.get(sessionId)
      if (saved.operation) {
        const created = createdNodes(saved.operation)
        // The process may have exited after applying the operation but before recording completion.
        const applied = operationApplied(document, saved.operation)
        if (applied) {
          saved.status = 'completed'
          delete saved.error
          delete saved.blocked
          this.write(root, saved)
          return { document, nodeIds: created.map(node => node.id) }
        }
        if (saved.status === 'completed') throw new Error('canvas_generation_already_applied')
      }
      const node = document.nodes.find(item => item.id === request.nodeId)
      if (node?.locked) throw new Error('canvas_generation_target_locked')
      if (!node || node.type !== request.kind || (node.type !== 'image' && node.type !== 'video') || node.source !== saved.originalSource) throw new Error('canvas_generation_target_changed')
      if (saved.operation) {
        const result = await this.canvas.apply(sessionId, saved.operation, latest => {
          const target = latest.nodes.find(item => item.id === request.nodeId)
          if (target?.locked) throw new Error('canvas_generation_target_locked')
          if (!target || target.type !== request.kind || (target.type !== 'image' && target.type !== 'video') || target.source !== saved.originalSource) throw new Error('canvas_generation_target_changed')
          saved.operation = rebaseWriteback(saved, target, latest)
          saved.writebackTarget = structuredClone(target)
          this.write(root, saved)
          return saved.operation
        })
        this.changed(sessionId, result)
        saved.status = 'completed'
        delete saved.error
        delete saved.blocked
        this.write(root, saved)
        return { document: result.document, nodeIds: createdNodes(saved.operation).map(node => node.id) }
      }
      const updateVideoTitle = async () => {
        if (request.kind !== 'video') return
        const result = await this.canvas.updateVideoPromptTitle(sessionId, request.nodeId, request.prompt, saved.originalSource, { title: () => saved.titleRequest?.value })
        if (result) this.changed(sessionId, result)
        this.startVideoTitle(root, saved)
      }
      if (saved.task) {
        await updateVideoTitle()
        saved.status = 'running'
        delete saved.error
        this.write(root, saved)
      }
      const taskOptions = {
        ...(saved.task ? { resume: saved.task } : {}),
        ...(saved.generatedArtifact ? { artifact: saved.generatedArtifact } : {}),
        artifactSaved: async (artifact: ImageArtifactCheckpoint) => {
          saved.generatedArtifact = artifact
          this.write(root, saved)
        },
        accepted: async (task: MediaTaskReference) => {
          saved.task = task
          saved.status = 'running'
          delete saved.error
          this.write(root, saved)
          if (request.kind === 'image') void this.generateTitle?.(sessionId, request.prompt, 'image').catch(() => {})
          await updateVideoTitle()
        },
      }
      const beforeApply = (operation: CanvasOperation, target?: ImageCanvasNode | VideoCanvasNode) => {
        saved.operation = operation
        saved.writebackTarget = target && structuredClone(target)
        this.write(root, saved)
      }
      const checkTarget = async () => {
        const latest = (await this.canvas.get(sessionId)).document.nodes.find(item => item.id === request.nodeId)
        if (latest?.locked) throw new Error('canvas_generation_target_locked')
        if (!latest || latest.type !== request.kind || (latest.type !== 'image' && latest.type !== 'video') || latest.source !== saved.originalSource) throw new Error('canvas_generation_target_changed')
      }
      const input = { prompt: request.prompt, parameters: request.parameters, ...(request.kind === 'image' && request.model ? { model: request.model } : {}) }
      let result
      if (request.kind === 'image' && node.type === 'image') {
        const reference = !saved.task && request.referenceNodeId ? await this.canvas.imageTarget(sessionId, request.referenceNodeId, true) : undefined
        const generated = reference
          ? await this.media.edit(sessionId, { ...input, source_path: reference.sourcePath }, { preserveQuality: true, ...taskOptions })
          : node.empty || saved.task
          ? await this.media.generate(sessionId, input, { preserveQuality: true, ...taskOptions })
          : await this.media.edit(sessionId, { ...input, source_path: (await this.canvas.imageTarget(sessionId, request.nodeId, true)).sourcePath }, { preserveQuality: true, ...taskOptions })
        await checkTarget()
        result = await this.canvas.createImage(sessionId, { sourcePath: generated.source_path, replaceNodeId: request.nodeId, placeBeside: true, title: node.title, beforeApply })
      } else if (request.kind === 'video') {
        const generated = await this.media.generateVideo(sessionId, { ...input, model: request.model, mode: request.mode, references: request.references }, progress, taskOptions)
        await checkTarget()
        const parameters = request.parameters
        result = await this.canvas.createVideo(sessionId, {
          sourcePath: generated.source_path, replaceNodeId: request.nodeId, prompt: request.prompt, generatedTitle: () => this.read(root, request.nodeId, sessionId, saved.canvasId)?.titleRequest?.value, durationMs: generated.duration_ms, width: generated.width, height: generated.height,
          parameters: { model: generated.model, ...(parameters.aspect_ratio === undefined ? {} : { aspectRatio: parameters.aspect_ratio }), ...(parameters.resolution === undefined ? {} : { resolution: parameters.resolution }), ...(parameters.duration_seconds === undefined ? {} : { durationSeconds: parameters.duration_seconds }), ...(parameters.generate_audio === undefined ? {} : { generateAudio: parameters.generate_audio }), ...(parameters.seed === undefined ? {} : { seed: parameters.seed }) }, beforeApply,
        })
      } else throw new Error('invalid_canvas_generation_target')
      saved.status = 'completed'
      delete saved.error
      delete saved.blocked
      this.write(root, saved)
      this.changed(sessionId, result)
      return { document: result.document, nodeIds: [result.node.id] }
    } catch (error) {
      if (saved.status !== 'completed') {
        saved.status = 'failed'
        saved.error = error instanceof Error ? error.message : String(error)
        const failure = imageCapabilityFailure(error)
        if (failure && saved.generatedArtifact) saved.blocked = { stage: 'postprocess', reason: failure.reason }
        else delete saved.blocked
        this.write(root, saved)
      }
      throw error
    }
  }
}

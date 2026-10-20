import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { isAbsolute, join, relative, sep } from 'node:path'
import { lstatSync, realpathSync } from 'node:fs'
import { productionActiveChain, productionDependencyIds, productionBlockingContinuityIssues, productionVideoOrder, productionVideoCapturable, productionVideoInput, productionVideoDecision, productionVideoTail, productionTailCaptureMs, sameProductionVideoInput, productionDurationSource, validDurationRecommendation, productionContinuityIssues, productionMediaPrompt, parseProduction, productionOutput, productionStage, productionState, productionStoryboardRoot, productionVideoBlockReason, productionExecution, productionResultUnknown, productionNeedsImageReview, productionPlanEntries, productionDurationIssues, productionTimingState, shotTimingIssues, normalizeStoryboardDuration, validProductionDuration, validTimingBudget, type ProductionConfirmation, type ModelListing, productionDurationAnswer, type ProductionTimingIssue, type CanvasAtomicOperation, type CanvasDocument, type CanvasGenerationInput, type CanvasNode, type CanvasOperation, type CanvasProduction, type ProductionJob, type ProductionReference, type TextCanvasNode } from '@monkeyai/protocol'
import type { ImageModelConfig } from '@monkeyai/protocol'
import type { DesignSessions } from '../sessions.ts'
import type { DesignCanvasService } from './service.ts'
import type { CanvasGenerationService } from './generation.ts'
import { composeMediaProject } from './composition.ts'
import { normalizeScriptTargetDuration } from '@monkeyai/protocol'
import { placementNear, textPlacementNear } from './source-placement.ts'
import { buildProductionConfirmation, productionVideoAnswers, productionVideoModeAnswer, videoSettingChoices, type ProductionVideoConfig } from './production-questions.ts'
import { planStoryGroup, storyGroupNodeId, type StoryGroupInput } from './story-groups.ts'
import { applyCanvasOperation } from './store.ts'
import { ensureProductionProject, productionGenerationIssues, productionPlanIssues, productionVideoDurationOptions, repairProductionVideoStrategy } from './production-plan.ts'
import { productionStartVideo, productionStartMatches } from '@monkeyai/protocol'
import { applySegmentStart, segmentStartConfirmation, segmentStartOptions } from './production-start.ts'
import { alignRevisionEnd, applyRevision, assertRevisionCapabilities, bindRevisionAudio, revisionConfirmation, revisionFrameInputs, revisionPlan } from './production-revision.ts'
import { sameProductionRevisionFrame, type ProductionRevisionFrameInput } from '@monkeyai/protocol'

type Changed = (sessionId: string, result: { operation: CanvasOperation; document: CanvasDocument }) => void
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const fail: (reason: string) => never = reason => { throw new Error(reason) }
const source = (document: CanvasDocument, nodeId: string): TextCanvasNode => {
  const node = document.nodes.find(item => item.id === nodeId)
  if (node?.type !== 'text' || node.locked) return fail('production_source_unavailable')
  return node
}
const manifest = (document: CanvasDocument, rootId: string) => {
  const root = source(document, rootId)
  if (!root.production) return fail('production_not_initialized')
  return { root, production: structuredClone(root.production) }
}
const task = (production: CanvasProduction, jobId: unknown) => production.jobs.find(job => job.id === jobId) ?? fail('production_job_not_found')
const scriptNode = (document: CanvasDocument, production: CanvasProduction) => source(document, production.jobs.find(job => job.kind === 'script')!.nodeId)
const dependenciesReady = (job: ProductionJob, production: CanvasProduction, document: CanvasDocument) => productionDependencyIds(production, job).every(id => {
  const dependency = task(production, id)
  return dependency.status === 'completed' && productionOutput(dependency, document.nodes)
})
const requireCurrent = (root: TextCanvasNode, document: CanvasDocument) => {
  if (productionState(root, document).stale) fail('production_inputs_changed')
}

/** 只允许与原快照内容等价的镜长元数据修订，不放行剧本、素材或正文变化。 */
const timingRepairState = (root: TextCanvasNode, document: CanvasDocument) => {
  const production = structuredClone(root.production!)
  let changed = false
  for (const snapshot of production.storyboardSnapshots ?? []) {
    const node = document.nodes.find(item => item.id === snapshot.nodeId)
    if (node?.type !== 'text') return undefined
    if (node.content === snapshot.content) continue
    const job = production.jobs.find(item => item.kind === 'storyboard' && item.nodeId === node.id)
    if (!job || !validProductionDuration(job.durationMs)) return undefined
    const normalized = normalizeStoryboardDuration(snapshot.content, job.durationMs)
    if (normalized === undefined || normalized !== normalizeStoryboardDuration(node.content, job.durationMs)) return undefined
    snapshot.content = node.content
    changed = true
  }
  return { root: { ...root, production }, changed }
}

const confirmationFingerprint = (root: TextCanvasNode, document: CanvasDocument) => {
  const { confirmation: _confirmation, revision: _revision, ...production } = root.production!
  // 直接编辑文稿或替换素材不一定增加制作 revision，同时绑定实际输入。
  const ids = new Set([root.id, ...root.production!.jobs.map(job => job.nodeId), ...root.production!.jobs.flatMap(job => job.videoReview?.tailFrame ? [job.videoReview.tailFrame.nodeId] : []), ...root.production!.jobs.flatMap(job => job.media?.kind === 'image' ? job.media.reference?.nodeId ? [job.media.reference.nodeId] : [] : job.media?.references.flatMap(ref => ref.nodeId ? [ref.nodeId] : []) ?? [])])
  const inputs = document.nodes.filter(node => ids.has(node.id)).map(node => ({ id: node.id, type: node.type, ...(node.type === 'text' ? { content: node.content } : 'source' in node ? { source: node.source, ...(node.type === 'video' ? { durationMs: node.durationMs, trimStartMs: node.trimStartMs ?? 0, trimEndMs: node.trimEndMs ?? node.durationMs } : {}) } : {}) }))
  return createHash('sha256').update(JSON.stringify({ content: root.content, production, inputs })).digest('hex')
}

function fillImagePlanParameters(parameters: Record<string, unknown>, config: ImageModelConfig | null) {
  const missingQuality = parameters.quality === undefined, missingRatio = parameters.aspect_ratio === undefined
  if (missingQuality && config?.default_quality === undefined || missingRatio && config?.default_aspect_ratio === undefined) fail('production_image_defaults_required')
  const qualities = missingQuality ? [...new Set([config?.default_quality, ...config?.qualities ?? [], ...Object.keys(config?.allowed_aspect_ratios ?? {})])] : [parameters.quality]
  for (const quality of qualities) {
    if (typeof quality !== 'string' || config?.qualities?.length && !config.qualities.includes(quality)) continue
    const allowed = config?.allowed_aspect_ratios?.[quality]
    const ratios = missingRatio ? [...new Set([config?.default_aspect_ratio, ...allowed ?? [], ...config?.aspect_ratios ?? []])] : [parameters.aspect_ratio]
    for (const ratio of ratios) {
      if (typeof ratio !== 'string' || config?.aspect_ratios?.length && !config.aspect_ratios.includes(ratio) || allowed && !allowed.includes(ratio)) continue
      parameters.quality = quality; parameters.aspect_ratio = ratio
      return
    }
  }
  fail(`unsupported_media_parameter_combination:quality=${parameters.quality ?? config?.default_quality},aspect_ratio=${parameters.aspect_ratio ?? config?.default_aspect_ratio}`)
}

/** 三阶段记录与产物一起原子落盘；付费请求复用持久媒体任务，而不是重发提示词。 */
export class CanvasProductionService {
  private readonly active = new Map<string, Promise<Record<string, unknown>>>()
  private readonly canvas: DesignCanvasService
  private readonly generations: CanvasGenerationService
  private readonly sessions: DesignSessions
  private readonly changed: Changed
  private readonly models: () => Promise<ModelListing[]>
  private readonly videoModel?: (sessionId: string, modelId?: string) => Promise<{ model: string; video_config: ProductionVideoConfig | null }>
  private readonly imageModel?: (sessionId: string, modelId?: string) => Promise<{ model: string; image_config: ImageModelConfig | null }>
  constructor(canvas: DesignCanvasService, generations: CanvasGenerationService, sessions: DesignSessions, changed: Changed, models: () => Promise<ModelListing[]> = async () => [], videoModel?: (sessionId: string, modelId?: string) => Promise<{ model: string; video_config: ProductionVideoConfig | null }>, imageModel?: (sessionId: string, modelId?: string) => Promise<{ model: string; image_config: ImageModelConfig | null }>) {
    this.canvas = canvas; this.generations = generations; this.sessions = sessions; this.changed = changed; this.models = models; this.videoModel = videoModel; this.imageModel = imageModel
  }

  private async mutate(sessionId: string, rootId: string, revision: unknown, update: (document: CanvasDocument, root: TextCanvasNode, production: CanvasProduction) => CanvasAtomicOperation[], confirmation?: ProductionConfirmation) {
    const result = await this.canvas.apply(sessionId, undefined, document => {
      const { root, production } = manifest(document, rootId)
      if (revision !== undefined && revision !== production.revision) fail('production_revision_conflict')
      if (confirmation) {
        if (production.confirmation?.id !== confirmation.id || confirmation.fingerprint !== confirmationFingerprint(root, document)) fail('production_confirmation_changed')
        delete production.confirmation
      }
      const operations = update(document, root, production)
      production.revision++
      return { type: 'node.batch', operations: [...operations, { type: 'node.update', nodeId: rootId, patch: { type: 'text', production: parseProduction(production) } }] }
    })
    this.changed(sessionId, result)
    return { document: result.document, root: source(result.document, rootId), production: source(result.document, rootId).production }
  }

  async call(sessionId: string, args: Record<string, unknown>, user = false, progress: (status: string, elapsedMs: number) => void = () => {}, confirmation?: ProductionConfirmation): Promise<Record<string, unknown>> {
    const result = await this.execute(sessionId, args, user, progress, confirmation)
    if (['write', 'review_timing', 'recommend_duration'].includes(String(args.action))) {
      // 保存不等于采用：直接返回确认入口，避免只拿到 completed 文稿就继续下游。
      return { ...result, ...await this.call(sessionId, { root_id: args.root_id, action: 'read' }) }
    }
    if (['read', 'plan', 'run', 'resume_version', 'approve', 'answer_confirmation', 'accept_segment', 'reject_segment', 'select_segment', 'continue_segment', 'preview_film'].includes(String(args.action)) && typeof args.root_id === 'string') {
      const grouped = await this.groupMedia(sessionId, args.root_id)
      result.document = grouped.document
      if (grouped.repaired) return { ...result, ...await this.call(sessionId, { root_id: args.root_id, action: 'read' }), ...(grouped.errors.length ? { grouping_errors: grouped.errors } : {}) }
      if (grouped.errors.length) result.grouping_errors = grouped.errors
    }
    return result
  }

  /** 收纳失败不能把已成功的媒体标成失败或触发重生成；读取旧制作时按真实记录补收纳。 */
  private async groupMedia(sessionId: string, rootId: string) {
    let { document } = await this.canvas.get(sessionId)
    const root = document.nodes.find(node => node.id === rootId)
    let production = root?.type === 'text' ? root.production : undefined
    const sourceId = production?.jobs.find(job => job.kind === 'script')?.nodeId
    const errors: Array<{ kind: StoryGroupInput['kind']; segment_id?: string; error: string }> = []
    if (!production || !sourceId || !document.nodes.some(node => node.id === sourceId && node.type === 'text')) return { document, errors, repaired: false }
    let repaired = false
    const videos = productionVideoOrder(production)
    const selectedId = production.selectedVideoJobId ?? videos[0]?.id
    const scriptTitle = document.nodes.find(node => node.id === sourceId)?.title?.trim().slice(0, 100) || '短剧'
    const futureGroups = videos.flatMap((job, index) => {
      if (!index || job.id === selectedId || job.status !== 'pending' || job.submitted || job.outputSource || job.approved || job.startChoice || job.previousAttempts?.length || document.nodes.some(node => node.id === job.nodeId)) return []
      const id = storyGroupNodeId({ source_node_id: sourceId, kind: 'clips', segment_id: `segment-${index + 1}` })
      const title = `${scriptTitle} · 片段 ${String(index + 1).padStart(2, '0')}`
      const group = document.nodes.find(node => node.id === id && node.type === 'group' && node.title === title && !node.locked && !node.groupId)
      return group && !document.nodes.some(node => node.groupId === id) ? [{ id, title }] : []
    })
    const bindings = production.jobs.filter(job => job.kind === 'video').flatMap(job => {
      const node = document.nodes.find(node => node.id === job.nodeId && node.type === 'video')
      const group = document.nodes.find(group => group.id === node?.groupId && group.type === 'group')
      const legacyId = storyGroupNodeId({ source_node_id: sourceId, kind: 'clips', segment_id: job.id })
      return group?.id === legacyId && job.segmentGroupId !== group.id ? [{ jobId: job.id, nodeId: job.nodeId, groupId: group.id }] : []
    })
    if (bindings.length || futureGroups.length) {
      try {
        const result = await this.mutate(sessionId, rootId, production.revision, (latest, _root, current) => {
          const operations: CanvasAtomicOperation[] = []
          const pending = current.confirmation
          const validConfirmation = pending?.fingerprint === confirmationFingerprint(_root, latest)
          for (const candidate of futureGroups) {
            if (latest.nodes.some(node => node.id === candidate.id && node.type === 'group' && node.title === candidate.title && !node.locked && !node.groupId) && !latest.nodes.some(node => node.groupId === candidate.id)) operations.push({ type: 'node.delete', nodeId: candidate.id })
          }
          for (const binding of bindings) {
            const job = current.jobs.find(job => job.id === binding.jobId && job.nodeId === binding.nodeId)
            if (!job || !latest.nodes.some(node => node.id === job.nodeId && node.groupId === binding.groupId)) continue
            const oldGroup = latest.nodes.find(node => node.id === job.segmentGroupId && node.type === 'group')
            const index = productionVideoOrder(current).findIndex(video => video.id === job.id)
            const duplicateId = storyGroupNodeId({ source_node_id: sourceId, kind: 'clips', segment_id: `segment-${index + 1}` })
            const scriptTitle = latest.nodes.find(node => node.id === sourceId)?.title?.trim().slice(0, 100) || '短剧'
            if (oldGroup?.id === duplicateId && oldGroup.title === `${scriptTitle} · 片段 ${String(index + 1).padStart(2, '0')}` && !oldGroup.locked && !oldGroup.groupId && !latest.nodes.some(node => node.groupId === oldGroup.id) && !current.jobs.some(other => other.id !== job.id && other.segmentGroupId === oldGroup.id)) operations.push({ type: 'node.delete', nodeId: oldGroup.id })
            job.segmentGroupId = binding.groupId
          }
          // 只修UI归属和空组，不改变任何媒体输入；保留原本有效的确认，避免把用户答案误报为失效。
          if (pending && validConfirmation) {
            pending.revision = current.revision + 1
            pending.fingerprint = confirmationFingerprint(_root, latest)
          }
          return operations
        })
        document = result.document
        production = manifest(document, rootId).production
        repaired = true
      } catch (error) {
        const reason = record(error) && record(error.data) && typeof error.data.reason === 'string' ? error.data.reason : error instanceof Error ? error.message : String(error)
        errors.push({ kind: 'clips', error: reason.slice(0, 2000) })
        return { document, errors, repaired }
      }
    }
    const groups: StoryGroupInput[] = []
    const boundGroups = new Map<StoryGroupInput, string | undefined>()
    const assigned = new Set<string>()
    const byId = new Map(document.nodes.map(node => [node.id, node]))
    const storyboardGroupId = storyGroupNodeId({ source_node_id: sourceId, kind: 'storyboards' })
    const add = (group: StoryGroupInput, id: string | undefined) => {
      const node = id ? byId.get(id) : undefined
      if (!node || node.groupId || assigned.has(node.id) || (node.type !== 'image' && node.type !== 'video') || !node.empty && !node.source || group.kind !== 'clips' && (node.type !== 'image' || node.empty)) return
      group.node_ids.push(node.id)
      assigned.add(node.id)
    }
    const addFrames = (group: StoryGroupInput, media: ProductionJob['media']) => {
      if (media?.kind !== 'video') return
      for (const ref of media.references) {
        if (ref.role !== 'first_frame' && ref.role !== 'last_frame' && !ref.primary) continue
        const image = production.jobs.find(job => job.kind === 'image' && (job.id === ref.jobId || job.nodeId === ref.nodeId))
        if (image && (!image.imageRole || image.imageRole === 'keyframe')) add(group, image.nodeId)
      }
    }
    for (const video of productionVideoOrder(production)) {
      if (video.id !== selectedId && !byId.has(video.nodeId) && !video.previousAttempts?.some(attempt => byId.has(attempt.nodeId)) && !(video.segmentGroupId && document.nodes.some(node => node.groupId === video.segmentGroupId))) continue
      const group = this.segmentGroup(document, production, video)
      boundGroups.set(group, video.segmentGroupId)
      const output = byId.get(video.nodeId)
      if (output?.type === 'video' && !output.empty && output.source) {
        for (const member of video.members ?? []) {
          const shot = production.jobs.find(job => job.id === member.shotId && job.kind === 'storyboard')
          const node = shot && byId.get(shot.nodeId)
          if (node?.type !== 'text' || node.textRole !== 'storyboard' || node.sourceNodeId !== sourceId || node.groupId && node.groupId !== storyboardGroupId || assigned.has(node.id)) continue
          group.node_ids.push(node.id)
          assigned.add(node.id)
        }
      }
      addFrames(group, video.media)
      add(group, video.nodeId)
      add(group, video.videoReview?.tailFrame?.nodeId)
      for (const attempt of video.previousAttempts ?? []) {
        addFrames(group, attempt.media)
        add(group, attempt.nodeId)
        add(group, attempt.review.tailFrame?.nodeId)
      }
      groups.push(group)
    }
    for (const kind of ['characters', 'scenes', 'keyframes'] as const) {
      const group: StoryGroupInput = { source_node_id: sourceId, kind, node_ids: [] }
      for (const job of production.jobs) if (job.kind === 'image' && (job.imageRole === 'character' ? 'characters' : job.imageRole === 'scene' ? 'scenes' : 'keyframes') === kind) add(group, job.nodeId)
      groups.push(group)
    }
    for (const group of groups.filter(group => group.node_ids.length || group.kind === 'clips')) {
      try {
        const result = await this.canvas.groupStoryAssets(sessionId, group, boundGroups.get(group))
        document = result.document
        if (result.operation) this.changed(sessionId, { operation: result.operation, document })
      } catch (error) {
        const reason = record(error) && record(error.data) && typeof error.data.reason === 'string' ? error.data.reason : error instanceof Error ? error.message : String(error)
        errors.push({ kind: group.kind, ...(group.segment_id ? { segment_id: group.segment_id } : {}), error: reason.slice(0, 2000) })
      }
    }
    return { document, errors, repaired }
  }

  private async execute(sessionId: string, args: Record<string, unknown>, user: boolean, progress: (status: string, elapsedMs: number) => void, confirmation?: ProductionConfirmation): Promise<Record<string, unknown>> {
    if (typeof args.root_id !== 'string') return fail('invalid_production_root')
    const rootId = args.root_id
    if (['advance', 'approve', 'set_duration', 'answer_confirmation', 'accept_segment', 'reject_segment', 'select_segment', 'continue_segment', 'preview_film'].includes(String(args.action)) && !user) fail('production_user_confirmation_required')
    if (args.action === 'initialize' && args.target_duration_ms !== undefined && !user) fail('production_user_confirmation_required')
    if (args.stop_after !== undefined && (args.action !== 'initialize' || args.stop_after !== 'storyboard' || !user)) fail('production_user_confirmation_required')
    if (args.target_duration_ms !== undefined && !['initialize', 'set_duration'].includes(String(args.action))) fail('production_target_duration_user_only')
    if (args.action === 'set_duration') return this.mutate(sessionId, rootId, this.revision(args), (document, _root, production) => {
      if (!validProductionDuration(args.target_duration_ms)) fail('production_target_duration_required')
      const changed = production.targetDurationMs !== args.target_duration_ms
      if (changed && production.stage === 'film' && production.targetDurationMs !== undefined) fail('production_target_duration_frozen')
      production.targetDurationMs = args.target_duration_ms
      if (changed && production.stage === 'storyboard') production.sealed = false
      const script = production.jobs.find(job => job.kind === 'script' && job.status === 'completed')
      const node = document.nodes.find(node => node.id === script?.nodeId)
      if (node?.type !== 'text') return []
      const content = normalizeScriptTargetDuration(node.content, production.targetDurationMs)
      if (content === node.content) return []
      const recommendation = production.durationRecommendation
      if (recommendation?.sourceNodeId === node.id && normalizeScriptTargetDuration(recommendation.sourceContent, production.targetDurationMs) === content) recommendation.sourceContent = content
      if (production.scriptSnapshot !== undefined && normalizeScriptTargetDuration(production.scriptSnapshot, production.targetDurationMs) === content) production.scriptSnapshot = content
      return [{ type: 'node.update', nodeId: node.id, patch: { type: 'text', content } }]
    }, confirmation)
    if (args.action === 'initialize') {
      const { document } = await this.canvas.get(sessionId)
      const root = source(document, rootId)
      if (root.production) {
        if (args.stop_after === 'storyboard' && root.production.stage !== 'film' && root.production.stopAfter !== 'storyboard') return this.mutate(sessionId, rootId, root.production.revision, (_document, _root, production) => {
          production.stopAfter = 'storyboard'
          if (production.confirmation?.kind === 'advance') delete production.confirmation
          return []
        })
        return { document, production: root.production }
      }
      if (!root.content.trim()) fail('production_source_empty')
      if (args.target_duration_ms !== undefined && !validProductionDuration(args.target_duration_ms)) fail('production_target_duration_required')
      const adopted = root.textRole === 'script'
      const production: CanvasProduction = { version: 1, revision: 0, stage: 'script', sealed: true, ...(args.stop_after === 'storyboard' ? { stopAfter: 'storyboard' as const } : {}), ...(args.target_duration_ms === undefined ? {} : { targetDurationMs: args.target_duration_ms as number }), jobs: [{ id: 'script', kind: 'script', title: '剧本', nodeId: adopted ? root.id : randomUUID(), status: adopted ? 'completed' : 'pending', dependsOn: [] }] }
      const result = await this.canvas.apply(sessionId, undefined, latest => {
        const current = source(latest, rootId)
        if (current.production || current.content !== root.content) fail('production_revision_conflict')
        return { type: 'node.update', nodeId: rootId, patch: { type: 'text', production } }
      })
      this.changed(sessionId, result)
      return { document: result.document, production }
    }
    if (args.action === 'recommend_duration') return this.mutate(sessionId, rootId, this.revision(args), (document, root, production) => {
      if (production.stage === 'film') fail('production_duration_recommendation_frozen')
      const current = productionDurationSource(production, document.nodes, root) ?? fail('production_source_empty')
      if (args.expected_source_content !== current.content) fail('production_duration_recommendation_source_conflict')
      const recommendation = { sourceNodeId: current.id, sourceContent: current.content, timing: args.timing, recommendedDurationMs: args.recommended_duration_ms, notes: args.notes }
      if (!validDurationRecommendation(recommendation)) fail('production_duration_recommendation_invalid')
      production.durationRecommendation = structuredClone(recommendation)
      return []
    })
    if (args.action === 'accept_segment' || args.action === 'reject_segment') {
      return this.reviewVideo(sessionId, rootId, args.job_id, args.review_frame, this.revision(args), args.action === 'accept_segment' ? 'accepted' : 'rejected')
    }
    if (args.action === 'select_segment') {
      await this.mutate(sessionId, rootId, this.revision(args), (document, _root, production) => {
        const job = task(production, args.job_id)
        if (production.stage !== 'film' || job.kind !== 'video') fail('production_segment_unavailable')
        const node = document.nodes.find(node => node.id === job.nodeId)
        if (node?.locked || document.nodes.some(group => group.id === (node?.groupId ?? job.segmentGroupId) && group.locked)) fail('production_source_unavailable')
        if (production.selectedVideoJobId !== job.id) delete production.confirmation
        production.selectedVideoJobId = job.id
        delete job.generationPaused
        return []
      })
      return this.call(sessionId, { root_id: rootId, action: 'read' })
    }
    if (args.action === 'continue_segment') {
      await this.mutate(sessionId, rootId, this.revision(args), (document, root, production) => {
        requireCurrent(root, document)
        const paused = production.jobs.find(job => job.id === args.job_id && job.kind === 'video' && job.generationPaused)
        if (paused && productionExecution({ ...root, production }, document).active_video_job_id === paused.id) {
          delete paused.generationPaused
          delete production.confirmation
          return []
        }
        const videos = productionVideoOrder(production), index = videos.findIndex(job => job.id === args.job_id)
        const previous = videos[index], next = videos[index + 1]
        if (!previous || productionVideoDecision(production, previous, document.nodes) !== 'accepted' || !next) fail('production_next_segment_unavailable')
        const video = document.nodes.find(node => node.id === previous.nodeId)
        if (video?.locked || document.nodes.some(node => node.id === video?.groupId && node.locked)) fail('production_source_unavailable')
        previous.nextSegmentRequested = true
        production.selectedVideoJobId = next.id
        delete next.generationPaused
        delete production.confirmation
        return []
      })
      return this.call(sessionId, { root_id: rootId, action: 'read' })
    }
    if (args.action === 'preview_film') {
      const { document } = await this.canvas.get(sessionId), { root, production } = manifest(document, rootId)
      requireCurrent(root, document)
      if (this.revision(args) !== production.revision) fail('production_revision_conflict')
      const project = production.jobs.find(job => job.kind === 'project') ?? fail('production_project_unavailable')
      return this.compose(sessionId, rootId, project.id, production.revision)
    }
    if (args.action === 'prepare_confirmation') {
      if (!['duration', 'advance', 'video_settings', 'segment_start', 'image_review', 'payment'].includes(String(args.confirmation_kind))) fail('invalid_production_confirmation_kind')
      const current = await this.canvas.get(sessionId)
      const { root, production } = manifest(current.document, rootId)
      if (args.confirmation_kind === 'advance' && production.stage === 'storyboard' && production.stopAfter === 'storyboard' && !productionState(root, current.document).stale) fail('production_storyboard_button_required')
      if (args.confirmation_kind === 'segment_start') requireCurrent(root, current.document)
      const video = ['video_settings', 'segment_start'].includes(String(args.confirmation_kind)) ? await this.videoModel?.(sessionId, (args.confirmation_kind === 'segment_start' ? productionStartVideo(production, current.document.nodes)?.revisionSettings?.modelId : undefined) ?? production.videoSettings?.modelId) : undefined
      if (args.confirmation_kind === 'payment') await this.validateVideoModes(sessionId, production)
      if (args.confirmation_kind === 'payment') { this.validateVideoSettings(production); this.validatePlan(production, current.document); this.validateStart(production, current.document) }
      const fingerprint = confirmationFingerprint(root, current.document)
      const existing = production.confirmation
      const selectedVideo = args.confirmation_kind === 'video_settings' && args.video_mode === undefined && existing?.kind === 'video_settings' && existing.revision === production.revision && existing.fingerprint === fingerprint && existing.video?.choices.mode?.length === 1 && video?.model === existing.video.modelId && video.video_config?.modes.includes(existing.video.mode) ? existing.video : undefined
      const prepared = args.confirmation_kind === 'segment_start'
        ? segmentStartConfirmation({ ...root, production }, current.document, video ?? fail('production_video_capabilities_required'))
        : buildProductionConfirmation(root, current.document, args.confirmation_kind as ProductionConfirmation['kind'], video, args.video_mode ?? selectedVideo?.mode, Boolean(selectedVideo))
      if (existing) {
        const { id: _id, revision: _revision, fingerprint: _fingerprint, ...definition } = existing
        if (existing.revision === production.revision && existing.fingerprint === fingerprint && isDeepStrictEqual(definition, prepared)) return this.call(sessionId, { root_id: rootId, action: 'read' })
      }
      await this.mutate(sessionId, rootId, this.revision(args), (document, root, production) => {
        if (confirmationFingerprint(root, document) !== fingerprint) fail('production_confirmation_changed')
        if (prepared.kind === 'video_settings' && !prepared.questions.length) {
          const settings = productionVideoAnswers({ ...prepared, id: '', revision: 0, fingerprint: '' }, [])
          const parameters = { aspect_ratio: settings.aspectRatio, resolution: settings.resolution, generate_audio: settings.generateAudio }
          for (const [name, value] of Object.entries(parameters)) if (value !== undefined && !videoSettingChoices(video!.video_config!, settings.mode!, name, parameters).includes(value)) fail('production_video_parameter_combination_unsupported')
          production.videoSettings = settings
          delete production.confirmation
          for (const job of production.jobs) if (job.media && !job.submitted && job.status !== 'completed') delete job.approved
          return []
        }
        production.confirmation = { ...prepared, id: randomUUID(), revision: production.revision + 1, fingerprint: confirmationFingerprint(root, document) }
        return []
      })
      return this.call(sessionId, { root_id: rootId, action: 'read' })
    }
    if (args.action === 'prepare_revision') {
      const { document } = await this.canvas.get(sessionId), { root, production } = manifest(document, rootId)
      requireCurrent({ ...root, production: { ...production, selectedVideoJobId: String(args.job_id) } }, document)
      const plan = revisionPlan(production, args.job_id, args.revision_plan)
      const video = await this.videoModel?.(sessionId, plan.settings.modelId) ?? fail('production_video_capabilities_required')
      bindRevisionAudio(plan, video, record(args.revision_plan) && record(args.revision_plan.settings) && args.revision_plan.settings.generateAudio !== undefined)
      assertRevisionCapabilities(plan, video)
      const prepared = revisionConfirmation(production, document, plan), existing = production.confirmation
      if (existing?.kind === 'segment_revision' && existing.revision === production.revision && existing.fingerprint === confirmationFingerprint(root, document) && isDeepStrictEqual(existing.revisionPlan, plan) && isDeepStrictEqual(existing.revisionFrames, prepared.revisionFrames)) return this.call(sessionId, { root_id: rootId, action: 'read' })
      await this.mutate(sessionId, rootId, this.revision(args), (latest, latestRoot, current) => {
        requireCurrent({ ...latestRoot, production: { ...current, selectedVideoJobId: plan.targetJobId } }, latest)
        current.confirmation = { ...revisionConfirmation(current, latest, plan), id: randomUUID(), revision: current.revision + 1, fingerprint: confirmationFingerprint(latestRoot, latest) }
        return []
      })
      return this.call(sessionId, { root_id: rootId, action: 'read' })
    }
    if (args.action === 'answer_confirmation') {
      const { document } = await this.canvas.get(sessionId)
      const { production } = manifest(document, rootId)
      const pending = production.confirmation
      if (!pending || pending.id !== args.confirmation_id || pending.revision !== args.expected_revision) return fail('production_confirmation_changed')
      if (pending.revision !== production.revision || pending.fingerprint !== confirmationFingerprint(source(document, rootId), document)) return fail('production_confirmation_changed')
      if (!Array.isArray(args.answers)) return fail('invalid_production_answer')
      const answers = args.answers as Array<{ header: string; question: string; selected: string[]; custom?: boolean }>
      for (const question of pending.questions) {
        const answer = answers.find(value => record(value) && value.header === question.header && value.question === question.question)
        if (!answer || !Array.isArray(answer.selected) || answer.selected.length !== 1 || typeof answer.selected[0] !== 'string' || !answer.selected[0].trim()) fail('invalid_production_answer')
      }
      const firstQuestion = pending.questions[0]!, answer = answers.find(answer => answer.header === firstQuestion.header && answer.question === firstQuestion.question)!
      const selected = answer.selected[0]!
      // “其它”是反馈，不代表采用或付费授权，即使自由输入恰好与按钮文案相同。
      const custom = answer.custom === true || !firstQuestion.options.some(option => option.label === selected)
      if (pending.kind === 'segment_revision') {
        if (custom || selected !== firstQuestion.options[0]!.label) return this.mutate(sessionId, rootId, pending.revision, () => [], pending)
        const plan = pending.revisionPlan!, video = await this.videoModel?.(sessionId, plan.settings.modelId) ?? fail('production_video_capabilities_required')
        assertRevisionCapabilities(plan, video)
        const inputs = revisionFrameInputs(production, document, plan)
        if (!isDeepStrictEqual(inputs, pending.revisionFrames)) return fail('production_confirmation_changed')
        const received = args.revision_frames
        if (!Array.isArray(received) || received.length !== inputs.length) return fail('production_revision_frame_required')
        const frameNodes: Array<{ side: 'first' | 'last'; node: import('@monkeyai/protocol').ImageCanvasNode }> = []
        for (const input of inputs) {
          const supplied = received.find(frame => record(frame) && frame.side === input.side)
          if (!record(supplied) || !sameProductionRevisionFrame(input, supplied.frame as ProductionRevisionFrameInput) || typeof supplied.data_url !== 'string') return fail('production_revision_frame_required')
          const image = await this.canvas.saveVideoReviewFrame(sessionId, supplied.data_url, 'in')
          frameNodes.push({ side: input.side, node: { id: randomUUID(), type: 'image', source: image.source, title: `${plan.targetJobId} 修订${input.side === 'first' ? '首' : '尾'}帧 · 实际入点`, x: 0, y: 0, width: 320, height: 320 * image.height / image.width, zIndex: document.nodes.length + frameNodes.length } })
        }
        const rawImages = (['first', 'last'] as const).filter(side => plan[side].kind === 'new_image').map(side => ({ id: randomUUID(), kind: 'image', title: `修订${side === 'first' ? '首' : '尾'}帧`, dependsOn: [], imageRole: 'keyframe', media: { kind: 'image', prompt: plan[side].prompt } }))
        const bound = await this.bindPlanMedia(sessionId, rawImages, production)
        const images: Partial<Record<'first' | 'last', ProductionJob>> = {}
        for (const [index, side] of (['first', 'last'] as const).filter(side => plan[side].kind === 'new_image').entries()) images[side] = { ...(bound[index] as Record<string, unknown>), nodeId: randomUUID(), status: 'pending' } as ProductionJob
        await this.mutate(sessionId, rootId, pending.revision, (latest, latestRoot, current) => {
          requireCurrent({ ...latestRoot, production: { ...current, selectedVideoJobId: plan.targetJobId } }, latest)
          if (!isDeepStrictEqual(revisionFrameInputs(current, latest, plan), inputs)) fail('production_confirmation_changed')
          applyRevision(current, latest, plan, Object.fromEntries(frameNodes.map(frame => [frame.side, { nodeId: frame.node.id }])), images, inputs)
          const target = current.jobs.find(job => job.id === plan.targetJobId)!
          const nodes = frameNodes.map(({ node }) => ({ ...node, ...placementNear(latest, latestRoot, { width: node.width, height: node.height }, undefined), title: `${target.title} · ${node.title}`.slice(0, 200) }))
          const group = nodes.length ? planStoryGroup({ ...latest, nodes: [...latest.nodes, ...nodes] }, { ...this.segmentGroup(latest, current, target), node_ids: nodes.map(node => node.id) }, target.segmentGroupId).operation : undefined
          return [...nodes.map(node => ({ type: 'node.create' as const, node })), ...(group ? group.type === 'node.batch' ? group.operations : [group] : [])]
        }, pending)
        return this.call(sessionId, { root_id: rootId, action: 'read' })
      }
      if (pending.kind === 'segment_start') {
        const video = await this.videoModel?.(sessionId, pending.video?.modelId ?? production.videoSettings?.modelId) ?? fail('production_video_capabilities_required')
        const current = segmentStartConfirmation({ ...source(document, rootId), production }, document, video)
        if (!isDeepStrictEqual(current.video, pending.video)) fail('production_video_capabilities_changed')
        if (!isDeepStrictEqual(current.questions, pending.questions) || !isDeepStrictEqual(current.jobIds, pending.jobIds)) fail('production_segment_start_changed')
        const index = custom ? -1 : firstQuestion.options.findIndex(option => option.label === selected)
        const method = Object.keys(pending.video!.choices)[index] as 'new_image' | 'previous_tail' | 'text' | undefined
        const protectedNodes = new Set((await this.generations.list(sessionId, document)).filter(item => item.status === 'running' || item.resumable || /^media_(?:video_)?generation_unknown(?::|$)/.test(item.error ?? '')).map(item => item.request.nodeId))
        const option = segmentStartOptions({ ...source(document, rootId), production }, document, video).options[index]
        if (option?.generationJobIds?.length) {
          const candidate = structuredClone(production)
          applySegmentStart(candidate, document, task(candidate, pending.jobIds?.[0]), option, protectedNodes)
          await this.validateVideoModes(sessionId, candidate)
        }
        const blankImageSource = option?.generationJobIds?.length ? await this.canvas.prepareBlankImageSource(sessionId) : ''
        return this.mutate(sessionId, rootId, pending.revision, (document, root, production) => {
          requireCurrent(root, document)
          const job = task(production, pending.jobIds?.[0])
          applySegmentStart(production, document, job, { method: method ?? 'paused', mode: method ? pending.video!.choices[method]![0] as NonNullable<ProductionJob['startChoice']>['mode'] : pending.video!.mode }, protectedNodes)
          return option?.generationJobIds?.length ? this.approveJobs(document, root, production, option.generationJobIds, blankImageSource) : []
        }, pending)
      }
      if (pending.kind === 'duration') {
        if (selected === '暂不确认') return this.mutate(sessionId, rootId, pending.revision, () => [], pending)
        const duration = productionDurationAnswer(selected)
        if (duration === undefined) return fail('production_duration_answer_invalid:请输入大于0且不超过86400秒的时长，例如90秒或1分30秒。')
        return this.call(sessionId, { root_id: rootId, action: 'set_duration', expected_revision: pending.revision, target_duration_ms: duration }, true, progress, pending)
      }
      if (pending.kind !== 'video_settings') {
        const adoptingOnly = !custom && pending.kind === 'image_review' && selected === '只采用，暂不生成'
        if ((custom || selected !== firstQuestion.options[0]!.label) && !adoptingOnly) return this.mutate(sessionId, rootId, pending.revision, (document, _root, production) => {
          if (pending.kind === 'image_review' && (custom || selected !== '暂不确认')) {
            const rejected = new Set(pending.jobIds)
            for (const id of rejected) {
              const job = task(production, id), node = productionOutput(job, document.nodes)
              if (node?.type === 'image') { job.rejectedSource = node.source; delete job.reviewedSource }
            }
            let changed = true
            while (changed) {
              changed = false
              for (const job of production.jobs) {
                const refs = job.media?.kind === 'image' ? job.media.reference ? [job.media.reference] : [] : job.media?.references ?? []
                const dependsOnRejected = job.dependsOn.some(id => rejected.has(id)) || refs.some(ref => ref.jobId ? rejected.has(ref.jobId) : production.jobs.some(image => image.nodeId === ref.nodeId && rejected.has(image.id)))
                if (!rejected.has(job.id) && dependsOnRejected) { rejected.add(job.id); changed = true }
              }
            }
            for (const job of production.jobs) if (rejected.has(job.id) && !job.submitted && job.status !== 'completed') delete job.approved
          }
          return []
        }, pending)
      }
      if (pending.kind === 'video_settings') {
        const current = await this.videoModel?.(sessionId)
        if (!current?.video_config || current.model !== pending.video?.modelId || !current.video_config.modes.includes(pending.video.mode)) return fail('production_video_capabilities_changed')
        const prepared = buildProductionConfirmation(source(document, rootId), document, 'video_settings', current, pending.video.mode, pending.video.choices.mode?.length === 1)
        if (!isDeepStrictEqual(prepared.questions, pending.questions) || !isDeepStrictEqual(prepared.video, pending.video)) fail('production_video_capabilities_changed')
        const strategyOnly = !pending.video.choices.aspect_ratio && Boolean(pending.video.choices.mode?.length)
        const parametersQuestion = strategyOnly ? buildProductionConfirmation(source(document, rootId), document, 'video_settings', current, productionVideoModeAnswer(pending, answers), true) : undefined
        if (parametersQuestion?.questions.length) {
          await this.mutate(sessionId, rootId, pending.revision, (document, root, production) => {
            production.confirmation = { ...parametersQuestion, id: randomUUID(), revision: production.revision + 1, fingerprint: confirmationFingerprint(root, document) }
            return []
          }, pending)
          return this.call(sessionId, { root_id: rootId, action: 'read' })
        }
        const settings = productionVideoAnswers(parametersQuestion ? { ...pending, ...parametersQuestion } : pending, strategyOnly ? [] : answers)
        const parameters = { aspect_ratio: settings.aspectRatio, resolution: settings.resolution, generate_audio: settings.generateAudio }
        for (const [name, value] of Object.entries(parameters)) if (value !== undefined && !videoSettingChoices(current.video_config, settings.mode!, name, parameters).includes(value)) fail('production_video_parameter_combination_unsupported')
        return this.mutate(sessionId, rootId, pending.revision, (_document, _root, production) => {
          if (production.videoSettings && production.jobs.some(job => job.submitted) && (production.jobs.some(job => job.kind === 'video' && job.submitted) || !isDeepStrictEqual({ ...production.videoSettings, mode: undefined, endFrameControl: undefined }, { ...settings, mode: undefined, endFrameControl: undefined }))) fail('production_video_settings_frozen')
          production.videoSettings = settings
          for (const job of production.jobs) if (job.media && !job.submitted && job.status !== 'completed') delete job.approved
          return []
        }, pending)
      }
      if (pending.kind === 'image_review') {
        const generating = selected === pending.questions[0]!.options[0]!.label && Boolean(pending.generationJobIds?.length)
        if (generating) await this.validateVideoModes(sessionId, production)
        const blankImageSource = generating ? await this.canvas.prepareBlankImageSource(sessionId) : ''
        return this.mutate(sessionId, rootId, pending.revision, (document, root, production) => {
        for (const id of pending.jobIds ?? []) {
          const job = task(production, id), node = productionOutput(job, document.nodes)
          if (node?.type !== 'image' || !node.source) fail('production_confirmation_changed')
          job.reviewedSource = node.source; delete job.rejectedSource
        }
        if (selected === '只采用，暂不生成') for (const id of pending.generationJobIds ?? []) task(production, id).generationPaused = true
        return generating ? this.approveJobs(document, root, production, pending.generationJobIds!, blankImageSource) : []
      }, pending)
      }
      return this.call(sessionId, { root_id: rootId, action: pending.kind === 'advance' ? 'advance' : 'approve', expected_revision: pending.revision, ...(pending.jobIds ? { job_ids: pending.jobIds } : {}) }, true, progress, pending)
    }
    if (args.action === 'read') {
      const { document } = await this.canvas.get(sessionId)
      const { root, production } = manifest(document, rootId)
      const tasks = await this.generations.list(sessionId, document)
      const { jobs: _jobs, payment, ...state } = productionState(root, document)
      const recommendation = state.timing.recommendation
      const needsDuration = production.targetDurationMs === undefined && !recommendation.required && (!recommendation.provisional || production.stage === 'film')
      const recommendAction = recommendation.required ? { tool: 'canvas_production', arguments: { root_id: rootId, action: 'recommend_duration', expected_revision: production.revision }, source_node_id: recommendation.sourceNodeId, required_arguments: ['expected_source_content', 'timing', 'recommended_duration_ms', 'notes'], note: '从document.nodes按source_node_id读取当前完整正文，作为expected_source_content；该ID是提示元数据，不传给工具。独立于目标片长按对白、动作、停顿、反应和交接估时；顺序事件累加，真实并行才重叠。补齐timing、recommended_duration_ms及notes后调用，不可发空预算、按字数除语速或从分镜合计反推。推荐值不得短于内容时间线，不能把推荐写成用户已确认；估时及依据为内部工序，不在聊天逐项播报。来源暂估后先写完整剧本，不询问片长；已有可行用户目标则沿用。' } : undefined
      const derived = productionExecution(root, document)
      const blockedTasks = [...derived.blocked_job_ids, ...derived.resume_job_ids].flatMap(id => {
        const job = task(production, id)
        const saved = tasks.find(item => item.request.nodeId === job.nodeId)
        return derived.blocked_job_ids.includes(id) || saved && !saved.resumable ? [{ job_id: id, error: saved?.error ?? job.error, provider_task: saved?.providerTask }] : []
      })
      const execution = { ...derived, resume_job_ids: derived.resume_job_ids.filter(id => !blockedTasks.some(item => item.job_id === id)) }
      const planIssues = productionGenerationIssues(production, document)
      const runJobId = execution.resume_job_ids[0] ?? (!planIssues.length ? execution.run_job_ids[0] : undefined)
      let nextAction: Record<string, unknown> | undefined = runJobId ? { tool: 'canvas_production', arguments: { root_id: rootId, action: 'run', job_id: runJobId } } : undefined
      const repairState = state.stale && timingRepairState(root, document)
      const repairable = !state.stale || repairState && !productionState(repairState.root, document).stale
      const timingIssue = production.stage !== 'film' && repairable ? state.timing.issues.find(issue => issue.jobId) : undefined
      const timingJob = timingIssue ? production.jobs.find(job => job.id === timingIssue.jobId) : undefined
      const timingNode = timingJob ? document.nodes.find(node => node.id === timingJob.nodeId) : undefined
      const timingRepair = timingIssue && timingJob && timingNode?.type === 'text' ? {
        job_id: timingJob.id, action: timingIssue.code.startsWith('production_timing_review_') ? 'review_timing' : production.stage === 'film' ? 'repair_timing' : 'write', expected_revision: production.revision, expected_content: timingNode.content,
        then: 'read 后第二遍 review_timing；必须给真实完整的 timing.events，不用占位预算或改短镜长，逐镜处理后再读下一项。',
      } : undefined
      if (!nextAction && timingRepair && production.stage === 'storyboard') nextAction = {
        tool: 'canvas_production', arguments: { root_id: rootId, action: timingRepair.action, job_id: timingRepair.job_id, expected_revision: production.revision },
        source_node_id: timingNode!.id,
        required_arguments: timingRepair.action === 'review_timing' ? ['expected_content', 'passed', 'notes', 'timing'] : ['content', 'expected_source_content', 'timing'],
        note: '这是Agent应继续完成的内部逐镜复核，不是等待用户选择。读取document.nodes中该文稿完整正文；review_timing以其作为expected_content，第二遍逐句核算完整起势、原文对白、动作、停顿、反应和交接，检查无理由碎镜并在notes说明保留切点的依据；事件区间并集须覆盖镜长，不把并行动作重复计时或只加长秒数留空。所属候选生成段另规划两端合计默认2秒、有依据才增至4秒的剪辑余量，逐端写原动作准备/自然延续/已有反应及依据，不新增剧情或静止填充，不重复计入成片，不自动改已有请求。若需write，保留叙事并从script读取expected_source_content。不得默认批量通过、删词或改短镜长；有实质内容/时长冲突才同轮调用AskUserQuestion。执行后read处理下一镜，复核全部完成后按read继续；recovery.storyboard_complete存在时本次分镜生成结束，等待分镜组上的生成视频按钮，不签发统一推进问答，不能以正文“继续吗”代替按钮。',
      }
      let confirmationKind: ProductionConfirmation['kind'] | undefined
      if (!state.stale && execution.review_image_job_ids.length) confirmationKind = 'image_review'
      else if (!execution.resume_job_ids.length && !execution.reconcile_job_ids.length) {
        if (needsDuration) confirmationKind = 'duration'
        else if (production.stage === 'film' && (!this.hasVideoSettings(production)) && !state.stale) confirmationKind = 'video_settings'
        else if ((state.ready && production.stage !== 'film' && production.stopAfter !== production.stage || state.stale) && !timingRepair) confirmationKind = 'advance'
        else if (!state.stale && this.hasVideoSettings(production) && execution.start_choice_required) confirmationKind = 'segment_start'
        else if (!nextAction && !planIssues.length && payment && !execution.start_choice_paused && !execution.start_plan_required && !execution.blocked_job_ids.length && !execution.rejected_image_job_ids.length && !execution.rejected_video_job_ids.length) confirmationKind = 'payment'
      }
      if (confirmationKind) {
        const pending = production.confirmation
        const scope = confirmationKind === 'payment' ? execution.pending_approval_job_ids : confirmationKind === 'image_review' ? execution.review_image_job_ids : undefined
        let currentQuestions = confirmationKind === 'payment' || confirmationKind === 'image_review' ? buildProductionConfirmation(root, document, confirmationKind).questions : undefined
        let currentVideo: ReturnType<typeof buildProductionConfirmation>['video']
        if (confirmationKind === 'video_settings' && pending?.kind === 'video_settings') {
          // 与 prepare_confirmation 取同一个模型来源：会话当前选中的视频模型优先，切换模型后旧题必须重签。
          const video = await this.videoModel?.(sessionId, production.videoSettings?.modelId)
          // 能力缺失或当前目录已无法组出参数时按“已变化”处理，回到 prepare_confirmation 重新签发，而不是让读取本身失败。
          const prepared = video?.video_config ? (() => { try { return buildProductionConfirmation(root, document, 'video_settings', video, pending.video?.mode, pending.video?.choices.mode?.length === 1) } catch { return undefined } })() : undefined
          currentQuestions = prepared?.questions ?? []
          currentVideo = prepared?.video
        }
        nextAction = (!currentQuestions || isDeepStrictEqual(pending?.questions, currentQuestions)) && (confirmationKind !== 'video_settings' || isDeepStrictEqual(pending?.video, currentVideo)) && (!scope || isDeepStrictEqual(pending?.jobIds, scope)) && pending?.kind === confirmationKind && pending.revision === production.revision && pending.fingerprint === confirmationFingerprint(root, document)
          ? { tool: 'AskUserQuestion', arguments: { questions: pending.questions }, note: '在同一轮等待真实用户回答；界面先保存确认再返回，回答后read继续。跳过、拒绝或要求修改时暂停依赖动作，不重复提问。' }
          : { tool: 'canvas_production', arguments: { root_id: rootId, action: 'prepare_confirmation', confirmation_kind: confirmationKind, expected_revision: production.revision } }
      }
      const strategyIssues = execution.continuity_issues.filter(issue => ['production_video_mode_mismatch', 'production_actual_tail_required'].includes(issue.code))
      const missingProject = planIssues.some(issue => issue.field === 'jobs.project') && !production.jobs.some(job => job.kind === 'project')
      const repair = !nextAction && !state.stale && production.stage === 'film' && production.videoSettings?.mode && (strategyIssues.length || missingProject) ? repairProductionVideoStrategy(production, document, new Set(tasks.map(item => item.request.nodeId))) : undefined
      if (repair && !isDeepStrictEqual(repair.production, production)) nextAction = {
        tool: 'canvas_production', arguments: { root_id: rootId, action: 'repair_video_strategy', expected_revision: production.revision },
        note: '执行Host确定性恢复，不自行重抄或猜测清单：保留已接单任务、镜头成员、装配任务与真实产物；连续动作改用前段实际剪辑尾帧tailOfJobId，绝不能改成继承前镜首帧。Host移出无引用的未提交尾帧任务并补齐机械装配依赖，返回剩余具体缺口；完成后read，不通过放宽校验反复尝试封口。',
      }
      if (!nextAction && !state.stale && production.stage === 'film' && planIssues.length) nextAction = {
        tool: 'canvas_production', arguments: { root_id: rootId, action: 'plan', expected_revision: production.revision }, required_arguments: ['jobs', 'sealed'],
        note: '依据recovery.plan_repair.issues中的field/jobId/missing_ids只补真实缺口；不猜缺project，不把前镜首帧当实际尾帧，不重建整片或改动已接单任务。仅缺装配元数据时优先repair_video_strategy；缺视频正文、镜头映射或导演状态须按现有脚本补齐再封口。',
      }
      if (!nextAction && !state.stale && production.stage === 'film' && execution.continuity_issues.length) nextAction = {
        tool: 'canvas_production', arguments: { root_id: rootId, action: 'plan', expected_revision: production.revision }, required_arguments: ['jobs', 'sealed'],
        note: 'Host已无法机械修复此导演/参考缺口；严格依据recovery.continuity_repair.issues补齐对应job，不重写整片或偷改镜头时长。不得把前段首帧当实际尾帧，实际输出与计划冲突时保留产物并说明真正需要用户决策的冲突。',
      }
      if (!state.stale && execution.start_plan_required && !execution.resume_job_ids.length) nextAction = { tool: 'canvas_production', arguments: { root_id: rootId, action: 'plan', expected_revision: production.revision }, required_arguments: ['jobs', 'sealed'], note: '按当前视频已确认的startChoice准备本段计划：new_image须登记本段keyframe生图任务并挂载为首帧，同场从前段已确认实际尾帧派生；first_last_to_video还须另行登记并挂载本段计划尾帧，上段实际尾帧只能替代本段首帧，不能省略本段尾帧。保留旧素材和已接单任务；变更后重新确认生成内容。不得让用户退回剧本，也不能把缺首帧方案解释成不能修改。' }
      if (execution.start_choice_paused && !execution.resume_job_ids.length) nextAction = undefined
      if (production.jobs.some(job => job.id === execution.active_video_job_id && job.generationPaused) && !execution.resume_job_ids.length) nextAction = undefined
      if (recommendAction && !state.stale && !execution.resume_job_ids.length && !execution.reconcile_job_ids.length) nextAction = recommendAction
      if (!nextAction && production.stage === 'script' && recommendation.provisional) nextAction = {
        tool: 'canvas_production', arguments: { root_id: rootId, action: 'write', job_id: 'script', expected_revision: production.revision },
        source_node_id: rootId, required_arguments: ['content', 'expected_source_content'],
        note: '来源初估仅用于内部规划，不询问片长、不把暂估写成已确认目标。读取完整来源并写出完整可拍剧本；保存后read，按完整剧本估时再确认一次片长。',
      }
      const pendingStart = production.confirmation
      if (!state.stale && pendingStart?.kind === 'segment_start' && pendingStart.jobIds?.[0] === execution.start_choice_job_id) {
        let current: ReturnType<typeof segmentStartConfirmation> | undefined
        if (pendingStart.revision === production.revision && pendingStart.fingerprint === confirmationFingerprint(root, document)) {
          const video = await this.videoModel?.(sessionId, pendingStart.video?.modelId ?? production.videoSettings?.modelId)
          if (video?.video_config) {
            try { current = segmentStartConfirmation(root, document, video) }
            catch (error) { if (!(error instanceof Error) || !/^production_(?:segment_start_(?:unavailable|unsupported)|previous_tail_unavailable)$/.test(error.message)) throw error }
          }
        }
        const unchanged = current && isDeepStrictEqual(current.questions, pendingStart.questions) && isDeepStrictEqual(current.video, pendingStart.video) && isDeepStrictEqual(current.jobIds, pendingStart.jobIds)
        nextAction = unchanged
          ? { tool: 'AskUserQuestion', arguments: { questions: pendingStart.questions }, note: '先展示本次签发的起始方式问题并等待真实回答；改选、暂停恢复和补齐首帧前的重新选择都不能被旧授权、验收或计划修复覆盖。' }
          : { tool: 'canvas_production', arguments: { root_id: rootId, action: 'prepare_confirmation', confirmation_kind: 'segment_start', expected_revision: production.revision }, note: '起始选项、待生成内容或模型支持范围已更新，先重新签发当前真实选项；不要重复展示旧问题，也不沿用旧回答授权。' }
      }
      const mediaModels = (await this.models()).filter(model => model.ready && (model.kind === 'image' || model.kind === 'video'))
      const pendingRevision = production.confirmation
      if (pendingRevision?.kind === 'segment_revision') nextAction = pendingRevision.revision === production.revision && pendingRevision.fingerprint === confirmationFingerprint(root, document)
        ? { tool: 'AskUserQuestion', arguments: { questions: pendingRevision.questions }, note: '展示原始修订方案与实际首尾来源，再由用户决定；不是生成授权。' }
        : { tool: 'canvas_production', arguments: { root_id: rootId, action: 'prepare_revision', job_id: pendingRevision.revisionPlan!.targetJobId, revision_plan: pendingRevision.revisionPlan, expected_revision: production.revision } }
      // 片段验收和下一段启动是卡片上的独立业务动作，不再让 Agent 用问答推进。
      const selectedVideo = production.jobs.find(job => job.id === execution.active_video_job_id)
      const cardBoundary = !state.stale && production.stage === 'film' && (selectedVideo?.status === 'completed' && productionOutput(selectedVideo, document.nodes) || !execution.active_video_job_id && production.jobs.some(job => job.kind === 'video'))
      if (cardBoundary && !execution.resume_job_ids.length && pendingRevision?.kind !== 'segment_revision') nextAction = undefined
      const recorded = [...new Map([...(production.revisions ?? []).flatMap(revision => revision.baseJobs), ...production.jobs].map(job => [job.nodeId, job])).values()]
      const historyTasks = recorded.filter(job => !production.jobs.some(current => current.nodeId === job.nodeId && !current.retired) && job.submitted && job.status !== 'completed').map(job => ({ job_id: job.id, node_id: job.nodeId, action: 'resume_version', note: '仅查询该旧版本原任务；不授权、新提交或替换当前版本。' }))
      const settings = production.videoSettings
      const grouping = production.stage === 'film' && settings?.mode && !production.jobs.some(job => job.kind === 'video') ? {
        mode: settings.mode,
        duration_choices_seconds: productionVideoDurationOptions(mediaModels.find(model => model.kind === 'video' && model.id === settings.modelId)?.video_config, settings.mode, { aspect_ratio: settings.aspectRatio, resolution: settings.resolution, generate_audio: settings.generateAudio }),
        note: '首次视频规划先核算完整成员镜长与两端剪辑余量，再匹配合法时长档位，仅尝试合并相邻同场且状态连续的短镜；不预设每组镜数，不强行塞满或默认一镜一任务。每段只写一份完整执行正文，用members保留逐镜真实区间，不改已确认分镜。duration_choices_seconds未提供表示目录缺少所需能力，按已确认型号定向核对video_config，不猜默认；空数组表示当前模式/分辨率/参数没有合法档位，先解决冲突，不静默换配置。已有视频清单只定向修复，不重新编组已授权或已接单任务。',
      } : undefined
      const storyboardGroups = document.nodes.filter(node => node.type === 'group' && !node.hidden && productionStoryboardRoot(document, node.id)?.id === rootId)
      const unlockedStoryboardGroups = storyboardGroups.filter(group => !group.locked && !document.nodes.some(member => member.groupId === group.id && member.locked))
      const activity = this.canvas.activity.tasks(sessionId)
      const availableStoryboardGroups = unlockedStoryboardGroups.filter(group => !activity.some(task => task.nodeId === group.id || document.nodes.some(member => member.groupId === group.id && member.id === task.nodeId)))
      const videoBlockReason = productionVideoBlockReason(root, document)
        ?? (storyboardGroups.length === 0 ? '没有可用的分镜组入口，请先按真实制作归属收纳分镜'
          : !unlockedStoryboardGroups.length ? '分镜组或组内分镜已锁定，请先解锁'
            : !availableStoryboardGroups.length ? '分镜组正在处理，请等待完成'
              : nextAction ? '仍有制作步骤或用户问题待处理，请先按 next_action 完成' : undefined)
      const storyboardVideoEntry = production.stage === 'storyboard' && production.stopAfter === 'storyboard' ? {
        ready: !videoBlockReason, blocked_reason: videoBlockReason,
        group_ids: availableStoryboardGroups.map(group => group.id),
        note: 'ready=true 只表示分镜和入口已就绪；先结束 Workflow 和本轮执行，再提示用户点击生成视频。ready=false 时继续内部工序或说明 blocked_reason，不得声称按钮可点击；不绕过校验、自动解锁或新建付费任务。',
      } : undefined
      // 授权摘要置前，不让长文稿/生成提示词挤掉真正决定是否执行的信息。
      return {
        root_id: rootId, revision: production.revision,
        execution, next_action: nextAction,
        recovery: {
          storyboard_video_entry: storyboardVideoEntry,
          storyboard_complete: storyboardVideoEntry?.ready ? { root_id: rootId, group_ids: storyboardVideoEntry.group_ids, location: '分镜分组上的“生成视频”按钮', note: '本次分镜生成已完成，停止执行并保留当前画布。不要签发分镜推进问答、自动进入成片或生成媒体；结束 Workflow 和本轮执行，提示“分镜已就绪，本轮执行结束后可点击生成视频”，不在运行中声称按钮已经可点。' } : undefined,
          user_action: needsDuration ? { action: 'confirm_target_duration', root_id: rootId, title: root.title, tool: 'canvas_production', arguments: { root_id: rootId, action: 'prepare_confirmation', confirmation_kind: 'duration', expected_revision: production.revision }, location: '现有 AskUserQuestion 问答', note: '按返回的questions原样调用AskUserQuestion并等待；系统保存实际用户回答后自动继续，不需要制作面板或再点开始。'  } : undefined,
          duration_recommendation: recommendAction,
          duration_conflict: !recommendation.provisional && recommendation.targetTooShort ? { target_duration_ms: production.targetDurationMs, content_duration_ms: recommendation.contentDurationMs, recommended_duration_ms: recommendation.recommendation!.recommendedDurationMs, note: '当前内容放不下；可用prepare_confirmation(duration)让用户确认推荐片长，或先让用户明确内容取舍。用户刚选择自定义短片长或暂缓后暂停，不循环重问、不自动删改剧情；改稿后重新估时。' } : undefined,
          timing_repair: timingRepair,
          plan_repair: planIssues.length ? { issues: planIssues, note: '这是实际保存清单的逐项缺口，缺成片装配、缺视频或缺媒体请求分别报告；不能根据“计划不完整”猜测。' } : undefined,
          video_grouping: grouping,
          video_revision: { current: production.revisions?.at(-1), archived_tasks: historyTasks, note: '任何片段可prepare_revision(job_id,revision_plan)，Host签发范围/首尾/配置确认；UI保存后才建立新版本，保留旧节点与旧工程。只需补齐所选片段完整执行正文，再确认生成与验收，不等待其他片段或整片封口。旧请求仅按node_id执行resume_version查询原ID。只改视频制作，不改变已采用分镜正文/对白/镜长。' },
          video_strategy_repair: strategyIssues.length || missingProject ? { action: 'repair_video_strategy', expected_revision: production.revision, mode: production.videoSettings?.mode, issues: strategyIssues, note: '先调用Host原子恢复，不让Agent手动重写清单。连续动作使用前段实际剪辑尾帧的tailOfJobId，不继承前段首帧代替；保留已接单请求、镜头/剪辑区间及已有装配任务，只清理无引用未提交占位任务。恢复后read，再按剩余结构化缺口处理，不能反复猜测封口。' } : undefined,
          continuity_warnings: execution.continuity_warnings,
          continuity_repair: execution.continuity_issues.length ? { issues: execution.continuity_issues, action: 'plan', note: '保留已接单任务与成功素材；仅修订尚未提交的视频及必要首帧，先sealed=false登记完整依赖后再封口，变更项须重新说明和确认生成内容，不得自动重生成旧视频。' } : undefined,
          segment_card: cardBoundary ? { review_job_id: execution.review_video_job_ids[0], next_job_id: execution.next_video_job_id, preview_ready: production.jobs.filter(job => job.kind === 'video').every(job => productionVideoDecision(production, job, document.nodes) === 'accepted'), note: '结束本轮执行，等待用户操作片段分组卡片。待验收时点击确认此片段；验收后另点生成下一段，最后一段确认后点击预览整片。不得用AskUserQuestion或聊天代替卡片，不自动准备下段图片、提交下段或装配整片。' } : undefined,
          video_review: { pending_job_ids: execution.review_video_job_ids, rejected_job_ids: execution.rejected_video_job_ids, note: '视频生成后停止，等待片段分组卡片验收；可信UI取实际剪辑尾帧并保存，确认不自动开始下一段。拒绝保留原片，用plan的retry_rejected登记该任务重拍，旧任务/产物归档且新生成另行授权。不得自动沿用未验收的计划尾帧。' },
          segment_start: { job_id: execution.start_choice_job_id, required: execution.start_choice_required, paused: execution.start_choice_paused, plan_required: execution.start_plan_required, note: '每段准备图片或生成视频前先prepare_confirmation(segment_start)并原生问答；按推荐仅对本段有效，不代替生成授权和结果验收。暂不决定就暂停，不反复提问；用户明确恢复或改选时重新签发本段起始方式。图片验收需要修改时保留旧图，新建修订任务并改绑尚未提交的视频，重新确认修改后的生成内容。' },
          reconcile_job_ids: execution.reconcile_job_ids,
          blocked_tasks: blockedTasks,
          note: '先恢复已接单任务；时长缺失和旧分镜元数据走补录而非 advance 回退。unknown 只表示结果不明，不是失败/报废或一分钟冷却证据；每次用户继续最多查询原任务一次，仍未知就报告任务ID并停止，不能 sleep 试探、改模型重登记或让用户重复确认生成内容。blocked_tasks 是原持久记录明确不可恢复的任务，不重复 run；缺参/能力问题修正具体方案，余额/权限问题先解决外部阻塞，没有实际任务ID就不能声称已在生成。',
        },
        state: { stage: production.stage, sealed: production.sealed, ...state, payment_required: payment },
        agent_plan: { root_id: rootId, entries: productionPlanEntries(root, document), instruction: '使用 TaskList 按 entries.content 精确匹配 subject，再 TaskGet 核对 metadata.production_root_id/stage（TaskList 不含 metadata，不能直接按它过滤）；缺失时 TaskCreate，已有时 TaskUpdate，不重复建计划。subject 使用 entries.content、description 使用 entries.description，metadata 原样保留；新建后也立即 TaskUpdate 按真实 entries.status 同步，标记 Plan 完成不等于完成文稿、媒体或生成确认。' },
        authorization_note: 'payment_required 表示是否还有任务需要确认生成内容，不是是否已授权；false 不能解读为未授权。approved_job_ids 已获界面授权；run_job_ids 可直接执行，resume_job_ids 恢复原任务，均无需再次确认。blocked_reason 非空时先处理计划或来源阻塞，不把阻塞说成未授权。否则先执行 next_action，完成后 read 继续；只有封口清单中的 pending_approval_job_ids 中确实需要新授权的任务才提示确认生成内容，说明要生成的图片或视频及参数，不展示积分估算或要求费用确认；依赖待完成不是未获生成确认。',
        media_models: mediaModels.map(model => ({ id: model.id, name: model.display_name, kind: model.kind, image_config: model.image_config, video_config: model.video_config })),
        document, production, generation_tasks: tasks.filter(item => recorded.some(job => job.nodeId === item.request.nodeId)),
        unassigned_generation_tasks: tasks.filter(item => !recorded.some(job => job.nodeId === item.request.nodeId)),

      }
    }
    if (args.action === 'advance') return this.mutate(sessionId, rootId, this.revision(args), (document, root, production) => {
      const state = productionState(root, document)
      if (production.stage === 'storyboard' && production.stopAfter === 'storyboard' && !state.stale) {
        if (confirmation) fail('production_storyboard_button_required')
        if (!state.ready) fail('production_storyboard_not_ready')
      }
      if (state.stale && production.jobs.some(job => this.canvas.activity.tasks(sessionId).some(item => item.nodeId === job.nodeId))) fail('production_media_in_progress')
      if (state.stale === 'script') {
        production.jobs = production.jobs.filter(job => job.kind === 'script')
        production.stage = 'script'; production.sealed = true
        delete production.selectedVideoJobId
      } else if (state.stale === 'storyboard') {
        const repair = timingRepairState(root, document)
        if (repair?.changed && !productionState(repair.root, document).stale) fail('production_timing_repair_required')
        production.jobs = production.jobs.filter(job => productionStage(job.kind) !== 'film')
        production.stage = 'storyboard'; production.sealed = true
        delete production.selectedVideoJobId
        delete production.storyboardSnapshots
        return []
      } else {
        this.assertTiming(state.timing.issues)
        if (!state.ready) return []
      }
      if (production.stage === 'script') {
        const script = scriptNode(document, production)
        production.scriptSnapshot = script.content
        production.jobs.push(
          { id: 'assets', kind: 'assets', title: '视觉设定', nodeId: randomUUID(), status: 'pending', dependsOn: ['script'] },
          { id: 'plan', kind: 'plan', title: '整片制作计划', nodeId: randomUUID(), status: 'pending', dependsOn: ['assets'] },
        )
        production.stage = 'storyboard'; production.sealed = false
      } else if (production.stage === 'storyboard') {
        this.assertTiming(productionTimingState(production, document.nodes).issues)
        production.storyboardSnapshots = production.jobs.filter(job => productionStage(job.kind) === 'storyboard').map(job => ({ nodeId: job.nodeId, content: source(document, job.nodeId).content }))
        production.stage = 'film'; production.sealed = false
        delete production.stopAfter
        const firstShot = production.jobs.filter(job => job.kind === 'storyboard').sort((a, b) => (a.order ?? 0) - (b.order ?? 0))[0]
        const group = planStoryGroup(document, { source_node_id: scriptNode(document, production).id, kind: 'clips', segment_id: 'segment-1', segment_title: '片段 01', ...(firstShot ? { placement_node_id: firstShot.nodeId } : {}), node_ids: [] }).operation
        return group ? group.type === 'node.batch' ? group.operations : [group] : []
      }
      return []
    }, confirmation)
    if (args.action === 'repair_video_strategy') {
      const { document } = await this.canvas.get(sessionId)
      const { root, production } = manifest(document, rootId)
      requireCurrent(root, document)
      if (this.revision(args) !== production.revision) fail('production_revision_conflict')

      const protectedIds = new Set([...(await this.generations.list(sessionId, document)).map(item => item.request.nodeId), ...this.canvas.activity.tasks(sessionId).map(item => item.nodeId)])
      const repaired = repairProductionVideoStrategy(production, document, protectedIds)
      const clearedPlaceholders: string[] = []
      if (!isDeepStrictEqual(production, repaired.production)) await this.mutate(sessionId, rootId, production.revision, (_document, currentRoot, current) => {
        requireCurrent(currentRoot, _document)
        const operations: CanvasAtomicOperation[] = []
        for (const job of production.jobs.filter(job => repaired.removed_job_ids.includes(job.id))) {
          const node = _document.nodes.find(node => node.id === job.nodeId)
          if (node?.type !== 'image' || !node.empty || node.locked || protectedIds.has(node.id) || node.groupId && (protectedIds.has(node.groupId) || _document.nodes.some(member => member.groupId === node.groupId && protectedIds.has(member.id))) || _document.nodes.some(group => group.id === node.groupId && group.locked)) continue
          if (_document.nodes.some(other => other.id !== rootId && other.type === 'text' && other.production?.jobs.some(job => job.nodeId === node.id || (job.media?.kind === 'image' ? job.media.reference ? [job.media.reference] : [] : job.media?.references ?? []).some(ref => ref.nodeId === node.id)))) continue
          this.canvas.activity.assertIdle(sessionId, [node.id])
          operations.push({ type: 'node.delete', nodeId: node.id }); clearedPlaceholders.push(node.id)
        }
        Object.assign(current, repaired.production)
        return operations
      })
      const { production: _production, ...report } = repaired
      return { ...await this.call(sessionId, { root_id: rootId, action: 'read' }), repair: { ...report, cleared_placeholder_node_ids: clearedPlaceholders } }
    }
    if (args.action === 'plan') {
      const latest = await this.canvas.get(sessionId)
      const current = manifest(latest.document, rootId)
      if (this.revision(args) !== current.production.revision) fail('production_revision_conflict')
      requireCurrent(current.root, latest.document)
      if (!Array.isArray(args.jobs) || args.jobs.length > 500 || typeof args.sealed !== 'boolean') fail('invalid_production_plan')
      const jobs = await this.bindPlanMedia(sessionId, args.jobs, current.production)
      const recovering = new Set((await this.generations.list(sessionId, latest.document)).filter(item => item.resumable).map(item => item.request.nodeId))
      return this.mutate(sessionId, rootId, this.revision(args), (document, root, production) => {
      requireCurrent(root, document)
      if (!Array.isArray(args.jobs) || args.jobs.length > 500 || typeof args.sealed !== 'boolean') fail('invalid_production_plan')
      for (const value of jobs) {
        if (!record(value) || Object.keys(value).some(key => !['id', 'kind', 'title', 'dependsOn', 'durationMs', 'order', 'members', 'media', 'continuity', 'imageRole', 'retry_rejected'].includes(key))) fail('invalid_production_job')
        if (value.retry_rejected !== undefined && value.retry_rejected !== true) fail('invalid_production_job')
        const { retry_rejected: retryRejected, ...fields } = value
        const definition = fields as unknown as Pick<ProductionJob, 'id' | 'kind' | 'title' | 'dependsOn' | 'durationMs' | 'order' | 'members' | 'media' | 'continuity' | 'imageRole'>
        if (productionStage(definition.kind) !== production.stage) fail('production_wrong_stage')
        const existing = production.jobs.find(job => job.id === definition.id)
        const dependencies = [...new Set([...(definition.dependsOn ?? []), ...(definition.media?.kind === 'image' ? [definition.media.reference?.jobId, definition.media.reference?.tailOfJobId] : definition.media?.references.flatMap(ref => [ref.jobId, ref.tailOfJobId]) ?? []), ...(definition.members?.map(member => member.shotId) ?? []), definition.continuity?.previousVideoJobId].filter((id): id is string => Boolean(id)))]
        const candidate = { ...definition, dependsOn: dependencies, nodeId: existing?.nodeId ?? randomUUID(), status: 'pending' as const, ...(existing?.startChoice ? { startChoice: existing.startChoice } : {}), ...(existing?.revisionId ? { revisionId: existing.revisionId } : {}), ...(existing?.revisionSettings ? { revisionSettings: existing.revisionSettings } : {}), ...(existing?.segmentGroupId ? { segmentGroupId: existing.segmentGroupId } : {}) }
        if (existing) {
          const oldDefinition = { id: existing.id, kind: existing.kind, title: existing.title, dependsOn: existing.dependsOn, ...(existing.durationMs === undefined ? {} : { durationMs: existing.durationMs }), ...(existing.order === undefined ? {} : { order: existing.order }), ...(existing.members ? { members: existing.members } : {}), ...(existing.media ? { media: existing.media } : {}), ...(existing.continuity ? { continuity: existing.continuity } : {}), ...(existing.imageRole ? { imageRole: existing.imageRole } : {}) }
          if (!retryRejected && isDeepStrictEqual(oldDefinition, { ...definition, dependsOn: dependencies })) continue
          if (productionResultUnknown(existing)) fail('production_result_unknown_query_original_task')
          if (retryRejected) {
            if (existing.kind !== 'video' || definition.kind !== 'video' || productionVideoDecision(production, existing, document.nodes) !== 'rejected' || !existing.media || !existing.videoReview || (existing.previousAttempts?.length ?? 0) >= 50) fail('production_video_retry_not_allowed')
            const output = productionOutput(existing, document.nodes)
            if (output?.type !== 'video' || !output.source) fail('production_video_review_unavailable')
            production.jobs.splice(production.jobs.indexOf(existing), 1, { ...candidate, nodeId: randomUUID(), previousAttempts: [...existing.previousAttempts ?? [], { nodeId: existing.nodeId, source: output.source, media: existing.media, ...(existing.submitted ? { submitted: existing.submitted } : {}), review: existing.videoReview }] })
          } else if (existing.status === 'failed' && existing.media && !recovering.has(existing.nodeId)) {
            const placeholder = document.nodes.find(node => node.id === existing.nodeId)
            if (!placeholder || placeholder.type !== definition.kind || !('empty' in placeholder) || !placeholder.empty) candidate.nodeId = randomUUID()
            production.jobs.splice(production.jobs.indexOf(existing), 1, { ...candidate, error: '原任务已失败；修改方案后的重新提交需另行授权，原产物保留。' })
          } else {
            const revisingStoryboard = existing.kind === 'storyboard' && production.stage === 'storyboard' && existing.status === 'completed'
            const repairingContinuity = !existing.submitted && productionContinuityIssues(production, document.nodes).some(issue => issue.jobId === existing.id)
            const editingAfterRejection = production.jobs.some(job => job.videoReview?.decision === 'rejected' || job.status === 'pending' && job.previousAttempts?.at(-1)?.review.decision === 'rejected')
            const revisingStart = existing.kind === 'video' && existing.startChoice && existing.startChoice.method !== 'paused'
            if (!revisingStoryboard && existing.status !== 'pending' || existing.approved && !repairingContinuity && !editingAfterRejection && !revisingStart || existing.submitted) fail('production_job_frozen')
            production.jobs.splice(production.jobs.indexOf(existing), 1, candidate)
          }
        } else production.jobs.push(candidate)
      }
      if (args.remove_job_ids !== undefined) {
        if (!Array.isArray(args.remove_job_ids) || args.remove_job_ids.some(id => typeof id !== 'string') || new Set(args.remove_job_ids).size !== args.remove_job_ids.length) fail('invalid_production_job_removal')
        for (const id of args.remove_job_ids) {
          const job = task(production, id)
          if (job.kind !== 'image' || job.status !== 'pending' || job.submitted || recovering.has(job.nodeId) || productionOutput(job, document.nodes)) fail('production_job_removal_not_allowed')
          if (production.jobs.some(other => other.dependsOn.includes(job.id) || (other.media?.kind === 'image' ? other.media.reference ? [other.media.reference] : [] : other.media?.references ?? []).some(ref => ref.jobId === job.id || ref.nodeId === job.nodeId))) fail('production_job_still_referenced')
          production.jobs = production.jobs.filter(other => other.id !== job.id)
        }
      }
      let revived = true
      while (revived) {
        revived = false
        for (const image of production.jobs.filter(job => job.retired)) if (production.jobs.some(other => !other.retired && (other.dependsOn.includes(image.id) || (other.media?.kind === 'image' ? other.media.reference ? [other.media.reference] : [] : other.media?.references ?? []).some(ref => ref.jobId === image.id || ref.nodeId === image.nodeId)))) { delete image.retired; revived = true }
      }
      for (const video of production.jobs.filter(job => job.kind === 'video')) video.segmentGroupId ??= storyGroupNodeId(this.segmentGroup(document, production, video))
      production.selectedVideoJobId ??= productionVideoOrder(production)[0]?.id
      production.sealed = args.sealed as boolean
      if (production.sealed) ensureProductionProject(production, document)
      parseProduction(production)
      if (production.sealed) this.validatePlan(production, document)
      if (production.sealed) for (const revision of production.revisions ?? []) if (revision.status === 'planning') revision.status = 'working'
      return []
      })
    }
    if (args.action === 'repair_timing') return this.mutate(sessionId, rootId, this.revision(args), (document, root, production) => {
      if (args.content !== undefined) fail('production_timing_repair_metadata_only')
      const job = task(production, args.job_id)
      if (production.stage !== 'film' || job.kind !== 'storyboard' || job.status !== 'completed') fail('production_wrong_stage')
      const node = source(document, job.nodeId)
      if (args.expected_content !== node.content) fail('production_timing_content_conflict')
      const repair = timingRepairState(root, document)
      if (!repair) fail('production_inputs_changed')
      requireCurrent(repair.root, document)
      const snapshot = production.storyboardSnapshots?.find(item => item.nodeId === node.id)
      if (!snapshot || !validProductionDuration(job.durationMs)) fail('production_timing_repair_unavailable')
      const content = normalizeStoryboardDuration(node.content, job.durationMs)
      if (content === undefined) fail('production_timing_repair_not_equivalent')
      if (content.length > 20000) fail('invalid_canvas_text_content')
      const timing = args.timing ?? job.timing
      if (timing !== undefined) {
        if (!validTimingBudget(timing)) fail('production_timing_budget_required')
        this.assertTiming(shotTimingIssues({ ...job, timing }, content, false))
      }
      if (content !== node.content || !isDeepStrictEqual(job.timing, timing)) delete job.timingReview
      if (timing !== undefined) job.timing = structuredClone(timing)
      snapshot.content = content
      return content === node.content ? [] : [{ type: 'node.update', nodeId: node.id, patch: { type: 'text', content } }]
    })
    if (args.action === 'review_timing') return this.mutate(sessionId, rootId, this.revision(args), (document, root, production) => {
      requireCurrent(root, document)
      const job = task(production, args.job_id)
      if (job.kind !== 'storyboard' || job.status !== 'completed') fail('production_wrong_stage')
      const node = source(document, job.nodeId)
      if (args.expected_content !== node.content) fail('production_timing_content_conflict')
      if (typeof args.passed !== 'boolean' || typeof args.notes !== 'string' || !args.notes.trim() || args.notes.length > 2000) fail('production_invalid_timing_review')
      const timing = args.timing ?? job.timing
      if (!validTimingBudget(timing)) fail('production_timing_budget_required')
      const candidate = { ...job, timing }
      if (args.passed) this.assertTiming(shotTimingIssues(candidate, node.content, false))
      job.timing = structuredClone(timing)
      job.timingReview = { content: node.content, durationMs: job.durationMs!, timing: structuredClone(timing), passed: args.passed, notes: args.notes }
      return []
    })
    if (args.action === 'write') {
      const result = await this.mutate(sessionId, rootId, this.revision(args), (document, root, production) => {
        requireCurrent(root, document)
        const job = task(production, args.job_id)
        if (productionStage(job.kind) !== production.stage || !['script', 'assets', 'storyboard', 'plan'].includes(job.kind)) fail('production_wrong_stage')
        const saved = productionOutput(job, document.nodes)
        if (job.status === 'completed' && saved) {
          if (args.expected_content === undefined) return []
          if (job.kind !== 'storyboard') fail('production_job_frozen')
        }
        if (job.kind === 'storyboard' && saved?.type === 'text' && args.expected_content === undefined) fail('production_timing_content_conflict')
        if (args.expected_content !== undefined && (saved?.type !== 'text' || saved.content !== args.expected_content)) fail('production_timing_content_conflict')
        if (!dependenciesReady(job, production, document)) fail('production_dependencies_pending')
        if (typeof args.content !== 'string' || !args.content.trim() || args.content.length > 20000) fail('invalid_canvas_text_content')
        const parent = job.kind === 'script' ? root : scriptNode(document, production)
        if (typeof args.expected_source_content !== 'string' || args.expected_source_content !== parent.content) fail('production_source_content_conflict')
        if (job.kind === 'storyboard') {
          const timing = args.timing ?? job.timing
          if (!validTimingBudget(timing)) fail('production_timing_budget_required')
          const candidate = { ...job, timing }
          this.assertTiming(shotTimingIssues(candidate, args.content as string, false))
          job.timing = structuredClone(candidate.timing)
          delete job.timingReview
        }
        const existing = document.nodes.find(node => node.id === job.nodeId)
        const role: 'note' | 'script' | 'assets' | 'storyboard' = job.kind === 'plan' ? 'note' : job.kind as 'script' | 'assets' | 'storyboard'
        const patch = { type: 'text' as const, content: args.content as string, contentFormat: 'markdown' as const, textRole: role, sourceNodeId: parent.id, sourceContent: parent.content }
        job.status = 'completed'; delete job.error
        if (existing) {
          if (existing.type !== 'text' || existing.id === parent.id) fail('production_output_conflict')
          return [{ type: 'node.update', nodeId: existing.id, patch }]
        }
        const display = { width: parent.width, height: parent.height }
        const node: TextCanvasNode = { id: job.nodeId, title: job.title, ...patch, ...display, ...textPlacementNear(document, parent, display, parent.groupId), ...(parent.groupId ? { groupId: parent.groupId } : {}), zIndex: document.nodes.length, fontFamily: parent.fontFamily, fontSize: parent.fontSize, fontWeight: parent.fontWeight, color: parent.color, textAlign: parent.textAlign, lineHeight: parent.lineHeight, letterSpacing: parent.letterSpacing }
        return [{ type: 'node.create', node }]
      })
      const production = result.production!
      const job = task(production, args.job_id)
      if (job.kind === 'storyboard') {
        const group = await this.canvas.groupStoryAssets(sessionId, { source_node_id: production.jobs.find(item => item.kind === 'script')!.nodeId, kind: 'storyboards', node_ids: [job.nodeId] })
        if (group.operation) this.changed(sessionId, { operation: group.operation, document: group.document })
        return { ...result, document: group.document }
      }
      return result
    }
    if (args.action === 'approve') {
      const { document } = await this.canvas.get(sessionId), { production } = manifest(document, rootId)
      await this.validateVideoModes(sessionId, production)
      const blankImageSource = await this.canvas.prepareBlankImageSource(sessionId)
      if (!Array.isArray(args.job_ids) || !args.job_ids.length || args.job_ids.some(id => typeof id !== 'string')) fail('invalid_production_approval')
      return this.mutate(sessionId, rootId, this.revision(args), (document, root, production) => this.approveJobs(document, root, production, args.job_ids as string[], blankImageSource), confirmation)
    }
    if (args.action === 'run' || args.action === 'resume_version') {
      const { document } = await this.canvas.get(sessionId), { production } = manifest(document, rootId)
      const nodeId = args.action === 'run' ? task(production, args.job_id).nodeId : String(args.node_id)
      const key = `${sessionId}\0${rootId}\0${nodeId}`
      const active = this.active.get(key)
      if (active) return active
      const promise = (args.action === 'run' ? this.run(sessionId, rootId, args.job_id, progress) : this.resumeVersion(sessionId, rootId, nodeId, progress)).finally(() => { if (this.active.get(key) === promise) this.active.delete(key) })
      this.active.set(key, promise)
      return promise
    }
    if (args.action === 'fail') return this.mutate(sessionId, rootId, this.revision(args), (_document, _root, production) => {
      const job = task(production, args.job_id)
      if (job.status === 'completed' || job.media) fail('production_job_frozen')
      if (typeof args.error !== 'string' || !args.error.trim() || args.error.length > 2000) fail('invalid_production_error')
      job.status = 'failed'; job.error = args.error as string
      return []
    })
    return fail('invalid_production_action')
  }

  private approveJobs(document: CanvasDocument, root: TextCanvasNode, production: CanvasProduction, jobIds: string[], blankImageSource: string): CanvasAtomicOperation[] {
      requireCurrent(root, document)
      this.validateVideoSettings(production)
      this.assertContinuity(production, document)
      if (production.stage !== 'film' || !jobIds.length) fail('invalid_production_approval')
      this.validatePlan(production, document)
      const operations: CanvasAtomicOperation[] = []
      const execution = productionExecution({ ...root, production }, document)
      const activeIds = new Set(execution.active_media_job_ids)
      for (const jobId of jobIds) {
        const job = task(production, jobId)
        if (!job.media || job.status === 'running') fail('invalid_production_approval')
        if (productionResultUnknown(job)) fail('production_result_unknown_query_original_task')
        if (job.status === 'completed' && productionOutput(job, document.nodes)) continue
        if (!activeIds.has(job.id)) fail('production_segment_not_selected')
        if (job.status === 'completed') {
          const placeholder = document.nodes.find(node => node.id === job.nodeId)
          if (!placeholder || placeholder.type !== job.kind || !('empty' in placeholder) || !placeholder.empty) job.nodeId = randomUUID()
          delete job.submitted
        }
        const media = job.media ?? fail('production_not_media_job')
        const refs = media.kind === 'image' ? media.reference ? [media.reference] : [] : media.references
        job.referenceSources = Object.fromEntries(refs.filter(ref => ref.nodeId).map(ref => {
          const reference = this.resolveReference(ref, document, production)
          return [reference.nodeId, 'source' in reference.node && reference.node.source ? reference.node.source : fail('production_reference_unavailable')]
        }))
        job.approved = true; job.status = 'pending'; delete job.error
        const existing = document.nodes.find(node => node.id === job.nodeId)
        if (existing && (existing.type !== job.kind || !('empty' in existing) || !existing.empty)) fail('production_output_conflict')
        if (!existing && activeIds.has(job.id)) {
          const layout = operations.length ? applyCanvasOperation(document, { type: 'node.batch', operations }) : document
          operations.push(...this.mediaPlaceholder(layout, production, job, blankImageSource))
        }
      }
      return operations
  }

  private segmentGroup(document: CanvasDocument, production: CanvasProduction, video: ProductionJob): StoryGroupInput {
    const index = productionVideoOrder(production).findIndex(job => job.id === video.id)
    const firstShot = [...video.members ?? []].sort((a, b) => (task(production, a.shotId).order ?? 0) - (task(production, b.shotId).order ?? 0))[0]
    const placement = firstShot && document.nodes.find(node => node.id === task(production, firstShot.shotId).nodeId)
    const script = production.jobs.find(job => job.kind === 'script')!
    const revisionIndex = (production.revisions ?? []).findIndex(revision => revision.id === video.revisionId)
    const original = production.revisions?.[revisionIndex]?.baseJobs.find(job => job.id === video.id)
    const originalGroup = document.nodes.find(node => node.id === original?.segmentGroupId && node.type === 'group')
    const prefix = `${document.nodes.find(node => node.id === script.nodeId)?.title?.trim().slice(0, 100) || '短剧'} · `
    const originalTitle = originalGroup?.title?.startsWith(prefix) ? originalGroup.title.slice(prefix.length) : originalGroup?.title
    const title = originalTitle?.replace(/ · 修订\d+$/, '') || `片段 ${String(index + 1).padStart(2, '0')}`
    return { source_node_id: script.nodeId, kind: 'clips', segment_id: video.revisionId ? video.nodeId : `segment-${index + 1}`, segment_title: `${title}${video.revisionId ? ` · 修订${revisionIndex + 1}` : ''}`.slice(0, 100), ...(placement?.type === 'text' && !placement.hidden ? { placement_node_id: placement.id } : {}), node_ids: [] }
  }

  private mediaPlaceholder(document: CanvasDocument, production: CanvasProduction, job: ProductionJob, blankImageSource: string): CanvasAtomicOperation[] {
    const owner = job.kind === 'video' ? job : productionVideoOrder(production).find(video => video.media?.kind === 'video' && video.media.references.some(ref => ref.jobId === job.id || ref.nodeId === job.nodeId))
    const shots = [...owner?.members ?? []].sort((a, b) => (task(production, a.shotId).order ?? 0) - (task(production, b.shotId).order ?? 0))
    const storyboard = shots[0] && document.nodes.find(node => node.id === task(production, shots[0]!.shotId).nodeId)
    const script = scriptNode(document, production), parent = storyboard?.type === 'text' ? storyboard : script
    const size = { width: parent.width, height: parent.height }
    const node: CanvasNode = { id: job.nodeId, ...(job.kind === 'image' ? { type: 'image' as const, source: blankImageSource } : { type: 'video' as const }), empty: true, title: job.title, ...size, ...textPlacementNear(document, parent, size, script.groupId), ...(script.groupId ? { groupId: script.groupId } : {}), zIndex: Math.max(0, ...document.nodes.map(node => node.zIndex)) + 1 }
    const create: CanvasAtomicOperation = { type: 'node.create', node }
    const isFrame = job.kind === 'image' && (!job.imageRole || job.imageRole === 'keyframe') && owner?.media?.kind === 'video' && owner.media.references.some(ref => (ref.jobId === job.id || ref.nodeId === job.nodeId) && (ref.role === 'first_frame' || ref.role === 'last_frame' || ref.primary))
    if (!owner || job.kind !== 'video' && !isFrame) return [create]
    const grouping = planStoryGroup({ ...document, nodes: [...document.nodes, node] }, { ...this.segmentGroup(document, production, owner), node_ids: [node.id] }, owner.segmentGroupId).operation
    return [create, ...(grouping ? grouping.type === 'node.batch' ? grouping.operations : [grouping] : [])]
  }

  /** 只补缺省字段；已登记请求优先于会话当前默认值，避免重读/恢复时换模型。 */
  private async bindPlanMedia(sessionId: string, jobs: unknown[], production: CanvasProduction): Promise<unknown[]> {
    const images = new Map<string | undefined, Promise<{ model: string; image_config: ImageModelConfig | null }>>()
    const result: unknown[] = []
    for (const value of jobs) {
      if (!record(value) || !record(value.media) || !['image', 'video'].includes(String(value.media.kind))) { result.push(value); continue }
      const media = { ...value.media }
      if (media.parameters !== undefined && !record(media.parameters)) fail('invalid_production_media_parameters')
      const existing = production.jobs.find(job => job.id === value.id)?.media
      const previous = existing && existing.kind === media.kind && (media.model === undefined || media.model === existing.model) ? existing : undefined
      const requestedParameters = media.parameters as Record<string, unknown> | undefined
      const parameters: Record<string, unknown> = { ...previous?.parameters, ...requestedParameters }
      if (media.model === undefined && previous) media.model = previous.model
      if (media.kind === 'image') {
        const changedParameters = previous?.kind === 'image' && (requestedParameters?.quality === undefined || requestedParameters?.aspect_ratio === undefined) && (['quality', 'aspect_ratio'] as const).some(key => requestedParameters?.[key] !== undefined && requestedParameters[key] !== previous.parameters[key])
        if (media.model === undefined || parameters.quality === undefined || parameters.aspect_ratio === undefined || changedParameters) {
          if (media.model !== undefined && (typeof media.model !== 'string' || !media.model.trim())) fail('invalid_production_media_model')
          const modelId = media.model as string | undefined
          let pending = images.get(modelId)
          if (!pending) {
            if (!this.imageModel) fail('media_model_not_configured')
            pending = this.imageModel(sessionId, modelId)
            images.set(modelId, pending)
          }
          const resolved = await pending
          if (media.model === undefined) media.model = resolved.model
          fillImagePlanParameters(parameters, resolved.image_config)
        }
        if (parameters.count === undefined) parameters.count = 1
      } else {
        const settings = production.jobs.find(job => job.id === value.id)?.revisionSettings ?? production.videoSettings
        if (media.model === undefined) media.model = settings?.modelId ?? fail('production_video_settings_required')
        if (media.mode === undefined) media.mode = production.jobs.find(job => job.id === value.id)?.startChoice?.mode ?? (previous?.kind === 'video' ? previous.mode : undefined) ?? settings?.mode ?? fail('production_video_settings_required')
        if (settings && media.model === settings.modelId) {
          if (parameters.aspect_ratio === undefined) parameters.aspect_ratio = settings.aspectRatio
          if (parameters.resolution === undefined) parameters.resolution = settings.resolution
          if (parameters.generate_audio === undefined && settings.generateAudio !== undefined) parameters.generate_audio = settings.generateAudio
        }
      }
      result.push({ ...value, media: { ...media, parameters } })
    }
    return result
  }

  private async validateVideoModes(sessionId: string, production: CanvasProduction) {
    if (!this.videoModel) return
    const resolvedModels = new Map<string | undefined, { model: string; video_config: ProductionVideoConfig | null }>()
    for (const job of production.jobs) if ((!production.selectedVideoJobId || job.id === production.selectedVideoJobId) && job.media?.kind === 'video' && (!job.submitted || job.approved) && job.status !== 'completed') {
      const id = job.revisionSettings?.modelId ?? production.videoSettings?.modelId
      if (!resolvedModels.has(id)) resolvedModels.set(id, await this.videoModel(sessionId, id))
      const resolved = resolvedModels.get(id)!, media = job.media, config = resolved.video_config
      if (resolved.model !== media.model || !config?.modes.includes(media.mode)) fail('production_video_mode_unsupported')
      const durations = productionVideoDurationOptions(config, media.mode, media.parameters)
      if (durations && !durations.includes(media.parameters.duration_seconds!)) fail('production_video_duration_unsupported')
      const mode = config.reference_modes?.find(rule => rule.mode === media.mode)
      if (mode && (mode.required_roles.some(role => !media.references.some(ref => ref.role === role)) || media.references.some(ref => ![...mode.required_roles, ...mode.optional_roles].includes(ref.role!)))) fail('production_video_reference_roles_unsupported')
      for (const rule of config.references ?? []) if (media.references.filter(ref => ref.role === rule.role).length > rule.max_count) fail('production_video_reference_limit')
    }
  }

  private hasVideoSettings(production: CanvasProduction) {
    const videos = production.jobs.filter(job => job.kind === 'video')
    return Boolean(production.videoSettings) || videos.length > 0 && videos.every(job => job.submitted || job.status === 'completed' || job.revisionSettings)
  }

  private validateVideoSettings(production: CanvasProduction) {
    const settings = production.videoSettings
    if (!this.hasVideoSettings(production)) fail('production_video_settings_required')

    for (const job of production.jobs) if ((!production.selectedVideoJobId || job.id === production.selectedVideoJobId) && job.media?.kind === 'video' && !job.submitted && job.status !== 'completed') {
      const media = job.media, expected = job.revisionSettings ?? settings ?? fail('production_video_settings_required')
      if (expected.mode && media.mode !== (job.startChoice?.mode ?? expected.mode)) fail('production_video_mode_mismatch')
      if (media.model !== expected.modelId || media.parameters.aspect_ratio !== expected.aspectRatio || media.parameters.resolution !== expected.resolution || expected.generateAudio !== undefined && media.parameters.generate_audio !== expected.generateAudio) fail('production_video_settings_mismatch')
    }
  }

  private validateStart(production: CanvasProduction, document: CanvasDocument) {
    const job = productionStartVideo(production, document.nodes), pending = production.confirmation
    if (job?.generationPaused) fail('production_generation_paused')
    if (job && pending?.kind === 'segment_start' && pending.revision === production.revision && pending.jobIds?.[0] === job.id) fail('production_segment_start_confirmation_required')
    if (job && !productionStartMatches(job)) fail(job.startChoice?.method === 'paused' ? 'production_segment_start_paused' : job.startChoice ? 'production_segment_start_plan_required' : 'production_segment_start_confirmation_required')
  }

  private revision(args: Record<string, unknown>): number {
    if (typeof args.expected_revision !== 'number' || !Number.isSafeInteger(args.expected_revision)) return fail('production_revision_required')
    return args.expected_revision
  }

  private assertTiming(issues: ProductionTimingIssue[]) {
    if (issues.length) fail(`${issues[0]!.code}:${JSON.stringify(issues)}`)
  }

  private assertContinuity(production: CanvasProduction, document: CanvasDocument) {
    const scope = productionActiveChain(production, document.nodes)
    const issues = productionBlockingContinuityIssues(production, document.nodes).filter(issue => scope.ids.has(issue.jobId))
    if (issues.length) fail(`${issues[0]!.code}:${JSON.stringify(issues)}`)
  }

  private validatePlan(production: CanvasProduction, document: CanvasDocument, wholeFilm = false) {
    if (production.stage !== 'film' || wholeFilm) this.assertTiming(productionDurationIssues(production))
    if (wholeFilm) this.assertTiming(productionTimingState(production, document.nodes).issues)
    const issues = production.stage === 'film' && !wholeFilm ? productionGenerationIssues(production, document) : productionPlanIssues(production)
    if (issues.length) fail(`${issues[0]!.code}:${JSON.stringify(issues)}`)
    if (production.stage === 'film') this.assertContinuity(production, document)
  }

  private resolveReference(ref: ProductionReference, document: CanvasDocument, production: CanvasProduction) {
    const nodeId = ref.tailOfJobId ? productionVideoTail(production, ref.tailOfJobId, document.nodes)?.id ?? fail('production_video_tail_not_approved') : ref.nodeId ?? task(production, ref.jobId).nodeId
    const node = document.nodes.find(item => item.id === nodeId)
    if (!node || !['image', 'video', 'audio'].includes(node.type) || !('source' in node) || !node.source || 'empty' in node && node.empty) return fail('production_reference_unavailable')
    return { node, nodeId, path: `.monkeyai/design/${document.id}/${node.source}` }
  }

  private recordedJobs(production: CanvasProduction, nodeId: string) {
    return [...production.jobs, ...(production.revisions ?? []).flatMap(revision => revision.baseJobs)].filter(job => job.nodeId === nodeId)
  }

  private async resumeVersion(sessionId: string, rootId: string, nodeId: string, progress: (status: string, elapsedMs: number) => void): Promise<Record<string, unknown>> {
    const { document } = await this.canvas.get(sessionId), { production } = manifest(document, rootId)
    const job = (production.revisions ?? []).flatMap(revision => revision.baseJobs).find(job => job.nodeId === nodeId && job.submitted)
    if (!job) return fail('production_revision_task_unavailable')
    try {
      const result = await this.canvas.activity.run(sessionId, [nodeId], 'generating', () => this.generations.resume(sessionId, nodeId, progress, job.submitted), false)
      return this.mutate(sessionId, rootId, undefined, (latest, _root, current) => {
        for (const item of this.recordedJobs(current, nodeId)) {
          const output = productionOutput(item, latest.nodes), verified = productionOutput(item, result.document.nodes)
          if (!output || !verified || !('source' in output) || !('source' in verified) || output.source !== verified.source) fail('production_output_conflict')
          alignRevisionEnd(current, item, output)
          item.status = 'completed'; if ('source' in output) item.outputSource = output.source; delete item.error
        }
        return []
      })
    } catch (error) {
      await this.mutate(sessionId, rootId, undefined, (_document, _root, current) => {
        for (const item of this.recordedJobs(current, nodeId)) { item.status = 'failed'; item.approved = false; item.error = (error instanceof Error ? error.message : String(error)).slice(0, 2000) }
        return []
      })
      throw error
    }
  }

  private async run(sessionId: string, rootId: string, jobId: unknown, progress: (status: string, elapsedMs: number) => void): Promise<Record<string, unknown>> {
    const { document } = await this.canvas.get(sessionId)
    const { root, production } = manifest(document, rootId)
    const job = task(production, jobId)
    if (!job.media) return fail('production_not_media_job')
    if (job.status === 'completed' && productionOutput(job, document.nodes)) return { document, production }
    let request = job.submitted
    const resume = job.status === 'running' || job.status === 'failed' && !job.approved
    if (production.stage !== 'film') return fail('production_wrong_stage')
    if (!dependenciesReady(job, production, document) && !(resume && job.submitted)) return fail('production_dependencies_pending')
    if (!resume) {
      requireCurrent(root, document)
      if (!productionExecution(root, document).active_media_job_ids.includes(job.id)) return fail('production_segment_not_selected')
      if (!job.approved) return fail('production_payment_confirmation_required')
      this.validateStart(production, document)
      await this.validateVideoModes(sessionId, production)
      this.validateVideoSettings(production)
      this.validatePlan(production, document)
      this.assertContinuity(production, document)
      const refs = job.media.kind === 'image' ? job.media.reference ? [job.media.reference] : [] : job.media.references
      if (!(job.kind === 'image' && job.imageRole === 'character') && production.jobs.some(image => {
        const output = productionOutput(image, document.nodes)
        const editingRejected = job.media?.kind === 'image' && output?.type === 'image' && image.rejectedSource === output.source && (job.media.reference?.jobId === image.id || job.media.reference?.nodeId === image.nodeId)
        return !editingRejected && image.kind === 'image' && image.imageRole !== 'other' && output?.type === 'image' && output.source !== image.reviewedSource && (job.dependsOn.includes(image.id) || refs.some(ref => ref.jobId === image.id || ref.nodeId === image.nodeId))
      })) return fail('production_image_review_required')
      if (!productionExecution(root, document).run_job_ids.includes(job.id)) return fail('production_segment_not_selected')
      const media = job.media
      request = media.kind === 'image'
        ? { kind: 'image', nodeId: job.nodeId, prompt: productionMediaPrompt(production, job), model: media.model, parameters: media.parameters, ...(media.reference ? { referenceNodeId: this.resolveReference(media.reference, document, production).nodeId } : {}) }
        : { kind: 'video', nodeId: job.nodeId, prompt: productionMediaPrompt(production, job), model: media.model, mode: media.mode, parameters: media.parameters, references: media.references.map(ref => ({ role: ref.role!, source_path: this.resolveReference(ref, document, production).path, ...(ref.start_seconds === undefined ? {} : { start_seconds: ref.start_seconds }), ...(ref.require_audio === undefined ? {} : { require_audio: ref.require_audio }) })) }
      const blankImageSource = job.kind === 'image' && !document.nodes.some(node => node.id === job.nodeId) ? await this.canvas.prepareBlankImageSource(sessionId) : ''
      await this.mutate(sessionId, rootId, production.revision, (_document, currentRoot, current) => {
        requireCurrent(currentRoot, _document)
        const item = task(current, job.id)
        if (!item.approved) fail('production_payment_confirmation_required')
        item.referenceSources = Object.fromEntries(refs.map(ref => {
          const reference = this.resolveReference(ref, _document, current)
          return [reference.nodeId, 'source' in reference.node ? reference.node.source! : fail('production_reference_unavailable')]
        }))
        const operations = _document.nodes.some(node => node.id === item.nodeId) ? [] : this.mediaPlaceholder(_document, current, item, blankImageSource)
        item.submitted = request; item.status = 'running'; item.approved = false; delete item.error
        return operations
      })
    }
    await this.groupMedia(sessionId, rootId)
    try {
      const result = await this.canvas.activity.run(sessionId, [job.nodeId], 'generating', () => resume
        ? this.generations.resume(sessionId, job.nodeId, progress)
        : this.generations.generate(sessionId, request!, progress, Boolean(job.submitted)), false)
      return await this.mutate(sessionId, rootId, undefined, (latest, _root, current) => {
        for (const item of this.recordedJobs(current, job.nodeId)) {
          if (!productionOutput(item, result.document.nodes) || !productionOutput(item, latest.nodes)) fail('production_output_conflict')
          const output = productionOutput(item, latest.nodes)!
          if ('source' in output) item.outputSource = output.source
          alignRevisionEnd(current, item, output)
          item.status = 'completed'; delete item.error
        }
        return []
      })
    } catch (error) {
      // The saved generation also recovers diagnoses already overwritten by an older production run.
      if (resume && error instanceof Error && error.message === 'canvas_generation_not_resumable') {
        const saved = (await this.generations.list(sessionId, document)).find(item => item.request.nodeId === job.nodeId)
        const reason = saved?.error ?? job.error
        if (reason && reason !== 'canvas_generation_not_resumable') {
          if (reason !== job.error) await this.mutate(sessionId, rootId, undefined, (_document, _root, current) => {
            for (const item of this.recordedJobs(current, job.nodeId)) item.error = reason.slice(0, 2000)
            return []
          })
          throw new Error(reason)
        }
      }
      const reason = (error instanceof Error ? error.message : String(error)).slice(0, 2000)
      if (job.status === 'failed' && !job.approved && job.error === reason) throw error
      await this.mutate(sessionId, rootId, undefined, (_document, _root, current) => {
        for (const item of this.recordedJobs(current, job.nodeId)) { item.status = 'failed'; item.approved = false; item.error = reason }
        return []
      })
      throw error
    }
  }

  private async reviewVideo(sessionId: string, rootId: string, jobId: unknown, frame: unknown, revision: number, decision: 'accepted' | 'rejected') {
    const { document } = await this.canvas.get(sessionId), { root, production } = manifest(document, rootId)
    if (revision !== production.revision) fail('production_revision_conflict')
    const reviewJob = task(production, jobId)
    if (reviewJob.kind !== 'video' || reviewJob.status !== 'completed' || !productionOutput(reviewJob, document.nodes) || productionVideoDecision(production, reviewJob, document.nodes) !== undefined) fail('production_video_review_unavailable')
    const input = productionVideoInput(production, task(production, jobId), document.nodes)
    if (!input || !record(frame) || !isDeepStrictEqual(frame.input, input) || decision === 'accepted' && !productionVideoCapturable(input)) return fail('production_video_frame_required')
    const saved = decision === 'accepted' ? await this.canvas.saveVideoReviewFrame(sessionId, frame.data_url) : undefined
    return this.mutate(sessionId, rootId, revision, (document, root, production) => {
      const job = task(production, jobId), current = productionVideoInput(production, job, document.nodes)
      if (!current || !sameProductionVideoInput(current, input)) fail('production_confirmation_changed')
      const video = document.nodes.find(node => node.id === job.nodeId)!
      if (video.locked || document.nodes.some(node => node.id === video.groupId && node.locked)) fail('production_source_unavailable')
      delete job.nextSegmentRequested
      delete production.confirmation
      if (!saved) { job.videoReview = { input: current, decision: 'rejected' }; return [] }
      const nodeId = randomUUID(), scale = Math.min(400, Math.max(video.width, video.height)) / Math.max(saved.width, saved.height)
      const size = { width: saved.width * scale, height: saved.height * scale }
      const position = placementNear(document, video, size, video.groupId)
      job.videoReview = { input: current, decision: 'accepted', tailFrame: { nodeId, source: saved.source, captureMs: productionTailCaptureMs(current) } }
      return [{ type: 'node.create', node: { id: nodeId, type: 'image', title: `${job.title} · 实际剪辑尾帧`.slice(0, 200), source: saved.source, ...size, ...position, ...(video.groupId ? { groupId: video.groupId } : {}), zIndex: Math.max(0, ...document.nodes.map(node => node.zIndex)) + 1 } }]
    })
  }

  private async compose(sessionId: string, rootId: string, jobId: unknown, revision?: number): Promise<Record<string, unknown>> {
    const context = await this.sessions.context(sessionId)
    return this.mutate(sessionId, rootId, revision, (document, root, production) => {
      requireCurrent(root, document)
      const job = task(production, jobId)
      if (production.stage !== 'film' || job.kind !== 'project') fail('production_wrong_stage')
      if (job.status === 'completed' && productionOutput(job, document.nodes)) return []
      if (!dependenciesReady(job, production, document)) fail('production_dependencies_pending')
      if (production.jobs.some(video => video.kind === 'video' && productionVideoDecision(production, video, document.nodes) !== 'accepted')) fail('production_video_review_required')
      this.validatePlan(production, document, true)
      production.sealed = true
      const shots = production.jobs.filter(item => item.kind === 'storyboard').sort((a, b) => a.order! - b.order!)
      const clips = shots.map(shot => {
        const video = production.jobs.find(item => item.kind === 'video' && item.members?.some(member => member.shotId === shot.id))!
        const member = video.members!.find(item => item.shotId === shot.id)!
        return { node_id: video.nodeId, source_start_ms: member.sourceStartMs, source_end_ms: member.sourceEndMs, title: shot.title }
      })
      const composed = composeMediaProject(document, { title: job.title, placement_node_id: scriptNode(document, production).id, clips, expected_duration_ms: production.targetDurationMs! })
      const rootPath = realpathSync(join(context.cwd, '.monkeyai/design', document.id))
      for (const clip of composed.node.tracks.flatMap(track => track.clips)) {
        if (clip.kind === 'text') continue
        const path = realpathSync(join(rootPath, clip.source)), local = relative(rootPath, path)
        if (!local || local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local) || !lstatSync(path).isFile()) fail('canvas_composition_source_unavailable')
      }
      this.canvas.activity.assertIdle(sessionId, composed.sourceIds)
      job.status = 'completed'; delete job.error
      for (const revision of production.revisions ?? []) if (revision.status === 'working') revision.status = 'completed'
      return [{ type: 'node.create', node: { ...composed.node, id: job.nodeId } }]
    })
  }
}

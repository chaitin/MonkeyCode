import { productionVideoDecision, productionVideoOrder, validProductionVideoReview, type ProductionVideoReview, type ProductionVideoAttempt } from './production-video-review.ts'
import { normalizeScriptTargetDuration, validDurationRecommendation, type ProductionDurationRecommendation } from './production-duration.ts'
import type { CanvasDocument, CanvasGenerationInput, CanvasNode, TextCanvasNode } from './design-canvas.ts'
import { productionTimingState, validProductionDuration, validTimingBudget, validTimingReview, type ProductionTimingBudget, type ProductionTimingReview } from './production-timing.ts'
import { productionContinuityIssues, validProductionContinuity, type ProductionContinuity } from './production-continuity.ts'
import { validProductionConfirmation, validProductionVideoSettings, type ProductionConfirmation, type ProductionVideoSettings } from './production-confirmation.ts'
import { productionStartVideo, productionStartMatches, type ProductionStartChoice } from './production-start.ts'

export type ProductionStage = 'script' | 'storyboard' | 'film'
export type ProductionJobKind = 'script' | 'assets' | 'storyboard' | 'plan' | 'image' | 'video' | 'project'
export interface ProductionReference {
  nodeId?: string
  jobId?: string
  tailOfJobId?: string
  primary?: boolean
  role?: Extract<CanvasGenerationInput, { kind: 'video' }>['references'][number]['role']
  start_seconds?: number
  require_audio?: boolean
}
export type ProductionMedia =
  | { kind: 'image'; prompt: string; model: string; parameters: Extract<CanvasGenerationInput, { kind: 'image' }>['parameters']; reference?: ProductionReference }
  | { kind: 'video'; prompt: string; model: string; mode: Extract<CanvasGenerationInput, { kind: 'video' }>['mode']; parameters: Extract<CanvasGenerationInput, { kind: 'video' }>['parameters']; references: ProductionReference[] }
export interface ProductionJob {
  id: string
  kind: ProductionJobKind
  title: string
  nodeId: string
  status: 'pending' | 'running' | 'completed' | 'failed'
  dependsOn: string[]
  /** 分镜的剪辑时长，不是供应商生成时长。 */
  durationMs?: number
  timing?: ProductionTimingBudget
  timingReview?: ProductionTimingReview
  /** 镜序不依赖完成顺序或用户重命名。 */
  order?: number
  /** 一个视频生成任务可以覆盖多个分镜，区间必须在计划中声明。 */
  members?: Array<{ shotId: string; sourceStartMs: number; sourceEndMs: number }>
  media?: ProductionMedia
  continuity?: ProductionContinuity
  imageRole?: 'character' | 'scene' | 'keyframe' | 'other'
  videoReview?: ProductionVideoReview
  startChoice?: ProductionStartChoice
  /** 已退出当前计划但须保留原请求/产物的图片记录。 */
  retired?: true
  previousAttempts?: ProductionVideoAttempt[]
  reviewedSource?: string
  rejectedSource?: string
  approved?: boolean
  submitted?: CanvasGenerationInput
  referenceSources?: Record<string, string>
  outputSource?: string
  error?: string
}
export interface CanvasProduction {
  version: 1
  revision: number
  stage: ProductionStage
  sealed: boolean
  /** 分镜入口只完成文稿，等待分镜组上的可信用户操作再进入成片。 */
  stopAfter?: 'storyboard'
  /** 由用户确认，不得从分镜合计反推或由 Agent 修改。 */
  targetDurationMs?: number
  durationRecommendation?: ProductionDurationRecommendation
  confirmation?: ProductionConfirmation
  videoSettings?: ProductionVideoSettings
  jobs: ProductionJob[]
  scriptSnapshot?: string
  storyboardSnapshots?: Array<{ nodeId: string; content: string }>
}

const stages: ProductionStage[] = ['script', 'storyboard', 'film']
export const productionStage = (kind: ProductionJobKind): ProductionStage => kind === 'script' ? 'script' : ['assets', 'storyboard', 'plan'].includes(kind) ? 'storyboard' : 'film'
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const id = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0

export function parseProduction(value: unknown): CanvasProduction {
  const fail = (): never => { throw new Error('invalid_canvas_production') }
  if (!record(value) || Object.keys(value).some(key => !['version', 'revision', 'stage', 'sealed', 'stopAfter', 'targetDurationMs', 'durationRecommendation', 'confirmation', 'videoSettings', 'jobs', 'scriptSnapshot', 'storyboardSnapshots'].includes(key)) || value.version !== 1 || !Number.isSafeInteger(value.revision) || (value.revision as number) < 0 || !stages.includes(value.stage as ProductionStage) || typeof value.sealed !== 'boolean' || !Array.isArray(value.jobs) || value.jobs.length < 1 || value.jobs.length > 500) return fail()
  if (value.stopAfter !== undefined && (value.stopAfter !== 'storyboard' || value.stage === 'film')) fail()
  if (value.targetDurationMs !== undefined && !validProductionDuration(value.targetDurationMs)) fail()
  if (value.durationRecommendation !== undefined && !validDurationRecommendation(value.durationRecommendation)) fail()
  if (value.confirmation !== undefined && !validProductionConfirmation(value.confirmation)) fail()
  if (value.videoSettings !== undefined && !validProductionVideoSettings(value.videoSettings)) fail()
  if (value.scriptSnapshot !== undefined && (typeof value.scriptSnapshot !== 'string' || value.scriptSnapshot.length > 20000)) fail()
  if (value.storyboardSnapshots !== undefined && (!Array.isArray(value.storyboardSnapshots) || value.storyboardSnapshots.length > 200 || value.storyboardSnapshots.some(item => !record(item) || !id(item.nodeId) || typeof item.content !== 'string' || item.content.length > 20000))) fail()
  for (const job of value.jobs) {
    if (!record(job) || Object.keys(job).some(key => !['id', 'kind', 'title', 'nodeId', 'status', 'dependsOn', 'durationMs', 'timing', 'timingReview', 'order', 'members', 'media', 'continuity', 'imageRole', 'videoReview', 'startChoice', 'retired', 'previousAttempts', 'reviewedSource', 'rejectedSource', 'approved', 'submitted', 'referenceSources', 'outputSource', 'error'].includes(key)) || !id(job.id) || !id(job.nodeId) || typeof job.title !== 'string' || !job.title.trim() || job.title.length > 200 || !['script', 'assets', 'storyboard', 'plan', 'image', 'video', 'project'].includes(job.kind as string) || !['pending', 'running', 'completed', 'failed'].includes(job.status as string) || !Array.isArray(job.dependsOn) || job.dependsOn.length > 500 || job.dependsOn.some(item => !id(item))) fail()
    if (job.retired !== undefined && (job.kind !== 'image' || job.retired !== true)) fail()
    if (job.startChoice !== undefined && (job.kind !== 'video' || !record(job.startChoice) || Object.keys(job.startChoice).some(key => !['method', 'mode'].includes(key)) || !['new_image', 'previous_tail', 'text', 'paused'].includes(String(job.startChoice.method)) || !['image_to_video', 'reference_image_to_video', 'first_last_to_video', 'text_to_video'].includes(String(job.startChoice.mode)))) fail()
    if (job.continuity !== undefined && (job.kind !== 'video' || !validProductionContinuity(job.continuity))) fail()
    if (job.videoReview !== undefined && (job.kind !== 'video' || !validProductionVideoReview(job.videoReview))) fail()
    if (job.previousAttempts !== undefined && (job.kind !== 'video' || !Array.isArray(job.previousAttempts) || job.previousAttempts.length > 50 || job.previousAttempts.some((a: unknown) => !record(a) || !id(a.nodeId) || typeof a.source !== 'string' || !record(a.media) || !validProductionVideoReview(a.review)))) fail()
    if (job.imageRole !== undefined && (job.kind !== 'image' || !['character', 'scene', 'keyframe', 'other'].includes(String(job.imageRole))) || job.reviewedSource !== undefined && (job.kind !== 'image' || typeof job.reviewedSource !== 'string' || job.reviewedSource.length > 512)) fail()
    if (job.rejectedSource !== undefined && (job.kind !== 'image' || typeof job.rejectedSource !== 'string' || job.rejectedSource.length > 512)) fail()
    if (job.order !== undefined && (typeof job.order !== 'number' || !Number.isSafeInteger(job.order) || job.order < 1 || job.order > 200)) fail()
    if (job.durationMs !== undefined && !positive(job.durationMs) || job.approved !== undefined && typeof job.approved !== 'boolean' || job.error !== undefined && (typeof job.error !== 'string' || job.error.length > 2000)) fail()
    if (job.timing !== undefined && (job.kind !== 'storyboard' || !validTimingBudget(job.timing))) fail()
    if (job.timingReview !== undefined && (job.kind !== 'storyboard' || !validTimingReview(job.timingReview))) fail()
    if (job.outputSource !== undefined && (typeof job.outputSource !== 'string' || job.outputSource.length > 512)) fail()
    if (job.referenceSources !== undefined && (!record(job.referenceSources) || Object.entries(job.referenceSources).some(([key, value]) => !id(key) || typeof value !== 'string' || value.length > 512))) fail()
    if (job.members !== undefined && (!Array.isArray(job.members) || job.members.length > 200 || job.members.some((item: unknown) => !record(item) || !id(item.shotId) || typeof item.sourceStartMs !== 'number' || !Number.isFinite(item.sourceStartMs) || item.sourceStartMs < 0 || !positive(item.sourceEndMs) || item.sourceEndMs <= item.sourceStartMs))) fail()
    if (job.media !== undefined) {
      const media = job.media
      if (!record(media) || media.kind !== job.kind || !['image', 'video'].includes(media.kind as string) || typeof media.prompt !== 'string' || media.prompt.length > 20000 || media.kind === 'image' && !media.prompt.trim() || media.kind === 'video' && media.prompt.length > 2000 || typeof media.model !== 'string' || !media.model.trim() || media.model.length > 200 || !record(media.parameters)) fail()
      const referenceValid = (ref: unknown) => record(ref) && ([ref.nodeId, ref.jobId, ref.tailOfJobId].filter(value => value !== undefined).length === 1 && [ref.nodeId, ref.jobId, ref.tailOfJobId].some(id)) && (ref.primary === undefined || ref.primary === true && ref.role === 'reference_image') && (ref.start_seconds === undefined || typeof ref.start_seconds === 'number' && Number.isFinite(ref.start_seconds) && ref.start_seconds >= 0) && (ref.require_audio === undefined || typeof ref.require_audio === 'boolean')
      if (media.kind === 'image') {
        if (!['1K', '2K', '4K'].includes(media.parameters.quality as string) || media.parameters.count !== 1 || typeof media.parameters.aspect_ratio !== 'string' || !/^[1-9][0-9]*:[1-9][0-9]*$/.test(media.parameters.aspect_ratio) || media.reference !== undefined && !referenceValid(media.reference)) fail()
      } else {
        if (!['text_to_video', 'image_to_video', 'last_frame_to_video', 'first_last_to_video', 'reference_image_to_video'].includes(media.mode as string) || !Array.isArray(media.references) || media.references.length > 30 || media.references.some((ref: unknown) => !referenceValid(ref) || !record(ref) || !['first_frame', 'last_frame', 'reference_image', 'reference_audio', 'reference_video'].includes(ref.role as string))) fail()
        const seconds = media.parameters.duration_seconds
        if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < 4 || seconds > 15) fail()
      }
      if (JSON.stringify(media).length > 30000) fail()
    }
    if (job.submitted !== undefined && (!record(job.submitted) || job.submitted.nodeId !== job.nodeId || job.submitted.kind !== job.kind || typeof job.submitted.prompt !== 'string' || !record(job.submitted.parameters) || JSON.stringify(job.submitted).length > 40000)) fail()
  }
  const result = value as unknown as CanvasProduction
  const ids = new Set(result.jobs.map(job => job.id))
  if (ids.size !== result.jobs.length || new Set(result.jobs.map(job => job.nodeId)).size !== result.jobs.length || result.jobs.some(job => job.dependsOn.some(dependency => dependency === job.id || !ids.has(dependency)))) fail()
  const visited = new Set<string>(), visiting = new Set<string>()
  const visit = (job: ProductionJob) => {
    if (visiting.has(job.id)) fail()
    if (visited.has(job.id)) return
    visiting.add(job.id)
    for (const dependency of job.dependsOn) visit(result.jobs.find(item => item.id === dependency)!)
    visiting.delete(job.id); visited.add(job.id)
  }
  result.jobs.forEach(visit)
  return structuredClone(result)
}

export function productionOutput(job: ProductionJob, nodes: CanvasNode[]): CanvasNode | undefined {
  const node = nodes.find(item => item.id === job.nodeId)
  if (!node) return undefined
  if (['script', 'assets', 'storyboard', 'plan'].includes(job.kind)) return node.type === 'text' && Boolean(node.content.trim()) ? node : undefined
  if (job.kind === 'project') return node.type === 'media-project' && node.projectKind === 'video' && node.durationMs > 0 ? node : undefined
  return node.type === job.kind && (node.type === 'image' || node.type === 'video') && !node.empty && node.source && (!job.outputSource || job.outputSource === node.source) ? node : undefined
}

export const productionResultUnknown = (job: ProductionJob) => job.status === 'failed' && /^media_(?:video_)?generation_unknown(?::|$)/.test(job.error ?? '')

export const productionNeedsImageReview = (job: ProductionJob, nodes: CanvasNode[]) => {
  const output = productionOutput(job, nodes)
  return job.kind === 'image' && !job.retired && (job.imageRole !== 'other') && job.status === 'completed' && output?.type === 'image' && output.source !== job.reviewedSource && output.source !== job.rejectedSource
}

export function productionNeedsApproval(job: ProductionJob, nodes: CanvasNode[]): boolean {
  if (productionResultUnknown(job)) return false
  if (!job.media || job.approved || job.status === 'running' || job.status === 'completed' && productionOutput(job, nodes)) return false
  if (job.status !== 'failed') return true
  return /^(?:media_(?:video_)?generation_(?:failed|expired)|canvas_generation_(?:not_resumable|target_changed|writeback_conflict|already_applied)|media_task_submission_interrupted)(?::|$)/.test(job.error ?? '')
}

function productionActiveChain(production: CanvasProduction, nodes: CanvasNode[]) {
  const currentVideo = productionVideoOrder(production).find(job => job.status !== 'completed' || !productionOutput(job, nodes) || productionVideoDecision(production, job, nodes) !== 'accepted')
  const ids = new Set<string>()
  const include = (id: string) => {
    if (ids.has(id)) return
    ids.add(id)
    const job = production.jobs.find(job => job.id === id)
    job?.dependsOn.forEach(include)
    const refs = job?.media?.kind === 'image' ? job.media.reference ? [job.media.reference] : [] : job?.media?.references ?? []
    for (const ref of refs) {
      const dependency = ref.tailOfJobId ?? ref.jobId ?? production.jobs.find(candidate => candidate.nodeId === ref.nodeId)?.id
      if (dependency) include(dependency)
    }
  }
  if (currentVideo) include(currentVideo.id)
  return { currentVideo, ids }
}

export function productionState(root: TextCanvasNode, document: CanvasDocument) {
  const production = root.production!
  const jobs = production.jobs.filter(job => !job.retired && productionStage(job.kind) === production.stage)
  const completed = jobs.filter(job => job.status === 'completed' && productionOutput(job, document.nodes)).length
  const script = production.jobs.find(job => job.kind === 'script')
  const scriptNode = script && document.nodes.find(node => node.id === script.nodeId)
  const staleScript = production.stage !== 'script' && (scriptNode?.type !== 'text' || production.scriptSnapshot === undefined || normalizeScriptTargetDuration(scriptNode.content, production.targetDurationMs) !== normalizeScriptTargetDuration(production.scriptSnapshot, production.targetDurationMs))
  const staleStoryboards = production.stage === 'film' && production.storyboardSnapshots?.some(snapshot => {
    const node = document.nodes.find(item => item.id === snapshot.nodeId)
    return node?.type !== 'text' || node.content !== snapshot.content
  })
  const staleReferences = production.stage === 'film' && production.jobs.filter(job => !job.retired).some(job => Object.entries(job.referenceSources ?? {}).some(([nodeId, expected]) => {
    const node = document.nodes.find(item => item.id === nodeId)
    return !node || !('source' in node) || node.source !== expected
  }) || job.outputSource && document.nodes.some(node => node.id === job.nodeId && 'source' in node && node.source !== job.outputSource))
  const stale = staleScript ? 'script' as const : staleStoryboards || staleReferences ? 'storyboard' as const : undefined
  const timing = productionTimingState(production, document.nodes, root)
  const continuity = productionContinuityIssues(production, document.nodes)
  const ready = production.sealed && jobs.length > 0 && completed === jobs.length && !timing.issues.length && !continuity.length && production.jobs.filter(job => job.kind === 'video').every(job => productionVideoDecision(production, job, document.nodes) === 'accepted')
  const active = productionActiveChain(production, document.nodes)
  const payment = production.stage === 'film' && production.sealed && !timing.issues.length && !continuity.length && jobs.some(job => (!active.currentVideo || active.ids.has(job.id)) && productionNeedsApproval(job, document.nodes))
  const failed = jobs.filter(job => job.status === 'failed').length
  return { jobs, completed, total: jobs.length, ready, payment, failed, stale, timing, continuity }
}

/** 给执行方返回明确任务清单；payment=false 不是“没有授权”，而是“无需再确认”。 */
export function productionExecution(root: TextCanvasNode, document: CanvasDocument) {
  const production = root.production!
  const state = productionState(root, document)
  const completed = new Set(production.jobs.filter(job => job.status === 'completed' && productionOutput(job, document.nodes)).map(job => job.id))
  const allMedia = production.jobs.filter(job => job.media && !completed.has(job.id))
  const media = allMedia.filter(job => !job.retired)
  const { currentVideo, ids: currentChain } = productionActiveChain(production, document.nodes)
  const continuityIssues = state.continuity
  const blockedReason = state.stale ? 'inputs_changed' : production.stage !== 'film' ? 'not_film_stage' : !production.sealed ? 'plan_incomplete' : state.timing.issues.length ? 'timing_conflict' : continuityIssues.length ? 'continuity_conflict' : undefined
  const startVideo = productionStartVideo(production, document.nodes)
  const startPending = production.confirmation?.kind === 'segment_start' && production.confirmation.revision === production.revision && production.confirmation.jobIds?.[0] === startVideo?.id
  const startBlocked = Boolean(startVideo && (!productionStartMatches(startVideo) || startPending))
  const reviewJobs = production.jobs.filter(job => (!currentVideo || currentChain.has(job.id)) && productionNeedsImageReview(job, document.nodes))
  const referencesOf = (job: ProductionJob) => job.media?.kind === 'image' ? job.media.reference ? [job.media.reference] : [] : job.media?.references ?? []
  const dependencyIds = (job: ProductionJob) => [...new Set([...job.dependsOn, ...referencesOf(job).flatMap(ref => ref.tailOfJobId ? [ref.tailOfJobId] : ref.jobId ? [ref.jobId] : production.jobs.filter(item => item.nodeId === ref.nodeId).map(item => item.id))])]
  const rejectedNeeded = (job: ProductionJob, seen = new Set<string>()): string[] => {
    if (seen.has(job.id)) return []
    seen.add(job.id)
    return dependencyIds(job).flatMap(id => {
    const dependency = production.jobs.find(item => item.id === id)!
    const output = productionOutput(dependency, document.nodes)
    if (output?.type === 'image' && dependency.rejectedSource === output.source) return [id]
    if (output?.type === 'image' && dependency.reviewedSource === output.source) return []
    return dependency.kind === 'image' && dependency.status !== 'completed' ? [] : rejectedNeeded(dependency, seen)
    })
  }
  const rejectedImages = [...new Set((currentVideo ? [currentVideo] : production.jobs.filter(job => job.kind === 'project')).flatMap(job => rejectedNeeded(job)))]
  const dependenciesReady = (job: ProductionJob) => !blockedReason && dependencyIds(job).every(id => {
    if (!completed.has(id)) return false
    const dependency = production.jobs.find(item => item.id === id)!
    const output = productionOutput(dependency, document.nodes)
    if (dependency.kind === 'video' && productionVideoDecision(production, dependency, document.nodes) !== 'accepted') return false
    const needsReview = dependency.kind === 'image' && dependency.imageRole !== 'other' && output?.type === 'image' && output.source !== dependency.reviewedSource
    const editingRejected = job.media?.kind === 'image' && output?.type === 'image' && dependency.rejectedSource === output.source && (job.media.reference?.jobId === dependency.id || job.media.reference?.nodeId === dependency.nodeId)
    return !needsReview || job.kind === 'image' && (job.imageRole === 'character' || editingRejected)
  })
  const blockedJobs = media.filter(job => job.status === 'failed' && !job.approved && /^(?:unsupported_|invalid_media_|media_backend_error:(?:400|401|402|403|404|409|422):)/.test(job.error ?? '')).map(job => job.id)
  const resumableDependenciesReady = (job: ProductionJob) => (!blockedReason || blockedReason === 'timing_conflict' || blockedReason === 'continuity_conflict') && job.dependsOn.every(id => completed.has(id))
  return {
    payment_required: state.payment,
    review_video_job_ids: productionVideoOrder(production).filter(job => (!currentVideo || job.id === currentVideo.id) && job.status === 'completed' && productionOutput(job, document.nodes) && productionVideoDecision(production, job, document.nodes) === undefined).map(job => job.id),
    rejected_video_job_ids: productionVideoOrder(production).filter(job => (!currentVideo || job.id === currentVideo.id) && productionVideoDecision(production, job, document.nodes) === 'rejected').map(job => job.id),
    review_image_job_ids: reviewJobs.map(job => job.id),
    rejected_image_job_ids: rejectedImages,
    approved_job_ids: media.filter(job => job.approved).map(job => job.id),
    reconcile_job_ids: allMedia.filter(productionResultUnknown).map(job => job.id),
    blocked_job_ids: blockedJobs,
    pending_approval_job_ids: media.filter(job => (!currentVideo || currentChain.has(job.id)) && (job.kind !== 'video' || dependenciesReady(job)) && productionNeedsApproval(job, document.nodes)).map(job => job.id),
    active_video_job_id: currentVideo?.id,
    active_media_job_ids: media.filter(job => !currentVideo || currentChain.has(job.id)).map(job => job.id),
    start_choice_job_id: startVideo?.id,
    start_choice_required: Boolean(startVideo && !startVideo.startChoice),
    start_choice_paused: startVideo?.startChoice?.method === 'paused',
    start_plan_required: Boolean(startVideo?.startChoice && startVideo.startChoice.method !== 'paused' && !productionStartMatches(startVideo)),
    run_job_ids: media.filter(job => !startBlocked && (!currentVideo || currentChain.has(job.id)) && job.approved && job.status !== 'running' && dependenciesReady(job)).map(job => job.id),
    resume_job_ids: allMedia.filter(job => !blockedJobs.includes(job.id) && (job.status === 'running' || job.status === 'failed' && !job.approved && !productionResultUnknown(job) && !productionNeedsApproval(job, document.nodes)) && resumableDependenciesReady(job)).map(job => job.id),
    compose_job_ids: production.jobs.filter(job => job.kind === 'project' && !completed.has(job.id) && dependenciesReady(job)).map(job => job.id),
    blocked_reason: blockedReason,
    continuity_issues: continuityIssues,
  }
}

export function productionPlanEntries(root: TextCanvasNode, document: CanvasDocument) {
  const state = productionState(root, document)
  const effectiveStage = state.stale === 'script' ? 'script' : state.stale === 'storyboard' || state.timing.issues.length && root.production!.stage !== 'script' ? 'storyboard' : root.production!.stage
  const current = stages.indexOf(effectiveStage)
  const names = { script: '剧本', storyboard: '分镜', film: '成片' }
  const descriptions = { script: '读取来源，独立保存完整剧本，等待用户确认；不生成媒体。', storyboard: '自动完成设定、导演计划和逐镜分镜，复核时长后停止，等待用户点击分镜组的生成视频按钮采用分镜；不生成付费媒体。', film: '每次只确认和准备当前视频必要图片、生成该视频并原生提问验收；用户确认真实剪辑尾帧后才准备下一段。恢复原任务，不先批量生成全部首帧或预建后续容器，不把Plan勾选当成产物完成。' }
  return stages.map((stage, index) => ({
    stage,
    content: `[制作 ${root.id}] ${names[stage]}`,
    description: descriptions[stage],
    status: index < current || (stage === 'film' || stage === 'storyboard' && root.production!.stopAfter === 'storyboard') && index === current && state.ready && !state.stale && !state.timing.issues.length ? 'completed' : index === current ? 'in_progress' : 'pending',
    priority: 'high',
    metadata: { production_root_id: root.id, production_stage: stage },
  }))
}

export function productionRoot(document: CanvasDocument, selectedId?: string): TextCanvasNode | undefined {
  const roots = document.nodes.filter((node): node is TextCanvasNode => node.type === 'text' && Boolean(node.production))
  const selected = document.nodes.find(node => node.id === selectedId)
  const related = roots.find(root => root.id === selectedId || root.production!.jobs.some(job => job.nodeId === selectedId || selected?.type === 'group' && document.nodes.some(node => node.id === job.nodeId && node.groupId === selected.id)))
  return related ?? (roots.length === 1 ? roots[0] : undefined)
}

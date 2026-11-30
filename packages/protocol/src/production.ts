/**
 * [INPUT]: 画布节点、制作记录及其输入、时长复核、连续性和授权状态。
 * [OUTPUT]: 校验制作记录，定位操作根与产物，按分镜组选择制作方案输入并说明阻塞原因。
 * [POS]: 设计执行端与工作台共享制作规则。调用方可按语言呈现分镜方案的阻塞原因。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { validProductionVideoReview, type ProductionVideoReview, type ProductionVideoAttempt } from './production-video-review.ts'
import { validDurationRecommendation, type ProductionDurationRecommendation } from './production-duration.ts'
import type { CanvasDocument, CanvasGenerationInput, CanvasNode, TextCanvasNode } from './design-canvas.ts'
import { productionTimingState, shotTimingIssues, validProductionDuration, validTimingBudget, validTimingReview, type ProductionTimingBudget, type ProductionTimingReview } from './production-timing.ts'
import { productionContinuityIssues, validProductionContinuity, type ProductionContinuity } from './production-continuity.ts'
import { validProductionConfirmation, validProductionVideoSettings, type ProductionConfirmation, type ProductionVideoSettings } from './production-confirmation.ts'
import { type ProductionStartChoice } from './production-start.ts'
import { validProductionRevisionPlan, validProductionRevisionFrameInput, type ProductionRevision } from './production-revision.ts'

/** 操作类型创建后不变；不同操作通过输入快照关联，不共享制作阶段。 */
export type ProductionOperationKind = 'storyboard' | 'video'
export type ProductionJobKind = 'script' | 'assets' | 'storyboard' | 'plan' | 'image' | 'video'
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
  /** 外部成果作为只读输入；正文固定为本次创建时的版本。 */
  inputContent?: string
  /** 剧本工序产出的正文；经用户采用后才作为下游输入。 */
  adoptedContent?: string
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
  /** 下一段导航已被用户点击；验收本身不自动切换片段。 */
  /** Historical data only; no current operation writes this flag. */
  nextSegmentRequested?: true
  startChoice?: ProductionStartChoice
  /** 已退出当前计划但须保留原请求/产物的图片记录。 */
  retired?: true
  previousAttempts?: ProductionVideoAttempt[]
  reviewedSource?: string
  rejectedSource?: string
  approved?: boolean
  generationPaused?: true
  submitted?: CanvasGenerationInput
  referenceSources?: Record<string, string>
  outputSource?: string
  error?: string
  revisionId?: string
  revisionSettings?: ProductionVideoSettings
  segmentGroupId?: string
  /** 用户单独请求的视频制作方案对应的来源分镜组，不是视频片段组。 */
  storyboardGroupId?: string
}
export interface CanvasProduction {
  version: 2
  id: string
  source: { nodeId: string; content: string }
  revision: number
  kind: ProductionOperationKind
  sealed: boolean
  /** 由用户确认，不得从分镜合计反推或由 Agent 修改。 */
  targetDurationMs?: number
  durationRecommendation?: ProductionDurationRecommendation
  confirmation?: ProductionConfirmation
  videoSettings?: ProductionVideoSettings
  /** 可信片段卡片或已确认修订选中的目标；播放顺序不决定生成顺序。 */
  selectedVideoJobId?: string
  jobs: ProductionJob[]
  revisions?: ProductionRevision[]
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const id = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0

/** 内部操作记录不是用户文稿：它带有来源快照，画布分组、选择与结果统计都要跳过它。 */
export const isProductionRecord = (node: CanvasNode): boolean => node.type === 'text' && node.production?.id === node.id && node.sourceNodeId === node.production.source.nodeId

export function parseProduction(value: unknown): CanvasProduction {
  const fail = (): never => { throw new Error('invalid_canvas_production') }
  if (!record(value) || Object.keys(value).some(key => !['version', 'id', 'source', 'revision', 'kind', 'sealed', 'targetDurationMs', 'durationRecommendation', 'confirmation', 'videoSettings', 'selectedVideoJobId', 'jobs', 'revisions'].includes(key)) || value.version !== 2 || !id(value.id) || !record(value.source) || Object.keys(value.source).some(key => !['nodeId', 'content'].includes(key)) || !id(value.source.nodeId) || typeof value.source.content !== 'string' || !value.source.content.trim() || value.source.content.length > 20000 || !Number.isSafeInteger(value.revision) || (value.revision as number) < 0 || !['storyboard', 'video'].includes(String(value.kind)) || typeof value.sealed !== 'boolean' || !Array.isArray(value.jobs) || value.jobs.length < 1 || value.jobs.length > 500) return fail()
  if (value.targetDurationMs !== undefined && !validProductionDuration(value.targetDurationMs)) fail()
  if (value.durationRecommendation !== undefined && !validDurationRecommendation(value.durationRecommendation)) fail()
  if (value.confirmation !== undefined && !validProductionConfirmation(value.confirmation)) fail()
  if (value.videoSettings !== undefined && !validProductionVideoSettings(value.videoSettings)) fail()
  if (value.selectedVideoJobId !== undefined && (!id(value.selectedVideoJobId) || !value.jobs.some(job => record(job) && job.id === value.selectedVideoJobId && job.kind === 'video'))) fail()
  for (const job of value.jobs) {
    if (!record(job) || Object.keys(job).some(key => !['id', 'kind', 'title', 'nodeId', 'status', 'dependsOn', 'inputContent', 'adoptedContent', 'durationMs', 'timing', 'timingReview', 'order', 'members', 'media', 'continuity', 'imageRole', 'videoReview', 'nextSegmentRequested', 'startChoice', 'retired', 'previousAttempts', 'reviewedSource', 'rejectedSource', 'approved', 'generationPaused', 'submitted', 'referenceSources', 'outputSource', 'error', 'revisionId', 'revisionSettings', 'segmentGroupId', 'storyboardGroupId'].includes(key)) || !id(job.id) || !id(job.nodeId) || typeof job.title !== 'string' || !job.title.trim() || job.title.length > 200 || !['script', 'assets', 'storyboard', 'plan', 'image', 'video'].includes(job.kind as string) || !['pending', 'running', 'completed', 'failed'].includes(job.status as string) || !Array.isArray(job.dependsOn) || job.dependsOn.length > 500 || job.dependsOn.some(item => !id(item))) fail()
    if (job.inputContent !== undefined && (typeof job.inputContent !== 'string' || !job.inputContent.trim() || job.inputContent.length > 20000 || !['script', 'assets', 'storyboard', 'plan'].includes(String(job.kind)) || job.status !== 'completed')) fail()
    if (value.kind === 'storyboard' && ['image', 'video'].includes(String(job.kind)) || value.kind === 'video' && ['script', 'assets', 'storyboard'].includes(String(job.kind)) && job.inputContent === undefined) fail()
    if (job.adoptedContent !== undefined && (job.kind !== 'script' || job.inputContent !== undefined || job.status !== 'completed' || typeof job.adoptedContent !== 'string' || !job.adoptedContent.trim() || job.adoptedContent.length > 20000)) fail()
    if (job.revisionId !== undefined && !id(job.revisionId) || job.revisionSettings !== undefined && (job.kind !== 'video' || !id(job.revisionId) || !validProductionVideoSettings(job.revisionSettings))) fail()
    if (job.storyboardGroupId !== undefined && (job.kind !== 'plan' || !id(job.storyboardGroupId))) fail()
    if (job.segmentGroupId !== undefined && (job.kind !== 'video' || !id(job.segmentGroupId))) fail()
    if (job.generationPaused !== undefined && (job.kind !== 'video' || job.generationPaused !== true)) fail()
    if (job.retired !== undefined && (job.kind !== 'image' || job.retired !== true)) fail()
    if (job.startChoice !== undefined && (job.kind !== 'video' || !record(job.startChoice) || Object.keys(job.startChoice).some(key => !['method', 'mode'].includes(key)) || !['new_image', 'previous_tail', 'text', 'paused'].includes(String(job.startChoice.method)) || !['image_to_video', 'reference_image_to_video', 'first_last_to_video', 'text_to_video', 'last_frame_to_video'].includes(String(job.startChoice.mode)))) fail()
    if (job.continuity !== undefined && (job.kind !== 'video' || !validProductionContinuity(job.continuity))) fail()
    if (job.videoReview !== undefined && (job.kind !== 'video' || !validProductionVideoReview(job.videoReview))) fail()
    if (job.nextSegmentRequested !== undefined && (job.kind !== 'video' || job.nextSegmentRequested !== true)) fail()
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
        if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < 1 || seconds > 30) fail()
      }
      if (JSON.stringify(media).length > 30000) fail()
    }
    if (job.submitted !== undefined && (!record(job.submitted) || job.submitted.nodeId !== job.nodeId || job.submitted.kind !== job.kind || typeof job.submitted.prompt !== 'string' || !record(job.submitted.parameters) || JSON.stringify(job.submitted).length > 40000)) fail()
  }
  const result = value as unknown as CanvasProduction
  if (result.jobs.filter(job => job.kind === 'script').length !== 1 || result.kind === 'video' && !result.jobs.find(job => job.kind === 'script')!.inputContent) fail()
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
  if (value.revisions !== undefined) {
    if (!Array.isArray(value.revisions) || value.revisions.length > 50) fail()
    const revisionIds = new Set<string>()
    for (const revision of value.revisions as unknown[]) {
      if (!record(revision)) return fail()
      if (Object.keys(revision).some(key => !['id', 'createdAt', 'status', 'plan', 'replacedJobIds', 'baseJobs', 'frameInputs', 'firstReference', 'lastReference'].includes(key)) || !id(revision.id) || revisionIds.has(revision.id) || !Number.isFinite(revision.createdAt) || !['planning', 'working', 'completed', 'superseded'].includes(String(revision.status)) || !validProductionRevisionPlan(revision.plan) || !Array.isArray(revision.replacedJobIds) || !revision.replacedJobIds.length || revision.replacedJobIds.some(item => !id(item)) || new Set(revision.replacedJobIds).size !== revision.replacedJobIds.length || !Array.isArray(revision.frameInputs) || revision.frameInputs.length > 2 || !revision.frameInputs.every(validProductionRevisionFrameInput) || new Set(revision.frameInputs.map(frame => frame.side)).size !== revision.frameInputs.length) fail()
      revisionIds.add(revision.id as string)
      for (const field of ['firstReference', 'lastReference']) if (revision[field] !== undefined && (!record(revision[field]) || Object.keys(revision[field]).some(key => !['nodeId', 'jobId', 'tailOfJobId'].includes(key)) || Object.values(revision[field]).length !== 1 || !Object.values(revision[field]).every(id))) fail()
      parseProduction({ ...value, revisions: undefined, confirmation: undefined, selectedVideoJobId: undefined, jobs: revision.baseJobs })
    }
  }
  return structuredClone(result)
}

export function productionOutput(job: ProductionJob, nodes: CanvasNode[]): CanvasNode | undefined {
  const node = nodes.find(item => item.id === job.nodeId)
  if (!node) return undefined
  if (['script', 'assets', 'storyboard', 'plan'].includes(job.kind)) return node.type === 'text' && Boolean(node.content.trim()) ? node : undefined
  return node.type === job.kind && (node.type === 'image' || node.type === 'video') && !node.empty && node.source && (!job.outputSource || job.outputSource === node.source) ? node : undefined
}

export const productionResultUnknown = (job: ProductionJob) => job.status === 'failed' && /^media_(?:video_)?generation_unknown(?::|$)/.test(job.error ?? '')

export function productionNeedsApproval(job: ProductionJob, nodes: CanvasNode[]): boolean {
  if (productionResultUnknown(job)) return false
  if (!job.media || job.approved || job.status === 'running' || job.status === 'completed' && productionOutput(job, nodes)) return false
  if (job.status !== 'failed') return true
  return /^(?:media_(?:video_)?generation_(?:failed|expired)|canvas_generation_(?:not_resumable|target_changed|writeback_conflict|already_applied)|media_task_submission_interrupted)(?::|$)/.test(job.error ?? '')
}

/** 镜序关系不是素材依赖；只有实际挂载的视频/尾帧才要求前段产物就绪。 */
export function productionDependencyIds(production: CanvasProduction, job: ProductionJob) {
  const refs = job.media?.kind === 'image' ? job.media.reference ? [job.media.reference] : [] : job.media?.references ?? []
  const referenced = refs.flatMap(ref => ref.tailOfJobId ? [ref.tailOfJobId] : ref.jobId ? [ref.jobId] : production.jobs.filter(item => item.nodeId === ref.nodeId).map(item => item.id))
  return [...new Set([...job.dependsOn.filter(id => job.kind !== 'video' || production.jobs.find(item => item.id === id)?.kind !== 'video' || referenced.includes(id)), ...referenced])]
}

/** 只统计本次操作自身的工序；带 inputContent 或 adoptedContent 的记录是只读输入，不计入待办。 */
export function productionState(root: TextCanvasNode, document: CanvasDocument) {
  const production = root.production!
  const jobs = production.jobs.filter(job => !job.retired && job.inputContent === undefined && !(production.kind === 'storyboard' && job.kind === 'plan'))
  const completed = jobs.filter(job => job.status === 'completed' && productionOutput(job, document.nodes)).length
  const staleReferences = production.kind === 'video' && production.jobs.filter(job => !job.retired).some(job => Object.entries(job.referenceSources ?? {}).some(([nodeId, expected]) => {
    const node = document.nodes.find(item => item.id === nodeId)
    return !node || !('source' in node) || node.source !== expected
  }) || job.outputSource && document.nodes.some(node => node.id === job.nodeId && 'source' in node && node.source !== job.outputSource))
  const stale = staleReferences ? 'references' as const : undefined
  // 来源更新只提示差异，不覆盖下游，也不使已有成果不可用。
  const sourceUpdates = production.jobs.filter(job => job.inputContent !== undefined || job.adoptedContent !== undefined).flatMap(job => {
    const node = document.nodes.find(node => node.id === job.nodeId)
    return node?.type === 'text' && node.content === (job.inputContent ?? job.adoptedContent) ? [] : [{ node_id: job.nodeId, content: job.inputContent ?? job.adoptedContent!, current_content: node?.type === 'text' ? node.content : undefined }]
  })
  const original = document.nodes.find(node => node.id === production.source.nodeId)
  if (original?.type !== 'text' || original.content !== production.source.content) sourceUpdates.unshift({ node_id: production.source.nodeId, content: production.source.content, current_content: original?.type === 'text' ? original.content : undefined })
  const timing = productionTimingState(production, document.nodes, root)
  const continuity = productionContinuityIssues(production, document.nodes)
  const ready = production.sealed && jobs.length > 0 && completed === jobs.length && (production.kind !== 'storyboard' || !timing.issues.length)
  const failed = jobs.filter(job => job.status === 'failed').length
  return { jobs, completed, total: jobs.length, ready, failed, stale, sourceUpdates, timing, continuity }
}

// 执行端未指定展示语言时，继续沿用原有的错误说明。
const storyboardPlanReasons = {
  selectStoryboard: "请选择包含分镜正文的分镜组",
  checkSource: "未找到唯一的分镜方案归属，请先核对来源",
  unlock: "分镜组、来源方案或分镜已锁定，请先解锁",
  confirmScript: "请先确认采用剧本",
  finishVisuals: "请先完成视觉设定",
  finishShots: "请先完成本组分镜正文",
  reviewTiming: "请先完成当前分镜正文的时长复核",
}

/** 按实际分组成员与来源任务归属确定可生成制作方案的分镜。 */
export function productionStoryboardPlanScope(
  document: CanvasDocument,
  groupId: string,
  explain: (reason: keyof typeof storyboardPlanReasons) => string = reason => storyboardPlanReasons[reason],
): { root?: TextCanvasNode; nodeIds: string[]; blockedReason?: string } {
  const group = document.nodes.find(node => node.id === groupId && node.type === 'group')
  const members = document.nodes.filter(node => node.groupId === groupId)
  if (!group || !members.length || members.some(node => node.type !== 'text' || node.textRole !== 'storyboard')) return { nodeIds: [], blockedReason: explain('selectStoryboard') }
  const roots = document.nodes.filter((node): node is TextCanvasNode => node.type === 'text' && node.production?.kind === 'storyboard' && members.every(member => node.production!.jobs.some(job => job.kind === 'storyboard' && job.nodeId === member.id && job.inputContent === undefined)))
  if (roots.length !== 1) return { nodeIds: [], blockedReason: explain('checkSource') }
  const root = roots[0]!
  const shots = root.production!.jobs.filter(job => job.kind === 'storyboard' && members.some(member => member.id === job.nodeId)).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const scope = { root, nodeIds: shots.map(job => job.nodeId) }
  if (root.locked || group.locked || members.some(node => node.locked)) return { ...scope, blockedReason: explain('unlock') }
  const script = root.production!.jobs.find(job => job.kind === 'script')
  if (!script || script.inputContent === undefined && script.adoptedContent === undefined) return { ...scope, blockedReason: explain('confirmScript') }
  if (root.production!.jobs.some(job => job.kind === 'assets' && (job.status !== 'completed' || !productionOutput(job, document.nodes)))) return { ...scope, blockedReason: explain('finishVisuals') }
  for (const job of shots) {
    const node = members.find(node => node.id === job.nodeId)!
    if (job.status !== 'completed' || node.type !== 'text' || !node.content.trim()) return { ...scope, blockedReason: explain('finishShots') }
    if (shotTimingIssues(job, node.content).length) return { ...scope, blockedReason: explain('reviewTiming') }
  }
  return scope
}

/** 按实际归属找操作根，不回退到画布上唯一但无关的操作。 */
export function productionRoot(document: CanvasDocument, selectedId?: string): TextCanvasNode | undefined {
  const roots = document.nodes.filter((node): node is TextCanvasNode => node.type === 'text' && Boolean(node.production))
  const selected = document.nodes.find(node => node.id === selectedId)
  const related = roots.find(root => root.id === selectedId || [...root.production!.jobs, ...(root.production!.revisions ?? []).flatMap(revision => revision.baseJobs)].some(job => job.nodeId === selectedId || selected?.type === 'group' && document.nodes.some(node => node.id === job.nodeId && node.groupId === selected.id)))
  return related ?? (roots.length === 1 ? roots[0] : undefined)
}

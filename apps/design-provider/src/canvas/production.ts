import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { productionStoryboardPlanScope, productionDependencyIds, productionVideoOrder, productionDurationSource, productionDurationAnswer, validDurationRecommendation, parseProduction, productionOutput, productionState, productionDurationIssues, shotTimingIssues, validProductionDuration, validTimingBudget, type ProductionConfirmation, type ProductionTimingIssue, type CanvasAtomicOperation, type CanvasDocument, type CanvasOperation, type CanvasProduction, type ProductionJob, type TextCanvasNode } from '@monkeyai/protocol'
import type { DesignCanvasService } from './service.ts'
import type { CanvasGenerationService } from './generation.ts'
import { placementNear, textPlacementNear } from './source-placement.ts'
import { buildProductionConfirmation } from './production-questions.ts'
import { type StoryGroupInput } from './story-groups.ts'
import { productionPlanIssues } from './production-plan.ts'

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
const scriptNode = (document: CanvasDocument, production: CanvasProduction) => {
  const job = production.jobs.find(job => job.kind === 'script')!
  const node = document.nodes.find(node => node.id === job.nodeId && node.type === 'text') as TextCanvasNode | undefined
  const content = job.inputContent ?? job.adoptedContent ?? node?.content ?? fail('production_source_unavailable')
  return { ...(node ?? source(document, production.id)), id: job.nodeId, content }
}
const dependenciesReady = (job: ProductionJob, production: CanvasProduction, document: CanvasDocument) => productionDependencyIds(production, job).every(id => {
  const dependency = task(production, id)
  if (production.kind === 'storyboard' && job.kind === 'storyboard' && dependency.kind === 'plan') return true
  return dependency.inputContent !== undefined || dependency.status === 'completed' && productionOutput(dependency, document.nodes)
})
const requireCurrent = (root: TextCanvasNode, document: CanvasDocument) => {
  if (productionState(root, document).stale) fail('production_inputs_changed')
}

const confirmationFingerprint = (root: TextCanvasNode, document: CanvasDocument) => {
  const { confirmation: _confirmation, revision: _revision, ...production } = root.production!
  // 直接编辑文稿或替换素材不一定增加制作 revision，同时绑定实际输入。
  const ids = new Set([root.id, ...root.production!.jobs.map(job => job.nodeId), ...root.production!.jobs.flatMap(job => job.videoReview?.tailFrame ? [job.videoReview.tailFrame.nodeId] : []), ...root.production!.jobs.flatMap(job => job.media?.kind === 'image' ? job.media.reference?.nodeId ? [job.media.reference.nodeId] : [] : job.media?.references.flatMap(ref => ref.nodeId ? [ref.nodeId] : []) ?? [])])
  const inputs = document.nodes.filter(node => ids.has(node.id) && !root.production!.jobs.some(job => job.nodeId === node.id && job.inputContent !== undefined)).map(node => ({ id: node.id, type: node.type, ...(node.type === 'text' ? { content: node.content } : 'source' in node ? { source: node.source, ...(node.type === 'video' ? { durationMs: node.durationMs, trimStartMs: node.trimStartMs ?? 0, trimEndMs: node.trimEndMs ?? node.durationMs } : {}) } : {}) }))
  return createHash('sha256').update(JSON.stringify({ production, inputs })).digest('hex')
}

/** 分镜文稿与操作状态原子保存；历史媒体只能恢复原请求，不能由此提交新生成。 */
const storyboardVideoPlanId = (groupId: string) => `video-plan-${createHash('sha256').update(groupId).digest('hex').slice(0, 32)}`
const isStoryboardVideoPlan = (job: ProductionJob) => job.kind === 'plan' && Boolean(job.storyboardGroupId) && job.id === storyboardVideoPlanId(job.storyboardGroupId!)
function storyboardVideoPlanInput(document: CanvasDocument, root: TextCanvasNode, job: ProductionJob) {
  const group = document.nodes.find(node => node.type === 'group' && node.id === job.storyboardGroupId)
  const scope = productionStoryboardPlanScope(document, group?.id ?? '')
  const shotIds = scope.nodeIds.map(id => root.production!.jobs.find(job => job.nodeId === id && job.kind === 'storyboard')?.id)
  const valid = scope.root?.id === root.id && !scope.blockedReason && isDeepStrictEqual(shotIds, job.dependsOn)
  return { group, scope, valid, blockedReason: scope.blockedReason ?? (valid ? undefined : '分镜组成员或镜序已变化，请重新点击生成视频制作方案') }
}

export class CanvasProductionService {
  private readonly active = new Map<string, Promise<Record<string, unknown>>>()
  private readonly canvas: DesignCanvasService
  private readonly generations: CanvasGenerationService
  private readonly changed: Changed
  constructor(canvas: DesignCanvasService, generations: CanvasGenerationService, changed: Changed) {
    this.canvas = canvas; this.generations = generations; this.changed = changed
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
      return { ...result, ...await this.call(sessionId, { root_id: args.root_id, action: 'read', job_id: args.job_id }) }
    }
    if (['read', 'plan', 'resume_task', 'answer_confirmation'].includes(String(args.action)) && typeof args.root_id === 'string') {
      const grouped = await this.groupMedia(sessionId, args.root_id)
      result.document = grouped.document
      if (grouped.errors.length) result.grouping_errors = grouped.errors
    }
    return result
  }

  /** 收纳失败不能把已成功的媒体标成失败或触发重生成；读取旧制作时按真实记录补收纳。 */
  private async groupMedia(sessionId: string, rootId: string) {
    let { document } = await this.canvas.get(sessionId)
    const root = document.nodes.find(node => node.id === rootId)
    const production = root?.type === 'text' ? root.production : undefined
    const sourceId = production?.jobs.find(job => job.kind === 'script')?.nodeId
    const errors: Array<{ kind: StoryGroupInput['kind']; segment_id?: string; error: string }> = []
    if (!production || !sourceId || !document.nodes.some(node => node.id === sourceId && node.type === 'text')) return { document, errors }
    const videos = productionVideoOrder(production)
    const selectedId = production.selectedVideoJobId ?? videos[0]?.id
    const groups: StoryGroupInput[] = []
    const boundGroups = new Map<StoryGroupInput, string | undefined>()
    const assigned = new Set<string>()
    const byId = new Map(document.nodes.map(node => [node.id, node]))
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
    for (const group of groups.filter(group => group.node_ids.length)) {
      try {
        const result = await this.canvas.groupStoryAssets(sessionId, group, boundGroups.get(group))
        document = result.document
        if (result.operation) this.changed(sessionId, { operation: result.operation, document })
      } catch (error) {
        const reason = record(error) && record(error.data) && typeof error.data.reason === 'string' ? error.data.reason : error instanceof Error ? error.message : String(error)
        const video = group.kind === 'clips' ? production.jobs.find(job => job.kind === 'video' && job.segmentGroupId === boundGroups.get(group)) : undefined
        errors.push({ kind: group.kind, ...(group.segment_id ? { segment_id: video?.nodeId ?? group.segment_id } : {}), error: reason.slice(0, 2000) })
      }
    }
    return { document, errors }
  }

  private async execute(sessionId: string, args: Record<string, unknown>, user: boolean, progress: (status: string, elapsedMs: number) => void, confirmation?: ProductionConfirmation): Promise<Record<string, unknown>> {
    if (typeof args.root_id !== 'string') return fail('invalid_production_root')
    const rootId = args.root_id
    if (['set_duration', 'answer_confirmation'].includes(String(args.action)) && !user) fail('production_user_confirmation_required')
    if (args.target_duration_ms !== undefined && args.action !== 'set_duration') fail('production_target_duration_user_only')
    if (args.action === 'set_duration') return this.mutate(sessionId, rootId, this.revision(args), (_document, _root, production) => {
      if (production.kind !== 'storyboard') fail('production_target_duration_frozen')
      if (!validProductionDuration(args.target_duration_ms)) fail('production_target_duration_required')
      if (production.targetDurationMs !== args.target_duration_ms) production.sealed = false
      production.targetDurationMs = args.target_duration_ms
      return []
    }, confirmation)
    if (args.action === 'create_storyboards') {
      const kind = 'storyboard'
      if (typeof args.operation_id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(args.operation_id)) fail('production_operation_id_required')
      const operationId = args.operation_id
      const result = await this.canvas.apply(sessionId, undefined, document => {
        const existing = document.nodes.find(node => node.id === operationId)
        if (existing) {
          if (existing.type !== 'text' || existing.production?.kind !== kind || existing.production.source.nodeId !== rootId || existing.production.source.content !== args.expected_source_content) fail('production_operation_id_conflict')
          return { type: 'node.update', nodeId: existing.id, patch: { type: 'text', production: existing.production } }
        }
        const original = source(document, rootId)
        if (!original.content.trim() || original.content !== args.expected_source_content) fail('production_source_content_conflict')
        const root: TextCanvasNode = { ...structuredClone(original), id: operationId, title: `${(original.title || '文稿').slice(0, 160)} · 分镜方案`, sourceNodeId: original.id, sourceContent: original.content, zIndex: document.nodes.length }
        delete root.production; delete root.archivedProduction; delete root.versions; delete root.groupId; delete root.hidden; delete root.locked
        Object.assign(root, textPlacementNear(document, original, root, undefined))
        const adopted = original.textRole === 'script'
        const jobs: ProductionJob[] = [
          { id: 'script', kind: 'script', title: '剧本', nodeId: adopted ? original.id : randomUUID(), status: adopted ? 'completed' : 'pending', dependsOn: [], ...(adopted ? { inputContent: root.content } : {}) },
          { id: 'assets', kind: 'assets', title: '视觉设定', nodeId: randomUUID(), status: 'pending', dependsOn: ['script'] },
        ]
        root.production = parseProduction({ version: 2, id: operationId, source: { nodeId: original.id, content: original.content }, revision: 0, kind, sealed: false, ...(original.production?.targetDurationMs === undefined ? {} : { targetDurationMs: original.production.targetDurationMs }), jobs })
        const operations: CanvasAtomicOperation[] = [{ type: 'node.create', node: root }]
        return { type: 'node.batch', operations }
      })
      this.changed(sessionId, result)
      return this.call(sessionId, { root_id: operationId, action: 'read' })
    }
    if (args.action === 'prepare_video_plan') {
      await this.mutate(sessionId, rootId, this.revision(args), (document, root, production) => {
        if (production.kind !== 'storyboard' || typeof args.group_id !== 'string') fail('production_wrong_stage')
        const scope = productionStoryboardPlanScope(document, args.group_id)
        if (scope.root?.id !== root.id || scope.blockedReason) fail('production_video_plan_source_unavailable')
        this.canvas.activity.assertIdle(sessionId, [root.id, args.group_id, ...scope.nodeIds])
        const id = storyboardVideoPlanId(args.group_id)
        const existing = production.jobs.find(job => job.id === id)
        if (existing && (!isStoryboardVideoPlan(existing) || existing.storyboardGroupId !== args.group_id)) fail('production_video_plan_conflict')
        const node = existing ? document.nodes.find(node => node.id === existing.nodeId) : undefined
        if (node?.locked || document.nodes.some(group => group.id === node?.groupId && group.locked)) fail('canvas_node_locked')
        if (node) this.canvas.activity.assertIdle(sessionId, [node.id])
        const dependsOn = scope.nodeIds.map(nodeId => production.jobs.find(job => job.kind === 'storyboard' && job.nodeId === nodeId)!.id)
        if (existing) { existing.status = 'pending'; existing.dependsOn = dependsOn; delete existing.error }
        else production.jobs.push({ id, kind: 'plan', title: '视频制作方案', nodeId: randomUUID(), status: 'pending', dependsOn, storyboardGroupId: args.group_id })
        return []
      })
      return this.call(sessionId, { root_id: rootId, action: 'read', job_id: storyboardVideoPlanId(args.group_id as string) })
    }
    if (args.action === 'recommend_duration') return this.mutate(sessionId, rootId, this.revision(args), (document, root, production) => {
      if (production.kind === 'video') fail('production_duration_recommendation_frozen')
      const current = productionDurationSource(production, document.nodes, root) ?? fail('production_source_empty')
      if (args.expected_source_content !== current.content) fail('production_duration_recommendation_source_conflict')
      const recommendation = { sourceNodeId: current.id, sourceContent: current.content, timing: args.timing, recommendedDurationMs: args.recommended_duration_ms, notes: args.notes }
      if (!validDurationRecommendation(recommendation)) fail('production_duration_recommendation_invalid')
      production.durationRecommendation = structuredClone(recommendation)
      return []
    })
    if (args.action === 'prepare_confirmation') {
      if (!['duration', 'script_review'].includes(String(args.confirmation_kind))) fail('invalid_production_confirmation_kind')
      const { document } = await this.canvas.get(sessionId)
      const { root, production } = manifest(document, rootId)
      const fingerprint = confirmationFingerprint(root, document)
      const existing = production.confirmation
      const prepared = buildProductionConfirmation(root, document, args.confirmation_kind as 'duration' | 'script_review')
      if (existing) {
        const { id: _id, revision: _revision, fingerprint: _fingerprint, ...definition } = existing
        if (existing.revision === production.revision && existing.fingerprint === fingerprint && isDeepStrictEqual(definition, prepared)) return this.call(sessionId, { root_id: rootId, action: 'read' })
      }
      await this.mutate(sessionId, rootId, this.revision(args), (document, root, production) => {
        if (confirmationFingerprint(root, document) !== fingerprint) fail('production_confirmation_changed')
        production.confirmation = { ...prepared, id: randomUUID(), revision: production.revision + 1, fingerprint: confirmationFingerprint(root, document) }
        return []
      })
      return this.call(sessionId, { root_id: rootId, action: 'read' })
    }
    if (args.action === 'answer_confirmation') {
      const { document } = await this.canvas.get(sessionId)
      const { production } = manifest(document, rootId)
      const pending = production.confirmation
      if (!pending || !['duration', 'script_review'].includes(pending.kind) || pending.id !== args.confirmation_id || pending.revision !== args.expected_revision) return fail('production_confirmation_changed')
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
      if (pending.kind === 'script_review') return this.mutate(sessionId, rootId, pending.revision, (document, _root, production) => {
        if (!custom && selected === firstQuestion.options[0]!.label) {
          const script = task(production, pending.jobIds?.[0]), output = productionOutput(script, document.nodes)
          if (output?.type !== 'text') fail('production_confirmation_changed')
          script.adoptedContent = output.content
        }
        return []
      }, pending)
      if (pending.kind === 'duration') {
        if (selected === '暂不确认') return this.mutate(sessionId, rootId, pending.revision, () => [], pending)
        const duration = productionDurationAnswer(selected)
        if (duration === undefined) return this.mutate(sessionId, rootId, pending.revision, () => [], pending)
        return this.call(sessionId, { root_id: rootId, action: 'set_duration', expected_revision: pending.revision, target_duration_ms: duration }, true, progress, pending)
      }
      return fail('invalid_production_confirmation_kind')
    }
    if (args.action === 'read') {
      const { document } = await this.canvas.get(sessionId)
      const { root, production } = manifest(document, rootId)
      const tasks = await this.generations.list(sessionId, document)
      const { jobs: _jobs, ...state } = productionState(root, document)
      const recommendation = state.timing.recommendation
      const needsDuration = production.kind === 'storyboard' && production.targetDurationMs === undefined && !recommendation.required && !recommendation.provisional
      const recommendAction = production.kind === 'storyboard' && recommendation.required ? { tool: 'canvas_production', arguments: { root_id: rootId, action: 'recommend_duration', expected_revision: production.revision }, source_node_id: recommendation.sourceNodeId, required_arguments: ['expected_source_content', 'timing', 'recommended_duration_ms', 'notes'], note: '读取source_node_id完整正文作为expected_source_content，独立于目标片长按对白、动作、停顿、反应和交接估时；顺序事件累加，真实并行才重叠。补齐完整timing、recommended_duration_ms和notes，不按字数或分镜合计反推。来源暂估先写完整剧本，不询问片长；已有可行用户目标沿用。' } : undefined
      const planIssues = production.kind === 'storyboard' ? productionPlanIssues(production) : []
      let nextAction: Record<string, unknown> | undefined
      const repairable = !state.stale
      const timingIssue = production.kind !== 'video' && repairable ? state.timing.issues.find(issue => issue.jobId) : undefined
      const timingJob = timingIssue ? production.jobs.find(job => job.id === timingIssue.jobId) : undefined
      const timingNode = timingJob ? document.nodes.find(node => node.id === timingJob.nodeId) : undefined
      const timingRepair = timingIssue && timingJob && timingNode?.type === 'text' ? {
        job_id: timingJob.id, action: timingIssue.code.startsWith('production_timing_review_') ? 'review_timing' : 'write', expected_revision: production.revision, expected_content: timingNode.content,
        then: 'read 后第二遍 review_timing；必须给真实完整的 timing.events，不用占位预算或改短镜长，逐镜处理后再读下一项。',
      } : undefined
      if (!nextAction && timingRepair && production.kind === 'storyboard') nextAction = {
        tool: 'canvas_production', arguments: { root_id: rootId, action: timingRepair.action, job_id: timingRepair.job_id, expected_revision: production.revision },
        source_node_id: timingNode!.id,
        required_arguments: timingRepair.action === 'review_timing' ? ['expected_content', 'passed', 'notes', 'timing'] : ['content', 'expected_source_content', 'timing'],
        note: '这是Agent应继续完成的内部逐镜复核，不是等待用户选择。读取document.nodes中该文稿完整正文；review_timing以其作为expected_content，第二遍逐句核算完整起势、原文对白、动作、停顿、反应和交接，检查无理由碎镜并在notes说明保留切点的依据；事件区间并集须覆盖镜长，不把并行动作重复计时或只加长秒数留空。所属候选生成段另规划两端合计默认2秒、有依据才增至4秒的剪辑余量，逐端写原动作准备/自然延续/已有反应及依据，不新增剧情或静止填充，不重复计入成片，不自动改已有请求。若需write，保留叙事并从script读取expected_source_content。不得默认批量通过、删词或改短镜长；有实质内容/时长冲突才同轮调用AskUserQuestion。执行后read处理下一镜，复核全部完成后按read继续；recovery.storyboard_complete存在时本次分镜生成结束，本轮不自动创建视频任务。用户可继续编辑分镜，不提示已移除的视频制作入口。',
      }
      let confirmationKind: ProductionConfirmation['kind'] | undefined
      const script = production.jobs.find(job => job.kind === 'script')!
      if (production.kind === 'storyboard' && script.inputContent === undefined && script.status === 'completed' && script.adoptedContent === undefined) confirmationKind = 'script_review'
      else if (needsDuration) confirmationKind = 'duration'
      if (confirmationKind) {
        const pending = production.confirmation
        nextAction = pending?.kind === confirmationKind && pending.revision === production.revision && pending.fingerprint === confirmationFingerprint(root, document)
          ? { tool: 'AskUserQuestion', arguments: { questions: pending.questions }, note: '在同一轮等待真实用户回答；界面先保存确认再返回，回答后read继续。跳过、拒绝或要求修改时暂停依赖动作，不重复提问。' }
          : { tool: 'canvas_production', arguments: { root_id: rootId, action: 'prepare_confirmation', confirmation_kind: confirmationKind, expected_revision: production.revision } }
      }
      if (recommendAction && confirmationKind !== 'script_review' && !state.stale) nextAction = recommendAction
      if (production.kind === 'storyboard' && production.jobs.some(job => job.kind === 'script' && job.inputContent === undefined && job.status !== 'completed')) nextAction = {
        tool: 'canvas_production', arguments: { root_id: rootId, action: 'write', job_id: 'script', expected_revision: production.revision },
        source_node_id: rootId, required_arguments: ['content', 'expected_source_content'],
        note: '来源初估仅用于内部规划，不询问片长、不把暂估写成已确认目标。读取完整来源并写出完整可拍剧本；保存后read，按完整剧本估时再确认一次片长。',
      }
      if (!nextAction && production.kind === 'storyboard' && !production.sealed && !planIssues.length && !state.timing.issues.length && production.jobs.some(job => job.kind === 'storyboard')) nextAction = { tool: 'canvas_production', arguments: { root_id: rootId, action: 'plan', expected_revision: production.revision, jobs: [], sealed: true }, note: '当前分镜内容、镜序和时长已完成核对，只登记当前分镜清单完成；这不是视频制作方案，不创建任何媒体任务。后续用户仍可删改合并并重新核对。' }
      const durationConfirmation = production.confirmation
      if (!state.stale && durationConfirmation?.kind === 'duration' && durationConfirmation.revision === production.revision && durationConfirmation.fingerprint === confirmationFingerprint(root, document)) {
        nextAction = { tool: 'AskUserQuestion', arguments: { questions: durationConfirmation.questions }, note: '这是目标片长及取舍的唯一确认入口；原样询问，界面将真实回答保存为目标。不得另拟“延长或删减”问题再补问一次。回答后read，目标已满足内容时直接继续。' }
      }
      const recorded = [...new Map([...(production.revisions ?? []).flatMap(revision => revision.baseJobs), ...production.jobs].map(job => [job.nodeId, job])).values()]
      const submittedTasks = recorded.filter(job => job.submitted && (job.status !== 'completed' || !productionOutput(job, document.nodes))).map(job => {
        const saved = tasks.find(item => item.request.nodeId === job.nodeId)
        return { job_id: job.id, node_id: job.nodeId, archived: !production.jobs.some(current => current.nodeId === job.nodeId), resumable: Boolean(saved?.resumable), provider_task: saved?.providerTask, error: saved?.error ?? job.error, action: 'resume_task' }
      })
      // 历史读取只报告原请求；不挑选片段、不签发旧确认、不建议新提交。
      if (production.kind === 'video') nextAction = undefined
      // 分镜组方案只恢复本轮明确指定的任务，普通读取不能代选历史待办。
      const requestedStoryboardPlan = production.kind === 'storyboard' && typeof args.job_id === 'string' ? production.jobs.find(job => job.id === args.job_id && isStoryboardVideoPlan(job)) : undefined
      const storyboardPlan = production.kind === 'storyboard' ? production.jobs.find(job => isStoryboardVideoPlan(job) && job.id === args.job_id && (job.status !== 'completed' || !productionOutput(job, document.nodes))) : undefined
      const storyboardPlanInput = storyboardPlan ? storyboardVideoPlanInput(document, root, storyboardPlan) : undefined
      if (storyboardPlan) {
        const saved = productionOutput(storyboardPlan, document.nodes)
        nextAction = storyboardPlanInput!.valid ? { tool: 'canvas_production', arguments: { root_id: rootId, action: 'write', job_id: storyboardPlan.id, expected_revision: production.revision, ...(saved?.type === 'text' ? { expected_content: saved.content } : {}) }, source_node_id: script.nodeId, required_arguments: ['content', 'expected_source_content'], note: '用户仅要求生成本分镜组的视频制作方案。依据recovery.video_plan.node_ids中的当前完整分镜，保存可读的分段、逐镜执行正文、核心镜长、生成时长建议、逐端剪辑余量、首尾画面与参考要求、衔接及声音说明；不能只写摘要或待补占位。已知模型能力才写合法档位，未知项明确待确认，不猜已选参数。expected_source_content使用已采用script快照；保存后停止，不创建视频操作、媒体任务、空片段组或工程，不签发视频参数/生成授权。' } : undefined
      }
      if (requestedStoryboardPlan && !storyboardPlan) nextAction = undefined
      // 恢复入口置前，完整文稿仍由 document 返回。
      return {
        root_id: rootId, revision: production.revision,
        next_action: nextAction,
        recovery: {
          video_plan: storyboardPlan ? { job_id: storyboardPlan.id, group_id: storyboardPlanInput!.group?.id, node_ids: storyboardPlanInput!.scope.nodeIds, blocked_reason: storyboardPlanInput!.blockedReason, note: '此处只交付方案文稿，保存完成后结束本轮；视频生成入口仍保持移除。' } : undefined,
          missing_manuscripts: production.jobs.filter(job => job.status === 'completed' && job.inputContent === undefined && !(production.kind === 'storyboard' && job.kind === 'plan') && ['script', 'assets', 'storyboard', 'plan'].includes(job.kind) && !productionOutput(job, document.nodes)).map(job => ({ job_id: job.id, kind: job.kind, node_id: job.nodeId })),
          reentry_note: '记录完成不等于实际产物存在。恢复已有操作先核对真实文稿、素材和原请求ID；缺失提示不是补齐或新生成授权。不从分镜新建视频操作，不重建已有视频任务，不提示已移除的分组制作按钮。',
          storyboard_complete: production.kind === 'storyboard' && state.ready && !nextAction && !storyboardPlan ? { root_id: rootId, note: '本次分镜生成已完成，停止执行并保留当前画布。不创建视频任务或工程，不提示已移除的视频制作入口。' } : undefined,
          user_action: needsDuration ? { action: 'confirm_target_duration', root_id: rootId, title: root.title, tool: 'canvas_production', arguments: { root_id: rootId, action: 'prepare_confirmation', confirmation_kind: 'duration', expected_revision: production.revision }, location: '现有 AskUserQuestion 问答', note: '按返回的questions原样调用AskUserQuestion并等待；系统保存实际用户回答后自动继续，不需要制作面板或再点开始。'  } : undefined,
          duration_recommendation: recommendAction,
          duration_conflict: !recommendation.provisional && state.timing.issues.some(issue => issue.code === 'production_content_duration_overloaded') ? { target_duration_ms: production.targetDurationMs, content_duration_ms: recommendation.contentDurationMs, recommended_duration_ms: recommendation.recommendation!.recommendedDurationMs, note: '当前内容放不下；延长与取舍统一用prepare_confirmation(duration)签发并原样AskUserQuestion，由界面一次保存目标，不另拟“延长到N秒”问题后再补问目标片长。内容取舍可在该问答自定义反馈，先理解全部条件再讨论。用户刚选择自定义短片长或暂缓后暂停，不循环重问、不自动删改剧情；改稿后重新估时。' } : undefined,
          timing_repair: timingRepair,
          plan_repair: planIssues.length ? { issues: planIssues, note: '这是实际分镜清单的逐项缺口，不登记媒体任务或工程。' } : undefined,
          submitted_tasks: submittedTasks,
          note: '仅显式resume_task(node_id)查询当前或归档版本的原请求。每次用户继续最多查询一次，结果仍未知就保留原ID和诊断并暂停；不新POST、重试、改模型或重复计费。没有真实任务ID不能声称正在生成。',
        },
        state: { stage: production.kind, sealed: production.sealed, ...state },
        document, production, generation_tasks: tasks.filter(item => recorded.some(job => job.nodeId === item.request.nodeId)),
        unassigned_generation_tasks: tasks.filter(item => !recorded.some(job => job.nodeId === item.request.nodeId)),

      }
    }
    if (args.action === 'plan') {
      const latest = await this.canvas.get(sessionId)
      const current = manifest(latest.document, rootId)
      if (this.revision(args) !== current.production.revision) fail('production_revision_conflict')
      requireCurrent(current.root, latest.document)
      if (!Array.isArray(args.jobs)) fail('invalid_production_plan:jobs must be an array; pass [] when only updating sealed or remove_job_ids')
      if (args.jobs.length > 500) fail('invalid_production_plan:jobs must contain at most 500 entries')
      if (typeof args.sealed !== 'boolean') fail('invalid_production_plan:sealed is required and must be a boolean; use false while planning or true when the job list is complete; this does not authorize media generation')
      if (current.production.kind !== 'storyboard') fail('production_wrong_stage')
      const jobs = args.jobs
      return this.mutate(sessionId, rootId, this.revision(args), (document, root, production) => {
      requireCurrent(root, document)
      if (!Array.isArray(args.jobs)) fail('invalid_production_plan:jobs must be an array; pass [] when only updating sealed or remove_job_ids')
      if (args.jobs.length > 500) fail('invalid_production_plan:jobs must contain at most 500 entries')
      if (typeof args.sealed !== 'boolean') fail('invalid_production_plan:sealed is required and must be a boolean; use false while planning or true when the job list is complete; this does not authorize media generation')
      const operations: CanvasAtomicOperation[] = []
      for (const value of jobs) {
        if (!record(value) || Object.keys(value).some(key => !['id', 'kind', 'title', 'dependsOn', 'durationMs', 'order'].includes(key))) fail('invalid_production_job')
        const definition = value as unknown as Pick<ProductionJob, 'id' | 'kind' | 'title' | 'dependsOn' | 'durationMs' | 'order'>
        if (definition.kind !== 'storyboard') fail('production_wrong_stage')
        const existing = production.jobs.find(job => job.id === definition.id)
        if (existing && existing.kind !== 'storyboard') fail('production_job_frozen')
        const dependencies = [...new Set((definition.dependsOn ?? []).filter(id => !production.jobs.some(job => job.id === id && job.kind === 'plan')))]
        const candidate = { ...definition, dependsOn: dependencies, nodeId: existing?.nodeId ?? randomUUID(), status: 'pending' as const }
        if (existing) {
          const oldDefinition = { id: existing.id, kind: existing.kind, title: existing.title, dependsOn: existing.dependsOn, ...(existing.durationMs === undefined ? {} : { durationMs: existing.durationMs }), ...(existing.order === undefined ? {} : { order: existing.order }) }
          if (isDeepStrictEqual(oldDefinition, { ...definition, dependsOn: dependencies })) continue
          if (existing.status !== 'pending' && existing.status !== 'completed' || existing.submitted) fail('production_job_frozen')
          const keepContent = existing.status === 'completed' && existing.durationMs === candidate.durationMs
          production.jobs.splice(production.jobs.indexOf(existing), 1, keepContent ? { ...candidate, status: existing.status, ...(existing.timing ? { timing: existing.timing } : {}), ...(existing.timingReview ? { timingReview: existing.timingReview } : {}) } : candidate)
        } else production.jobs.push(candidate)
      }
      if (args.remove_job_ids !== undefined) {
        if (!Array.isArray(args.remove_job_ids) || args.remove_job_ids.some(id => typeof id !== 'string') || new Set(args.remove_job_ids).size !== args.remove_job_ids.length) fail('invalid_production_job_removal')
        for (const id of args.remove_job_ids) {
          const job = task(production, id)
          const storyboard = production.kind === 'storyboard' && job.kind === 'storyboard' && job.inputContent === undefined
          if (!storyboard) fail('production_job_removal_not_allowed')
          if (storyboard) {
            const node = document.nodes.find(node => node.id === job.nodeId)
            if (node?.locked || document.nodes.some(group => group.id === node?.groupId && group.locked)) fail('canvas_node_locked')
            this.canvas.activity.assertIdle(sessionId, [job.nodeId])
            if (node) operations.push({ type: 'node.delete', nodeId: job.nodeId })
            for (const other of production.jobs) other.dependsOn = other.dependsOn.filter(id => id !== job.id)
          }
          production.jobs = production.jobs.filter(other => other.id !== job.id)
        }
      }
      if (production.kind === 'storyboard' && Array.isArray(args.remove_job_ids) && args.remove_job_ids.length) production.jobs.filter(job => job.kind === 'storyboard').sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).forEach((job, index) => { job.order = index + 1 })
      production.sealed = args.sealed as boolean
      parseProduction(production)
      if (production.sealed) this.validatePlan(production, document)
      return operations
      })
    }
    if (args.action === 'review_timing') return this.mutate(sessionId, rootId, this.revision(args), (document, root, production) => {
      requireCurrent(root, document)
      const job = task(production, args.job_id)
      if (production.kind !== 'storyboard' || job.inputContent !== undefined || job.kind !== 'storyboard' || job.status !== 'completed') fail('production_wrong_stage')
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
        if (job.inputContent !== undefined || (production.kind === 'video' ? job.kind !== 'plan' : !['script', 'assets', 'storyboard', 'plan'].includes(job.kind))) fail('production_wrong_stage')
        if (production.kind === 'storyboard' && job.kind === 'plan') {
          const input = storyboardVideoPlanInput(document, root, job)
          if (!isStoryboardVideoPlan(job) || !input.valid) fail('production_video_plan_source_unavailable')
          this.canvas.activity.assertIdle(sessionId, [input.group!.id, ...input.scope.nodeIds])
        }
        const saved = productionOutput(job, document.nodes)
        if (job.status === 'completed' && saved) {
          if (args.expected_content === undefined) return []
          if (job.kind !== 'storyboard' && job.kind !== 'plan' && (job.kind !== 'script' || job.adoptedContent !== undefined)) fail('production_job_frozen')
        }
        if ((job.kind === 'storyboard' || isStoryboardVideoPlan(job)) && saved?.type === 'text' && args.expected_content === undefined) fail('production_timing_content_conflict')
        if (args.expected_content !== undefined && (saved?.type !== 'text' || saved.content !== args.expected_content)) fail('production_timing_content_conflict')
        if (job.kind !== 'script' && !production.jobs.some(input => input.kind === 'script' && (input.inputContent !== undefined || input.adoptedContent !== undefined))) fail('production_script_review_required')
        if (job.kind !== 'script' && production.jobs.some(job => job.kind === 'script' && job.inputContent === undefined && job.adoptedContent === undefined)) fail('production_script_review_required')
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
        const shot = job.kind === 'plan' ? production.jobs.find(shot => shot.kind === 'storyboard' && (production.kind !== 'storyboard' || job.dependsOn.includes(shot.id))) : undefined
        const shotNode = shot ? document.nodes.find(node => node.id === shot.nodeId) : undefined
        const group = shotNode?.groupId ? document.nodes.find(node => node.id === shotNode.groupId && node.type === 'group') : undefined
        const position = group ? placementNear(document, group, display, parent.groupId) : textPlacementNear(document, parent, display, parent.groupId)
        const node: TextCanvasNode = { id: job.nodeId, title: job.title, ...patch, ...display, ...position, ...(parent.groupId ? { groupId: parent.groupId } : {}), zIndex: document.nodes.length, fontFamily: parent.fontFamily, fontSize: parent.fontSize, fontWeight: parent.fontWeight, color: parent.color, textAlign: parent.textAlign, lineHeight: parent.lineHeight, letterSpacing: parent.letterSpacing }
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
    if (args.action === 'resume_task') {
      if (typeof args.node_id !== 'string') fail('production_task_node_required')
      const nodeId = args.node_id as string, key = `${sessionId}\0${rootId}\0${nodeId}`
      const active = this.active.get(key)
      if (active) return active
      const promise = this.resumeTask(sessionId, rootId, nodeId, progress).finally(() => { if (this.active.get(key) === promise) this.active.delete(key) })
      this.active.set(key, promise)
      return promise
    }
    if (args.action === 'fail') return this.mutate(sessionId, rootId, this.revision(args), (_document, _root, production) => {
      const job = task(production, args.job_id)
      if (production.kind !== 'storyboard' || job.status === 'completed' || job.media) fail('production_job_frozen')
      if (typeof args.error !== 'string' || !args.error.trim() || args.error.length > 2000) fail('invalid_production_error')
      job.status = 'failed'; job.error = args.error as string
      return []
    })
    return fail('invalid_production_action')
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
    return { source_node_id: script.nodeId, kind: 'clips', segment_id: video.revisionId ? video.nodeId : `${production.id}-segment-${index + 1}`, segment_title: `${title}${video.revisionId ? ` · 修订${revisionIndex + 1}` : ''}`.slice(0, 100), ...(placement?.type === 'text' && !placement.hidden ? { placement_node_id: placement.id } : {}), node_ids: [] }
  }

  private revision(args: Record<string, unknown>): number {
    if (typeof args.expected_revision !== 'number' || !Number.isSafeInteger(args.expected_revision)) return fail('production_revision_required')
    return args.expected_revision
  }

  private assertTiming(issues: ProductionTimingIssue[]) {
    if (issues.length) fail(`${issues[0]!.code}:${JSON.stringify(issues)}`)
  }

  private validatePlan(production: CanvasProduction, _document: CanvasDocument) {
    this.assertTiming(productionDurationIssues(production))
    const issues = productionPlanIssues(production)
    if (issues.length) fail(`${issues[0]!.code}:${JSON.stringify(issues)}`)
  }

  private recordedJobs(production: CanvasProduction, nodeId: string) {
    return [...production.jobs, ...(production.revisions ?? []).flatMap(revision => revision.baseJobs)].filter(job => job.nodeId === nodeId)
  }

  private async resumeTask(sessionId: string, rootId: string, nodeId: string, progress: (status: string, elapsedMs: number) => void): Promise<Record<string, unknown>> {
    const { document } = await this.canvas.get(sessionId), { production } = manifest(document, rootId)
    const job = this.recordedJobs(production, nodeId).find(job => job.submitted)
    if (!job) return fail('production_task_unavailable')
    const matching = (current: CanvasProduction) => {
      const copies = this.recordedJobs(current, nodeId)
      if (current.id !== production.id || !copies.length || copies.some(item => item.id !== job.id || !isDeepStrictEqual(item.submitted, job.submitted))) fail('production_task_changed')
      return copies
    }
    matching(production)
    try {
      const result = await this.canvas.activity.run(sessionId, [nodeId], 'generating', () => this.generations.resume(sessionId, nodeId, progress, job.submitted), false)
      return await this.mutate(sessionId, rootId, undefined, (latest, _root, current) => {
        for (const item of matching(current)) {
          const output = productionOutput(item, latest.nodes), verified = productionOutput(item, result.document.nodes)
          if (!output || !verified || !('source' in output) || !('source' in verified) || output.source !== verified.source) fail('production_output_conflict')
          this.alignRevisionEnd(current, item, output)
          item.status = 'completed'; if ('source' in output) item.outputSource = output.source; delete item.error
        }
        return []
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      // 本地身份或写回冲突不覆盖供应商原诊断，也不更改新版本状态。
      if (!/^(?:canvas_|production_)/.test(reason)) await this.mutate(sessionId, rootId, undefined, (_document, _root, current) => {
        for (const item of matching(current)) { item.status = 'failed'; item.error = reason.slice(0, 2000) }
        return []
      })
      throw error
    }
  }

  /** 历史双帧修订按实际文件尾部对齐，仅移动原剪辑余量。 */
  private alignRevisionEnd(production: CanvasProduction, job: ProductionJob, node: CanvasDocument['nodes'][number]) {
    const revision = production.revisions?.find(revision => revision.id === job.revisionId && revision.plan.targetJobId === job.id && revision.plan.settings.mode === 'first_last_to_video')
    if (!revision || node.type !== 'video' || typeof node.durationMs !== 'number' || !job.members?.length) return
    const first = Math.min(...job.members.map(member => member.sourceStartMs)), end = Math.max(...job.members.map(member => member.sourceEndMs)), offset = node.durationMs - end
    if (first + offset < 0) return
    job.members = job.members.map(member => ({ ...member, sourceStartMs: member.sourceStartMs + offset, sourceEndMs: member.sourceEndMs + offset }))
  }

}

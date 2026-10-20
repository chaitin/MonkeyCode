import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { parseProduction, productionActiveChain, productionContinuityIssues, productionFirstFrame, productionOutput, productionVideoOrder, productionTimingState, videoParameterAllowed, videoParameterConstraint, type CanvasDocument, type CanvasProduction, type ProductionJob, type ProductionReference, type VideoMode, type VideoModelConfig } from '@monkeyai/protocol'

export interface ProductionPlanIssue { code: string; field: string; detail: string; jobId?: string; missing_ids?: string[] }

/** 与现有 production 工具的整数秒边界取交集；能力缺失不猜档位，空数组表示当前组合无合法档位。 */
export function productionVideoDurationOptions(config: Pick<VideoModelConfig, 'modes' | 'params' | 'limits' | 'param_rules'> & Partial<Pick<VideoModelConfig, 'defaults'>> | null | undefined, mode: VideoMode, parameters: Record<string, unknown>): number[] | undefined {
  if (!config || !config.params.some(item => item.name === 'duration_seconds' && item.type === 'integer')) return undefined
  if (!config.modes.includes(mode)) return []
  // read的可选设置可能为undefined，等同JSON未传，不能清空网关的模式默认值。
  const effective = { ...config.defaults?.[mode], ...Object.fromEntries(Object.entries(parameters).filter(([, value]) => value !== undefined)) }
  return Array.from({ length: 12 }, (_, index) => index + 4).filter(duration => {
    const values: Record<string, unknown> = { ...effective, duration_seconds: duration }
    return Object.entries(values).every(([name, value]) => {
      const definition = config.params.find(item => item.name === name)
      const constraint = videoParameterConstraint(config, mode, name, values)
      return Boolean(definition && constraint && videoParameterAllowed(value, definition, constraint))
    })
  })
}

/** 返回真实缺口，不把缺工程、缺媒体与缺镜头映射都压成一句“计划不完整”。 */
export function productionPlanIssues(production: CanvasProduction): ProductionPlanIssue[] {
  const issues: ProductionPlanIssue[] = revisionPlanIssues(production)
  const add = (code: string, field: string, detail: string, jobId?: string, missing_ids?: string[]) => issues.push({ code, field, detail, ...(jobId ? { jobId } : {}), ...(missing_ids?.length ? { missing_ids } : {}) })
  const shots = production.jobs.filter(job => job.kind === 'storyboard').sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  if (production.jobs.filter(job => job.kind === 'script').length !== 1) add('production_plan_incomplete', 'jobs.script', '制作记录必须恰好有一个剧本任务。')
  if (shots.length > 200) add('production_too_many_shots', 'jobs.storyboard', '分镜不能超过200个。')
  if (shots.some((shot, index) => shot.order !== index + 1)) add('production_invalid_shot_order', 'jobs.storyboard.order', '分镜order必须从1连续编号。')
  if (production.stage === 'storyboard') {
    for (const kind of ['assets', 'plan', 'storyboard'] as const) if (!production.jobs.some(job => job.kind === kind)) add('production_plan_incomplete', `jobs.${kind}`, `缺少${kind === 'assets' ? '视觉设定' : kind === 'plan' ? '整片制作计划' : '分镜'}任务。`)
    for (const shot of shots) if (!shot.durationMs) add('production_plan_incomplete', 'durationMs', '分镜缺少时长。', shot.id)
  }
  if (production.stage !== 'film') return issues
  const videos = production.jobs.filter(job => job.kind === 'video'), projects = production.jobs.filter(job => job.kind === 'project')
  if (projects.length !== 1) add('production_plan_incomplete', 'jobs.project', projects.length ? '存在多个成片装配任务，不能猜测使用哪个。' : '缺少成片装配任务；这是装配元数据，不是缺少首帧或尾帧。')
  if (!videos.length) add('production_plan_incomplete', 'jobs.video', '缺少视频任务，需要按已确认分镜登记真实视频请求。', undefined, shots.map(shot => shot.id))
  for (const job of production.jobs) if ((job.kind === 'image' || job.kind === 'video') && !job.media) add('production_plan_incomplete', 'media', '缺少结构化媒体请求，不能用文字说明冒充。', job.id)
  const members = videos.flatMap(job => job.members ?? [])
  const missing = shots.filter(shot => !members.some(member => member.shotId === shot.id)).map(shot => shot.id)
  if (members.length !== shots.length || new Set(members.map(member => member.shotId)).size !== shots.length || members.some(member => {
    const shot = shots.find(shot => shot.id === member.shotId)
    return !shot || Math.abs(member.sourceEndMs - member.sourceStartMs - (shot.durationMs ?? 0)) > 1
  })) add('production_shot_coverage_mismatch', 'members', '视频members必须恰好覆盖每镜一次，使用区间长度等于该镜时长；不能删镜或凭空补素材。', undefined, missing)
  // 已返回素材按真实文件时长验收；双帧修订的出点可能随供应商实际末尾移动。
  for (const video of videos) if (!video.members?.length || video.media?.kind !== 'video' || !video.submitted && video.status !== 'completed' && video.members.some(member => member.sourceEndMs > (video.media?.kind === 'video' ? video.media.parameters.duration_seconds ?? 0 : 0) * 1000)) add('production_invalid_clip_range', 'members', '视频缺少合法成员或剪辑区间超过实际请求时长。', video.id)
  // 新提交不能复用同一秒段冒充多个镜头；已接单查询和完成产物保留原映射。
  for (const video of videos) if (video.status !== 'completed' && (!video.submitted || video.approved)) {
    const ranges = [...video.members ?? []].sort((a, b) => a.sourceStartMs - b.sourceStartMs)
    if (ranges.some((member, index) => index > 0 && member.sourceStartMs < ranges[index - 1]!.sourceEndMs)) add('production_overlapping_clip_ranges', 'members', '同一视频的成员区间不能重叠；每镜完整表演必须使用独立素材时间。', video.id)
  }
  if (projects.length === 1) {
    const missing = videos.filter(video => !projects[0]!.dependsOn.includes(video.id)).map(video => video.id)
    if (missing.length) add('production_dependencies_pending', 'dependsOn', '成片工程缺少视频依赖，不能漏装配。', projects[0]!.id, missing)
  }
  for (const job of production.jobs) for (const ref of refsOf(job)) if (ref.jobId && !production.jobs.some(source => source.id === ref.jobId && (source.kind === 'image' || source.kind === 'video'))) add('production_reference_unavailable', 'media.references', '参考任务不存在或不是媒体任务。', job.id, [ref.jobId])
  return issues
}

const refsOf = (job: ProductionJob): ProductionReference[] => job.media?.kind === 'image' ? job.media.reference ? [job.media.reference] : [] : job.media?.references ?? []

/** 单段生成不要求整片封板、工程和其他片段可执行；仍验证所选片段的真实输入。 */
export function productionGenerationIssues(production: CanvasProduction, document: CanvasDocument): ProductionPlanIssue[] {
  if (production.stage !== 'film') return productionPlanIssues(production)
  const { currentVideo, ids } = productionActiveChain(production, document.nodes)
  if (!currentVideo) return productionPlanIssues(production)
  const issues = productionPlanIssues(production).filter(issue => issue.jobId && ids.has(issue.jobId))
  const members = currentVideo.members ?? []
  if (!members.length || new Set(members.map(member => member.shotId)).size !== members.length || members.some(member => {
    const shot = production.jobs.find(job => job.id === member.shotId && job.kind === 'storyboard')
    return !shot?.durationMs || Math.abs(member.sourceEndMs - member.sourceStartMs - shot.durationMs) > 1
  })) issues.push({ code: 'production_shot_coverage_mismatch', field: 'members', jobId: currentVideo.id, detail: '本段须有明确成员，使用区间须完整覆盖成员分镜时长。' })
  if (!currentVideo.media?.prompt.trim()) issues.push({ code: 'production_video_prompt_required', field: 'media.prompt', jobId: currentVideo.id, detail: '补齐本段完整执行正文。' })
  return issues
}
function revisionPlanIssues(production: CanvasProduction): ProductionPlanIssue[] {
  const issues: ProductionPlanIssue[] = []
  for (const revision of production.revisions ?? []) {
    if (revision.status === 'superseded' || revision.status === 'completed') continue
    for (const id of revision.replacedJobIds) {
      const job = production.jobs.find(job => job.id === id)
      if (!job || job.revisionId !== revision.id) continue
      const original = revision.baseJobs.find(old => old.id === id)
      if (!isDeepStrictEqual((job.members ?? []).map(member => member.shotId).sort(), (original?.members ?? []).map(member => member.shotId).sort())) issues.push({ code: 'production_revision_members_changed', field: 'members', jobId: id, detail: '视频修订不能改换成员分镜；只可重新安排素材区间，分镜剧情、对白、镜长与归属必须保留。' })
      if (job.media?.kind !== 'video' || !job.media.prompt.trim()) issues.push({ code: 'production_revision_prompt_required', field: 'media.prompt', jobId: id, detail: '修订版本必须重写完整执行正文，不能直接沿用旧请求或把修订批准当成生成授权。' })
    }
    const target = production.jobs.find(job => job.id === revision.plan.targetJobId)
    if (!target || target.revisionId !== revision.id || target.submitted || target.status === 'completed' || target.media?.kind !== 'video') continue
    if (target.media.model !== revision.plan.settings.modelId || target.media.mode !== revision.plan.settings.mode || target.media.parameters.duration_seconds !== revision.plan.durationSeconds || target.media.parameters.aspect_ratio !== revision.plan.settings.aspectRatio || target.media.parameters.resolution !== revision.plan.settings.resolution || target.media.parameters.generate_audio !== revision.plan.settings.generateAudio) issues.push({ code: 'production_revision_settings_changed', field: 'media.parameters', jobId: target.id, detail: '新版本的模型、模式、时长和参数必须符合已确认修订方案，改变时请重新签发确认。' })
    const first = productionFirstFrame(target), last = target.media.references.find(ref => ref.role === 'last_frame' || ref.role === 'reference_image' && !ref.primary && revision.lastReference && Object.entries(revision.lastReference).every(([key, value]) => (ref as Record<string, unknown>)[key] === value))
    const matches = (ref: ProductionReference | undefined, expected: typeof revision.firstReference) => expected ? Boolean(ref && Object.entries(expected).every(([key, value]) => (ref as Record<string, unknown>)[key] === value)) : !ref
    if (!matches(first, revision.firstReference) || !matches(last, revision.lastReference) || !isDeepStrictEqual(target.revisionSettings, revision.plan.settings)) issues.push({ code: 'production_revision_frames_changed', field: 'media.references', jobId: target.id, detail: '首尾来源与已确认修订方案不一致，请重新签发修订确认；不能静默换来源。' })
    if (revision.plan.settings.mode === 'first_last_to_video' && [...target.members ?? []].sort((a, b) => production.jobs.find(job => job.id === a.shotId)!.order! - production.jobs.find(job => job.id === b.shotId)!.order!).at(-1)?.sourceEndMs !== (target.media.parameters.duration_seconds ?? 0) * 1000) issues.push({ code: 'production_revision_cut_end_mismatch', field: 'members', jobId: target.id, detail: '双帧修订的实际剪辑出点必须对齐素材末尾，否则模型尾帧不能代表所用接点。' })
  }
  return issues
}
const dependencyIds = (job: ProductionJob) => [...refsOf(job).flatMap(ref => [ref.jobId, ref.tailOfJobId]), ...job.members?.map(member => member.shotId) ?? [], job.continuity?.previousVideoJobId].filter((id): id is string => Boolean(id))
const frameReference = (ref: ProductionReference, role: ProductionReference['role'], primary = false): ProductionReference => {
  const { role: _role, primary: _primary, ...source } = ref
  return { ...source, role, ...(primary ? { primary: true as const } : {}) }
}
const sameReference = (a: ProductionReference | undefined, b: ProductionReference | undefined) => !!a && !!b && ['nodeId', 'jobId', 'tailOfJobId'].every(key => a[key as keyof ProductionReference] === b[key as keyof ProductionReference])

/** 装配任务只登记已有视频的依赖，不创建媒体、不改变镜头或剪辑区间。 */
export function ensureProductionProject(production: CanvasProduction, document: CanvasDocument): string | undefined {
  if (production.stage !== 'film') return undefined
  const videos = production.jobs.filter(job => job.kind === 'video'), projects = production.jobs.filter(job => job.kind === 'project')
  if (!videos.length || projects.length > 1) return undefined
  if (!projects.length) {
    if (production.jobs.length >= 500) return undefined
    const id = production.jobs.some(job => job.id === 'project') ? randomUUID() : 'project'
    production.jobs.push({ id, nodeId: randomUUID(), kind: 'project', title: '成片工程', status: 'pending', dependsOn: videos.map(video => video.id) })
    return id
  }
  const project = projects[0]!
  if (project.status === 'pending' && !project.submitted && !productionOutput(project, document.nodes)) project.dependsOn = [...new Set([...project.dependsOn, ...videos.map(video => video.id)])]
  return project.id
}

/** 只修订确定的策略/参考关系；不让Agent重新抄写整片，不改已接单请求、素材或叙事。 */
export function repairProductionVideoStrategy(input: CanvasProduction, document: CanvasDocument, protectedNodeIds = new Set<string>()) {
  const production = structuredClone(input), mode = production.videoSettings?.mode
  if (production.stage !== 'film' || !mode) throw new Error('production_video_settings_required')
  const videos = productionVideoOrder(production), candidates = new Set<string>(), changed = new Set<string>()
  const mutable = (job: ProductionJob) => job.status === 'pending' && !job.submitted && !protectedNodeIds.has(job.nodeId) && !productionOutput(job, document.nodes)
  const update = (job: ProductionJob, apply: () => void) => {
    const before = structuredClone(job)
    apply()
    if (!isDeepStrictEqual(before, job)) { delete job.approved; delete job.referenceSources; changed.add(job.id) }
  }
  const byReference = (ref: ProductionReference | undefined) => ref && production.jobs.find(job => job.id === ref.jobId || job.nodeId === ref.nodeId)
  for (const [index, video] of videos.entries()) {
    if (!mutable(video) || video.startChoice || video.media?.kind !== 'video') continue
    const mode = video.revisionSettings?.mode ?? production.videoSettings!.mode!
    const first = productionFirstFrame(video), previous = videos[index - 1]
    if (!first) continue
    const oldRefs = structuredClone(video.media.references)
    let start: ProductionReference = { ...first }
    if (previous && video.continuity?.previousVideoJobId === previous.id && !['scene_change', 'ellipsis'].includes(video.continuity.boundary)) {
      const frame = byReference(first)
      if (video.continuity.boundary === 'action' || sameReference(first, productionFirstFrame(previous))) start = { tailOfJobId: previous.id }
      else if (frame?.media?.kind === 'image' && mutable(frame) && videos.filter(owner => sameReference(productionFirstFrame(owner), first)).length === 1) {
        update(frame, () => {
          if (frame.media?.kind !== 'image') return
          const old = refsOf(frame).flatMap(ref => ref.jobId ? [ref.jobId] : [])
          frame.media.reference = { tailOfJobId: previous.id }
          frame.dependsOn = [...new Set([...frame.dependsOn.filter(id => !old.includes(id)), ...dependencyIds(frame)])]
        })
      }
    }
    update(video, () => {
      if (video.media?.kind !== 'video') return
      video.media.mode = mode
      if (mode === 'image_to_video') video.media.references = [frameReference(start, 'first_frame')]
      else if (mode === 'reference_image_to_video') video.media.references = [frameReference(start, 'reference_image', true), ...oldRefs.filter(ref => ref.role === 'reference_image' && !ref.primary).map(ref => frameReference(ref, 'reference_image'))]
      else video.media.references = [frameReference(start, 'first_frame'), ...oldRefs.filter(ref => ref.role === 'last_frame')]
      const removed = oldRefs.filter(ref => !video.media || video.media.kind !== 'video' || !video.media.references.some(current => sameReference(current, ref)))
      const oldDependencies = removed.flatMap(ref => [ref.jobId, ref.tailOfJobId]).filter((id): id is string => Boolean(id))
      for (const ref of removed) { const job = byReference(ref); if (job?.kind === 'image') candidates.add(job.id) }
      video.dependsOn = [...new Set([...video.dependsOn.filter(id => !oldDependencies.includes(id)), ...dependencyIds(video)])]
    })
  }
  const removed: string[] = []
  let pruned = true
  while (pruned) {
    pruned = false
    for (const id of candidates) {
      const job = production.jobs.find(job => job.id === id)
      if (!job || job.kind !== 'image' || !mutable(job) || production.jobs.some(other => other.id !== id && (other.dependsOn.includes(id) || refsOf(other).some(ref => ref.jobId === id || ref.nodeId === job.nodeId)))) continue
      for (const dependency of refsOf(job)) { const image = byReference(dependency); if (image?.kind === 'image') candidates.add(image.id) }
      production.jobs = production.jobs.filter(other => other.id !== id)
      removed.push(id); pruned = true
    }
  }
  const projectJobId = ensureProductionProject(production, document)
  const issues: ProductionPlanIssue[] = [...productionTimingState(production, document.nodes).issues.map(issue => ({ ...issue, field: 'timing', detail: issue.message })), ...productionPlanIssues(production), ...productionContinuityIssues(production, document.nodes).map(issue => ({ ...issue, field: 'continuity' }))]
  production.sealed = issues.length === 0
  if (!isDeepStrictEqual(input, production)) delete production.confirmation
  return { production: parseProduction(production), changed_job_ids: [...changed], removed_job_ids: removed, project_job_id: projectJobId, issues }
}

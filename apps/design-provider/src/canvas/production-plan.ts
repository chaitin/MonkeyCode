import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { parseProduction, productionContinuityIssues, productionFirstFrame, productionOutput, productionVideoOrder, productionTimingState, type CanvasDocument, type CanvasProduction, type ProductionJob, type ProductionReference } from '@monkeyai/protocol'

export interface ProductionPlanIssue { code: string; field: string; detail: string; jobId?: string; missing_ids?: string[] }

/** 返回真实缺口，不把缺工程、缺媒体与缺镜头映射都压成一句“计划不完整”。 */
export function productionPlanIssues(production: CanvasProduction): ProductionPlanIssue[] {
  const issues: ProductionPlanIssue[] = []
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
  for (const video of videos) if (!video.members?.length || video.media?.kind !== 'video' || video.members.some(member => member.sourceEndMs > (video.media?.kind === 'video' ? video.media.parameters.duration_seconds ?? 0 : 0) * 1000)) add('production_invalid_clip_range', 'members', '视频缺少合法成员或剪辑区间超过实际请求时长。', video.id)
  if (projects.length === 1) {
    const missing = videos.filter(video => !projects[0]!.dependsOn.includes(video.id)).map(video => video.id)
    if (missing.length) add('production_dependencies_pending', 'dependsOn', '成片工程缺少视频依赖，不能漏装配。', projects[0]!.id, missing)
  }
  for (const job of production.jobs) for (const ref of refsOf(job)) if (ref.jobId && !production.jobs.some(source => source.id === ref.jobId && (source.kind === 'image' || source.kind === 'video'))) add('production_reference_unavailable', 'media.references', '参考任务不存在或不是媒体任务。', job.id, [ref.jobId])
  return issues
}

const refsOf = (job: ProductionJob): ProductionReference[] => job.media?.kind === 'image' ? job.media.reference ? [job.media.reference] : [] : job.media?.references ?? []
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

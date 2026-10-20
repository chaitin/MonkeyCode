import type { CanvasNode } from './design-canvas.ts'
import { productionNeedsApproval, type CanvasProduction, type ProductionJob, type ProductionReference } from './production.ts'
import { productionVideoTail } from './production-video-review.ts'
import { productionStartMatches } from './production-start.ts'

export interface ProductionContinuity {
  sceneId: string
  previousVideoJobId?: string
  boundary: 'opening' | 'action' | 'eyeline' | 'cut' | 'ellipsis' | 'scene_change'
  /** 只记录可见事实，不包含机位；同场切镜逐项继承前镜终点。 */
  startState: Record<string, string>
  endState: Record<string, string>
  transitionIn: string
  transitionOut: string
}
export interface ProductionContinuityIssue { code: string; jobId: string; detail: string }
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown, max: number): value is string => typeof value === 'string' && Boolean(value.trim()) && value.length <= max
const identifier = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)
export function validProductionContinuity(value: unknown): value is ProductionContinuity {
  const state = (value: unknown) => record(value) && Object.keys(value).length > 0 && Object.keys(value).length <= 20 && Object.entries(value).every(([key, fact]) => text(key, 80) && text(fact, 200))
  return record(value) && Object.keys(value).every(key => ['sceneId', 'previousVideoJobId', 'boundary', 'startState', 'endState', 'transitionIn', 'transitionOut'].includes(key)) && identifier(value.sceneId) && (value.previousVideoJobId === undefined || identifier(value.previousVideoJobId)) && ['opening', 'action', 'eyeline', 'cut', 'ellipsis', 'scene_change'].includes(String(value.boundary)) && state(value.startState) && state(value.endState) && text(value.transitionIn, 300) && text(value.transitionOut, 300)
}
export const productionFirstFrame = (job: ProductionJob) => job.media?.kind === 'video' ? job.media.references.find(ref => ref.role === 'first_frame' || ref.role === 'reference_image' && ref.primary) : undefined
const mediaDuration = (job: ProductionJob) => job.media?.kind === 'video' ? (job.media.parameters.duration_seconds ?? 0) * 1000 : 0
const sameState = (a: Record<string, string>, b: Record<string, string>) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) => b[key] === value)
const facts = (state: Record<string, string>) => Object.entries(state).map(([key, value]) => `${key}：${value}`).join('；')

/** 审批展示、预算检查和实际发送使用同一正文，防止衔接只留在导演文稿。 */
export function productionMediaPrompt(production: CanvasProduction, job: ProductionJob): string {
  const prompt = job.media?.prompt ?? ''
  if (job.media?.kind === 'video' && job.continuity) {
    const c = job.continuity
    const order = new Map(production.jobs.filter(job => job.kind === 'storyboard').map(job => [job.id, job.order ?? 0]))
    const cutMs = job.members?.length ? [...job.members].sort((a, b) => (order.get(a.shotId) ?? 0) - (order.get(b.shotId) ?? 0)).at(-1)!.sourceEndMs : mediaDuration(job)
    const primary = job.media.references.findIndex(ref => ref.primary)
    const referenceGuide = job.media.mode === 'reference_image_to_video' ? `多图参考：以第${primary + 1}张图片为主要起始画面，其他图片仅保持角色身份、服装、场景和道具一致，不拼贴、平均混合或改写首帧布局。这不是严格首尾帧控制。\n` : ''
    const previous = production.jobs.find(previous => previous.id === c.previousVideoJobId && previous.kind === 'video')
    const progress = ['ellipsis', 'scene_change'].includes(c.boundary) ? '按本段脚本声明的时间省略或换场进入新状态，不强行继承原机位或逐帧延续；只执行本段内容，不重演前段或抢演后段剧情。' : '前段已完成的动作和对白不在本段重演；从本段首帧的动作阶段、持物、视线与运动方向接着演，只执行本段脚本，不重新进场、不倒退动作，也不提前执行后段剧情。'
    const handoff = previous?.continuity ? `续拍上下文（前段实片验收后生效，画面以实际参考为准）：\n前段交出：${previous.continuity.transitionOut}\n剧情进度：${progress}\n` : ''
    const cut = `实际剪辑出点：素材第${cutMs / 1000}秒。须在此出点前完成本任务计划的动作和完整发声并交出镜尾状态；若生成时长更长，余段延续该状态，不把必要收尾留到不用的余段。`
    return `${prompt}\n\n${referenceGuide}${handoff}连续性约束（${c.sceneId}；${c.boundary}）：\n首帧起点：${facts(c.startState)}。\n入镜衔接：${c.transitionIn}\n镜尾交出：${facts(c.endState)}。\n出镜衔接：${c.transitionOut}\n${cut}\n${job.media.mode === 'text_to_video' || job.media.mode === 'last_frame_to_video' ? '本段不挂载首帧，按上述起点与脚本开始' : '按挂载首帧开始'}；到达上述镜尾可剪接状态，不在临结束时新增未完成动作，不截断对白，不自行淡出、黑场或切到下一场。`
  }
  if (job.media?.kind === 'image') {
    const video = production.jobs.find(video => productionFirstFrame(video)?.jobId === job.id || productionFirstFrame(video)?.nodeId === job.nodeId)
    if (video?.continuity) return `${prompt}\n\n只画冻结首帧（${video.continuity.sceneId}）：${facts(video.continuity.startState)}。保持真实参考中的人物身份、道具材质颜色及场景布局；仅按本镜要求调整机位与起点状态，不画后续动作、终点或多格分镜。`
    const ending = production.jobs.find(video => video.media?.kind === 'video' && video.media.references.some(ref => ref.role === 'last_frame' && (ref.jobId === job.id || ref.nodeId === job.nodeId)))
    if (ending?.continuity) return `${prompt}\n\n只画冻结尾帧（${ending.continuity.sceneId}）：${facts(ending.continuity.endState)}。保持真实参考中的人物身份、道具材质颜色及场景布局；这是出镜交接状态，不画下一镜新动作或多格分镜。`
  }
  return prompt
}

export function productionContinuityIssues(production: CanvasProduction, nodes: CanvasNode[]): ProductionContinuityIssue[] {
  if (production.stage !== 'film') return []
  const issues: ProductionContinuityIssue[] = []
  const shotOrder = new Map(production.jobs.filter(job => job.kind === 'storyboard').map(job => [job.id, job.order ?? 0]))
  const videos = production.jobs.filter(job => job.kind === 'video').sort((a, b) => Math.min(...(a.members?.map(m => shotOrder.get(m.shotId) ?? Infinity) ?? [Infinity])) - Math.min(...(b.members?.map(m => shotOrder.get(m.shotId) ?? Infinity) ?? [Infinity])))
  const refsOf = (job: ProductionJob) => job.media?.kind === 'image' ? job.media.reference ? [job.media.reference] : [] : job.media?.references ?? []
  const refJob = (ref: ProductionReference) => production.jobs.find(job => ref.jobId === job.id || ref.nodeId === job.nodeId)
  const owners = new Map<string, number>()
  const actualTails = new Map<string, ProductionJob>()
  for (const video of videos) {
    if (video.status !== 'completed') continue
    const tail = productionVideoTail(production, video.id, nodes)
    if (tail) actualTails.set(tail.id, video)
  }
  for (const [index, video] of videos.entries()) {
    const seen = new Set<string>()
    const own = (job: ProductionJob) => {
      if (seen.has(job.id) || job.kind !== 'image') return
      seen.add(job.id)
      owners.set(job.id, Math.min(owners.get(job.id) ?? Infinity, index))
      for (const ref of refsOf(job)) { const dependency = refJob(ref); if (dependency) own(dependency) }
    }
    for (const ref of refsOf(video)) { const image = refJob(ref); if (image) own(image) }
  }
  const referenceId = (ref: ProductionReference) => ref.tailOfJobId ? `tail:${ref.tailOfJobId}` : ref.nodeId ?? production.jobs.find(job => job.id === ref.jobId)?.nodeId
  const ancestry = (ref: ProductionReference | undefined, seen = new Set<string>()): Set<string> => {
    if (!ref) return seen
    const nodeId = referenceId(ref)
    if (!nodeId || seen.has(nodeId)) return seen
    seen.add(nodeId)
    const previous = ref.tailOfJobId ? production.jobs.find(job => job.id === ref.tailOfJobId) : actualTails.get(nodeId)
    if (previous) {
      seen.add(`tail:${previous.id}`)
      ancestry(productionFirstFrame(previous), seen)
    }
    const image = production.jobs.find(job => job.nodeId === nodeId)
    if (image?.media?.kind === 'image') ancestry(image.media.reference, seen)
    return seen
  }
  for (const [index, job] of videos.entries()) {
    // 已接单任务恢复原请求，不能把升级后的要求用于重新提交或改变已计费输入。
    if (job.status === 'completed' || job.submitted && !job.approved && !productionNeedsApproval(job, nodes)) continue
    const issue = (code: string, detail: string) => issues.push({ code, jobId: job.id, detail })
    const media = job.media, first = productionFirstFrame(job), c = job.continuity
    const textStart = job.startChoice?.method === 'text' && productionStartMatches(job)
    const revision = production.revisions?.find(revision => revision.id === job.revisionId && revision.plan.targetJobId === job.id)
    const confirmedFirst = Boolean(revision?.firstReference && first && Object.entries(revision.firstReference).every(([key, value]) => first[key as keyof ProductionReference] === value))
    if (job.startChoice && job.startChoice.method !== 'paused' && !productionStartMatches(job)) issue('production_segment_start_plan_required', '生成计划必须符合用户为本段选择的起始方式；新首帧需登记本段图片任务，直接视频不得挂载图片，实际尾帧须来自前一段。')
    if (media?.kind === 'video' && production.videoSettings?.mode && media.mode !== (job.startChoice?.mode ?? job.revisionSettings?.mode ?? production.videoSettings.mode)) issue('production_video_mode_mismatch', '视频模式与用户已确认的生成策略不一致。保留已提交任务和成功素材，仅修订未提交视频及不再需要的计划尾帧任务；普通续拍使用首帧和实际剪辑尾帧，不额外生图制作尾帧。')
    const checked = new Set<string>()
    const futureDependency = (dependency: ProductionJob): boolean => {
      if (checked.has(dependency.id)) return false
      checked.add(dependency.id)
      if (dependency.kind === 'image' && (owners.get(dependency.id) ?? -1) > index || dependency.kind === 'video' && videos.indexOf(dependency) > index) return true
      const dependencies = [...dependency.dependsOn.map(id => production.jobs.find(job => job.id === id)), ...refsOf(dependency).map(refJob)]
      return dependencies.some(item => item && futureDependency(item))
    }
    if ([...job.dependsOn.map(id => production.jobs.find(job => job.id === id)), ...refsOf(job).map(refJob)].some(dependency => dependency && futureDependency(dependency))) issue('production_future_frame_dependency', '本段依赖了后续视频专用图片或视频，不能借dependsOn提前铺完整片首帧。只保留当前视频真实挂载的参考及其必要上游，后段等当前实片验收后再准备。')
    const endOnly = media?.kind === 'video' && media.mode === 'last_frame_to_video' && media.references.length === 1 && media.references[0]?.role === 'last_frame'
    if (!textStart && !endOnly && (media?.kind !== 'video' || !['image_to_video', 'first_last_to_video', 'reference_image_to_video'].includes(media.mode) || (media.mode === 'reference_image_to_video' ? media.references.filter(ref => ref.primary && ref.role === 'reference_image').length !== 1 || media.references.some(ref => ref.role !== 'reference_image') : media.references.filter(ref => ref.role === 'first_frame').length !== 1 || media.references.length !== (media.mode === 'image_to_video' ? 1 : 2) || media.mode === 'first_last_to_video' && media.references.filter(ref => ref.role === 'last_frame').length !== 1))) {
      const requirement = media?.kind !== 'video' ? '缺少视频生成请求。' : media.mode === 'first_last_to_video' ? '首尾帧模式须挂载一张首帧及一张计划尾帧；上一段实际尾帧只能替代本段首帧，不能代替本段计划尾帧。请先补齐并采用两端图片。' : media.mode === 'reference_image_to_video' ? '多图参考模式须恰好指定一个reference_image为primary=true，其他参考也须使用reference_image角色，不能混入first_frame或last_frame。' : media.mode === 'image_to_video' ? '单图模式只挂载一张first_frame首帧；请移除不属于该模式的尾帧或其他参考。' : `当前${media.mode}模式的参考帧配置不完整或不合法，请按模型真实能力重新规划；不能伪装为首尾帧控制。`
      issue('production_first_frame_required', requirement)
    }
    for (const ref of media?.kind === 'video' ? media.references : []) {
      if (ref.tailOfJobId) {
        const previousVideo = production.jobs.find(video => video.id === ref.tailOfJobId)
        if (previousVideo?.kind !== 'video' || previousVideo.id === job.id || c?.previousVideoJobId !== previousVideo.id) issue('production_tail_reference_invalid', '实际尾帧必须来自前一视频；不能自引用或引用未来视频。')
        if (c?.boundary === 'scene_change' && (ref.role === 'first_frame' || ref.primary)) issue('production_tail_scene_change', '换场不能直接把旧场景尾帧作为新首帧，请先生成并验收新场景画面。')
        continue
      }
      const image = production.jobs.find(image => image.id === ref.jobId || image.nodeId === ref.nodeId)
      const node = nodes.find(node => node.id === referenceId(ref))
      if (image ? image.kind !== 'image' : node?.type !== 'image' || node.empty || !node.source) issue('production_first_frame_unavailable', '首尾帧必须指向真实图片节点或图片生成依赖，不能把视频当作帧图。')
      if ((ref.role === 'first_frame' || ref.role === 'last_frame' || ref.primary) && image?.kind === 'image' && image.imageRole !== undefined && image.imageRole !== 'keyframe') issue('production_first_frame_keyframe_required', '首尾帧须为镜头冻结画面并标记keyframe，不能以角色板、空场景板或other绕过画面确认。')
    }
    if (!c) { issue('production_continuity_required', '补齐场景、可见起终状态和入镜/出镜衔接。'); continue }
    const previous = videos[index - 1]
    if (!previous ? c.boundary !== 'opening' || c.previousVideoJobId !== undefined : c.boundary === 'opening' || c.previousVideoJobId !== previous.id) issue('production_continuity_order_mismatch', 'previousVideoJobId 必须指向镜序中的前一视频；仅片头使用 opening。')
    if (Object.keys(c.startState).some(key => c.endState[key] === undefined) || Object.keys(c.endState).some(key => c.startState[key] === undefined)) issue('production_continuity_state_incomplete', '起终状态必须逐项记录相同实体，离场、遮挡或未出现也要明确写出。')
    if (previous && !textStart && !confirmedFirst && c.boundary === 'action' && !ancestry(first).has(`tail:${previous.id}`)) issue('production_actual_tail_required', '接动作必须以经确认的前段实际剪辑尾帧为首帧，或由该实际尾帧图生图派生新机位首帧；不能用计划尾帧或仅继承前段首帧冒充实际动作进度。使用tailOfJobId预先登记符号依赖，前段验收后解析，不改已提交的原请求。')
    if (previous?.continuity) {
      const p = previous.continuity
      if (c.boundary === 'scene_change' ? c.sceneId === p.sceneId : c.sceneId !== p.sceneId) issue('production_continuity_scene_mismatch', '同场边界必须沿用 sceneId；换场必须明确 scene_change。')
      if (!['scene_change', 'ellipsis'].includes(c.boundary) && (Object.entries(p.endState).some(([key, value]) => c.startState[key] !== value) || Object.keys(c.startState).some(key => p.endState[key] === undefined))) issue('production_continuity_state_mismatch', '同场连续边界的后镜起点必须逐项等于前镜终点；换机位不改变人物、道具、入场位置或动作进度。')
      if (c.boundary !== 'scene_change' && !textStart && !confirmedFirst) {
        const before = ancestry(productionFirstFrame(previous)), after = ancestry(first)
        before.add(`tail:${previous.id}`)
        if (![...before].some(id => after.has(id))) issue('production_continuity_visual_reference_required', c.boundary === 'action' ? '接动作必须关联前段实际剪辑尾帧：直接用tailOfJobId或由该实际尾帧派生首帧；不能为通过同源校验改成继承前镜首帧。' : '同场画面需要共同真实图像依据；换机位优先从前段实际剪辑尾帧派生，已有明确确认的共同底图可复用，不能各镜独立重造场景。同源仅证明参考关系，不等于已续接实际动作尾帧。')
      }
    }
    for (const frame of media?.kind === 'video' ? media.references : []) {
      if (frame.role !== 'last_frame' && frame.role !== 'first_frame' && !frame.primary || frame.tailOfJobId) continue
      const expected = frame.role === 'last_frame' ? c.endState : c.startState
      const reused = videos.some(video => video.continuity && video.media?.kind === 'video' && video.media.references.some(ref => (ref.role === 'first_frame' || ref.role === 'last_frame' || ref.primary) && referenceId(ref) === referenceId(frame) && !sameState(ref.role === 'last_frame' ? video.continuity!.endState : video.continuity!.startState, expected)))
      if (reused) issue('production_first_frame_state_mismatch', '不同起终状态不能复用同一张帧图；须按当前冻结状态制作新画面。')
    }
    if (productionMediaPrompt(production, job).length > 2000) issue('production_continuity_prompt_too_long', '含连续性约束的实际视频正文超过2000字符，需精炼但不能截断。')
  }
  for (const job of production.jobs) if (job.media?.kind === 'image' && !job.submitted && productionMediaPrompt(production, job).length > 20000) issues.push({ code: 'production_continuity_prompt_too_long', jobId: job.id, detail: '包含冻结首帧约束的实际图片正文超过20000字符。' })
  return issues
}

/** 衔接、镜序、共同底图属于创作建议，不是独立片段生成的技术门槛。 */
export function productionBlockingContinuityIssues(production: CanvasProduction, nodes: CanvasNode[]) {
  const blocking = new Set(['production_segment_start_plan_required', 'production_video_mode_mismatch', 'production_first_frame_required', 'production_tail_reference_invalid', 'production_first_frame_unavailable', 'production_continuity_prompt_too_long'])
  return productionContinuityIssues(production, nodes).filter(issue => blocking.has(issue.code))
}

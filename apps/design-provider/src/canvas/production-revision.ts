import { randomUUID } from 'node:crypto'
import { productionOriginalFirstFrame, productionVideoInput, productionVideoOrder, productionVideoTail, validProductionRevisionPlan, type CanvasDocument, type CanvasProduction, type ProductionConfirmation, type ProductionJob, type ProductionReference, type ProductionRevision, type ProductionRevisionFrame, type ProductionRevisionFrameInput, type ProductionRevisionPlan, type ProductionVideoSettings } from '@monkeyai/protocol'
import { productionVideoDurationOptions } from './production-plan.ts'
import { videoSettingChoices, type ProductionVideoConfig } from './production-questions.ts'
import { storyGroupNodeId } from './story-groups.ts'

const fail = (code: string): never => { throw new Error(code) }
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
export function revisionPlan(production: CanvasProduction, jobId: unknown, value: unknown): ProductionRevisionPlan {
  const job = production.jobs.find(job => job.id === jobId && job.kind === 'video')
  if (production.stage !== 'film' || !job || job.media?.kind !== 'video' || !job.members?.length) return fail('production_revision_target_unavailable')
  if (!record(value) || Object.keys(value).some(key => !['targetJobId', 'continueFromJobId', 'instructions', 'first', 'last', 'settings', 'durationSeconds'].includes(key)) || value.targetJobId !== undefined && value.targetJobId !== jobId) return fail('production_revision_plan_invalid')
  if ((production.revisions?.length ?? 0) >= 50) return fail('production_revision_history_full')
  if (value.settings !== undefined && !record(value.settings)) return fail('production_revision_plan_invalid')
  const settings = { modelId: job.media.model, mode: job.media.mode, aspectRatio: job.media.parameters.aspect_ratio, resolution: job.media.parameters.resolution, ...(job.media.parameters.generate_audio === undefined ? {} : { generateAudio: job.media.parameters.generate_audio }), ...production.videoSettings, ...job.revisionSettings, ...(record(value.settings) ? value.settings : {}) } as ProductionVideoSettings
  if (settings.mode === 'first_last_to_video') settings.endFrameControl = true
  else delete settings.endFrameControl
  const plan = { ...value, targetJobId: job.id, settings, durationSeconds: value.durationSeconds ?? job.media.parameters.duration_seconds }
  if (!validProductionRevisionPlan(plan)) return fail('production_revision_plan_invalid')
  revisionJobs(production, plan)
  return structuredClone(plan)
}
export function revisionJobs(production: CanvasProduction, plan: ProductionRevisionPlan) {
  const videos = productionVideoOrder(production), from = plan.continueFromJobId ? videos.findIndex(job => job.id === plan.continueFromJobId) : -1
  if (plan.continueFromJobId && from < 0) return fail('production_revision_continue_unavailable')
  return videos.filter((job, index) => job.id === plan.targetJobId || from >= 0 && index >= from)
}
export function assertRevisionCapabilities(plan: ProductionRevisionPlan, video: { model: string; video_config: ProductionVideoConfig | null }) {
  const s = plan.settings, mode = s.mode!
  const choices = productionVideoDurationOptions(video.video_config, mode, { aspect_ratio: s.aspectRatio, resolution: s.resolution, generate_audio: s.generateAudio })
  if (video.model !== s.modelId || !choices?.includes(plan.durationSeconds)) fail('production_revision_capability_unsupported')
  if (mode === 'text_to_video' ? plan.first.kind !== 'none' || plan.last.kind !== 'none' : mode === 'last_frame_to_video' ? plan.first.kind !== 'none' || plan.last.kind === 'none' : plan.first.kind === 'none') fail('production_revision_frames_unsupported')
  if (mode === 'first_last_to_video' ? plan.last.kind === 'none' : plan.last.kind !== 'none' && !['reference_image_to_video', 'last_frame_to_video'].includes(mode)) fail('production_revision_end_control_unsupported')
  const count = Number(plan.first.kind !== 'none') + Number(plan.last.kind !== 'none')
  if (mode === 'reference_image_to_video' && video.video_config?.references?.some(rule => rule.role === 'reference_image' && rule.max_count < count)) fail('production_video_reference_limit')
}
export function bindRevisionAudio(plan: ProductionRevisionPlan, video: { video_config: ProductionVideoConfig | null }, explicitlySelected: boolean) {
  const config = video.video_config ?? fail('production_video_capabilities_required')
  if (!config.params.some(param => param.name === 'generate_audio')) {
    if (explicitlySelected) fail('production_revision_audio_unsupported')
    delete plan.settings.generateAudio
  } else if (plan.settings.generateAudio === undefined) {
    const value = config.defaults?.[plan.settings.mode!]?.generate_audio, choices = videoSettingChoices(config, plan.settings.mode!, 'generate_audio')
    if (typeof value === 'boolean') plan.settings.generateAudio = value
    else if (choices.length === 1 && typeof choices[0] === 'boolean') plan.settings.generateAudio = choices[0]
    else fail('production_revision_audio_choice_required')
  }
}
export function revisionFrameInputs(production: CanvasProduction, document: CanvasDocument, plan: ProductionRevisionPlan): ProductionRevisionFrameInput[] {
  const videos = productionVideoOrder(production), index = videos.findIndex(job => job.id === plan.targetJobId), replaced = new Set(revisionJobs(production, plan).map(job => job.id))
  return (['first', 'last'] as const).flatMap(side => {
    const frame = plan[side]
    if (frame.kind !== 'current_start' && frame.kind !== 'next_start') return []
    const job = frame.kind === 'current_start' ? videos[index] : videos[index + 1]
    if (!job || frame.kind === 'next_start' && replaced.has(job.id)) return fail('production_revision_retained_next_required')
    const input = productionVideoInput(production, job, document.nodes)
    if (!input || !input.members.every(member => member.sourceStartMs >= input.trimStartMs && member.sourceEndMs <= input.trimEndMs)) return fail('production_revision_actual_frame_unavailable')
    return [{ side, jobId: job.id, input, captureMs: input.members[0]!.sourceStartMs }]
  })
}
export function revisionImageReference(production: CanvasProduction, document: CanvasDocument, plan: ProductionRevisionPlan, side: 'first' | 'last'): ProductionReference | undefined {
  const frame = plan[side], target = production.jobs.find(job => job.id === plan.targetJobId)!
  let ref: ProductionReference | undefined
  if (frame.kind === 'none' || frame.kind === 'new_image' || frame.kind === 'current_start' || frame.kind === 'next_start') return undefined
  if (frame.kind === 'previous_tail') {
    const previous = productionVideoOrder(production)[productionVideoOrder(production).findIndex(job => job.id === target.id) - 1]
    if (!previous) return fail('production_revision_previous_tail_unavailable')
    return { tailOfJobId: previous.id }
  }
  if (frame.kind === 'image') ref = { nodeId: frame.nodeId! }
  if (frame.kind === 'original') {
    const original = productionOriginalFirstFrame(production, target, document)
    if (!original) return fail('production_revision_image_unavailable')
    return { nodeId: original.id }
  }
  const nodeId = ref?.tailOfJobId ? productionVideoTail(production, ref.tailOfJobId, document.nodes)?.id : ref?.nodeId ?? production.jobs.find(job => job.id === ref?.jobId)?.nodeId
  const image = document.nodes.find(node => node.id === nodeId && node.type === 'image' && !node.empty && node.source)
  if (!image) return fail('production_revision_image_unavailable')
  return { nodeId: image.id }
}
const frameNames: Record<ProductionRevisionFrame['kind'], string> = { original: '原首帧参考图', current_start: '原视频实际剪辑入点帧', previous_tail: '前段采用后的实际剪辑尾帧', next_start: '保留后段的实际剪辑入点帧', image: '指定画布图片', new_image: '重新制作图片（单独授权与看图验收）', none: '不固定画面' }
export function revisionConfirmation(production: CanvasProduction, document: CanvasDocument, plan: ProductionRevisionPlan): Pick<ProductionConfirmation, 'kind' | 'jobIds' | 'questions' | 'revisionPlan' | 'revisionFrames'> {
  const jobs = revisionJobs(production, plan), target = production.jobs.find(job => job.id === plan.targetJobId)!
  for (const side of ['first', 'last'] as const) revisionImageReference(production, document, plan, side)
  const frames = revisionFrameInputs(production, document, plan)
  const coreMs = target.members!.reduce((sum, member) => sum + member.sourceEndMs - member.sourceStartMs, 0)
  if (coreMs > plan.durationSeconds * 1000) return fail('production_revision_duration_insufficient')
  return { kind: 'segment_revision', jobIds: jobs.map(job => job.id), revisionPlan: plan, revisionFrames: frames, questions: [{ header: '片段修订', question: `修改「${target.title}」并保留旧版本。${plan.continueFromJobId ? `同时从「${production.jobs.find(job => job.id === plan.continueFromJobId)!.title}」开始重做后续；其余片段保留。` : '只替换本段，其他片段保留。'}首帧：${frameNames[plan.first.kind]}；尾帧：${frameNames[plan.last.kind]}。生成${plan.durationSeconds}秒，核心${coreMs / 1000}秒。${plan.last.kind !== 'none' ? plan.settings.mode === 'first_last_to_video' ? '双帧控制素材末尾，新版核心出点将对齐素材末尾，原余量重新分配到片头；仍验收实际接点。' : '仅多图软参考，不承诺精确尾帧。' : '未锁尾帧，不保证与保留后段自动接上，必须验收接点。'}保留旧请求，不取消已接单任务；新素材另行确认生成，按制作记录重新装配新工程，原工程及人工剪辑不覆盖、也不自动迁移。是否采用修订方案？`, multiSelect: false, options: [{ label: '确认修订方案', description: '只登记新版本与衔接方案；不改分镜正文、对白和镜长，不代表授权生成。' }, { label: '需要调整方案', description: '不创建版本、不生成；继续说明修改范围或首尾要求。' }, { label: '暂不修改', description: '保留当前版本与已有素材，暂停这次修订。' }] }] }
}
export function applyRevision(production: CanvasProduction, document: CanvasDocument, plan: ProductionRevisionPlan, frames: Partial<Record<'first' | 'last', ProductionReference>>, images: Partial<Record<'first' | 'last', ProductionJob>>, frameInputs: ProductionRevisionFrameInput[]): ProductionRevision {
  if ((production.revisions?.length ?? 0) >= 50) return fail('production_revision_history_full')
  const replaced = revisionJobs(production, plan), ids = new Set(replaced.map(job => job.id)), revision: ProductionRevision = { id: randomUUID(), createdAt: Date.now(), status: 'planning', plan: structuredClone(plan), replacedJobIds: [...ids], baseJobs: structuredClone(production.jobs), frameInputs: structuredClone(frameInputs) }
  for (const old of production.revisions ?? []) if ((old.status === 'planning' || old.status === 'working') && old.replacedJobIds.every(id => ids.has(id) || production.jobs.find(job => job.id === id)?.revisionId !== old.id)) old.status = 'superseded'
  for (const side of ['first', 'last'] as const) {
    const ref = frames[side] ?? (images[side] ? { jobId: images[side]!.id } : revisionImageReference(production, document, plan, side))
    if (side === 'first') revision.firstReference = ref
    else revision.lastReference = ref
  }
  for (const image of Object.values(images)) production.jobs.push(image)
  const order = new Map(production.jobs.filter(job => job.kind === 'storyboard').map(job => [job.id, job.order ?? 0]))
  for (const job of replaced) {
    const old = structuredClone(job), media = job.media
    if (media?.kind !== 'video') return fail('production_revision_target_unavailable')
    const node = document.nodes.find(node => node.id === job.nodeId)
    const preparing = job.status === 'pending' && !job.submitted && !job.outputSource && !job.previousAttempts?.length && !(node?.type === 'video' && !node.empty && node.source)
    job.nodeId = randomUUID(); job.status = 'pending'; job.revisionId = revision.id
    if (!preparing || !job.segmentGroupId) job.segmentGroupId = storyGroupNodeId({ source_node_id: production.jobs.find(job => job.kind === 'script')!.nodeId, kind: 'clips', segment_id: job.nodeId })
    delete job.generationPaused; delete job.approved; delete job.submitted; delete job.referenceSources; delete job.outputSource; delete job.error; delete job.videoReview; delete job.nextSegmentRequested; delete job.startChoice; delete job.previousAttempts
    media.prompt = ''
    if (job.id === plan.targetJobId) {
      job.revisionSettings = structuredClone(plan.settings)
      media.model = plan.settings.modelId; media.mode = plan.settings.mode!
      media.parameters = { duration_seconds: plan.durationSeconds, aspect_ratio: plan.settings.aspectRatio, resolution: plan.settings.resolution, ...(plan.settings.generateAudio === undefined ? {} : { generate_audio: plan.settings.generateAudio }) }
      if (media.mode === 'first_last_to_video') {
        let cursor = plan.durationSeconds * 1000 - job.members!.reduce((sum, member) => sum + member.sourceEndMs - member.sourceStartMs, 0)
        job.members = [...job.members!].sort((a, b) => order.get(a.shotId)! - order.get(b.shotId)!).map(member => { const start = cursor; cursor += member.sourceEndMs - member.sourceStartMs; return { shotId: member.shotId, sourceStartMs: start, sourceEndMs: cursor } })
      }
      media.references = [
        ...(revision.firstReference ? [{ ...revision.firstReference, role: media.mode === 'reference_image_to_video' ? 'reference_image' as const : 'first_frame' as const, ...(media.mode === 'reference_image_to_video' ? { primary: true as const } : {}) }] : []),
        ...(revision.lastReference ? [{ ...revision.lastReference, role: media.mode === 'reference_image_to_video' ? 'reference_image' as const : 'last_frame' as const }] : []),
        ...(old.media?.kind === 'video' ? old.media.references.filter(ref => ['reference_audio', 'reference_video'].includes(ref.role ?? '')) : []),
      ]
      job.startChoice = { method: plan.first.kind === 'none' && plan.last.kind === 'none' ? 'text' : plan.first.kind === 'previous_tail' ? 'previous_tail' : 'new_image', mode: media.mode }
    } else if (media.mode !== 'text_to_video' && job.continuity?.previousVideoJobId && !['opening', 'scene_change', 'ellipsis'].includes(job.continuity.boundary)) {
      media.references = [{ tailOfJobId: job.continuity.previousVideoJobId, role: media.mode === 'reference_image_to_video' ? 'reference_image' : 'first_frame', ...(media.mode === 'reference_image_to_video' ? { primary: true as const } : {}) }, ...media.references.filter(ref => ref.role === 'last_frame' || ['reference_audio', 'reference_video'].includes(ref.role ?? ''))]
    }
    job.dependsOn = [...new Set([...(job.members ?? []).map(member => member.shotId), ...media.references.flatMap(ref => [ref.jobId, ref.tailOfJobId]).filter((id): id is string => !!id)])]
  }
  for (const project of production.jobs.filter(job => job.kind === 'project')) {
    project.nodeId = randomUUID(); project.status = 'pending'; delete project.error; delete project.submitted; delete project.approved; delete project.outputSource; delete project.referenceSources
  }
  // 保留旧图片记录，但未被新图依赖的未完成图片不能阻塞新工程或获得新授权。
  const needed = new Set(production.jobs.filter(job => job.kind !== 'image').flatMap(job => [...job.dependsOn, ...(job.media?.kind === 'video' ? job.media.references.flatMap(ref => ref.nodeId ? production.jobs.filter(image => image.nodeId === ref.nodeId).map(image => image.id) : []) : [])]))
  let size = -1
  while (size !== needed.size) { size = needed.size; for (const job of production.jobs.filter(job => needed.has(job.id))) for (const dependency of job.dependsOn) needed.add(dependency) }
  for (const image of production.jobs.filter(job => job.kind === 'image')) if (!needed.has(image.id)) { image.retired = true; if (!image.submitted) delete image.approved }
  production.revisions = [...production.revisions ?? [], revision]
  production.selectedVideoJobId = plan.targetJobId
  production.sealed = false
  return revision
}
/** 双帧控制的是供应商实际文件末尾；只移动已披露的余量，不改变分镜镜长。 */
export function alignRevisionEnd(production: CanvasProduction, job: ProductionJob, node: CanvasDocument['nodes'][number]) {
  const revision = production.revisions?.find(revision => revision.id === job.revisionId && revision.plan.targetJobId === job.id && revision.plan.settings.mode === 'first_last_to_video')
  if (!revision || node.type !== 'video' || typeof node.durationMs !== 'number' || !job.members?.length) return
  const first = Math.min(...job.members.map(member => member.sourceStartMs)), end = Math.max(...job.members.map(member => member.sourceEndMs)), offset = node.durationMs - end
  if (first + offset < 0) return
  job.members = job.members.map(member => ({ ...member, sourceStartMs: member.sourceStartMs + offset, sourceEndMs: member.sourceEndMs + offset }))
}

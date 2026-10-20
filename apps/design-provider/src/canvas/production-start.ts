import { isDeepStrictEqual } from 'node:util'
import { videoParameterAllowed, videoParameterConstraint, productionFirstFrame, productionOutput, productionStartVideo, productionVideoTail, productionPreviousVideo, productionBlockingContinuityIssues, type TextCanvasNode, type CanvasDocument, type CanvasProduction, type ProductionConfirmation, type ProductionJob, type ProductionReference, type ProductionStartChoice, type VideoMode } from '@monkeyai/protocol'
import { generationSummary, readyGenerationJobs, type ProductionVideoConfig } from './production-questions.ts'
import { productionGenerationIssues } from './production-plan.ts'

const labels = { new_image: '生成新首帧', previous_tail: '使用上一段实际尾帧', text: '不使用首帧，直接生成视频' }
type Method = keyof typeof labels

export function segmentStartOptions(root: TextCanvasNode, document: CanvasDocument, video: { model: string; video_config: ProductionVideoConfig | null }) {
  const production = root.production!
  const job = productionStartVideo(production, document.nodes), settings = job?.revisionSettings ?? production.videoSettings, config = video.video_config
  if (!job || job.media?.kind !== 'video' || !settings || video.model !== settings.modelId || !config) throw new Error('production_segment_start_unavailable')
  const parameters = { aspect_ratio: settings.aspectRatio, resolution: settings.resolution, generate_audio: settings.generateAudio, duration_seconds: job.media.parameters.duration_seconds }
  const supports = (mode: VideoMode) => config.modes.includes(mode) && Object.entries(parameters).every(([name, value]) => {
    if (value === undefined) return true
    const definition = config.params.find(item => item.name === name)
    const constraint = videoParameterConstraint(config, mode, name, parameters)
    return !definition || Boolean(constraint && videoParameterAllowed(value, definition, constraint))
  })
  const imageMode = [settings.mode, 'image_to_video', 'reference_image_to_video', 'first_last_to_video'].find((mode): mode is VideoMode => Boolean(mode && mode !== 'text_to_video' && supports(mode as VideoMode)))
  const options: Array<{ method: Method; mode: VideoMode; label: string; description: string; generationJobIds?: string[] }> = []
  const ending = imageMode === 'first_last_to_video'
  if (imageMode) options.push({ method: 'new_image', mode: imageMode, label: ending ? '生成新首帧和计划尾帧' : labels.new_image, description: ending ? '先准备本段首帧和计划尾帧，两张图片都采用后再生成视频。' : '先准备开场图片，采用后再生成视频。' })
  const c = job.continuity, previous = productionPreviousVideo(production, job)
  const tail = previous ? productionVideoTail(production, previous.id, document.nodes) : undefined
  const tailUnavailable = !previous ? '当前是首段，没有上一段视频。' : !imageMode ? '当前模型在已确认参数下不支持以图片开始，无法使用上一段尾帧。' : !tail ? `上一段「${previous.title}」的实际尾帧暂不可用：请先确认该片段；若已确认，请检查视频剪辑范围或尾帧素材是否发生变化后重新确认。` : undefined
  if (imageMode && tail) options.push({ method: 'previous_tail', mode: imageMode, label: labels.previous_tail, description: ending ? '以上一段已验收视频的实际剪辑尾帧作为本段首帧；仍需准备并采用本段计划尾帧。' : '以上一段已验收视频的实际剪辑尾帧作为本段首帧，不额外生图。' })
  if (supports('text_to_video')) options.push({ method: 'text', mode: 'text_to_video', label: labels.text, description: '只按脚本生成，人物和场景一致性较弱。' })
  if (!options.length) throw new Error('production_segment_start_unsupported')
  const preferred = tail && (productionFirstFrame(job)?.tailOfJobId || c?.boundary === 'action') ? 'previous_tail' : 'new_image'
  options.sort((a, b) => Number(b.method === preferred) - Number(a.method === preferred))
  for (const option of options) {
    const candidate = structuredClone(production)
    delete candidate.confirmation
    applySegmentStart(candidate, document, candidate.jobs.find(item => item.id === job.id)!, option, new Set())
    const jobs = readyGenerationJobs({ ...root, production: candidate }, document)
    if (jobs.length) {
      option.generationJobIds = jobs.map(job => job.id)
      option.description += `选择即确认生成：${generationSummary(jobs)}。`
    } else option.description += '缺少生成方案时先准备完整内容，不会提交新任务。'
  }
  options[0]!.label = `按推荐：${options[0]!.label}`
  return { job, options, tailUnavailable }
}

export function segmentStartConfirmation(root: TextCanvasNode, document: CanvasDocument, video: { model: string; video_config: ProductionVideoConfig | null }): Pick<ProductionConfirmation, 'kind' | 'jobIds' | 'video' | 'questions'> {
  const { job, options, tailUnavailable } = segmentStartOptions(root, document, video)
  return { kind: 'segment_start', jobIds: [job.id], video: { modelId: video.model, mode: options[0]!.mode, choices: Object.fromEntries(options.map(option => [option.method, [option.mode]])) }, questions: [{ header: '本段起始方式', question: `「${job.title}」如何开始？\n选择方案时同时确认选项中列出的生成内容；没有列出的任务不会生成。${tailUnavailable ? `\n${tailUnavailable}` : ''}`, multiSelect: false, options: [...options.map(({ label, description }) => ({ label, description })), { label: '暂不决定', description: '' }] }] }
}

/** 只改未提交计划；创作请求缺失时交回 plan 补齐，不凭空拼凑生图正文。 */
export function applySegmentStart(production: CanvasProduction, document: CanvasDocument, job: ProductionJob, choice: ProductionStartChoice, protectedNodes: Set<string>) {
  if (job.status !== 'pending' || job.submitted || protectedNodes.has(job.nodeId) || job.media?.kind !== 'video') throw new Error('production_job_frozen')
  job.startChoice = choice
  delete job.generationPaused
  if (choice.method === 'paused') return
  const before = structuredClone(job.media), beforeContinuity = structuredClone(job.continuity), oldRefs = before.references, first = productionFirstFrame(job)
  const frame = first && production.jobs.find(image => image.id === first.jobId || image.nodeId === first.nodeId)
  let start: ProductionReference | undefined
  if (choice.method === 'previous_tail') {
    const previous = productionPreviousVideo(production, job)
    if (!previous || !productionVideoTail(production, previous.id, document.nodes)) throw new Error('production_previous_tail_unavailable')
    start = { tailOfJobId: previous.id }
    if (job.continuity) job.continuity.previousVideoJobId = previous.id
  }
  if (choice.method === 'new_image' && first && !first.tailOfJobId && !(frame?.rejectedSource && productionOutput(frame, document.nodes)?.type === 'image')) start = { ...first }
  if (start) { delete start.role; delete start.primary }
  job.media.mode = choice.mode
  job.media.references = choice.method === 'text' ? [] : [
    ...(start ? [{ ...start, role: choice.mode === 'reference_image_to_video' ? 'reference_image' as const : 'first_frame' as const, ...(choice.mode === 'reference_image_to_video' ? { primary: true } : {}) }] : []),
    ...oldRefs.filter(ref => choice.mode === 'first_last_to_video' ? ref.role === 'last_frame' : choice.mode === 'reference_image_to_video' && ref.role === 'reference_image' && !ref.primary),
  ]
  const removed = oldRefs.filter(ref => !job.media || job.media.kind !== 'video' || !job.media.references.some(current => isDeepStrictEqual(current, ref)))
  const removedIds = new Set(removed.flatMap(ref => ref.jobId ? [ref.jobId] : ref.nodeId ? production.jobs.filter(image => image.nodeId === ref.nodeId).map(image => image.id) : []))
  if (choice.method === 'text') for (const id of job.dependsOn) if (production.jobs.find(image => image.id === id)?.kind === 'image') removedIds.add(id)
  job.dependsOn = [...new Set([...job.dependsOn.filter(id => !removedIds.has(id)), ...job.media.references.flatMap(ref => [ref.jobId, ref.tailOfJobId]).filter((id): id is string => Boolean(id))])]
  if (!isDeepStrictEqual(before, job.media) || !isDeepStrictEqual(beforeContinuity, job.continuity)) { delete job.approved; delete job.referenceSources }
  if (!start && choice.method !== 'text') production.sealed = false
  let pruned = true
  while (pruned) {
    pruned = false
    for (const id of removedIds) {
      const image = production.jobs.find(item => item.id === id)
      if (!image || image.kind !== 'image' || image.retired) continue
      if (production.jobs.some(other => !other.retired && other.id !== id && (other.dependsOn.includes(id) || (other.media?.kind === 'image' ? other.media.reference ? [other.media.reference] : [] : other.media?.references ?? []).some(ref => ref.jobId === id || ref.nodeId === image.nodeId)))) continue
      image.dependsOn.forEach(id => removedIds.add(id))
      if (image.status === 'pending' && !image.submitted && !protectedNodes.has(image.nodeId) && !productionOutput(image, document.nodes)) production.jobs = production.jobs.filter(item => item.id !== id)
      else { image.retired = true; if (!image.submitted) delete image.approved }
      pruned = true
    }
  }
  if (!productionGenerationIssues(production, document).length && !productionBlockingContinuityIssues(production, document.nodes).length) production.sealed = true
}

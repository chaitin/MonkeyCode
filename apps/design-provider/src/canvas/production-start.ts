import { isDeepStrictEqual } from 'node:util'
import { videoParameterAllowed, videoParameterConstraint, productionFirstFrame, productionOutput, productionStartVideo, productionVideoTail, productionPreviousVideo, productionBlockingContinuityIssues, productionQuestionOptionLimit, type TextCanvasNode, type CanvasDocument, type CanvasProduction, type ProductionConfirmation, type ProductionJob, type ProductionReference, type ProductionStartChoice, type VideoMode } from '@monkeyai/protocol'
import { generationSummary, readyGenerationJobs, type ProductionVideoConfig } from './production-questions.ts'
import { productionGenerationIssues } from './production-plan.ts'

const labels = { new_image: '生成新首帧', previous_tail: '使用上一段实际尾帧', text: '不使用首帧，直接生成视频' }
type Method = keyof typeof labels
interface StartOption {
  method: Method
  mode: VideoMode
  label: string
  description: string
  firstReference?: ProductionReference
  lastReference?: ProductionReference
  generationJobIds?: string[]
}
type StartSelection = ProductionStartChoice & Pick<StartOption, 'firstReference' | 'lastReference'>

function frameCandidates(production: CanvasProduction, document: CanvasDocument) {
  return document.nodes.filter(node => node.type === 'image' && !node.empty && node.source && !node.locked && !document.nodes.some(group => group.id === node.groupId && group.locked)).map(node => {
    const job = production.jobs.find(job => job.kind === 'image' && !job.retired && job.nodeId === node.id)
    return { label: `使用已有图片：${node.title ? `${node.title}（${node.id}）` : node.id}`,  description: `图片 ID：${node.id}；来源：${'source' in node ? node.source : ''}`, reference: job ? { jobId: job.id } : { nodeId: node.id } }
  })
}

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
  const options: StartOption[] = []
  const ending = imageMode === 'first_last_to_video'
  if (imageMode) options.push({ method: 'new_image', mode: imageMode, label: ending ? '生成新首帧和计划尾帧' : labels.new_image, description: ending ? '先准备本段首帧和计划尾帧，两张图片都采用后再生成视频。' : '先准备开场图片，采用后再生成视频。' })
  const previous = productionPreviousVideo(production, job)
  const tail = previous ? productionVideoTail(production, previous.id, document.nodes) : undefined
  const tailUnavailable = !previous ? '当前是首段，没有上一段视频。' : !imageMode ? '当前模型在已确认参数下不支持以图片开始，无法使用上一段尾帧。可选择当前支持的其他起始方式。' : !tail ? `上一段「${previous.title}」的实际尾帧暂不可用：上一段尚未生成或验收，或验收后的剪辑范围或尾帧素材已变化。仍可选择已有图片、生成新首帧或模型支持的不指定首帧，无需等待上一段；若要使用上一段尾帧，需先完成该片段并重新确认。` : undefined
  if (imageMode && tail) options.push({ method: 'previous_tail', mode: imageMode, label: labels.previous_tail, description: `使用上一段「${previous!.title}」验收时已保存的实际剪辑尾帧，无需手动取帧；不是计划尾帧图。${ending ? '仍需另选本段计划尾帧。' : '作为本段首帧，不额外生图。'}` })
  if (imageMode) for (const frame of frameCandidates(production, document).slice(0, productionQuestionOptionLimit - options.length - 3)) options.push({ method: 'new_image', mode: imageMode, label: frame.label, description: frame.description, firstReference: frame.reference })
  if (supports('text_to_video')) options.push({ method: 'text', mode: 'text_to_video', label: labels.text, description: '只按脚本生成，人物和场景一致性较弱。' })
  if (!options.length) throw new Error('production_segment_start_unsupported')
  const continuesAction = job.continuity?.boundary === 'action' && previous?.continuity?.sceneId === job.continuity.sceneId
  const preferred = imageMode && tail && continuesAction ? 'previous_tail' : 'new_image'
  const recommendation = previous ? continuesAction ? '本段标记为同场动作续接；上一段实际尾帧可用时优先推荐，但仍可选择其他起始方式。' : '本段不是已确认的同场动作续接，不因上一段尾帧可用而默认续拍；可独立准备首帧，或选择模型支持的直接生成。' : undefined
  options.sort((a, b) => Number(b.method === preferred) - Number(a.method === preferred))
  for (const option of options) {
    const candidate = structuredClone(production)
    delete candidate.confirmation
    applySegmentStart(candidate, document, candidate.jobs.find(item => item.id === job.id)!, option, new Set())
    const jobs = readyGenerationJobs({ ...root, production: candidate }, document)
    if (ending) option.description += '首帧和尾帧分别选择后，再确认最终生成内容；本次选择不提交任务。'
    else if (jobs.length) {
      option.generationJobIds = jobs.map(job => job.id)
      option.description += `选择即确认生成：${generationSummary(jobs)}。`
    } else option.description += '缺少生成方案时先准备完整内容，不会提交新任务。'
  }
  options[0]!.label = `按推荐：${options[0]!.label}`
  const lastOptions = imageMode === 'first_last_to_video' ? [
    { label: '生成本段计划尾帧', description: '沿用本段已登记的计划尾帧任务；缺失时先补充计划，不立即生成。', reference: undefined as ProductionReference | undefined },
    ...frameCandidates(production, document).slice(0, productionQuestionOptionLimit - 2),
  ] : undefined
  return { job, options, lastOptions, tailUnavailable, recommendation }
}

export function segmentStartConfirmation(root: TextCanvasNode, document: CanvasDocument, video: { model: string; video_config: ProductionVideoConfig | null }): Pick<ProductionConfirmation, 'kind' | 'jobIds' | 'video' | 'questions'> {
  const { job, options, lastOptions, tailUnavailable, recommendation } = segmentStartOptions(root, document, video)
  const questions: ProductionConfirmation['questions'] = [{ header: lastOptions ? '本段首帧来源' : '本段起始方式', question: `「${job.title}」如何开始？\n选择方案时同时确认选项中列出的生成内容；没有列出的任务不会生成。候选过多时可通过片段修订指定其他图片。${recommendation ? `\n${recommendation}` : ''}${tailUnavailable ? `\n${tailUnavailable}` : ''}`, multiSelect: false, options: [...options.map(({ label, description }) => ({ label, description })), { label: '暂不决定', description: '' }] }]
  if (lastOptions) questions.push({ header: '本段尾帧来源', question: `「${job.title}」使用哪张计划尾帧？首帧和尾帧独立选择；候选过多时可通过片段修订指定其他图片。选择图片不等于立即生成视频。`, multiSelect: false, options: [...lastOptions.map(({ label, description }) => ({ label, description })), { label: '暂不决定', description: '' }] })
  return { kind: 'segment_start', jobIds: [job.id], video: { modelId: video.model, mode: options[0]!.mode, choices: Object.fromEntries(options.map((option, index) => [`${option.method}-${index}`, [option.mode]])) }, questions }
}

export function segmentStartAnswer(root: TextCanvasNode, document: CanvasDocument, video: { model: string; video_config: ProductionVideoConfig | null }, pending: ProductionConfirmation, answers: Array<{ header: string; question: string; selected: string[]; custom?: boolean }>) {
  const { options, lastOptions } = segmentStartOptions(root, document, video)
  const indexes = pending.questions.map(question => {
    const answer = answers.find(answer => answer.header === question.header && answer.question === question.question)!
    return answer.custom ? -1 : question.options.findIndex(option => option.label === answer.selected[0])
  })
  const chosen = options[indexes[0]!]
  const last = lastOptions && lastOptions[indexes[1]!]
  if (!chosen || lastOptions && !last) return { choice: { method: 'paused', mode: pending.video!.mode } as StartSelection }
  const choice: StartSelection = { method: chosen.method, mode: chosen.mode, ...(chosen.firstReference ? { firstReference: chosen.firstReference } : {}), ...(last?.reference ? { lastReference: last.reference } : {}) }
  // 独立选择尾帧后，首帧选项的旧授权摘要不再覆盖最终输入，交回常规生成确认。
  return { choice, generationJobIds: lastOptions ? undefined : chosen.generationJobIds }
}

/** 只改未提交计划；创作请求缺失时交回 plan 补齐，不凭空拼凑生图正文。 */
export function applySegmentStart(production: CanvasProduction, document: CanvasDocument, job: ProductionJob, choice: StartSelection, protectedNodes: Set<string>) {
  if (job.status !== 'pending' || job.submitted || protectedNodes.has(job.nodeId) || job.media?.kind !== 'video') throw new Error('production_job_frozen')
  job.startChoice = { method: choice.method, mode: choice.mode }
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
  if (choice.firstReference && choice.method === 'new_image') start = { ...choice.firstReference }
  if (start) { delete start.role; delete start.primary }
  job.media.mode = choice.mode
  job.media.references = choice.method === 'text' ? [] : [
    ...(start ? [{ ...start, role: choice.mode === 'reference_image_to_video' ? 'reference_image' as const : 'first_frame' as const, ...(choice.mode === 'reference_image_to_video' ? { primary: true } : {}) }] : []),
    ...(choice.mode === 'first_last_to_video' && choice.lastReference ? [{ ...choice.lastReference, role: 'last_frame' as const }] : oldRefs.filter(ref => choice.mode === 'first_last_to_video' ? ref.role === 'last_frame' : choice.mode === 'reference_image_to_video' && ref.role === 'reference_image' && !ref.primary)),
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


import { isDeepStrictEqual } from 'node:util'
import { videoParameterAllowed, videoParameterConstraint, productionFirstFrame, productionOutput, productionStartVideo, productionVideoTail, type CanvasDocument, type CanvasProduction, type ProductionConfirmation, type ProductionJob, type ProductionReference, type ProductionStartChoice, type VideoMode } from '@monkeyai/protocol'
import type { ProductionVideoConfig } from './production-questions.ts'

const labels = { new_image: '生成新首帧', previous_tail: '使用上一段实际尾帧', text: '不使用首帧，直接生成视频' }
type Method = keyof typeof labels

export function segmentStartOptions(production: CanvasProduction, document: CanvasDocument, video: { model: string; video_config: ProductionVideoConfig | null }) {
  const job = productionStartVideo(production, document.nodes), settings = production.videoSettings, config = video.video_config
  if (!job || job.media?.kind !== 'video' || !settings || video.model !== settings.modelId || !config) throw new Error('production_segment_start_unavailable')
  const parameters = { aspect_ratio: settings.aspectRatio, resolution: settings.resolution, generate_audio: settings.generateAudio, duration_seconds: job.media.parameters.duration_seconds }
  const supports = (mode: VideoMode) => config.modes.includes(mode) && Object.entries(parameters).every(([name, value]) => {
    if (value === undefined) return true
    const definition = config.params.find(item => item.name === name)
    const constraint = videoParameterConstraint(config, mode, name, parameters)
    return !definition || Boolean(constraint && videoParameterAllowed(value, definition, constraint))
  })
  const imageMode = [settings.mode, 'image_to_video', 'reference_image_to_video', 'first_last_to_video'].find((mode): mode is VideoMode => Boolean(mode && mode !== 'text_to_video' && supports(mode as VideoMode)))
  const options: Array<{ method: Method; mode: VideoMode; label: string; description: string }> = []
  if (imageMode) options.push({ method: 'new_image', mode: imageMode, label: labels.new_image, description: '先准备本段冻结起点；生成后看图验收，可反复修改。已有本段首帧可在验收时提出修改。' })
  const c = job.continuity
  const previous = production.jobs.find(previous => previous.id === c?.previousVideoJobId)
  const tail = c?.previousVideoJobId ? productionVideoTail(production, c.previousVideoJobId, document.nodes) : undefined
  const sameStart = c && previous?.continuity && c.sceneId === previous.continuity.sceneId && isDeepStrictEqual(c.startState, previous.continuity.endState)
  if (imageMode && tail && sameStart && c && !['opening', 'scene_change', 'ellipsis'].includes(c.boundary)) options.push({ method: 'previous_tail', mode: imageMode, label: labels.previous_tail, description: '直接采用已验收视频的实际剪辑尾帧，不额外生图；请核对下方真实尾帧。' })
  if (supports('text_to_video') && c && ['opening', 'scene_change', 'ellipsis'].includes(c.boundary)) options.push({ method: 'text', mode: 'text_to_video', label: labels.text, description: '仅按本段脚本生成视频；缺少画面约束，一致性较弱，生成后仍需验收。' })
  if (!options.length) throw new Error('production_segment_start_unsupported')
  const preferred = tail && (productionFirstFrame(job)?.tailOfJobId || c?.boundary === 'action') ? 'previous_tail' : 'new_image'
  options.sort((a, b) => Number(b.method === preferred) - Number(a.method === preferred))
  options[0]!.label = `按推荐：${options[0]!.label}`
  return { job, options }
}

export function segmentStartConfirmation(production: CanvasProduction, document: CanvasDocument, video: { model: string; video_config: ProductionVideoConfig | null }): Pick<ProductionConfirmation, 'kind' | 'jobIds' | 'video' | 'questions'> {
  const { job, options } = segmentStartOptions(production, document, video)
  return { kind: 'segment_start', jobIds: [job.id], video: { modelId: video.model, mode: options[0]!.mode, choices: Object.fromEntries(options.map(option => [option.method, [option.mode]])) }, questions: [{ header: '本段起始方式', question: `「${job.title}」如何开始？推荐${labels[options[0]!.method]}。本次只选择当前段的方式，不代替生成授权或结果验收。`, multiSelect: false, options: [...options.map(({ label, description }) => ({ label, description })), { label: '暂不决定', description: '保留当前计划并暂停；之后可重新选择或提出修改。' }] }] }
}

/** 只改未提交计划；创作请求缺失时交回 plan 补齐，不凭空拼凑生图正文。 */
export function applySegmentStart(production: CanvasProduction, document: CanvasDocument, job: ProductionJob, choice: ProductionStartChoice, protectedNodes: Set<string>) {
  if (job.status !== 'pending' || job.submitted || protectedNodes.has(job.nodeId) || job.media?.kind !== 'video') throw new Error('production_job_frozen')
  job.startChoice = choice
  if (choice.method === 'paused') return
  const before = structuredClone(job.media), oldRefs = before.references, first = productionFirstFrame(job)
  const frame = first && production.jobs.find(image => image.id === first.jobId || image.nodeId === first.nodeId)
  let start: ProductionReference | undefined
  if (choice.method === 'previous_tail') start = { tailOfJobId: job.continuity!.previousVideoJobId! }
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
  if (!isDeepStrictEqual(before, job.media)) { delete job.approved; delete job.referenceSources }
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
}

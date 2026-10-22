import { productionInputDurationJob, productionQuestionOptionLimit, productionOutput, productionState, productionExecution, type ProductionJob, type CanvasDocument, type TextCanvasNode, type ProductionConfirmation, type ProductionQuestion, type ProductionVideoSettings, type VideoModelConfig, type VideoMode } from '@monkeyai/protocol'
import { productionGenerationIssues } from './production-plan.ts'

export type ProductionVideoConfig = Pick<VideoModelConfig, 'modes' | 'params'> & Partial<Omit<VideoModelConfig, 'modes' | 'params'>>
const fail = (reason: string): never => { throw new Error(reason) }
const modeLabels: Record<string, string> = { image_to_video: '按实际尾帧逐段续拍', reference_image_to_video: '按实际尾帧逐段续拍（多图参考）', first_last_to_video: '指定本段首帧和尾帧' }
const fieldNames: Record<string, string> = { aspect_ratio: '画面比例', resolution: '输出分辨率', generate_audio: '生成声音' }
const aspectRatioDescriptions: Record<string, string> = {
  '21:9': '超宽横屏，适合电影感短片、风景大片和宽银幕展示。',
  '16:9': '标准横屏，适合 B站、YouTube 横屏视频、课程和演示。',
  '4:3': '经典横屏，适合复古影像、人物访谈和纪实短片。',
  '1:1': '正方形，适合社交信息流、商品展示和方形广告。',
  '3:4': '竖向画幅，适合小红书风格内容、人像和穿搭展示。',
  '9:16': '全屏竖屏，适合抖音、快手、视频号和 Shorts 短视频。',
  adaptive: '自动适配，适合跟随参考素材构图；有明确发布比例时建议手动选择。',
}
export const settingLabel = (value: string | number | boolean) => typeof value === 'boolean' ? value ? '开启声音' : '关闭声音' : String(value)
export const generationSummary = (jobs: ProductionJob[]) => jobs.map(job => `${job.title}（${job.media?.kind === 'video' ? `${job.media.parameters.duration_seconds}秒视频` : '图片'}，${Object.entries(job.media?.parameters ?? {}).filter(([key]) => key !== 'count').map(([key, value]) => `${fieldNames[key] ?? key}：${settingLabel(value as string | number | boolean)}`).join('，')}）`).join('；')
export function readyGenerationJobs(root: TextCanvasNode, document: CanvasDocument): ProductionJob[] {
  const production = root.production!, execution = productionExecution(root, document)
  if (execution.blocked_reason || execution.start_choice_required || execution.start_choice_paused || execution.start_plan_required || execution.blocked_job_ids.length || execution.run_job_ids.length || execution.resume_job_ids.length || execution.reconcile_job_ids.length || execution.review_image_job_ids.length || execution.rejected_video_job_ids.length || productionGenerationIssues(production, document).length) return []
  return production.jobs.filter(job => execution.pending_approval_job_ids.includes(job.id))
}
const matches = (when: { modes?: VideoMode[]; param_equals?: Record<string, unknown> }, mode: VideoMode, parameters: Record<string, unknown>) => (!when.modes || when.modes.includes(mode)) && Object.entries(when.param_equals ?? {}).every(([name, value]) => parameters[name] === value)
export function videoSettingChoices(config: ProductionVideoConfig, mode: VideoMode, name: string, parameters: Record<string, unknown> = {}): Array<string | number | boolean> {
  const limit = config.limits?.[mode]?.[name]
  const parameter = config.params.find(item => item.name === name)
  let choices = (limit?.choices ?? parameter?.choices)?.filter((value): value is string | number | boolean => ['string', 'number', 'boolean'].includes(typeof value))
  if (!choices?.length && parameter?.type === 'boolean') choices = [true, false]
  if (!choices?.length && (limit || parameter)) {
    const value = config.defaults?.[mode]?.[name]
    if (value !== undefined && ['string', 'number', 'boolean'].includes(typeof value)) choices = [value as string | number | boolean]
  }
  for (const rule of config.param_rules ?? []) if (rule.name === name && matches(rule.when, mode, parameters) && rule.choices) choices = choices?.filter(value => rule.choices!.includes(value))
  return [...new Set(choices ?? [])]
}

export function buildProductionConfirmation(root: TextCanvasNode, document: CanvasDocument, kind: ProductionConfirmation['kind'], video?: { model: string; video_config: ProductionVideoConfig | null }, requestedMode?: unknown, strategySelected = false): Pick<ProductionConfirmation, 'kind' | 'questions' | 'jobIds' | 'generationJobIds' | 'video'> {
  const production = root.production!, state = productionState(root, document), execution = productionExecution(root, document)
  const baseTitle = root.title?.trim() || '当前制作'
  const title = document.nodes.some(node => node.id !== root.id && node.type === 'text' && node.production && node.title === root.title) ? `${baseTitle} · ${root.id}` : baseTitle
  const q = (header: string, question: string, options: ProductionQuestion['options']): ProductionQuestion => ({ header, question: `「${title}」\n${question}`, multiSelect: false, options })
  const adopt = [{ label: '确认采用并继续', description: '新生成任务仍会单独确认。' }, { label: '需要修改', description: '保留原稿或素材，先讨论修改。' }, { label: '暂不确认', description: '' }]
  if (kind === 'script_review') {
    const job = production.jobs.find(job => job.kind === 'script')!
    if (production.kind !== 'storyboard' || job.status !== 'completed' || job.inputContent !== undefined || job.adoptedContent !== undefined || productionOutput(job, document.nodes)?.type !== 'text') fail('production_script_review_not_required')
    return { kind, jobIds: [job.id], questions: [q('剧本采用', '完整剧本已保存，是否采用这版剧本继续创作视觉设定和分镜？', [{ label: '采用剧本并继续', description: '只继续文稿创作，不授权图片或视频生成。' }, { label: '需要修改', description: '保留剧本，先按你的要求修改。' }, { label: '暂不继续', description: '保留已有文稿，不生成下游内容。' }])] }
  }
  if (kind === 'duration') {
    const input = productionInputDurationJob(production)
    if (input) return { kind, jobIds: [input.id], questions: [q('分镜时长', '这份分镜未记录明确镜长。请选择实际时长，或在其他回答中填写秒数；不会改写原文，也不授权付费生成。', [{ label: '4 秒', description: '仅当完整内容适合此镜长时选择。' }, { label: '8 秒', description: '仅当完整内容适合此镜长时选择。' }, { label: '暂不确认', description: '保留文稿，暂停视频制作。' }])] }
    if (production.kind !== 'storyboard') fail('production_target_duration_frozen')
    const estimate = state.timing.recommendation
    if (!estimate.recommendation) fail('production_duration_recommendation_required')
    if (estimate.provisional) fail('production_duration_script_required')
    const recommendation = estimate.recommendation!
    return { kind, questions: [q('目标片长', `${estimate.targetTooShort ? `当前${production.targetDurationMs! / 1000}秒放不下完整内容，建议改为` : '按完整剧本估计，建议整片'}${recommendation.recommendedDurationMs / 1000}秒，是否采用？`, [{ label: `${recommendation.recommendedDurationMs / 1000} 秒`, description: '' }, ...(estimate.targetTooShort ? [{ label: `保留 ${production.targetDurationMs! / 1000} 秒，讨论取舍`, description: '不改目标、不自动删改剧情；先说明需要调整的内容。' }] : []), { label: '暂不确认', description: '' }])] }
  }
  if (kind === 'image_review') {
    const jobs = production.jobs.filter(job => execution.review_image_job_ids.includes(job.id))
    if (!jobs.length) fail('production_image_review_not_required')
    const adopted = structuredClone(production)
    delete adopted.confirmation
    for (const job of adopted.jobs.filter(job => jobs.some(image => image.id === job.id))) {
      const node = productionOutput(job, document.nodes)
      if (node?.type === 'image') { job.reviewedSource = node.source; delete job.rejectedSource }
    }
    const videos = readyGenerationJobs({ ...root, production: adopted }, document).filter(job => job.kind === 'video')
    return { kind, jobIds: jobs.map(job => job.id), ...(videos.length ? { generationJobIds: videos.map(job => job.id) } : {}), questions: [q(jobs.some(job => job.imageRole === 'keyframe' || job.imageRole === 'scene') ? '画面确认' : '角色图确认', `是否采用下面的图片？\n${jobs.map(job => job.title).join('、')}\n请核对人物、肢体和服装；首帧还需与前镜的道具、场景及动作进度一致。${videos.length ? `\n采用后可生成：${generationSummary(videos)}` : ''}`, videos.length ? [{ label: '采用并生成本段视频', description: '采用以上图片，并按展示的参数生成视频。' }, { label: '只采用，暂不生成', description: '保存图片验收，不授权生成视频。' }, { label: '需要修改', description: '保留原图，先修改。' }, { label: '暂不确认', description: '' }] : adopt)] }
  }
  if (kind === 'video_settings') {
    if (production.videoSettings && production.jobs.some(job => job.kind === 'video' && job.submitted)) fail('production_video_settings_frozen')
    const config = video?.video_config ?? fail('production_video_capabilities_required')
    const mode = (requestedMode ?? (['image_to_video', 'reference_image_to_video', 'first_last_to_video', 'text_to_video'].find(mode => config.modes.includes(mode as VideoMode)))) as VideoMode
    if (!config.modes.includes(mode) || !['image_to_video', 'first_last_to_video', 'reference_image_to_video', 'text_to_video'].includes(mode)) fail('production_first_frame_mode_unsupported')
    const continuation = ['image_to_video', 'reference_image_to_video'].find(mode => config.modes.includes(mode as VideoMode))
    if (!strategySelected && continuation && config.modes.includes('first_last_to_video')) return { kind, video: { modelId: video!.model, mode, choices: { mode: [continuation, 'first_last_to_video'] } }, questions: [q('生成策略', '是否需要预先指定每段的结束画面？\n先确认策略，下一步只展示该模式实际支持的参数。', [continuation, 'first_last_to_video'].map(value => ({ label: modeLabels[value]!, description: value === 'first_last_to_video' ? '每段需准备并采用首帧和计划尾帧；前段实际尾帧可作为后段首帧，但不能代替后段计划尾帧。' : '每段使用一张起始图；可用上一段已验收视频的实际剪辑尾帧作为首帧，无需另做计划尾帧。' })))] }
    const names = Object.keys(fieldNames)
    const initial = Object.fromEntries(names.map(name => [name, videoSettingChoices(config, mode, name)])) as Record<string, Array<string | number | boolean>>
    const locked = Object.fromEntries(Object.entries(initial).filter(([, values]) => values.length === 1).map(([name, values]) => [name, values[0]!]))
    const choices = Object.fromEntries(names.map(name => [name, initial[name]!.length === 1 ? initial[name]! : videoSettingChoices(config, mode, name, locked)]).filter(([, values]) => (values as unknown[]).length)) as Record<string, Array<string | number | boolean>>
    if (!choices.aspect_ratio?.length || !choices.resolution?.length) fail('production_video_capabilities_required')
    const fixed = Object.entries(choices).filter(([, values]) => values.length === 1).map(([name, values]) => `${fieldNames[name]}=${settingLabel(values[0]!)}`).join('，')
    const strategy = mode === 'text_to_video' ? '可不提供首帧，直接生成视频。' : mode === 'first_last_to_video' ? '当前策略需要每段首帧和计划尾帧两张图片；上一段实际尾帧只能替代本段首帧。' : '可用已验收视频的实际尾帧作为下一段首帧，无需逐段另做计划尾帧图。'
    if (strategySelected) choices.mode = [mode]
    const questions = Object.entries(choices).filter(([name, values]) => name !== 'mode' && values.length > 1).map(([name, values]) => values.length > productionQuestionOptionLimit ? fail('production_video_capabilities_required') : q(fieldNames[name]!, name === 'aspect_ratio' ? '视频采用哪种画面比例？' : name === 'resolution' ? '视频输出多高的分辨率？' : '是否让模型同时生成声音？', values.map(value => ({ label: settingLabel(value), description: name === 'aspect_ratio' ? (aspectRatioDescriptions[String(value)] ?? '') : '' }))))
    if (questions.length) questions[0]!.question += `\n${strategy}${fixed ? `\n固定参数：${fixed}` : ''}`
    return { kind, video: { modelId: video!.model, mode, choices }, questions }
  }
  if (kind !== 'payment' || state.stale || !state.payment || execution.rejected_image_job_ids.length) fail('invalid_production_approval')
  if (execution.run_job_ids.length || execution.resume_job_ids.length || execution.reconcile_job_ids.length || execution.review_image_job_ids.length || execution.rejected_video_job_ids.length) fail('production_continue_authorized_first')
  const jobs = production.jobs.filter(job => execution.pending_approval_job_ids.includes(job.id))
  const images = jobs.filter(job => job.kind === 'image').length, videos = jobs.filter(job => job.kind === 'video').length
  const summary = [images ? `${images}张图片` : '', videos ? `${videos}段视频` : ''].filter(Boolean).join('和')
  const ending = jobs.some(job => job.media?.kind === 'video' && job.media.mode === 'first_last_to_video') ? '本次按已确认方案额外制作计划尾帧。' : videos ? '视频验收后截取实际尾帧续拍。' : ''
  return { kind, jobIds: jobs.map(job => job.id), questions: [q('生成内容', `将生成${summary}，是否继续？${ending ? `\n${ending}` : ''}${jobs.some(job => job.submitted || job.error) ? '\n包含重新生成，原素材保留。' : ''}`, [{ label: '确认生成并继续', description: '生成后再验收，失败不会自动重试。' }, { label: '暂不生成', description: '' }])] }
}

export function productionVideoModeAnswer(pending: ProductionConfirmation, answers: Array<{ header: string; question: string; selected: string[] }>): VideoMode {
  const question = pending.questions.find(question => question.header === '生成策略')
  const selected = question && answers.find(answer => answer.header === question.header && answer.question === question.question)?.selected
  const mode = selected?.length === 1 && pending.video?.choices.mode?.find(mode => modeLabels[String(mode)] === selected[0])
  if (typeof mode !== 'string') return fail('production_video_setting_invalid:生成策略')
  return mode as VideoMode
}

export function productionVideoAnswers(pending: ProductionConfirmation, answers: Array<{ header: string; question: string; selected: string[] }>): ProductionVideoSettings {
  const video = pending.video ?? fail('invalid_production_confirmation')
  const values: Record<string, string | number | boolean> = {}
  for (const [name, choices] of Object.entries(video.choices)) {
    const question = pending.questions.find(q => q.header === (name === 'mode' ? '生成策略' : fieldNames[name]))
    const selected = question && answers.find(answer => answer.header === question.header && answer.question === question.question)?.selected
    const value = choices.length === 1 ? choices[0] : selected?.length === 1 ? choices.find(choice => (name === 'mode' ? modeLabels[String(choice)] : settingLabel(choice)) === selected[0]) : undefined
    if (value === undefined) return fail(`production_video_setting_invalid:${fieldNames[name]}`)
    values[name] = value
  }
  if (values.aspect_ratio === undefined || values.resolution === undefined) return fail('production_video_setting_invalid:参数尚未确认')
  const mode = (values.mode ?? video.mode) as VideoMode
  return { modelId: video.modelId, mode, ...(mode === 'first_last_to_video' ? { endFrameControl: true as const } : {}), aspectRatio: String(values.aspect_ratio), resolution: String(values.resolution), ...(values.generate_audio === undefined ? {} : { generateAudio: Boolean(values.generate_audio) }) }
}


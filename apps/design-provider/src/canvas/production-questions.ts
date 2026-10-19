import { productionVideoInput, productionState, productionExecution, productionNeedsImageReview, type CanvasDocument, type TextCanvasNode, type ProductionConfirmation, type ProductionQuestion, type ProductionVideoSettings, type VideoModelConfig, type VideoMode } from '@monkeyai/protocol'

export type ProductionVideoConfig = Pick<VideoModelConfig, 'modes' | 'params'> & Partial<Omit<VideoModelConfig, 'modes' | 'params'>>
const fail = (reason: string): never => { throw new Error(reason) }
const modeLabels: Record<string, string> = { image_to_video: '按实际尾帧逐段续拍', reference_image_to_video: '按实际尾帧逐段续拍（多图参考）', first_last_to_video: '预先控制结束画面' }
const fieldNames: Record<string, string> = { aspect_ratio: '画面比例', resolution: '输出分辨率', generate_audio: '生成声音' }
export const settingLabel = (value: string | number | boolean) => typeof value === 'boolean' ? value ? '开启声音' : '关闭声音' : String(value)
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

export function buildProductionConfirmation(root: TextCanvasNode, document: CanvasDocument, kind: ProductionConfirmation['kind'], video?: { model: string; video_config: ProductionVideoConfig | null }, requestedMode?: unknown): Pick<ProductionConfirmation, 'kind' | 'questions' | 'jobIds' | 'video'> {
  const production = root.production!, state = productionState(root, document), execution = productionExecution(root, document)
  const baseTitle = root.title?.trim() || '当前制作'
  const title = document.nodes.some(node => node.id !== root.id && node.type === 'text' && node.production && node.title === root.title) ? `${baseTitle} · ${root.id}` : baseTitle
  const q = (header: string, question: string, options: ProductionQuestion['options']): ProductionQuestion => ({ header, question: `「${title}」${question}`, multiSelect: false, options })
  const adopt = [{ label: '确认采用并继续', description: '保存本次确认，在同一轮继续；不额外确认新的生成任务。' }, { label: '需要修改', description: '保留原稿或原图，说明问题后再修订；不继续依赖任务。' }, { label: '暂不确认', description: '保留进度并暂停，不把沉默或跳过当同意。' }]
  if (kind === 'duration') {
    if (production.stage === 'film' && production.targetDurationMs !== undefined) fail('production_target_duration_frozen')
    const estimate = state.timing.recommendation
    if (!estimate.recommendation && production.stage !== 'film') fail('production_duration_recommendation_required')
    if (!estimate.recommendation) return { kind, questions: [q('目标片长', '请补录原先确认的整片时长，也可在“其他”填写。已有生成任务不变。', [60, 120, 180].map(seconds => ({ label: `${seconds} 秒`, description: '补录原目标，不重新生成。' })))] }
    if (estimate.provisional) fail('production_duration_script_required')
    const recommendation = estimate.recommendation
    return { kind, questions: [q('目标片长', `${estimate.targetTooShort ? `当前${production.targetDurationMs! / 1000}秒放不下完整内容，建议改为` : '按完整剧本估计，建议整片'}${recommendation.recommendedDurationMs / 1000}秒，是否采用？`, [{ label: `${recommendation.recommendedDurationMs / 1000} 秒`, description: '采用建议片长并继续。' }, { label: '暂不确认', description: '保留进度，先讨论时长或内容调整。' }])] }
  }
  if (kind === 'advance') {
    if (production.stage === 'film' && !state.stale || !state.ready && !state.stale) fail('production_stage_not_ready')
    return { kind, questions: [q('稿件确认', state.stale ? '来源已修改，是否按当前稿更新下游计划？原素材保留。' : production.stage === 'script' ? '剧本已保存，是否采用当前稿并继续设定与分镜？' : `分镜及逐镜时长复核已保存，是否采用并继续准备成片？本次不确认新的生成任务。${state.timing.pacingWarnings.map(warning => warning.message).join('\n')}`, adopt)] }
  }
  if (kind === 'video_review') {
    const id = execution.review_video_job_ids[0], job = production.jobs.find(job => job.id === id)
    const input = job && productionVideoInput(production, job, document.nodes)
    if (!job || !input) return fail('production_video_review_unavailable')
    return { kind, jobIds: [job.id], questions: [q('视频确认', `「${job.title}」已生成。请播放实际视频，核对完整动作/对白、人物道具和场景，并检查自动截取的实际剪辑尾帧（出点${input.cutMs / 1000}秒，不是不用的文件余段）。确认表示认可实际镜尾可供下一段衔接；有偏差请先说明修改或调整计划。未确认不准备下一段或装配；重做保留原片，并另行说明和确认要重新生成的内容。`, adopt)] }
  }
  if (kind === 'image_review') {
    const jobs = production.jobs.filter(job => productionNeedsImageReview(job, document.nodes))
    if (!jobs.length) fail('production_image_review_not_required')
    return { kind, jobIds: jobs.map(job => job.id), questions: [q(jobs.some(job => job.imageRole === 'keyframe' || job.imageRole === 'scene') ? '画面确认' : '角色图确认', `请检查下面实际图片：${jobs.map(job => job.title).join('、')}。肢体数量、关节连接、左右对应、身体比例、人物身份和服装是否正确？首帧还须对照前镜检查食物/道具种类颜色、门窗布局、入场位置、视线与动作进度；正常换机位不改变这些事实。首帧不能提前出现镜尾状态。未确认不生成依赖视频；需要修图时保留原图，另行说明和确认要重新生成的内容。`, adopt)] }
  }
  if (kind === 'video_settings') {
    if (production.videoSettings && production.jobs.some(job => job.kind === 'video' && job.submitted)) fail('production_video_settings_frozen')
    const config = video?.video_config ?? fail('production_video_capabilities_required')
    const mode = (requestedMode ?? (['image_to_video', 'reference_image_to_video', 'first_last_to_video', 'text_to_video'].find(mode => config.modes.includes(mode as VideoMode)))) as VideoMode
    if (!config.modes.includes(mode) || !['image_to_video', 'first_last_to_video', 'reference_image_to_video', 'text_to_video'].includes(mode)) fail('production_first_frame_mode_unsupported')
    const choices = Object.fromEntries(Object.keys(fieldNames).map(name => [name, videoSettingChoices(config, mode, name)]).filter(([, values]) => (values as unknown[]).length)) as Record<string, Array<string | number | boolean>>
    if (!choices.aspect_ratio?.length || !choices.resolution?.length) fail('production_video_capabilities_required')
    const fixed = Object.entries(choices).filter(([, values]) => values.length === 1).map(([name, values]) => `${fieldNames[name]}=${settingLabel(values[0]!)}`).join('，')
    const continuation = ['image_to_video', 'reference_image_to_video'].find(mode => config.modes.includes(mode as VideoMode))
    const strategy = mode === 'text_to_video' ? '当前模型支持无首帧生成，逐段确认起始方式；视频生成后仍须验收。' : mode === 'first_last_to_video' ? continuation ? '生成方式按所选策略执行。' : '当前模型需准备并确认计划首尾帧；生成后仍截取实际剪辑尾帧。' : '验收视频后截取实际尾帧续拍，不逐段预先生图制作尾帧。'
    if (mode === 'first_last_to_video' && continuation) choices.mode = [continuation, mode]
    const questions = Object.entries(choices).filter(([name, values]) => name !== 'mode' && values.length > 1).map(([name, values]) => q(fieldNames[name]!, `请选择${fieldNames[name]}。${strategy}${fixed ? `固定参数：${fixed}。` : ''}`, values.slice(0, 4).map(value => ({ label: settingLabel(value), description: '采用此参数；其他支持值可填写“其他”。' }))))
    if (choices.mode) questions.unshift(q('生成策略', '默认用实际视频尾帧续拍。只有需要精确控制结束画面时，才额外生图制作计划尾帧。', choices.mode.map(value => ({ label: modeLabels[String(value)]!, description: value === 'first_last_to_video' ? '额外制作计划尾帧，再生成首尾帧视频。' : '首帧→视频→验收截实际尾帧→下一段。' }))))
    if (!questions.length) questions.push(q('制作参数', `${strategy}${fixed ? `固定参数：${fixed}。` : ''}是否按此方案继续？`, [adopt[0]!, adopt[2]!]))
    return { kind, video: { modelId: video!.model, mode, choices, strategyVersion: 1 }, questions }
  }
  if (kind !== 'payment' || state.stale || !state.payment || execution.rejected_image_job_ids.length) fail('invalid_production_approval')
  if (execution.run_job_ids.length || execution.resume_job_ids.length || execution.reconcile_job_ids.length || execution.compose_job_ids.length || execution.review_image_job_ids.length || execution.review_video_job_ids.length || execution.rejected_video_job_ids.length) fail('production_continue_authorized_first')
  const jobs = production.jobs.filter(job => execution.pending_approval_job_ids.includes(job.id))
  const images = jobs.filter(job => job.kind === 'image').length, videos = jobs.filter(job => job.kind === 'video').length
  const summary = [images ? `${images}张图片` : '', videos ? `${videos}段视频` : ''].filter(Boolean).join('和')
  const ending = jobs.some(job => job.media?.kind === 'video' && job.media.mode === 'first_last_to_video') ? '本次按已确认方案额外制作计划尾帧。' : videos ? '视频验收后截取实际尾帧续拍。' : ''
  return { kind, jobIds: jobs.map(job => job.id), questions: [q('生成内容', `将生成${summary}，是否继续？${ending}${jobs.some(job => job.submitted || job.error) ? '包含重新生成，原素材保留。' : '已有素材直接复用。'}具体内容和参数见下方详情。`, [{ label: '确认生成并继续', description: '按以上内容生成；图片和视频生成后仍需验收，失败不会自动重新生成。' }, { label: '暂不生成', description: '保留计划与产物，暂停新的生成任务。' }])] }
}

export function productionVideoAnswers(pending: ProductionConfirmation, answers: Array<{ header: string; question: string; selected: string[] }>): ProductionVideoSettings {
  const video = pending.video ?? fail('invalid_production_confirmation')
  const values: Record<string, string | number | boolean> = {}
  for (const [name, choices] of Object.entries(video.choices)) {
    const question = pending.questions.find(q => q.header === (name === 'mode' ? '生成策略' : fieldNames[name]))
    const selected = question && answers.find(answer => answer.header === question.header && answer.question === question.question)?.selected
    const value = choices.length === 1 ? choices[0] : selected?.length === 1 ? choices.find(choice => (name === 'mode' ? modeLabels[String(choice)] : settingLabel(choice)) === selected[0]) : undefined
    if (value === undefined) fail(`production_video_setting_invalid:${fieldNames[name]}`)
    values[name] = value ?? fail(`production_video_setting_invalid:${fieldNames[name]}`)
  }
  const mode = (values.mode ?? video.mode) as VideoMode
  return { modelId: video.modelId, mode, ...(mode === 'first_last_to_video' ? { endFrameControl: true as const } : {}), aspectRatio: String(values.aspect_ratio), resolution: String(values.resolution), ...(values.generate_audio === undefined ? {} : { generateAudio: Boolean(values.generate_audio) }) }
}

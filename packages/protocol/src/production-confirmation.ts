/**
 * [INPUT]: 读取制作问答、时长与修订规则，以及视频模型目录。
 * [OUTPUT]: 构造分镜确认的原始问题，校验确认记录和视频设置，匹配原始问答，解析时长回答并估算用量。
 * [POS]: 制作流程与历史数据共用的协议校验。问题原文和选项顺序参与匹配。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ModelListing, VideoMode } from './models.ts'
import type { ProductionJob } from './production.ts'
import { validProductionDuration } from './production-timing.ts'
import { validProductionRevisionPlan, validProductionRevisionFrameInput, type ProductionRevisionPlan, type ProductionRevisionFrameInput } from './production-revision.ts'

/** 模型目录的比例/分辨率可能超过创作问答的 4 项，但必须整表展示；上限与图片比例目录一致。 */
export const productionQuestionOptionLimit = 16

export interface ProductionQuestion {
  header: string
  question: string
  multiSelect: boolean
  options: Array<{ label: string; description: string }>
}

export type StoryboardDecision =
  | { kind: 'script_review' }
  | { kind: 'duration'; recommendedMs: number; shortTargetMs?: number }

/** 题干与选项用于存储和可信回答匹配。展示层只投影完整匹配的模板。 */
export function storyboardQuestion(title: string, decision: StoryboardDecision): ProductionQuestion {
  const question = (header: string, body: string, options: ProductionQuestion['options']): ProductionQuestion => ({
    header, question: `「${title}」\n${body}`, multiSelect: false, options,
  })
  if (decision.kind === 'script_review') return question('剧本采用', '完整剧本已保存，是否采用这版剧本继续创作视觉设定和分镜？', [
    { label: '采用剧本并继续', description: '只继续文稿创作，不授权图片或视频生成。' },
    { label: '需要修改', description: '保留剧本，先按你的要求修改。' },
    { label: '暂不继续', description: '保留已有文稿，不生成下游内容。' },
  ])
  const seconds = decision.recommendedMs / 1000
  const target = decision.shortTargetMs === undefined ? undefined : decision.shortTargetMs / 1000
  return question('目标片长', target === undefined ? `按完整剧本估计，建议整片${seconds}秒，是否采用？` : `当前${target}秒放不下完整内容，建议改为${seconds}秒，是否采用？`, [
    { label: `${seconds} 秒`, description: '' },
    ...(target === undefined ? [] : [{ label: `保留 ${target} 秒，讨论取舍`, description: '不改目标、不自动删改剧情；先说明需要调整的内容。' }]),
    { label: '暂不确认', description: '' },
  ])
}

/** Host 签发，原生问答的实际用户回答经 UI 通道保存；Agent 不能自行兑现。 */
export interface ProductionConfirmation {
  id: string
  kind: 'duration' | 'script_review' | 'payment' | 'video_settings' | 'image_review' | 'segment_start' | 'segment_revision'
  revision: number
  fingerprint: string
  questions: ProductionQuestion[]
  jobIds?: string[]
  generationJobIds?: string[]
  video?: { modelId: string; mode: VideoMode; choices: Record<string, Array<string | number | boolean>> }
  revisionPlan?: ProductionRevisionPlan
  revisionFrames?: ProductionRevisionFrameInput[]
}

export interface ProductionVideoSettings { modelId: string; aspectRatio: string; resolution: string; generateAudio?: boolean; mode?: VideoMode; endFrameControl?: true }

export function validProductionVideoSettings(value: unknown): value is ProductionVideoSettings {
  return record(value) && Object.keys(value).every(key => ['modelId', 'aspectRatio', 'resolution', 'generateAudio', 'mode', 'endFrameControl'].includes(key)) && typeof value.modelId === 'string' && value.modelId.length > 0 && value.modelId.length <= 200 && typeof value.aspectRatio === 'string' && /^(?:adaptive|[1-9][0-9]*:[1-9][0-9]*)$/.test(value.aspectRatio) && typeof value.resolution === 'string' && value.resolution.length > 0 && value.resolution.length <= 40 && (value.generateAudio === undefined || typeof value.generateAudio === 'boolean') && (value.mode === undefined || ['first_last_to_video', 'reference_image_to_video', 'image_to_video', 'text_to_video', 'last_frame_to_video'].includes(String(value.mode))) && (value.endFrameControl === undefined || value.endFrameControl === true && value.mode === 'first_last_to_video')
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
export function validProductionConfirmation(value: unknown): value is ProductionConfirmation {
  if (!record(value) || Object.keys(value).some(key => !['id', 'kind', 'revision', 'fingerprint', 'questions', 'jobIds', 'generationJobIds', 'video', 'revisionPlan', 'revisionFrames'].includes(key)) || typeof value.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value.id) || !['duration', 'script_review', 'payment', 'video_settings', 'image_review', 'segment_start', 'segment_revision'].includes(String(value.kind)) || !Number.isSafeInteger(value.revision) || Number(value.revision) < 0 || typeof value.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(value.fingerprint) || !Array.isArray(value.questions) || (value.questions.length < 1 || value.questions.length > 4)) return false
  if (value.kind === 'segment_revision' ? !validProductionRevisionPlan(value.revisionPlan) || !Array.isArray(value.revisionFrames) || value.revisionFrames.length > 2 || !value.revisionFrames.every(validProductionRevisionFrameInput) : value.revisionPlan !== undefined || value.revisionFrames !== undefined) return false
  if (value.jobIds !== undefined && (!Array.isArray(value.jobIds) || value.jobIds.length > 500 || value.jobIds.some(id => typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)))) return false
  if (value.generationJobIds !== undefined && (value.kind !== 'image_review' || !Array.isArray(value.generationJobIds) || !value.generationJobIds.length || value.generationJobIds.length > 500 || value.generationJobIds.some(id => typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)))) return false
  if (value.video !== undefined && (!record(value.video) || typeof value.video.modelId !== 'string' || typeof value.video.mode !== 'string' || !record(value.video.choices) || Object.values(value.video.choices).some(values => !Array.isArray(values) || !values.length || values.some(v => !['string', 'number', 'boolean'].includes(typeof v))))) return false
  return value.questions.every(q => record(q) && typeof q.header === 'string' && q.header.length <= 12 && typeof q.question === 'string' && q.question.length <= 100000 && q.multiSelect === false && Array.isArray(q.options) && q.options.length >= 2 && q.options.length <= productionQuestionOptionLimit && q.options.every(option => record(option) && typeof option.label === 'string' && typeof option.description === 'string'))
}

export function productionQuestionMatches(expected: ProductionQuestion, actual: { header: string; question: string; multiSelect?: boolean; options: Array<{ label: string; description?: string }> }): boolean {
  return expected.header === actual.header && expected.question === actual.question && expected.multiSelect === Boolean(actual.multiSelect) && expected.options.length === actual.options.length && expected.options.every((option, index) => option.label === actual.options[index]?.label && option.description === actual.options[index]?.description)
}

/** 不从对白或分镜合计猜片长；只解析本次明确回答的秒/分钟数。 */
export function productionDurationAnswer(value: string): number | undefined {
  const match = /^(?:(\d+(?:\.\d{1,3})?)\s*(?:分(?:钟)?|minutes?|min|m)\s*)?(\d+(?:\.\d{1,3})?)?\s*(?:秒(?:钟)?|seconds?|sec|s)?$/i.exec(value.trim())
  if (!match || !match[1] && !match[2]) return undefined
  const ms = Math.round((Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0)) * 1000)
  return validProductionDuration(ms) ? ms : undefined
}

export function productionEstimate(job: ProductionJob, models: ModelListing[]): number | undefined {
  const media = job.media
  if (!media) return undefined
  const model = models.find(item => item.id === media.model || item.model === media.model)
  if (!model) return undefined
  let amount: number
  if (media.kind === 'video') {
    const rate = model.video_pricing?.rates.find(item => item.resolution === media.parameters.resolution)
    if (!rate) return undefined
    amount = Number(rate.credits_per_second) * (media.parameters.duration_seconds ?? 0)
  } else {
    const pricing = model.image_pricing
    if (!pricing) return undefined
    const multiplier = (items: Array<{ name: string; multiplier: string }> | undefined, name: string) => items?.length ? Number(items.find(item => item.name === name)?.multiplier ?? NaN) : 1
    amount = Number(pricing.base_credits_per_image) * multiplier(pricing.quality_multipliers, media.parameters.quality) * multiplier(pricing.aspect_ratio_multipliers, media.parameters.aspect_ratio) * multiplier(pricing.operation_multipliers, media.reference ? 'edit' : 'generate')
  }
  amount *= model.credit_multiplier
  return Number.isFinite(amount) && amount >= 0 ? amount : undefined
}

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

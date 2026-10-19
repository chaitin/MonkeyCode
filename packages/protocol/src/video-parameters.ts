/**
 * [INPUT]: 服务端下发的视频能力、模式限制和参数条件。
 * [OUTPUT]: 视频参数约束交集、条件匹配和平台安全上限。
 * [POS]: 设置、画布和媒体网关共用的能力解释规则，不替代服务端鉴权。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { VideoMode, VideoModelConfig } from './models.ts'

export const MAX_VIDEO_DURATION_SECONDS = 30
export const MAX_VIDEO_REFERENCES = 30
export const VIDEO_RESOLUTIONS = ['480p', '720p', '1080p', '768P', '720P', '1080P', '1K', '2K', '4k'] as const
export const VIDEO_ASPECT_RATIOS = ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'] as const
export type VideoParameterConstraint = { choices?: unknown[]; min?: number; max?: number; step?: number }
export type VideoCondition = { modes?: VideoMode[]; param_equals?: Record<string, unknown> }

export function videoConditionMatches(condition: VideoCondition, mode: VideoMode, parameters: Record<string, unknown>): boolean {
  return (!condition.modes || condition.modes.includes(mode)) && Object.entries(condition.param_equals ?? {}).every(([name, value]) => parameters[name] === value)
}

export function videoParameterConstraint(config: Pick<VideoModelConfig, 'modes' | 'params' | 'limits' | 'param_rules'> | undefined, mode: VideoMode, name: string, parameters: Record<string, unknown> = {}): VideoParameterConstraint | undefined {
  if (!config?.modes.includes(mode)) return undefined
  const definition = config.params.find(item => item.name === name)
  if (!definition) return undefined
  const result: VideoParameterConstraint = { choices: definition.choices, min: definition.min, max: definition.max, step: definition.step }
  const restrict = (next: VideoParameterConstraint | undefined) => {
    if (!next) return
    if (next.choices) result.choices = result.choices ? result.choices.filter(value => next.choices!.includes(value)) : next.choices
    if (next.min !== undefined) result.min = Math.max(result.min ?? next.min, next.min)
    if (next.max !== undefined) result.max = Math.min(result.max ?? next.max, next.max)
    if (next.step !== undefined) {
      if (result.step && result.step > 0 && next.step > 0) {
        let a = result.step, b = next.step
        while (b) { const remainder = a % b; a = b; b = remainder }
        result.step = result.step / a * next.step
      } else result.step = next.step
    }
  }
  restrict(config.limits?.[mode]?.[name])
  for (const rule of config.param_rules ?? []) if (rule.name === name && videoConditionMatches(rule.when, mode, parameters)) restrict(rule)
  return result
}

export function videoParameterAllowed(value: unknown, definition: { type: string }, constraint: VideoParameterConstraint): boolean {
  if (definition.type === 'integer' ? !Number.isSafeInteger(value) : definition.type === 'boolean' ? typeof value !== 'boolean' : definition.type === 'string' ? typeof value !== 'string' : true) return false
  if (constraint.choices && !constraint.choices.includes(value)) return false
  return typeof value !== 'number' || !(
    constraint.min !== undefined && value < constraint.min || constraint.max !== undefined && value > constraint.max ||
    constraint.step !== undefined && (constraint.step <= 0 || value % constraint.step !== 0)
  )
}

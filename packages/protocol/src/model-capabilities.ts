import { engineModelEntry } from './engine-catalog.ts'
import type { ModelCapabilities } from './models'

/** 引擎能力表里能查到的上下文、输出上限与图片输入；查不到的字段不给，由调用方决定默认值 */
export function catalogCapabilities(model: string, baseUrl?: string): Partial<ModelCapabilities> {
  const entry = engineModelEntry(model, baseUrl)
  const out: Partial<ModelCapabilities> = {}
  if (Number.isSafeInteger(entry.context_window) && entry.context_window! > 0) out.context_window_tokens = entry.context_window
  if (Number.isSafeInteger(entry.max_output) && entry.max_output! > 0) out.max_output_tokens = entry.max_output
  if (typeof entry.supports_images === 'boolean') out.supports_vision = entry.supports_images
  return out
}

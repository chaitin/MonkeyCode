/**
 * [INPUT]: 对话记录中的图片工具状态、参数和 JSON 结果。
 * [OUTPUT]: 识别生图/改图调用，提取安全的本地图片路径、比例和展示尺寸。
 * [POS]: 对话图片卡片的结果边界，不接受模型正文或工具返回的远程地址。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ToolCallView } from '@/entities/tool-call/types'

const IMAGE_TOOLS = new Set(['media_generate_image', 'media_edit_image'])
const GENERATED_IMAGE = /^\.monkeyai\/media\/generated\/[a-zA-Z0-9-]+\.(?:png|jpe?g|webp)$/i
const ASPECT = /^([1-9]\d*)\s*[:/]\s*([1-9]\d*)$/

export function isImageTool(name: string | undefined): boolean {
  const short = name?.split('__').at(-1)
  return Boolean(short && IMAGE_TOOLS.has(short))
}

export function isImageGeneration(call: ToolCallView | undefined): call is ToolCallView {
  return isImageTool(call?.name)
}

export function isPendingImageGeneration(call: ToolCallView | undefined, running = false): call is ToolCallView {
  if (!call || !isImageTool(call.name) || call.status === 'completed' || call.status === 'failed') return false
  return running || call.status === 'pending' || call.status === 'in_progress'
}

export interface GeneratedImageResult { path: string; width?: number; height?: number }
const positive = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined

export function generatedImage(output: string | undefined): GeneratedImageResult | undefined {
  if (!output) return undefined
  let value: Record<string, unknown>
  try { value = JSON.parse(output) } catch { return undefined }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const path = value.source_path
  if (typeof path !== 'string' || !GENERATED_IMAGE.test(path)) return undefined
  const extension = path.toLowerCase().endsWith('.png') ? 'png' : path.toLowerCase().endsWith('.webp') ? 'webp' : 'jpeg'
  const mime = extension === 'png' ? 'image/png' : extension === 'webp' ? 'image/webp' : 'image/jpeg'
  if (value.mime_type !== undefined && value.mime_type !== mime && !(extension === 'jpeg' && value.mime_type === 'image/jpg')) return undefined
  return { path, width: positive(value.width), height: positive(value.height) }
}

export function imageGenerationPrompt(input: unknown): string | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const prompt = (input as Record<string, unknown>).prompt
  return typeof prompt === 'string' && prompt.trim() ? prompt.trim() : undefined
}

export function imageGenerationAspect(input: unknown, result?: GeneratedImageResult): string | undefined {
  if (result?.width && result.height) return `${result.width} / ${result.height}`
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const record = input as Record<string, unknown>
  const parameters = record.parameters
  const ratio = parameters && typeof parameters === 'object' && !Array.isArray(parameters)
    ? (parameters as Record<string, unknown>).aspect_ratio
    : record.aspect_ratio
  if (typeof ratio !== 'string') return undefined
  const match = ASPECT.exec(ratio.trim())
  return match ? `${match[1]} / ${match[2]}` : undefined
}

export function imageGenerationResolution(result?: GeneratedImageResult): string {
  return result?.width && result.height ? `${result.width} × ${result.height}` : ''
}

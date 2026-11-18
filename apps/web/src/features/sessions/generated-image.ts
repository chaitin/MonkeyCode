/**
 * [INPUT]: 对话记录的真实轮次与图片工具状态、参数和 JSON 结果。
 * [OUTPUT]: 按真实轮次汇总并去重生图/改图调用，锚定本轮最后一条可渲染的助手消息；提取安全的本地路径、比例和尺寸。
 * [POS]: 对话图片卡片的结果边界，不接受模型正文或工具返回的远程地址。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { StoredMessage } from '@monkeyai/protocol'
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

/** 只有压缩、错误或历史提醒的助手记录走独立信息行，不能承载图片组。 */
const systemRecord = (message: StoredMessage) => message.parts.length > 0 &&
  message.parts.every(part => part.type === 'compaction' || part.type === 'error' || part.type === 'history_notice')

export interface TurnImageGroup {
  /** 轮次或旧消息的稳定身份，图片组只按它保持选择。 */
  key: string
  /** 本轮最后一条已加载的助手消息；图片组跟在这条消息之后。 */
  messageId: string
  calls: ToolCallView[]
}

/** 按真实轮次汇总；同一轮拆成多条助手消息时只保留一个组，并锚定最后一条。旧记录缺轮次时各自成组。 */
export function turnImageGroups(messages: readonly StoredMessage[], toolCalls: Record<string, ToolCallView>): TurnImageGroup[] {
  const groups = new Map<string, { key: string; messageId: string; calls: ToolCallView[]; seen: Set<string> }>()
  for (const message of messages) {
    if (message.role !== 'assistant' || systemRecord(message)) continue
    const key = message.turnId ? 'turn:' + message.turnId : 'message:' + message.id
    let group = groups.get(key)
    if (!group) {
      group = { key, messageId: message.id, calls: [], seen: new Set() }
      groups.set(key, group)
    }
    group.messageId = message.id
    for (const part of message.parts) {
      if (part.type !== 'tool_call' || group.seen.has(part.toolCallId)) continue
      const call = toolCalls[part.toolCallId]
      if (!isImageGeneration(call)) continue
      group.seen.add(part.toolCallId)
      group.calls.push(call)
    }
  }
  return [...groups.values()].filter(group => group.calls.length > 0).map(({ key, messageId, calls }) => ({ key, messageId, calls }))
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

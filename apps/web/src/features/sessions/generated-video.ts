/**
 * [INPUT]: 对话记录中媒体工具的状态与 JSON 结果。
 * [OUTPUT]: 按真实轮次汇总视频调用，识别成功及进行中状态，提取受限的本地视频路径和展示尺寸。
 * [POS]: 对话视频卡片的结果边界，不接受模型正文或工具返回的远程地址。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { StoredMessage } from '@monkeyai/protocol'
import type { ToolCallView } from '@/entities/tool-call/types'
import { turnMediaGroups } from './generated-media.ts'

export function turnVideoGroups(messages: readonly StoredMessage[], toolCalls: Record<string, ToolCallView>) {
  return turnMediaGroups(messages, toolCalls, call => isVideoTool(call?.name))
}

export function isVideoTool(name: string | undefined): boolean {
  return name?.split('__').at(-1) === 'media_generate_video'
}

export function isVideoGeneration(call: ToolCallView | undefined): call is ToolCallView {
  return call?.status === 'completed' && isVideoTool(call.name)
}

export function isPendingVideoGeneration(call: ToolCallView | undefined, running = false): call is ToolCallView {
  if (!call || !isVideoTool(call.name) || call.status === 'completed' || call.status === 'failed') return false
  return running || call.status === 'pending' || call.status === 'in_progress'
}

export function videoGenerationPrompt(input: unknown): string | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const prompt = (input as Record<string, unknown>).prompt
  return typeof prompt === 'string' && prompt.trim() ? prompt.trim() : undefined
}

export interface GeneratedVideoResult { path: string; width?: number; height?: number; durationMs?: number }
const positive = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'string') {
    try { value = JSON.parse(value) } catch { return undefined }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function unwrapOutput(output: string | undefined): Record<string, unknown> | undefined {
  const value = asRecord(output)
  if (!value) return undefined
  const content = value.content
  if (!Array.isArray(content)) return value
  const text = content.map(item => {
    const record = asRecord(item)
    if (!record) return ''
    if (typeof record.text === 'string') return record.text
    const inner = asRecord(record.content)
    return typeof inner?.text === 'string' ? inner.text : ''
  }).join('')
  return asRecord(text) ?? value
}

function safeVideoPath(path: string): boolean {
  if (path.includes('..') || path.includes('\\') || path.includes('\0')) return false
  return /^\.monkeyai\/media\/generated\/[a-zA-Z0-9-]+\.(?:mp4|webm)$/i.test(path)
    || /^\.monkeyai\/design\/(?:[a-zA-Z0-9._-]+\/)+[a-zA-Z0-9._-]+\.(?:mp4|webm)$/i.test(path)
}

export function generatedVideo(output: string | undefined): GeneratedVideoResult | undefined {
  const value = unwrapOutput(output)
  if (!value) return undefined
  const path = value.source_path
  if (typeof path !== 'string' || !safeVideoPath(path)) return undefined
  if (value.mime_type !== undefined && value.mime_type !== (path.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4')) return undefined
  return { path, width: positive(value.width), height: positive(value.height), durationMs: positive(value.duration_ms) }
}

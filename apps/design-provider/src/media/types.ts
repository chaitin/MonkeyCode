/**
 * [INPUT]: 依赖媒体能力的数据边界。
 * [OUTPUT]: 提供媒体模型、请求、产物、可恢复任务引用和依赖类型。
 * [POS]: 媒体服务与后端适配器的共享契约。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ImageModelConfig } from '@monkeyai/protocol'

export interface ResolvedMediaModel {
  id: string
  protocol: 'monkeyai_image'
  baseUrl: string
  apiKey: string
  model: string
  config?: ImageModelConfig
  headers?: Record<string, string>
  timeoutMs?: number
}

export interface ResolvedVideoModel {
  id: string
  protocol: 'monkeyai_video'
  baseUrl: string
  apiKey: string
  model: string
  config?: {
    modes: GenerateVideoInput['mode'][]
    limits?: Partial<Record<GenerateVideoInput['mode'], Record<string, { choices?: unknown[]; min?: number; max?: number; step?: number }>>>
    params: Array<{ name: string; type: string; choices?: unknown[]; min?: number; max?: number; step?: number }>
  }
  headers?: Record<string, string>
  timeoutMs?: number
}

export interface GeneratedImage {
  data: Buffer
  mimeType: string
  revisedPrompt?: string
}

export interface GeneratedVideo {
  data: Buffer
  mimeType: string
  width: number
  height: number
  durationMs: number
  taskId: string
}

export interface MediaTaskReference {
  id: string
  baseUrl: string
  modelId: string
  providerModel: string
}

export interface MediaTaskOptions {
  resume?: MediaTaskReference
  accepted?(task: MediaTaskReference): Promise<void>
}

export interface GenerateImageInput {
  prompt: string
  parameters: Record<string, unknown>
  images?: MediaSource[]
  preserveQuality?: boolean
}

export interface VideoReferenceInput {
  role: 'first_frame' | 'last_frame' | 'reference_image'
  source: MediaSource
}

export interface GenerateVideoInput {
  model?: string
  prompt: string
  mode: 'text_to_video' | 'image_to_video' | 'last_frame_to_video' | 'first_last_to_video' | 'reference_image_to_video'
  parameters: Record<string, unknown>
  references: VideoReferenceInput[]
}

export interface MediaSource {
  data: Buffer
  mimeType: string
  sourcePath?: string
}

export interface GeneratedMediaArtifact {
  sourcePath: string
  mimeType: string
  size: number
}

export interface SaveMediaArtifactInput {
  data: Buffer
  mimeType: string
  model: string
  prompt: string
  revisedPrompt?: string
  metadata?: Record<string, unknown>
}

export interface MediaServiceDeps {
  resolveModel(sessionId: string, modelId?: string): ResolvedMediaModel | null | Promise<ResolvedMediaModel | null>
  resolveVideoModel?(sessionId: string, modelId?: string): ResolvedVideoModel | null | Promise<ResolvedVideoModel | null>
  readSource(sessionId: string, sourcePath: string, options?: { allowCanvasSvg?: boolean }): MediaSource | Promise<MediaSource>
  saveArtifact(sessionId: string, input: SaveMediaArtifactInput): GeneratedMediaArtifact | Promise<GeneratedMediaArtifact>
  fetch?: typeof globalThis.fetch
  log?: (line: string) => void
}

/** @deprecated Use MediaServiceDeps; retained for API compatibility. */
export type MediaMcpDeps = MediaServiceDeps

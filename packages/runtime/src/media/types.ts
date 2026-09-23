export interface ResolvedMediaModel {
  id: string
  protocol: string
  baseUrl: string
  apiKey: string
  model: string
  defaultParameters?: Record<string, unknown>
  timeoutMs?: number
  operations?: Array<'generate_image' | 'edit_image' | 'remove_background' | 'extract_layers' | 'upscale_image'>
}

export interface GenerateImageInput {
  prompt: string
  parameters: Record<string, unknown>
  images?: MediaSource[]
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
}

export interface MediaServiceDeps {
  resolveModel(sessionId: string, modelId?: string): ResolvedMediaModel | null | Promise<ResolvedMediaModel | null>
  readSource(sessionId: string, sourcePath: string): MediaSource | Promise<MediaSource>
  saveArtifact(sessionId: string, input: SaveMediaArtifactInput): GeneratedMediaArtifact | Promise<GeneratedMediaArtifact>
  fetch?: typeof globalThis.fetch
  log?: (line: string) => void
}

/** @deprecated Use MediaServiceDeps; retained for API compatibility. */
export type MediaMcpDeps = MediaServiceDeps

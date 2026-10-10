import type { SessionNotification } from '@agentclientprotocol/sdk'

type MediaPreviewListener = (sessionId: string, path: string) => void
const listeners = new Set<MediaPreviewListener>()
const PREVIEW_TOOLS = new Set(['media_generate_image', 'media_edit_image'])
const GENERATED_IMAGE = /^\.monkeyai\/media\/generated\/[a-zA-Z0-9-]+\.(?:png|jpe?g|webp)$/i

/** 只从受信任媒体工具的成功结果中提取工作区相对图片路径。 */
export function generatedMediaPath(update: SessionNotification['update']): string | undefined {
  if (update.sessionUpdate !== 'tool_call_update' || update.status !== 'completed') return undefined
  const name = typeof update.name === 'string' ? update.name.split('__').at(-1) : undefined
  if (!name || !PREVIEW_TOOLS.has(name)) return undefined
  let output: unknown = update.rawOutput
  if (typeof output === 'string') {
    try { output = JSON.parse(output) } catch { return undefined }
  }
  if (!output || typeof output !== 'object' || Array.isArray(output)) return undefined
  const path = (output as Record<string, unknown>).source_path
  return typeof path === 'string' && GENERATED_IMAGE.test(path) ? path : undefined
}

export function publishGeneratedMedia(sessionId: string, update: SessionNotification['update']): void {
  const path = generatedMediaPath(update)
  if (path) for (const listener of listeners) listener(sessionId, path)
}

export function subscribeGeneratedMedia(listener: MediaPreviewListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

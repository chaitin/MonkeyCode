import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { extname } from 'node:path'
import type { SessionFilePreview, StoredToolCall } from '@monkeyai/protocol'
import type { SessionStore } from './sessions.ts'

const MAX_PREVIEW_BYTES = 2 * 1024 * 1024
/** 图片整张以 data URL 下发；截图常超过 2MB，单独放宽 */
const MAX_IMAGE_PREVIEW_BYTES = 12 * 1024 * 1024
const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
}

export async function previewSessionFile(store: SessionStore, sessionId: string, path: string, toolCallId?: string, messageId?: string): Promise<SessionFilePreview & { tool: StoredToolCall }> {
  if (typeof sessionId !== 'string' || typeof path !== 'string' || !path || (toolCallId !== undefined && typeof toolCallId !== 'string'))
    throw new Error('Invalid file preview request')
  if (messageId !== undefined && typeof messageId !== 'string') throw new Error('Invalid file preview request')
  const tool = store.fileTool(sessionId, path, toolCallId, messageId)
  return { ...await previewFile(path), tool }
}

/** 路径授权由调用方完成，读取过程固定上限且拒绝符号链接与特殊文件。 */
export async function previewFile(path: string): Promise<SessionFilePreview> {
  const base = { path }
  const ext = extname(path).toLowerCase()
  const limit = IMAGE_TYPES[ext] ? MAX_IMAGE_PREVIEW_BYTES : MAX_PREVIEW_BYTES
  let file
  try {
    // 拒绝最终路径上的符号链接，且不打开设备文件；读取大小有固定上限。
    const before = await lstat(path)
    if (!before.isFile()) return { ...base, kind: 'unavailable', reason: 'not_file' }
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await file.stat()
    if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino) return { ...base, kind: 'unavailable', reason: 'not_file' }
    if (stat.size > limit) return { ...base, kind: 'unavailable', reason: 'too_large' }
    const buffer = Buffer.alloc(limit + 1)
    let length = 0
    while (length < buffer.length) {
      const result = await file.read(buffer, length, buffer.length - length, length)
      if (!result.bytesRead) break
      length += result.bytesRead
    }
    if (length > limit) return { ...base, kind: 'unavailable', reason: 'too_large' }
    const data = buffer.subarray(0, length)
    if (IMAGE_TYPES[ext]) return { ...base, kind: 'image', imageUrl: `data:${IMAGE_TYPES[ext]};base64,${data.toString('base64')}` }
    let content: string
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(data)
      if (content.includes('\0')) return { ...base, kind: 'unavailable', reason: 'binary' }
    } catch {
      return { ...base, kind: 'unavailable', reason: 'binary' }
    }
    return { ...base, kind: ['.html', '.htm'].includes(ext) ? 'html' : ['.md', '.markdown'].includes(ext) ? 'markdown' : 'text', content }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { ...base, kind: 'unavailable', reason: 'missing' }
    if (code === 'ELOOP') return { ...base, kind: 'unavailable', reason: 'not_file' }
    throw error
  } finally {
    await file?.close()
  }
}

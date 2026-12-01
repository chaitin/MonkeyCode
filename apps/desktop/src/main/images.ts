/**
 * [INPUT]: 依赖平台网络、文件写入与可信窗口的保存对话框。
 * [OUTPUT]: 提供至多 8 MiB 的远程图片读取与至多 100 MiB 的原图保存；拒绝或结束读取时取消响应并释放正文。
 * [POS]: 主进程图片边界；限制协议、响应类型、大小与读取时间。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { desktopPlatform, type DesktopPlatform } from '../platform'
import { writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { app, dialog, type IpcMainInvokeEvent } from 'electron'
import { ErrorCode, KNOWLEDGE_ORIGINAL_MAX_BYTES } from '@monkeyai/protocol'
import { trustedWindow } from './ipc'

// 远程图片：渲染进程的 CSP 不放行外部来源，由主进程抓取后以 data URL 交回。回复里的图片只在用户明确点击时抓；
// 账号头像的地址来自服务端的用户资料，账号行自动抓一次。只接受 http(s)，按响应的 Content-Type 判定是图片，大小和时间都有上限。
// 保存图片：查看器里的 data URL 经系统保存对话框写到用户选的位置。

type AttachmentPreview = { kind: 'image'; dataUrl: string } | { kind: 'unavailable'; reason: 'unsupported' | 'too_large' | 'missing' }

/** 与附件预览一致的大小上限 */
const MAX_BYTES = 8 * 1024 * 1024
const TIMEOUT_MS = 15_000

export async function fetchRemoteImage(url: unknown, fetchImpl: DesktopPlatform['fetch'] = (input, init) => desktopPlatform().fetch(input, init)): Promise<AttachmentPreview> {
  let target: URL
  try {
    target = new URL(String(url))
  } catch {
    throw new Error(ErrorCode.attachmentInvalidPaths)
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') throw new Error(ErrorCode.attachmentInvalidPaths)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  let response: Response | undefined
  try {
    response = await fetchImpl(target.href, { signal: controller.signal, redirect: 'follow' })
    if (!response.ok || !response.body) return { kind: 'unavailable', reason: 'missing' }
    const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (!type.startsWith('image/')) return { kind: 'unavailable', reason: 'unsupported' }
    if (Number(response.headers.get('content-length') ?? 0) > MAX_BYTES) return { kind: 'unavailable', reason: 'too_large' }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > MAX_BYTES) return { kind: 'unavailable', reason: 'too_large' }
        chunks.push(value)
      }
    } finally { reader.releaseLock() }
    return { kind: 'image', dataUrl: `data:${type};base64,${Buffer.concat(chunks).toString('base64')}` }
  } catch {
    return { kind: 'unavailable', reason: 'missing' }
  } finally {
    clearTimeout(timer)
    controller.abort()
    await response?.body?.cancel().catch(() => {})
  }
}

const EXTENSIONS: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg', 'image/bmp': '.bmp', 'image/avif': '.avif' }

/** 把查看器里的图片保存到用户选的位置；文件名只取基名并去掉非法字符，缺扩展名时按类型补 */
export async function saveImage(event: IpcMainInvokeEvent, dataUrl: unknown, name: unknown): Promise<{ saved: boolean; path?: string }> {
  const owner = trustedWindow(event)
  // 先限制编码文本，避免超限图片分配解码缓冲区。
  if (typeof dataUrl !== 'string' || dataUrl.length > Math.ceil(KNOWLEDGE_ORIGINAL_MAX_BYTES / 3) * 4 + 128) throw new Error(ErrorCode.invalidPath)
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl)
  if (!match) throw new Error(ErrorCode.invalidPath)
  const data = Buffer.from(match[2], 'base64')
  if (!data.byteLength || data.byteLength > KNOWLEDGE_ORIGINAL_MAX_BYTES) throw new Error(ErrorCode.invalidPath)
  const type = match[1].toLowerCase()
  let suggested = basename(typeof name === 'string' && name.trim() ? name.trim() : 'image').replace(/[\\/:*?"<>|\0]/g, '_')
  if (!extname(suggested) && EXTENSIONS[type]) suggested += EXTENSIONS[type]
  const result = await dialog.showSaveDialog(owner, {
    defaultPath: join(app.getPath('downloads'), suggested),
    filters: [{ name: 'Images', extensions: Object.values(EXTENSIONS).map((extension) => extension.slice(1)) }],
  })
  if (result.canceled || !result.filePath) return { saved: false }
  await writeFile(result.filePath, data)
  return { saved: true, path: result.filePath }
}

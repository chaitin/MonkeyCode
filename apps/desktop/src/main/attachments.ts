/**
 * [INPUT]: 依赖本机文件读写、文件 URL 转换与共享错误码。
 * [OUTPUT]: 提供附件元数据校验、图片预览与 PastedAttachments 暂存生命周期。
 * [POS]: 桌面附件选择与粘贴边界；返回本机文件引用，由 runtime 在发送时复制到工作区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ErrorCode } from '@monkeyai/protocol'

/** 与 host-bridge 的 AttachmentPreview 一致；这里不引入 host-bridge，运行时测试会直接编译本文件，不能带进浏览器降级代码 */
type AttachmentPreview = { kind: 'image'; dataUrl: string } | { kind: 'unavailable'; reason: 'unsupported' | 'too_large' | 'missing' }

const PREVIEW_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.avif': 'image/avif' }
/** 与运行时的图片预览上限一致 */
const MAX_PREVIEW_BYTES = 8 * 1024 * 1024

/** 发送前的图片附件预览。路径来自本进程自己给出的 file: URI；只读图片扩展名的普通文件，整张读成 data URL */
export async function previewAttachment(uri: unknown): Promise<AttachmentPreview> {
  let path: string
  try {
    if (typeof uri !== 'string' || !uri.startsWith('file:')) throw new Error('not a file uri')
    path = fileURLToPath(uri)
  } catch {
    throw new Error(ErrorCode.attachmentInvalidPaths)
  }
  if (!isAbsolute(path) || path.includes('\0')) throw new Error(ErrorCode.attachmentInvalidPaths)
  const type = PREVIEW_TYPES[extname(path).toLowerCase()]
  if (!type) return { kind: 'unavailable', reason: 'unsupported' }
  let info
  try {
    info = await stat(path)
  } catch {
    return { kind: 'unavailable', reason: 'missing' }
  }
  if (!info.isFile()) return { kind: 'unavailable', reason: 'missing' }
  if (info.size > MAX_PREVIEW_BYTES) return { kind: 'unavailable', reason: 'too_large' }
  const data = await readFile(path)
  return { kind: 'image', dataUrl: `data:${type};base64,${data.toString('base64')}` }
}

// 文件选择只返回元数据；内容由 runtime 在发送时复制到会话工作区。
export function fileAttachment(path: string) {
  const name = basename(path)
  let info
  try {
    info = statSync(path)
  } catch {
    throw new Error(`${ErrorCode.attachmentUnavailable}: ${name}`)
  }
  if (!info.isFile()) throw new Error(`${ErrorCode.attachmentNotFile}: ${name}`)
  return { name, uri: pathToFileURL(path).href, size: info.size }
}

/** 文件选择和拖放共用校验；只接受绝对路径，不读取正文。 */
export function fileAttachments(paths: unknown) {
  if (!Array.isArray(paths) || paths.some((path) => typeof path !== 'string' || !isAbsolute(path) || path.includes('\0'))) {
    throw new Error(ErrorCode.attachmentInvalidPaths)
  }
  return [...new Set(paths as string[])].map(fileAttachment)
}

type PastedSource = { path: string } | { name: string; data: Uint8Array }

/** 截图没有源文件。暂存到本次桌面进程独占的目录，发送时沿用工作区附件复制流程。 */
export class PastedAttachments {
  private directory?: string
  private closed = false
  private pending = new Map<string, Promise<ReturnType<typeof fileAttachment>>>()
  private readonly tempRoot: string

  constructor(tempRoot: string) { this.tempRoot = tempRoot }

  async resolve(sources: unknown) {
    if (this.closed) throw new Error(ErrorCode.attachmentPasteFailed)
    if (!Array.isArray(sources) || sources.some((source) => !source || typeof source !== 'object' || (
      'path' in source
        ? typeof source.path !== 'string' || !isAbsolute(source.path) || source.path.includes('\0')
        : typeof source.name !== 'string' || !source.name || source.name.includes('\0') || !(source.data instanceof Uint8Array)
    ))) throw new Error(ErrorCode.attachmentInvalidPaste)
    // 先校验全部本地路径，避免无效文件导致截图只暂存了一半。
    const local = new Map((sources as PastedSource[]).flatMap((source) => 'path' in source ? [[source.path, fileAttachment(source.path)] as const] : []))
    const files = await Promise.all((sources as PastedSource[]).map(async (source) => 'path' in source ? local.get(source.path)! : this.save(source.name, source.data)))
    return [...new Map(files.map((file) => [file.uri, file])).values()]
  }

  private save(name: string, data: Uint8Array) {
    const hash = createHash('sha256').update(name).update('\0').update(data).digest('hex')
    const existing = this.pending.get(hash)
    if (existing) return existing
    const result = this.write(name, data, hash).catch((error) => {
      this.pending.delete(hash)
      throw error
    })
    this.pending.set(hash, result)
    return result
  }

  private async write(name: string, data: Uint8Array, hash: string) {
    let path: string | undefined
    try {
      this.directory ??= mkdtempSync(join(this.tempRoot, 'monkeyai-paste-'))
      const extension = extname(name)
      path = join(this.directory, hash + (/^\.[a-zA-Z0-9]{1,16}$/.test(extension) ? extension : '.bin'))
      await writeFile(path, data, { flag: 'wx', mode: 0o600 })
      if (this.closed) throw new Error('closed')
      return { ...fileAttachment(path), name }
    } catch {
      if (path) await rm(path, { force: true }).catch(() => {})
      throw new Error(ErrorCode.attachmentPasteFailed)
    }
  }

  dispose() {
    this.closed = true
    this.pending.clear()
    if (this.directory) rmSync(this.directory, { recursive: true, force: true })
  }
}

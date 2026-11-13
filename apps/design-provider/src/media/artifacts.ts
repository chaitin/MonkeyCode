// [INPUT]: 依赖设计会话、媒体类型与共享 atomicWrite。
// [OUTPUT]: 提供媒体产物保存、工作区素材读取、SVG 与目录校验，并保留 atomicWrite 导出。
// [POS]: 媒体文件与记录的存储边界；路径校验先于原子写入。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
import { randomUUID } from 'node:crypto'
import { atomicWrite } from '../atomic-file.ts'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { GeneratedMediaArtifact, MediaSource, SaveMediaArtifactInput } from './types.ts'
import type { DesignSessions } from '../sessions.ts'

// 媒体产物与记录落在 .monkeyai/media；参考素材只读工作区内普通文件，音视频须由调用方显式声明类型并验证文件头。
export class MediaArtifactStore {
  private readonly sessions: DesignSessions

  constructor(sessions: DesignSessions) {
    this.sessions = sessions
  }

  async save(sessionId: string, input: SaveMediaArtifactInput): Promise<GeneratedMediaArtifact> {
    const session = await this.sessions.context(sessionId)
    const workspace = realpathSync(session.cwd)
    const monkeyai = safeDirectory(workspace, '.monkeyai')
    const media = safeDirectory(monkeyai, 'media')
    const generated = safeDirectory(media, 'generated')
    const records = safeDirectory(media, 'records')
    const extension = extensionFor(input.mimeType)
    const id = randomUUID()
    const artifactPath = join(generated, `${id}.${extension}`)
    atomicWrite(artifactPath, input.data)
    atomicWrite(join(records, `${id}.json`), Buffer.from(JSON.stringify({ schemaVersion: 1, id, model: input.model, prompt: input.prompt, ...(input.revisedPrompt ? { revisedPrompt: input.revisedPrompt } : {}), ...(input.metadata ? { metadata: input.metadata } : {}), mimeType: input.mimeType, bytes: input.data.length, createdAt: Date.now() }, null, 2) + '\n'))
    const sourcePath = relative(workspace, artifactPath).split(sep).join('/')
    return { sourcePath, mimeType: input.mimeType, size: input.data.length }
  }

  async read(sessionId: string, sourcePath: string, options: { allowCanvasSvg?: boolean; referenceMedia?: 'audio' | 'video'; artifact?: true } = {}): Promise<MediaSource> {
    const session = await this.sessions.context(sessionId)
    if (!sourcePath || sourcePath.includes('\0') || isAbsolute(sourcePath)) throw new Error('invalid_media_source')
    const workspace = realpathSync(session.cwd)
    const requested = resolve(workspace, sourcePath)
    if (!inside(workspace, requested)) throw new Error('invalid_media_source')
    let stat: ReturnType<typeof lstatSync>
    try { stat = lstatSync(requested) } catch (error) {
      if (options.artifact && (error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('media_artifact_missing')
      throw new Error('invalid_media_source')
    }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 30 * 1024 * 1024) throw new Error('invalid_media_source')
    const path = realpathSync(requested)
    if (!inside(workspace, path)) throw new Error('invalid_media_source')
    const data = readFileSync(path)
    const mimeType = (options.referenceMedia ? sniffReferenceMedia(data, options.referenceMedia) : sniffMime(data)) ?? (options.allowCanvasSvg && sourcePath.startsWith('.monkeyai/design/') && sourcePath.endsWith('.svg') && isSafeSvg(data) ? 'image/svg+xml' : null)
    if (!mimeType) throw new Error(options.artifact ? 'media_artifact_changed' : 'invalid_media_source')
    return { data, mimeType, sourcePath }
  }
}

function inside(root: string, path: string): boolean {
  const value = relative(root, path)
  return value === '' || (value !== '..' && !value.startsWith('..' + sep) && !isAbsolute(value))
}

function sniffReferenceMedia(data: Buffer, type: 'audio' | 'video'): string | null {
  const mp4 = data.length >= 12 && data.subarray(4, 8).toString('ascii') === 'ftyp'
  if (type === 'video') return mp4 ? 'video/mp4' : data.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) ? 'video/webm' : null
  if (mp4) return 'audio/mp4'
  if (data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WAVE') return 'audio/wav'
  if (data.subarray(0, 3).toString('ascii') === 'ID3' || data.length >= 2 && data[0] === 0xff && (data[1]! & 0xe0) === 0xe0) return 'audio/mpeg'
  return null
}

function sniffMime(data: Buffer): string | null {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  if (data.subarray(0, 6).toString('ascii') === 'GIF87a' || data.subarray(0, 6).toString('ascii') === 'GIF89a') return 'image/gif'
  return null
}

/**
 * SVG 会以 image/svg+xml 下发给浏览器，脚本或外部引用能变成同源 XSS，所以只接受
 * 纯图形：必须是 <svg> 根元素，且不含脚本、事件属性、外部引用与 DTD。仅在明确
 * 放行画布 SVG 的读取与工程素材导入里使用，不进入通用 MIME 嗅探。
 */
export function isSafeSvg(data: Buffer): boolean {
  const head = data.subarray(0, 4096).toString('utf8')
  // 允许 <svg>、<svg ...> 与自闭合 <svg/>，但必须是根元素而不是内嵌片段。
  if (!/^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s/>]/i.test(head)) return false
  const text = data.toString('utf8')
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) return false
  if (/<\s*(?:script|foreignObject|iframe|embed|object|use|animate|set|handler)\b/i.test(text)) return false
  if (/\son[a-z]+\s*=/i.test(text)) return false
  if (/(?:href|xlink:href|src)\s*=\s*["']?\s*(?:https?:|data:text\/html|javascript:|\/\/)/i.test(text)) return false
  return true
}

export function safeDirectory(parent: string, name: string): string {
  const path = join(parent, name)
  if (!existsSync(path)) mkdirSync(path, { mode: 0o700 })
  const stat = lstatSync(path)
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('media_storage_unsafe')
  return path
}

function extensionFor(mimeType: string): 'png' | 'jpg' | 'webp' | 'gif' | 'svg' | 'mp4' | 'webm' | 'mp3' | 'wav' | 'm4a' {
  if (mimeType === 'image/png') return 'png'
  if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') return 'jpg'
  if (mimeType === 'image/webp') return 'webp'
  if (mimeType === 'image/gif') return 'gif'
  if (mimeType === 'image/svg+xml') return 'svg'
  if (mimeType === 'video/mp4') return 'mp4'
  if (mimeType === 'video/webm') return 'webm'
  if (mimeType === 'audio/mpeg') return 'mp3'
  if (mimeType === 'audio/wav') return 'wav'
  if (mimeType === 'audio/mp4') return 'm4a'
  throw new Error('unsupported_generated_media_type')
}

export { atomicWrite } from '../atomic-file.ts'

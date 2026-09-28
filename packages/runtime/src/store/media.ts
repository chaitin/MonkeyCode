import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { GeneratedMediaArtifact, SaveMediaArtifactInput } from '../media/media-mcp.ts'
import type { MediaSource } from '../media/types.ts'
import type { SessionStore } from './sessions.ts'

export class MediaArtifactStore {
  private readonly sessions: SessionStore

  constructor(sessions: SessionStore) {
    this.sessions = sessions
  }

  async save(sessionId: string, input: SaveMediaArtifactInput): Promise<GeneratedMediaArtifact> {
    await this.sessions.prepare(sessionId)
    const session = this.sessions.get(sessionId)
    if (!session?.design) throw new Error('not_a_design_session')
    const workspace = realpathSync(session.cwd)
    const monkeyai = safeDirectory(workspace, '.monkeyai')
    const media = safeDirectory(monkeyai, 'media')
    const generated = safeDirectory(media, 'generated')
    const records = safeDirectory(media, 'records')
    const extension = extensionFor(input.mimeType)
    const id = randomUUID()
    const imagePath = join(generated, `${id}.${extension}`)
    atomicWrite(imagePath, input.data)
    atomicWrite(join(records, `${id}.json`), Buffer.from(JSON.stringify({ schemaVersion: 1, id, model: input.model, prompt: input.prompt, ...(input.revisedPrompt ? { revisedPrompt: input.revisedPrompt } : {}), mimeType: input.mimeType, bytes: input.data.length, createdAt: Date.now() }, null, 2) + '\n'))
    const sourcePath = relative(workspace, imagePath).split(sep).join('/')
    return { sourcePath, mimeType: input.mimeType, size: input.data.length }
  }

  async read(sessionId: string, sourcePath: string, options: { allowCanvasSvg?: boolean } = {}): Promise<MediaSource> {
    await this.sessions.prepare(sessionId)
    const session = this.sessions.get(sessionId)
    if (!session?.design || !sourcePath || sourcePath.includes('\0') || isAbsolute(sourcePath)) throw new Error('invalid_media_source')
    const workspace = realpathSync(session.cwd)
    const requested = resolve(workspace, sourcePath)
    if (!inside(workspace, requested) || !existsSync(requested)) throw new Error('invalid_media_source')
    const stat = lstatSync(requested)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 30 * 1024 * 1024) throw new Error('invalid_media_source')
    const path = realpathSync(requested)
    if (!inside(workspace, path)) throw new Error('invalid_media_source')
    const data = readFileSync(path)
    const mimeType = sniffMime(data) ?? (options.allowCanvasSvg && sourcePath.startsWith('.monkeyai/design/') && sourcePath.endsWith('.svg') && /^\s*(?:<\?xml[^>]*\?>\s*)?<svg[\s>]/i.test(data.subarray(0, 4096).toString('utf8')) && !/<!DOCTYPE/i.test(data.toString('utf8')) ? 'image/svg+xml' : null)
    if (!mimeType) throw new Error('invalid_media_source')
    return { data, mimeType, sourcePath }
  }
}

function inside(root: string, path: string): boolean {
  const value = relative(root, path)
  return value === '' || (value !== '..' && !value.startsWith('..' + sep) && !isAbsolute(value))
}

function sniffMime(data: Buffer): string | null {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  return null
}

function safeDirectory(parent: string, name: string): string {
  const path = join(parent, name)
  if (!existsSync(path)) mkdirSync(path, { mode: 0o700 })
  const stat = lstatSync(path)
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('media_storage_unsafe')
  return path
}

function extensionFor(mimeType: string): 'png' | 'jpg' | 'webp' | 'svg' {
  if (mimeType === 'image/png') return 'png'
  if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') return 'jpg'
  if (mimeType === 'image/webp') return 'webp'
  if (mimeType === 'image/svg+xml') return 'svg'
  throw new Error('unsupported_generated_image_type')
}

function atomicWrite(path: string, data: Buffer): void {
  const tmp = `${path}.${randomUUID()}.tmp`
  const fd = openSync(tmp, 'wx', 0o600)
  try { writeFileSync(fd, data); fsyncSync(fd) } finally { closeSync(fd) }
  try { renameSync(tmp, path) } finally { rmSync(tmp, { force: true }) }
  try {
    const fd = openSync(dirname(path), 'r')
    try { fsyncSync(fd) } finally { closeSync(fd) }
  } catch { /* Some filesystems cannot fsync directories. */ }
}

import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, realpath, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join, posix, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export interface AttachmentSource {
  path: string
  name: string
}

export interface AttachmentReference extends AttachmentSource {
  isImage: boolean
}

/** 只回收队列独占的未发送副本；不递归删除整个批次，保留同批次仍被引用的附件。 */
export async function discardQueuedAttachments(workspace: string, files: AttachmentReference[]): Promise<void> {
  if (!files.length) return
  const root = await realpath(workspace)
  for (const file of files) {
    if (!/^\.monkeyai\/uploads\/attachment-[A-Za-z0-9_-]+\/[^\s/\\]+$/u.test(file.path)) continue
    const parent = resolve(root, file.path, '..')
    if (await realpath(parent).catch(() => '') !== parent) continue
    await rm(resolve(root, file.path), { force: true })
    await rmdir(parent).catch(() => {})
  }
}

const UPLOADS = '.monkeyai/uploads'
const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|bmp|svg|avif|heic)$/i

async function subdirectory(parent: string, name: string): Promise<string> {
  const directory = join(parent, name)
  try {
    await mkdir(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('attachment_directory_invalid')
  return directory
}

function storageName(name: string, index: number): string {
  const extension = extname(name)
  const stem = basename(name, extension).normalize('NFKC').replace(/[^\p{L}\p{N}._-]+/gu, '_')
  // 引擎按 token 识别图片；路径不能带空白，也不能超过平台文件名上限。
  const short = [...stem].slice(0, 32).join('') || 'file'
  const suffix = extension.replace(/[^.a-zA-Z0-9]/g, '').slice(0, 16)
  return `${index + 1}-${short}${suffix}`
}

/** 和旧 desktop 一样，文件在本地直拷；内容与 base64 都不经过前端 IPC。 */
export async function stageAttachments(workspace: string, files: AttachmentSource[], signal?: AbortSignal) {
  if (!files.length) return { references: [] as AttachmentReference[], discard: async () => {} }
  signal?.throwIfAborted()
  const root = await realpath(workspace)
  const appDirectory = await subdirectory(root, '.monkeyai')
  const uploads = await subdirectory(appDirectory, 'uploads')
  try {
    await writeFile(join(uploads, '.gitignore'), '*\n', { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const batch = await mkdtemp(join(uploads, 'attachment-'))
  const discard = () => rm(batch, { recursive: true, force: true })
  const references: AttachmentReference[] = []
  try {
    for (const [index, file] of files.entries()) {
      signal?.throwIfAborted()
      const name = file.name || basename(file.path)
      let info
      try {
        info = await stat(file.path)
      } catch {
        throw new Error('attachment_unavailable: ' + name)
      }
      if (!info.isFile()) throw new Error('attachment_not_file: ' + name)
      const filename = storageName(basename(file.path), index)
      try {
        await copyFile(file.path, join(batch, filename), constants.COPYFILE_EXCL)
      } catch {
        throw new Error('attachment_copy_failed: ' + name)
      }
      signal?.throwIfAborted()
      references.push({ name, path: `${UPLOADS}/${basename(batch)}/${filename}`, isImage: IMAGE_EXTENSION.test(file.path) })
    }
    return { references, discard }
  } catch (error) {
    await discard()
    throw error
  }
}

/** 沿用旧 desktop 的路径行，并附上原名供回放恢复附件卡片。 */
export function attachmentMessage(text: string, files: AttachmentReference[]): string {
  const lines = files.map((file) => {
    // 文件名中的空白编码在 JSON 内，避免被引擎误识别成另一条图片路径。
    const name = JSON.stringify(file.name).replace(/\s/gu, (character) => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'))
    return `[${file.isImage ? '图片' : '文件'}] ${file.path}\t${name}`
  })
  return [text, ...lines].filter(Boolean).join('\n')
}

/** 只识别消息末尾由本应用生成的附件行，其余文本保持原样。 */
export function splitAttachmentMessage(message: string, workspace: string) {
  const lines = message.split('\n')
  const files: { type: 'file'; name: string; uri: string }[] = []
  while (lines.length) {
    const match = lines.at(-1)!.match(/^\[(?:图片|文件)\] (\.monkeyai\/uploads\/[A-Za-z0-9_-]+\/[^\s/\\]+)\t(.+)$/u)
    if (!match || posix.normalize(match[1]!) !== match[1]) break
    let name: unknown
    try {
      name = JSON.parse(match[2]!)
    } catch {
      break
    }
    if (typeof name !== 'string' || !name) break
    files.unshift({ type: 'file', name, uri: pathToFileURL(resolve(workspace, match[1]!)).href })
    lines.pop()
  }
  return { text: lines.join('\n'), files }
}

import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { pathToFileURL } from 'node:url'

// 对齐引擎 expandMentions 的文本引用上限。
const MAX_BYTES = 100 * 1024
const BINARY_EXTENSIONS = new Set([
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.heic',
  '.svgz',
  '.zip',
  '.gz',
  '.tar',
  '.rar',
  '.7z',
  '.mp3',
  '.mp4',
  '.mov',
  '.exe',
  '.dll',
  '.woff',
  '.woff2',
])

export function fileAttachment(path: string) {
  const name = basename(path)
  const fd = openSync(path, 'r')
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || BINARY_EXTENSIONS.has(extname(path).toLowerCase())) throw new Error('attachment_unsupported: ' + name)
    if (info.size > MAX_BYTES) throw new Error('attachment_too_large: ' + name)
    const buffer = Buffer.alloc(MAX_BYTES + 1)
    let bytes = 0
    while (bytes < buffer.length) {
      const count = readSync(fd, buffer, bytes, buffer.length - bytes, null)
      if (!count) break
      bytes += count
    }
    if (bytes > MAX_BYTES) throw new Error('attachment_too_large: ' + name)
    const content = buffer.subarray(0, bytes)
    try {
      if (content.includes(0)) throw new Error('binary')
      new TextDecoder('utf-8', { fatal: true }).decode(content)
    } catch {
      throw new Error('attachment_unsupported: ' + name)
    }
    return { name, uri: pathToFileURL(path).href, size: bytes }
  } finally {
    closeSync(fd)
  }
}

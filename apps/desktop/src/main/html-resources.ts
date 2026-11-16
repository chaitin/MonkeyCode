/**
 * [INPUT]: 依赖规范文件引用和产物内的相对 URL。
 * [OUTPUT]: 限定资源目录并确定浏览器资源类型。
 * [POS]: HTML 预览资源边界；不把根路径、编码分隔符或其他文件类型交给签发器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { posix } from 'node:path'
import { ErrorCode, parseDeviceFileRef, type DeviceFileRef } from '@monkeyai/protocol'

const types: Record<string, string> = {
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.ogv': 'video/ogg', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
}

export function htmlResource(entry: DeviceFileRef, encodedRelativePath: string): { fileRef: DeviceFileRef; contentType: string } {
  const artifact = parseDeviceFileRef(entry)
  let parts: string[]
  try { parts = encodedRelativePath.split('/').map(part => decodeURIComponent(part)) }
  catch { throw new Error(ErrorCode.invalidDeviceFileRef) }
  if (parts.some(part => !part || part === '.' || part === '..' || /[\/\\\u0000-\u001f\u007f]/.test(part))) throw new Error(ErrorCode.invalidDeviceFileRef)
  const relative = parts.join('/'), directory = posix.dirname(artifact.path)
  const path = directory === '.' ? relative : directory + '/' + relative
  const fileRef = parseDeviceFileRef({ ...artifact, path })
  const contentType = types[posix.extname(relative).toLowerCase()]
  if (!contentType) throw new Error(ErrorCode.fileAccessDenied)
  return { fileRef, contentType }
}

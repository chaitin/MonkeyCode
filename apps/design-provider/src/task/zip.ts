// [INPUT]: 依赖ZIP 中央目录及 zlib 解压能力。
// [OUTPUT]: 提供有文件数与解压大小限制的同步与可取消异步读取。
// [POS]: 模板与技能归档的读取器。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
import { inflateRaw, inflateRawSync } from 'node:zlib'
import { promisify } from 'node:util'

// 最小的 zip 读取：解析中央目录，支持 stored / deflate。技能包由服务端生成，不处理 zip64 和加密。

export interface ZipEntry {
  name: string
  data: Buffer
}

function* compressedEntries(buf: Buffer, maxFiles = Infinity) {
  // 找 End of Central Directory
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('not a zip file')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  let files = 0
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory')
    const method = buf.readUInt16LE(p + 10)
    const compSize = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOffset = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8')
    p += 46 + nameLen + extraLen + commentLen
    if (name.endsWith('/')) continue
    if (++files > maxFiles) throw new Error('Too many files in ZIP')
    if (buf.readUInt16LE(localOffset + 6) & 1) throw new Error('Encrypted ZIP packages are not supported')
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('bad local header')
    const lNameLen = buf.readUInt16LE(localOffset + 26)
    const lExtraLen = buf.readUInt16LE(localOffset + 28)
    const start = localOffset + 30 + lNameLen + lExtraLen
    if (start + compSize > buf.length) throw new Error('Truncated ZIP')
    const raw = buf.subarray(start, start + compSize)
    yield { name, method, raw }
  }
}

export function readZip(buf: Buffer, limits: { maxFiles?: number; maxBytes?: number } = {}): ZipEntry[] {
  const out: ZipEntry[] = []
  let total = 0
  for (const { name, method, raw } of compressedEntries(buf, limits.maxFiles)) {
    const remaining = limits.maxBytes === undefined ? undefined : limits.maxBytes - total
    if (remaining !== undefined && (remaining < 0 || (method === 0 && raw.length > remaining))) throw new Error('ZIP contents exceed the size limit')
    const data = method === 0 ? Buffer.from(raw) : method === 8 ? inflateRawSync(raw, remaining === undefined ? undefined : { maxOutputLength: Math.max(1, remaining) }) : null
    if (!data) throw new Error(`unsupported zip method ${method} for ${name}`)
    if (remaining !== undefined && data.length > remaining) throw new Error('ZIP contents exceed the size limit')
    total += data.length
    out.push({ name, data })
  }
  return out
}

const inflate = promisify(inflateRaw)
/** Deflate runs in libuv's worker pool so a skill package cannot stall ACP input. */
export async function readZipAsync(buf: Buffer, limits: { maxFiles: number; maxBytes: number }, signal: AbortSignal): Promise<ZipEntry[]> {
  const out: ZipEntry[] = []
  let total = 0
  for (const { name, method, raw } of compressedEntries(buf, limits.maxFiles)) {
    signal.throwIfAborted()
    const remaining = limits.maxBytes - total
    if (remaining < 0 || method === 0 && raw.length > remaining) throw new Error('ZIP contents exceed the size limit')
    const data = method === 0 ? Buffer.from(raw) : method === 8 ? await inflate(raw, { maxOutputLength: Math.max(1, remaining) }) : null
    if (!data) throw new Error(`unsupported zip method ${method} for ${name}`)
    if (data.length > remaining) throw new Error('ZIP contents exceed the size limit')
    total += data.length
    out.push({ name, data })
  }
  signal.throwIfAborted()
  return out
}

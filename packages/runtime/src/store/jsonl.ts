import { closeSync, fstatSync, openSync, readSync } from 'node:fs'

export interface JsonLine<T> {
  start: number
  end: number
  value: T
}

/** 从指定字节边界顺序读取；只忽略崩溃遗留的最后一条未换行记录。 */
export function* readJsonLines<T>(path: string, start = 0): Generator<JsonLine<T>, number> {
  const fd = openSync(path, 'r')
  let position = start
  let lineStart = start
  const parts: Buffer[] = []
  try {
    const chunk = Buffer.alloc(64 * 1024)
    for (;;) {
      const length = readSync(fd, chunk, 0, chunk.length, position)
      if (!length) return lineStart
      let partStart = 0
      for (let i = 0; i < length; i++) {
        if (chunk[i] !== 10) continue
        parts.push(Buffer.from(chunk.subarray(partStart, i)))
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts))
        const end = position + i + 1
        if (!text) throw new Error(`Empty JSONL record at ${lineStart}`)
        yield { start: lineStart, end, value: JSON.parse(text) as T }
        parts.length = 0
        partStart = i + 1
        lineStart = end
      }
      if (partStart < length) parts.push(Buffer.from(chunk.subarray(partStart, length)))
      position += length
    }
  } finally {
    closeSync(fd)
  }
}

/** 倒读最近记录，内存只占一条记录；不扫描文件前缀。before 必须为换行后的字节位置。 */
export function* readJsonLinesReverse<T>(path: string, before: number, options: { maxBytes?: number; allowOversizedFirst?: boolean } = {}): Generator<JsonLine<T>> {
  if (options.maxBytes !== undefined && (!Number.isSafeInteger(options.maxBytes) || options.maxBytes < 0)) throw new Error('Invalid history byte limit')
  const fd = openSync(path, 'r')
  try {
    if (!Number.isSafeInteger(before) || before < 0 || before > fstatSync(fd).size) throw new Error('Invalid history cursor offset')
    const chunk = Buffer.alloc(4096)
    const byte = Buffer.alloc(1)
    let end = before
    let remaining = options.maxBytes ?? Infinity
    let count = 0
    while (end > 0) {
      const oversizedAllowed = count === 0 && options.allowOversizedFirst !== false
      if (remaining <= 0 && !oversizedAllowed) return
      readSync(fd, byte, 0, 1, end - 1)
      if (byte[0] !== 10) throw new Error('History cursor is not a record boundary')
      let position = end - 1
      const parts: Buffer[] = []
      let start = 0
      while (position > 0) {
        const base = Math.max(0, position - chunk.length)
        const length = readSync(fd, chunk, 0, position - base, base)
        const newline = chunk.subarray(0, length).lastIndexOf(10)
        // 在复制、解码和 JSON.parse 之前停止，避免为一条本页装不下的记录分配完整内容。
        if (end - (base + newline + 1) > remaining && !oversizedAllowed) return
        parts.push(Buffer.from(chunk.subarray(newline + 1, length)))
        if (newline >= 0) {
          start = base + newline + 1
          break
        }
        position = base
      }
      const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts.reverse()))) as T
      yield { start, end, value }
      remaining -= end - start
      count++
      end = start
    }
  } finally {
    closeSync(fd)
  }
}

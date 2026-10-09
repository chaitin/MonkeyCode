import { rmSync } from 'node:fs'

// office 源字节缓存（design §8）：键是工作区 path，值是临时文件与它对应的指纹（size:mtimeMs）。
// 命中且指纹未变时跳过 runtime→desktop 的传输，但 server 仍会重新转换。TTL 10 分钟，每分钟清扫；
// 超过配额时淘汰最久未用的那份。缓存的临时文件由这里负责删除。

interface Entry {
  fingerprint: string
  tempFile: string
  lastUsed: number
}

export const CACHE_TTL_MS = 10 * 60 * 1000
export const CACHE_MAX_ENTRIES = 16

const entries = new Map<string, Entry>()
let sweepTimer: ReturnType<typeof setInterval> | null = null

function removeFile(tempFile: string): void {
  try { rmSync(tempFile, { force: true }) } catch { /* best effort */ }
}

/** 命中且指纹一致时返回缓存的临时文件并刷新使用时间，否则 null */
export function cacheGet(path: string, fingerprint: string): string | null {
  const entry = entries.get(path)
  if (!entry || entry.fingerprint !== fingerprint) return null
  entry.lastUsed = Date.now()
  return entry.tempFile
}

export function cachePut(path: string, fingerprint: string, tempFile: string): void {
  const existing = entries.get(path)
  if (existing && existing.tempFile !== tempFile) removeFile(existing.tempFile)
  entries.set(path, { fingerprint, tempFile, lastUsed: Date.now() })
  if (entries.size > CACHE_MAX_ENTRIES) evictOldest()
}

/** 删除空闲超过 TTL 的项与它们的文件 */
export function cacheSweep(now = Date.now()): void {
  for (const [path, entry] of entries) {
    if (now - entry.lastUsed >= CACHE_TTL_MS) {
      removeFile(entry.tempFile)
      entries.delete(path)
    }
  }
}

function evictOldest(): void {
  let oldest: [string, Entry] | null = null
  for (const pair of entries) if (!oldest || pair[1].lastUsed < oldest[1].lastUsed) oldest = pair
  if (!oldest) return
  removeFile(oldest[1].tempFile)
  entries.delete(oldest[0])
}

/** 每分钟清扫一次；重复调用只保留一个定时器，且不阻止进程退出 */
export function startCacheSweep(): void {
  if (sweepTimer) return
  sweepTimer = setInterval(() => cacheSweep(), 60 * 1000)
  sweepTimer.unref?.()
}

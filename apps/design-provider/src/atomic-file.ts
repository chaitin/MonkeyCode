// [INPUT]: 依赖 Node 文件系统和 UUID 临时文件名。
// [OUTPUT]: 提供 atomicReplace 普通替换与 atomicWrite 持久替换；失败时清理临时文件。
// [POS]: 设计任务、画布与媒体共用的文件替换原语；调用方负责创建目录和校验路径。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export function atomicWrite(path: string, data: string | Buffer): void {
  replace(path, data, true)
}

// 可重建缓存只需避免半截文件，不对批量资源逐文件刷盘。
export function atomicReplace(path: string, data: string | Buffer): void {
  replace(path, data, false)
}

function replace(path: string, data: string | Buffer, durable: boolean): void {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    const fd = openSync(temporary, 'wx', 0o600)
    try { writeFileSync(fd, data); if (durable) fsyncSync(fd) } finally { closeSync(fd) }
    renameSync(temporary, path)
    if (!durable) return
    try {
      const directory = openSync(dirname(path), 'r')
      try { fsyncSync(directory) } finally { closeSync(directory) }
    } catch { /* Windows 和部分文件系统不支持目录同步。 */ }
  } finally {
    rmSync(temporary, { force: true })
  }
}

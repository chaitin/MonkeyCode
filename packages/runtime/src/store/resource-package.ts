import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { compareCodePoints } from '@monkeyai/protocol/text'
import type { ZipEntry } from './zip.ts'

/** 包版本：文件按路径的码点序排列后逐个摘要。TS 与 Go 内核算出同一个值 */
export function packageVersion(files: ZipEntry[]): string {
  return digestFiles([...files].sort((a, b) => compareCodePoints(a.name, b.name)))
}

/** 旧版本按 localeCompare 排序算的版本号（随 ICU 与区域设置变）；只用来认出旧的本机技能并换成新版本号 */
export function legacyPackageVersion(files: ZipEntry[]): string {
  return digestFiles([...files].sort((a, b) => a.name.localeCompare(b.name)))
}

function digestFiles(files: ZipEntry[]): string {
  const digest = createHash('sha256')
  for (const file of files) digest.update(JSON.stringify([file.name, file.data.length])).update(file.data)
  return digest.digest('hex')
}

/** The version directory is the resource itself, and is passed directly to the engine. */
export function publishPackage(directory: string, files: ZipEntry[], version = packageVersion(files)) {
  const path = join(directory, version)
  if (!existsSync(path)) {
    const temporary = path + '.' + randomUUID()
    try {
      for (const file of files) {
        const dest = join(temporary, file.name)
        if (relative(temporary, dest).startsWith('..')) throw new Error('Invalid package path')
        mkdirSync(dirname(dest), { recursive: true, mode: 0o700 })
        writeFileSync(dest, file.data, { mode: 0o600 })
      }
      renameSync(temporary, path)
    } finally { rmSync(temporary, { recursive: true, force: true }) }
  }
  return { path, version }
}

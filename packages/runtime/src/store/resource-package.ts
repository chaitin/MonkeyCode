import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { compareCodePoints } from '@monkeyai/protocol/text'
import type { ZipEntry } from './zip.ts'

/** 包版本：文件按路径的码点序排列后逐个摘要。TS 与 Go 内核算出同一个值 */
export function packageVersion(files: ZipEntry[]): string {
  return digestFiles([...files].sort((a, b) => compareCodePoints(a.name, b.name)))
}

/**
 * 旧版本按 localeCompare 排序算的版本号；只用来认出旧的本机技能并换成新版本号。
 * localeCompare 的结果随当时的系统语言变（丹麦语把 aa 排在 z 后面），导入技能时的语言未必是现在的语言，
 * 所以除了当前区域设置，再按几种常见的排序规则各算一遍，有一个对上就算
 */
export function legacyPackageVersions(files: ZipEntry[]): string[] {
  const orderings: ((a: string, b: string) => number)[] = [(a, b) => a.localeCompare(b)]
  for (const locale of ['en', 'zh', 'ja', 'de', 'fr', 'es', 'da', 'sv', 'nb', 'fi', 'tr', 'cs', 'pl']) {
    try { orderings.push(new Intl.Collator(locale).compare) } catch { /* 运行环境没有这个区域设置 */ }
  }
  return [...new Set(orderings.map(compare => digestFiles([...files].sort((a, b) => compare(a.name, b.name)))))]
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

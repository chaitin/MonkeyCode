import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateRawSync } from 'node:zlib'
import { readZip, type ZipEntry } from './zip.ts'

const MAX_PACKAGE = 20 * 1024 * 1024
const MAX_CONTENT = 50 * 1024 * 1024
const MAX_FILES = 500
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}
function zip(entries: ZipEntry[]): Buffer {
  const files: Buffer[] = [],
    directory: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name),
      data = deflateRawSync(entry.data),
      checksum = crc32(entry.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x800, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt16LE(33, 12)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x800, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt16LE(33, 14)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(entry.data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    files.push(local, name, data)
    directory.push(central, name)
    offset += local.length + name.length + data.length
  }
  const table = Buffer.concat(directory),
    end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(table.length, 12)
  end.writeUInt32LE(offset, 16)
  const bytes = Buffer.concat([...files, table, end])
  if (bytes.length > MAX_PACKAGE) throw new Error('Skill ZIP exceeds 20 MiB')
  return bytes
}
export function createSkillPackage(input: { name: string; description: string; content: string }): Buffer {
  if (
    !input ||
    typeof input.name !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(input.name.trim()) ||
    typeof input.description !== 'string' ||
    !input.description.trim() ||
    typeof input.content !== 'string'
  )
    throw new Error('Invalid skill name or description')
  const data = Buffer.from(`---\nname: ${JSON.stringify(input.name.trim())}\ndescription: ${JSON.stringify(input.description)}\n---\n\n${input.content}\n`)
  if (data.length > 512 * 1024) throw new Error('SKILL.md exceeds 512 KiB')
  return zip([{ name: 'SKILL.md', data }])
}
function skillPath(value: string): string {
  if (typeof value !== 'string') throw new Error('Select a skill ZIP or folder')
  const path = value.startsWith('file:') ? fileURLToPath(value) : value
  if (!isAbsolute(path)) throw new Error('Select a skill ZIP or folder')
  return path
}

/** 读取技能包的全部文件：ZIP 直接解包，目录逐个读取，不经过压缩往返。 */
export function readSkillEntries(value: string): ZipEntry[] {
  const path = skillPath(value)
  const stat = lstatSync(path)
  if (stat.isFile()) {
    if (stat.size > MAX_PACKAGE) throw new Error('Skill ZIP exceeds 20 MiB')
    const entries = readZip(readFileSync(path), { maxFiles: MAX_FILES, maxBytes: MAX_CONTENT })
    if (!entries.some((entry) => entry.name === 'SKILL.md' || entry.name.endsWith('/SKILL.md'))) throw new Error('Skill ZIP has no SKILL.md')
    return entries
  }
  if (!stat.isDirectory()) throw new Error('Select a skill ZIP or folder')
  return readSkillDirectory(path)
}

export function readSkillPackage(value: string): Buffer {
  const path = skillPath(value)
  const stat = lstatSync(path)
  if (stat.isFile()) {
    if (stat.size > MAX_PACKAGE) throw new Error('Skill ZIP exceeds 20 MiB')
    const bytes = readFileSync(path)
    const entries = readZip(bytes, { maxFiles: MAX_FILES, maxBytes: MAX_CONTENT })
    if (!entries.some((entry) => entry.name === 'SKILL.md' || entry.name.endsWith('/SKILL.md'))) throw new Error('Skill ZIP has no SKILL.md')
    return bytes
  }
  if (!stat.isDirectory()) throw new Error('Select a skill ZIP or folder')
  return zip(readSkillDirectory(path))
}

function readSkillDirectory(path: string): ZipEntry[] {
  const entries: ZipEntry[] = []
  let total = 0
  function visit(directory: string): void {
    for (const child of readdirSync(directory)) {
      const file = join(directory, child),
        stat = lstatSync(file)
      if (stat.isSymbolicLink()) throw new Error('Skill packages cannot include symbolic links')
      if (stat.isDirectory()) {
        visit(file)
        continue
      }
      if (!stat.isFile()) throw new Error('Skill packages can only include regular files')
      total += stat.size
      if (total > MAX_CONTENT || entries.length >= MAX_FILES) throw new Error('Skill packages allow at most 500 files and 50 MiB of contents')
      entries.push({ name: relative(path, file).split('\\').join('/'), data: readFileSync(file) })
    }
  }
  visit(path)
  if (!entries.some((entry) => entry.name === 'SKILL.md')) throw new Error('Select a folder containing SKILL.md')
  return entries
}

/** 目录里每个文件的名字、大小与修改时间；内容没变时不必重新读取和哈希 */
export function skillFingerprint(value: string): string {
  const path = skillPath(value)
  const stat = lstatSync(path)
  if (stat.isFile()) return `file:${stat.size}:${stat.mtimeMs}`
  const lines: string[] = []
  function visit(directory: string): void {
    for (const child of readdirSync(directory)) {
      const file = join(directory, child),
        stat = lstatSync(file)
      if (stat.isDirectory()) {
        visit(file)
        continue
      }
      lines.push(`${relative(path, file).split('\\').join('/')}:${stat.size}:${stat.mtimeMs}:${stat.isSymbolicLink() ? 'l' : stat.isFile() ? 'f' : 'o'}`)
    }
  }
  visit(path)
  return lines.sort().join('\n')
}

/**
 * [INPUT]: 依赖 Node 文件系统、版本号与 AppImage 的资源目录约定。
 * [OUTPUT]: 提供 AppImage 扩展稳定目录 appImageExtensionDirectory，以及按版本复制到 userData 的 publishAppImageExtension。
 * [POS]: AppImage 只读挂载点之外的扩展持久化边界；挂载点每次启动都换名字，
 *        浏览器要跨重启保留扩展，只能从用户数据目录里那条固定路径加载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 标记这个目录是本应用写的；版本变化才整份替换，避免误删用户文件 */
const MARKER = '.appimage-extension'

export function appImageExtensionDirectory(userData: string): string {
  return join(userData, 'browser-extension')
}

/**
 * 把扩展复制到浏览器能长期引用的目录，并写入版本标记。
 * 版本一致且清单还在时直接跳过；只清目录里的内容，不删除目录本身。
 */
export function publishAppImageExtension(source: string, target: string, version: string): void {
  if (!existsSync(join(source, 'manifest.json'))) throw new Error('browser_extension_missing')
  const marker = join(target, MARKER)
  if (existsSync(marker) && readFileSync(marker, 'utf8') === version && existsSync(join(target, 'manifest.json'))) return
  if (existsSync(target)) {
    const entries = readdirSync(target)
    if (entries.length > 0 && !entries.includes(MARKER)) throw new Error('extension_directory_not_empty')
  }
  replaceDirectoryContents(source, target)
  writeFileSync(marker, version, { mode: 0o644 })
}

function replaceDirectoryContents(source: string, target: string): void {
  try {
    mkdirSync(target, { recursive: true, mode: 0o700 })
    for (const name of readdirSync(target)) rmSync(join(target, name), { recursive: true, force: true })
    cpSync(source, target, { recursive: true })
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
    if (code === 'EPERM' || code === 'EACCES' || code === 'EROFS') throw new Error(`extension_directory_unwritable: ${String(error)}`)
    throw error
  }
}

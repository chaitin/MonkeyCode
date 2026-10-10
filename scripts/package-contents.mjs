/**
 * [INPUT]: 依赖 @electron/asar 的目录读取和应用 Resources 目录。
 * [OUTPUT]: 提供 appContentsProblems，检查应用白名单与开发缓存污染。
 * [POS]: 打包后的文件范围检查；仅读取 ASAR 目录，不加载大文件内容。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const load = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const { getRawHeader } = load('@electron/asar')
const APP_ENTRIES = new Set(['package.json', 'out', 'node_modules'])
const CACHE_DIRECTORIES = new Set(['.cache', '.turbo'])

export function appContentsProblems(resources) {
  const archive = join(resources, 'app.asar')
  if (!existsSync(archive)) return [`缺少 ${archive}`]
  let files
  try { files = getRawHeader(archive).header.files }
  catch (error) { return [`无法读取 app.asar 目录：${error.message}`] }
  if (!files || typeof files !== 'object') return ['app.asar 缺少文件目录']
  const problems = []
  for (const name of Object.keys(files)) {
    if (!APP_ENTRIES.has(name)) problems.push(`app.asar 包含非发布文件：${name}`)
  }
  for (const name of ['package.json', 'out']) {
    if (!files[name]) problems.push(`app.asar 缺少应用入口：${name}`)
  }
  // 依赖允许有自己的 src、scripts；开发缓存无论在何处都不能进入产物。
  const checkCaches = (entries, parent = '') => {
    for (const [name, entry] of Object.entries(entries)) {
      const path = parent + name
      if (CACHE_DIRECTORIES.has(name)) problems.push(`app.asar 包含开发缓存：${path}`)
      else if (entry.files) checkCaches(entry.files, path + '/')
    }
  }
  checkCaches(files)
  const unpacked = join(resources, 'app.asar.unpacked')
  if (existsSync(unpacked)) {
    for (const name of readdirSync(unpacked)) {
      if (name !== 'node_modules') problems.push(`app.asar.unpacked 包含非原生依赖目录：${name}`)
    }
  }
  return problems
}

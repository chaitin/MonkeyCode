/**
 * [INPUT]: 依赖 @electron/asar 的目录读取和应用 Resources 目录。
 * [OUTPUT]: 检查应用白名单、开发缓存及 Linux Node 可读取的 worker 和依赖。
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
      if (name === 'out') {
        const visit = (directory, prefix) => {
          for (const entry of readdirSync(directory, { withFileTypes: true })) {
            const path = prefix + '/' + entry.name
            if (entry.isDirectory()) visit(join(directory, entry.name), path)
            else {
              const header = path.split('/').reduce((parent, name) => parent?.files?.[name], { files })
              if (!path.startsWith('out/main/') || path === 'out/main/index.js' || !header?.unpacked) problems.push(`app.asar.unpacked 包含未登记的 worker 文件：${path}`)
            }
          }
        }
        visit(join(unpacked, name), name)
      } else if (name !== 'node_modules') problems.push(`app.asar.unpacked 包含非原生依赖目录：${name}`)
    }
  }
  return problems
}

/** 独立 Node 不认识 ASAR；所有 worker 文件与生产依赖必须实际解包。 */
export function nodeWorkerFilesProblems(resources) {
  const files = getRawHeader(join(resources, 'app.asar')).header.files
  const problems = []
  const visit = (entries, prefix) => {
    for (const [name, entry] of Object.entries(entries ?? {})) {
      const path = prefix + '/' + name
      if (entry.files) visit(entry.files, path)
      else if (path !== 'out/main/index.js' && (!entry.unpacked || !existsSync(join(resources, 'app.asar.unpacked', path)))) problems.push(`Node 无法读取未解包的文件：${path}`)
    }
  }
  visit(files.out?.files?.main?.files, 'out/main')
  visit(files.node_modules?.files, 'node_modules')
  if (files.out?.files?.main?.files?.['index.js']?.unpacked) problems.push('桌面主入口必须保留在 ASAR 内')
  return problems
}

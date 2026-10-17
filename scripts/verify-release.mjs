/**
 * [INPUT]: 依赖已提交版本、对应发布说明与版本格式规则。
 * [OUTPUT]: 提供 verifyRelease 与 tag 校验命令。
 * [POS]: 发布版本的纯文件校验；工作区、tag 顺序与主干归属由 release-gate 校验，发行环境由 release-preflight 组合校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from './is-main.mjs'
import { isValidVersion, parseVersion } from './version-format.mjs'

export function verifyRelease(project, tag) {
  const parsed = typeof tag === 'string' && tag.startsWith('v') ? parseVersion(tag) : null
  if (!parsed) throw new Error('发布 tag 必须是 vYY.MDD.N，例如 v26.910.4。')
  if (!isValidVersion(parsed)) throw new Error('发布 tag 的日期或构建序号无效。')
  const version = parsed.version
  const pkg = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
  if (pkg.version !== version) throw new Error(`tag ${tag} 与已提交的 desktop 版本 ${pkg.version} 不一致，请先更新并提交版本号。`)
  const legacy = join(project, 'apps/desktop-win7/package.json')
  if (existsSync(legacy) && JSON.parse(readFileSync(legacy, 'utf8')).version !== version) throw new Error('desktop-win7 版本必须与现代版和 tag 一致。')
  const notes = join(project, 'release-notes', `${version}.md`)
  let content
  try { content = readFileSync(notes, 'utf8') } catch { throw new Error(`请先提交本版本更新日志：release-notes/${version}.md`) }
  if (!content.trim()) throw new Error('本版本更新日志不能为空。')
  return version
}

if (isMain(import.meta.url)) {
  try {
    const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
    console.log(`发布版本校验通过：${verifyRelease(project, process.argv[2])}`)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

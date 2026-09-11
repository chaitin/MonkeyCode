import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export function verifyRelease(project, tag) {
  const match = /^v([1-9]\d)\.([1-9]\d{2,3})\.([1-9]\d*)$/.exec(tag ?? '')
  if (!match) throw new Error('发布 tag 必须是 vYY.MDD.N，例如 v26.910.4。')
  const year = 2000 + Number(match[1]), month = Math.floor(Number(match[2]) / 100), day = Number(match[2]) % 100
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || Number(match[3]) > 65535) {
    throw new Error('发布 tag 的日期或构建序号无效。')
  }
  const version = tag.slice(1)
  const pkg = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
  if (pkg.version !== version) throw new Error(`tag ${tag} 与已提交的 desktop 版本 ${pkg.version} 不一致，请先更新并提交版本号。`)
  const notes = join(project, 'release-notes', `${version}.md`)
  let content
  try { content = readFileSync(notes, 'utf8') } catch { throw new Error(`请先提交本版本更新日志：release-notes/${version}.md`) }
  if (!content.trim()) throw new Error('本版本更新日志不能为空。')
  return version
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
    console.log(`发布版本校验通过：${verifyRelease(project, process.argv[2])}`)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

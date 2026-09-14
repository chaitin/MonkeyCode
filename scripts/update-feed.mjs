import { createHash } from 'node:crypto'
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, resolve } from 'node:path'

const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const { load, dump } = require('js-yaml')
const { valid, prerelease, lte, rcompare } = require('semver')

export function releaseNotesFile(project, override, required = false) {
  const { version } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
  const file = override ? resolve(project, override) : join(project, 'release-notes', `${version}.md`)
  if (!existsSync(file)) {
    if (required || override) throw new Error(`请先填写本版本更新日志：${file}`)
    return undefined
  }
  if (!readFileSync(file, 'utf8').trim()) throw new Error(`更新日志不能为空：${file}`)
  return file
}

export function releaseNotesHistory(project, targetVersion, currentNotes) {
  if (!valid(targetVersion) || prerelease(targetVersion)) throw new Error(`无效的发布版本：${targetVersion}`)
  const directory = join(project, 'release-notes')
  const notes = new Map()
  if (existsSync(directory)) {
    for (const file of readdirSync(directory, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith('.md')) continue
      const version = file.name.slice(0, -3)
      if (valid(version) !== version || prerelease(version) || !lte(version, targetVersion)) continue
      const note = readFileSync(join(directory, file.name), 'utf8').trim()
      if (note) notes.set(version, note)
    }
  }
  // Preserve the current release's explicit MONKEYAI_RELEASE_NOTES override, including repeat staging.
  const current = Array.isArray(currentNotes) ? currentNotes.find(entry => entry?.version === targetVersion)?.note : currentNotes
  if (typeof current === 'string' && current.trim()) notes.set(targetVersion, current.trim())
  return [...notes].sort(([a], [b]) => rcompare(a, b)).map(([version, note]) => ({ version, note }))
}

export function updateFeedUrl(base, { os, arch }) {
  if (!base) return undefined
  const url = new URL(base)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) || url.username || url.password || url.search || url.hash) {
    throw new Error('MONKEYAI_UPDATE_BASE_URL 应为不含凭据、查询参数的 HTTPS 根目录；本机测试可用 http://127.0.0.1。')
  }
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/${os}/${arch}/`
  return url.href
}

export function stageUpdateFeed(project, target) {
  if (target.dir) return
  const { productName, version } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
  const output = join(project, 'apps/desktop/dist')
  const metadata = target.os === 'mac' ? 'latest-mac.yml' : target.os === 'win' ? 'latest.yml' : target.arch === 'arm64' ? 'latest-linux-arm64.yml' : 'latest-linux.yml'
  const metadataFile = join(output, metadata)
  const info = load(readFileSync(metadataFile, 'utf8'))
  if (info?.version !== version || !Array.isArray(info.files) || !info.files.length) throw new Error(`更新元数据版本或文件列表不正确：${metadata}`)
  const selected = new Set()
  const aliases = target.arch === 'x64' ? ['x64', 'x86_64', 'amd64'] : ['arm64', 'aarch64']
  const prefixes = aliases.map(arch => `${productName}-${version}-${target.os}-${arch}.`)
  for (const entry of info.files) {
    const name = decodeURIComponent(String(entry.url))
    if (basename(name) !== name || /[\\/]/.test(name) || !prefixes.some(prefix => name.startsWith(prefix))) throw new Error(`更新文件路径或架构不正确：${name}`)
    const file = join(output, name)
    const hash = createHash('sha512').update(readFileSync(file)).digest('base64')
    if (hash !== entry.sha512 || (entry.size !== undefined && statSync(file).size !== entry.size)) throw new Error(`更新文件校验失败：${name}`)
    selected.add(name)
    if (existsSync(`${file}.blockmap`)) selected.add(`${name}.blockmap`)
  }
  for (const name of readdirSync(output)) {
    if (prefixes.some(prefix => name.startsWith(prefix)) && /\.(AppImage|deb|dmg|zip|exe|blockmap)$/.test(name)) selected.add(name)
  }
  const history = releaseNotesHistory(project, version, info.releaseNotes)
  const directory = join(output, 'updates', target.os, target.arch)
  // 更新目录是"本次要上传的东西"，先清空再放本版本产物，避免把上次本地打包的旧版本一起传上去
  rmSync(directory, { recursive: true, force: true })
  mkdirSync(directory, { recursive: true })
  for (const name of selected) copyFileSync(join(output, name), join(directory, name), constants.COPYFILE_FICLONE)
  if (history.length) writeFileSync(metadataFile, dump({ ...info, releaseNotes: history }, { lineWidth: -1, noRefs: true }))
  // 本地目录同样先写安装包、最后更新索引；向服务器上传也保持这个顺序。
  copyFileSync(metadataFile, join(directory, metadata))
  console.log(`[package] 更新目录：${directory}（上传安装包后，再上传 ${metadata}）`)
  return directory
}

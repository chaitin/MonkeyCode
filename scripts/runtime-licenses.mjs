/**
 * [INPUT]: 依赖目标 runtime 与随附 Go 模块的依赖图、设计 JS 产物的 esbuild 元数据、实际编译器和锁定的 xterm 许可。
 * [OUTPUT]: 在 runtime 旁生成第三方许可文件，并返回内容摘要；按 JS 输出的实际输入收集 npm 包许可。
 * [POS]: 两版 runtime 共用的发行步骤；精确排除本地办公专家，保留其传递依赖，不把本机路径写入包。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { RUNTIME_LICENSE_FILE } from './package-manifest.mjs'

const hash = value => createHash('sha256').update(value).digest('hex')

// Goja 的 ftoa 等子目录有单独许可；不能只复制模块根目录的 LICENSE。
function notices(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0).flatMap(entry => {
    if (entry.isSymbolicLink()) throw new Error(`Runtime dependency contains a symlink: ${join(directory, entry.name)}`)
    const file = prefix + entry.name
    if (entry.isDirectory()) return notices(join(directory, entry.name), file + '/')
    return entry.isFile() && /(?:^|[_-])(?:licen[cs]e|copying|unlicense|notice)(?:$|[._-])/i.test(entry.name) ? [file] : []
  })
}

export function buildRuntimeLicenses(project, { directory, go = 'go', env = process.env, tags = [], additional = [] }) {
  const options = { cwd: join(project, 'apps/runtime'), env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }
  const format = '{{if .Module}}{{if not .Module.Main}}{{.Module.Path}}\t{{.Module.Version}}\t{{.Module.Dir}}{{end}}{{end}}'
  const rows = [{ directory: options.cwd, command: './cmd/monkeyai-runtime', tags }, ...additional].flatMap(module =>
    execFileSync(go, ['list', '-deps', '-mod=readonly', ...(module.tags?.length ? ['-tags', module.tags.join(',')] : []), '-f', format, module.command], { ...options, cwd: module.directory }).split(/\r?\n/).filter(Boolean))
  const modules = new Map()
  const officeDirectory = join(realpathSync(project), 'packages/office-expert')
  for (const row of rows) {
    const [name, version, path] = row.split('\t')
    if (!name || !version || !path) throw new Error(`Runtime license source is unavailable: ${name}`)
    // 只排除仓库内置资源模块；go list -deps 已单独列出它的第三方依赖。
    if (name === 'github.com/chaitin/MonkeyAI/office-expert' && realpathSync(path) === officeDirectory) continue
    modules.set(name, { name, version, path })
  }
  const sections = ['Third-party notices for MonkeyAI runtime\n']
  const append = (name, version, file, data) => {
    if (!data.toString('utf8').trim()) throw new Error(`Empty runtime license: ${name}/${file}`)
    sections.push(`\n===== ${name} ${version} / ${file} =====\n\n`, data.toString('utf8'), '\n')
  }
  const goroot = execFileSync(go, ['env', 'GOROOT'], options).trim()
  const version = execFileSync(go, ['env', 'GOVERSION'], options).trim()
  append('Go', version, 'LICENSE', readFileSync(join(goroot, 'LICENSE')))
  for (const module of additional) {
    const files = notices(module.directory)
    if (!files.length) throw new Error(`Bundled module has no license: ${module.name}`)
    for (const file of files) append(module.name, module.version, file, readFileSync(join(module.directory, file)))
  }
  const selected = [...modules.values()].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  for (const module of selected) {
    const files = notices(module.path)
    if (!files.length) throw new Error(`Runtime dependency has no license: ${module.name}`)
    for (const file of files) append(module.name, module.version, file, readFileSync(join(module.path, file)))
  }
  const lock = JSON.parse(readFileSync(join(project, 'build/toolchains/terminal-vt.lock.json'), 'utf8'))
  const xterm = readFileSync(join(project, 'apps/runtime/internal/terminal/vt/assets/LICENSE.xterm'))
  if (hash(xterm) !== lock.licenseSha256) throw new Error('Runtime xterm license checksum mismatch')
  append('xterm.js', lock.profile, 'LICENSE', xterm)
  const contents = sections.join('')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, RUNTIME_LICENSE_FILE), contents)
  return { file: RUNTIME_LICENSE_FILE, sha256: hash(contents), modules: selected.map(module => `${module.name}@${module.version}`) }
}

// esbuild 的 legalComments 只保留源码注释。单独收集参与输出的 npm 包附带的许可文件。
export function bundledNpmNotices(project, metafiles) {
  const packages = new Set()
  for (const metafile of metafiles) {
    for (const output of Object.values(metafile.outputs)) {
      for (const [file, { bytesInOutput }] of Object.entries(output.inputs)) {
        const parts = file.split('/')
        const at = parts.lastIndexOf('node_modules')
        if (!bytesInOutput || at === -1) continue
        const end = at + (parts[at + 1].startsWith('@') ? 3 : 2)
        packages.add(resolve(project, parts.slice(0, end).join('/')))
      }
    }
  }
  const sections = []
  for (const directory of [...packages].sort()) {
    const { name, version } = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
    const files = readdirSync(directory, { withFileTypes: true })
      .filter(entry => entry.isFile() && /^(?:licen[cs]es?|copying|notices?|copyright)(?:$|[. _-])/i.test(entry.name))
      .map(entry => entry.name).sort()
    if (!files.length) throw new Error('Missing bundled dependency notices: ' + name + '@' + version)
    for (const file of files) {
      sections.push('\n--- ' + name + '@' + version + '/' + file + ' ---\n' + readFileSync(join(directory, file), 'utf8'))
    }
  }
  return sections
}

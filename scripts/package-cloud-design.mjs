/**
 * [INPUT]: 依赖锁定的 Linux Node、工作区原生依赖、设计源码、专家元数据与隔离图片探测。
 * [OUTPUT]: 为 runtime 编译同架构设计服务，按摘要压缩资源，汇总原生依赖与进入 JS 产物的 npm 包许可。
 * [POS]: 单文件发行的内部构建步骤，与 Desktop 共用设计源码及原生图片操作。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { prepareNodeRuntime } from './node-runtime.mjs'
import { bundledNpmNotices } from './runtime-licenses.mjs'
import { nativeModuleProblems } from './package-native.mjs'
import { IMAGE_CANVAS } from '../apps/design-provider/src/image-profile.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const { values } = parseArgs({ options: { arch: { type: 'string' }, out: { type: 'string' } } })
const arch = values.arch ?? process.arch
if (!['x64', 'arm64'].includes(arch)) throw new Error('Linux architecture must be x64 or arm64')
if (!values.out) throw new Error('Missing runtime payload directory (--out)')
const output = resolve(values.out)
mkdirSync(output, { recursive: true })
const node = await prepareNodeRuntime(root, arch)
const stage = mkdtempSync(join(output, '.build-'))
const component = join(stage, 'design')
const provider = join(root, 'apps/design-provider')
const modules = join(component, 'node_modules')
const { build } = createRequire(join(root, 'apps/browser-extension/package.json'))('esbuild')
const readJSON = file => JSON.parse(readFileSync(file, 'utf8'))
const copied = new Map()
const native = new Set([`@img/sharp-linux-${arch}`, `@img/sharp-libvips-linux-${arch}`, `@neplex/vectorizer-linux-${arch}-gnu`])

function copyPackage(name, parent) {
  const search = createRequire(join(parent, 'package.json')).resolve.paths(name)
  const path = search.map(dir => join(dir, name)).find(dir => existsSync(join(dir, 'package.json')))
  if (!path) throw new Error('Missing locked dependency: ' + name)
  const src = realpathSync(path)
  if (copied.has(name)) {
    if (src !== copied.get(name)) throw new Error('Conflicting package versions: ' + name)
    return
  }
  copied.set(name, src)
  const meta = readJSON(join(src, 'package.json'))
  cpSync(src, join(modules, name), { recursive: true, filter: file => file !== join(src, 'node_modules') })
  for (const dependency of Object.keys(meta.dependencies ?? {})) copyPackage(dependency, src)
  for (const dependency of Object.keys(meta.optionalDependencies ?? {})) {
    if (native.has(dependency)) copyPackage(dependency, src)
  }
}

try {
  mkdirSync(component)
  for (const name of ['monkeyai-node','monkeyai-node-LICENSE']) copyFileSync(join(node, name), join(component, name))
  for (const name of ['sharp', '@neplex/vectorizer', 'undici']) copyPackage(name, provider)
  const problems = nativeModuleProblems(modules, { os: 'linux', arch })
  if (problems.length) throw new Error(problems.join('\n'))

  const common = { absWorkingDir: root, metafile: true, bundle: true, platform: 'node', format: 'cjs', target: 'node24', external: ['sharp','@neplex/vectorizer','undici','bufferutil','utf-8-validate'], legalComments: 'linked' }
  const design = await build({ ...common, entryPoints: [createRequire(join(provider, 'package.json')).resolve('@monkeyai/design-provider')], outfile: join(component, 'design.cjs') })
  const probe = await build({ ...common, stdin: { contents: "import { createImageOperations } from './operations.ts'; createImageOperations()({type:'probe'}).then(result => process.stdout.write(JSON.stringify(result)))", resolveDir: join(root, 'apps/desktop/src/image-worker') }, outfile: join(component, 'image-probe.cjs') })

  const expert = join(component, 'design-expert')
  mkdirSync(expert)
  const original = join(root, 'packages/design-expert')
  const bundle = readJSON(join(original, 'bundle.json'))
  bundle.requires.host_tools = IMAGE_CANVAS
  const manifest = readJSON(join(original, 'expert.json'))
  manifest.skills = []
  manifest.rules = []
  manifest.description = '使用当前设备的图片模型生成、编辑整图并保存到画布。'
  manifest.description_i18n = { 'zh-CN': manifest.description, 'en-US': 'Generate and edit flat images on this device and save them on the canvas.' }
  manifest.tags = ['design','canvas','image']
  writeFileSync(join(expert, 'bundle.json'), JSON.stringify(bundle, null, 2) + '\n')
  writeFileSync(join(expert, 'expert.json'), JSON.stringify(manifest, null, 2) + '\n')
  copyFileSync(join(provider, 'image-expert.md'), join(expert, manifest.prompt_file))
  // 每个文件的摘要同时标识内嵌内容和磁盘缓存，重复资源只嵌入一次。
  const files = Object.create(null)
  const notices = bundledNpmNotices(root, [design.metafile, probe.metafile])
  const blobs = join(output, 'design')
  mkdirSync(blobs)
  for (const relative of readdirSync(component, { recursive: true }).sort()) {
    const path = join(component, relative)
    const name = relative.split(sep).join('/')
    const info = lstatSync(path)
    if (info.isDirectory()) {
      files[name] = null
      continue
    }
    if (!info.isFile()) throw new Error('Unsupported design resource: ' + name)
    const data = readFileSync(path)
    const sha256 = createHash('sha256').update(data).digest('hex')
    files[name] = { sha256, size: data.length }
    const blob = join(blobs, sha256 + '.gz')
    if (!existsSync(blob)) writeFileSync(blob, gzipSync(data))
    if (/(?:^|[._-])(?:licen[cs]es?|copying|notices?|legal)(?:$|[._-])/i.test(basename(path))) {
      notices.push('\n--- design/' + name + ' ---\n' + data.toString('utf8'))
    }
  }
  writeFileSync(join(output, 'design-files.json'), JSON.stringify(files))
  writeFileSync(join(output, 'design-NOTICES.txt'), notices.join('\n'))
} finally {
  rmSync(stage, { recursive: true, force: true })
}

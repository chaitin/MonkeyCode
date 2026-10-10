/**
 * [INPUT]: 依赖原生模块源码、平台二进制头及本机或 Docker 编译环境。
 * [OUTPUT]: 提供原生模块准备、架构校验与各平台文件排除规则。
 * [POS]: 打包的原生依赖边界；构建前准备目标模块，构建后核验随包文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const scripts = dirname(fileURLToPath(import.meta.url))
// 完整镜像自带 C++/Python/Node headers，编译时无需临时 apt install。
const defaultImage = 'public.ecr.aws/docker/library/node:24-bullseye'
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex')

export function binaryMatchesTarget(file, { os, arch }) {
  try {
    const data = readFileSync(file)
    if (data.length < 64) return false
    if (os === 'linux') return data.toString('hex', 0, 6) === '7f454c460201' && data.readUInt16LE(18) === { x64: 62, arm64: 183 }[arch]
    if (os === 'win') {
      const offset = data.readUInt32LE(60)
      return data.toString('ascii', 0, 2) === 'MZ' && data.toString('hex', offset, offset + 4) === '50450000' && data.readUInt16LE(offset + 4) === { x64: 0x8664, arm64: 0xaa64 }[arch]
    }
    if (os === 'mac') {
      const cpu = { x64: 0x01000007, arm64: 0x0100000c }[arch]
      if (data.readUInt32LE(0) === 0xfeedfacf) return data.readUInt32LE(4) === cpu
      const magic = data.readUInt32BE(0)
      if (magic !== 0xcafebabe && magic !== 0xcafebabf) return false
      const stride = magic === 0xcafebabe ? 20 : 32
      const count = data.readUInt32BE(4)
      for (let i = 0; i < count; i++) if (data.readUInt32BE(8 + i * stride) === cpu) return true
    }
  } catch {}
  return false
}

function nativeFiles(os) {
  if (os === 'mac') return ['pty.node', 'spawn-helper']
  if (os === 'win') return ['pty.node', 'conpty.node', 'conpty_console_list.node', 'conpty/conpty.dll', 'conpty/OpenConsole.exe', 'winpty.dll', 'winpty-agent.exe']
  return ['pty.node']
}

export function prepareNative({ root, os, arch, cacheRoot = join(root, '.cache/package-native'), forceBuild = false, run = execFileSync }) {
  const target = { os, arch }
  const appRequire = createRequire(join(root, 'apps/desktop/package.json'))
  const ptyRoot = dirname(appRequire.resolve('node-pty/package.json'))
  const ptyRequire = createRequire(join(ptyRoot, 'package.json'))
  const addonRoot = dirname(ptyRequire.resolve('node-addon-api/package.json'))
  const electronVersion = JSON.parse(readFileSync(appRequire.resolve('electron/package.json'), 'utf8')).version
  const key = createHash('sha256').update([os, arch, electronVersion].join(':'))
  for (const file of [join(ptyRoot, 'package.json'), join(ptyRoot, 'binding.gyp'), join(ptyRoot, 'src/unix/pty.cc'), join(addonRoot, 'package.json')]) key.update(readFileSync(file))
  const fingerprint = key.digest('hex')
  const cache = join(cacheRoot, `${os}-${arch}`, fingerprint.slice(0, 20))
  const platform = { mac: 'darwin', win: 'win32', linux: 'linux' }[os]
  const destination = join(ptyRoot, 'prebuilds', `${platform}-${arch}`)
  const files = nativeFiles(os)
  const valid = directory => files.every(file => binaryMatchesTarget(join(directory, file), target))
  const copy = (from, to) => {
    for (const file of files) {
      const dest = join(to, file)
      mkdirSync(dirname(dest), { recursive: true })
      copyFileSync(join(from, file), dest)
      chmodSync(dest, statSync(dest).mode | 0o111)
    }
  }
  const save = source => {
    mkdirSync(cache, { recursive: true })
    copy(source, cache)
    writeFileSync(join(cache, 'manifest.json'), JSON.stringify({ fingerprint, files: Object.fromEntries(files.map(file => [file, sha256(join(cache, file))])) }, null, 2))
  }
  const install = () => {
    copy(cache, destination)
    writeFileSync(join(destination, '.monkeyai-build.json'), JSON.stringify({ fingerprint }))
  }
  let cacheValid = false
  try {
    const manifest = JSON.parse(readFileSync(join(cache, 'manifest.json'), 'utf8'))
    cacheValid = manifest.fingerprint === fingerprint && valid(cache) && files.every(file => manifest.files[file] === sha256(join(cache, file)))
  } catch {}
  if (!forceBuild && cacheValid) {
    install()
    console.log(`[package] 终端模块：复用 ${os}-${arch} 缓存`)
    return destination
  }
  if (!forceBuild) {
    for (const candidate of [destination, join(ptyRoot, 'build/Release')]) {
      const marker = join(candidate, '.monkeyai-build.json')
      if (existsSync(marker)) {
        try { if (JSON.parse(readFileSync(marker, 'utf8')).fingerprint !== fingerprint) continue } catch { continue }
      }
      if (!valid(candidate)) continue
      save(candidate)
      install()
      console.log(`[package] 终端模块：已校验并缓存 ${os}-${arch}`)
      return destination
    }
  }
  if (os !== 'linux') throw new Error(`缺少 ${os}-${arch} 的 node-pty 原生模块，请重新安装依赖或在目标系统构建。`)
  try { run('docker', ['info', '--format', '{{.OSType}}'], { stdio: 'pipe', timeout: 15000 }) } catch {
    throw new Error('首次准备 Linux 终端模块需要 Docker。请启动 Docker Desktop 或 OrbStack 后重试；之后会复用本地缓存。')
  }
  console.log(`[package] 终端模块：首次编译 linux-${arch}（Docker 镜像和编译结果都会缓存）`)
  const work = mkdtempSync(join(tmpdir(), 'monkeyai-native-'))
  try {
    const buildRoot = join(work, 'node-pty')
    mkdirSync(buildRoot)
    for (const name of ['package.json', 'binding.gyp', 'src', 'lib']) cpSync(join(ptyRoot, name), join(buildRoot, name), { recursive: true })
    cpSync(addonRoot, join(buildRoot, 'node_modules/node-addon-api'), { recursive: true, filter: source => !source.slice(addonRoot.length).split(/[\\/]/).includes('node_modules') })
    copyFileSync(join(scripts, 'package-native-build.cjs'), join(work, 'build.cjs'))
    copyFileSync(join(scripts, 'package-native-smoke.cjs'), join(work, 'smoke.cjs'))
    run('docker', ['run', '--rm', '--platform', arch === 'x64' ? 'linux/amd64' : 'linux/arm64', '--mount', `type=bind,source=${work},target=/work`, '-w', '/work/node-pty', process.env.MONKEYAI_NATIVE_BUILD_IMAGE || defaultImage, 'node', '/work/build.cjs', arch], { stdio: 'inherit' })
    const release = join(buildRoot, 'build/Release')
    if (!valid(release)) throw new Error(`编译出的 node-pty 架构不匹配：linux-${arch}`)
    save(release)
    install()
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  return destination
}

// sharp、@neplex/vectorizer 的原生模块在按平台拆开的可选依赖里；pnpm-workspace.yaml 的 supportedArchitectures
// 让所有目标平台的都装上，打包时每个平台只留自己那份。vectorizer 的包名带 libc/工具链后缀，Linux 只发 glibc。
const vectorizerTarget = { mac: '', win: '-msvc', linux: '-gnu' }

/** electron-builder 每个平台 files 里对 sharp / vectorizer 的排除项；否定 extglob 之外的包（含 @img/colour）照常打进去 */
export function nativeModulePatterns(os) {
  const platform = { mac: 'darwin', win: 'win32', linux: 'linux' }[os]
  if (!platform) throw new Error(`未知平台：${os}`)
  // Windows 的 libvips 直接放在 @img/sharp-win32-* 里，没有单独的 libvips 包
  const sharp = os === 'win' ? `${platform}-\${arch}` : `${platform}-\${arch}|libvips-${platform}-\${arch}`
  return [`!node_modules/@img/sharp-!(${sharp})/**/*`, `!node_modules/@neplex/vectorizer-!(${platform}-\${arch}${vectorizerTarget[os]})/**/*`]
}

/** 打好的 app.asar.unpacked/node_modules 里 sharp、vectorizer 的问题列表；空数组表示目标平台能加载 */
export function nativeModuleProblems(modules, target) {
  const platform = { mac: 'darwin', win: 'win32', linux: 'linux' }[target.os]
  const id = `${platform}-${target.arch}`
  const problems = []
  const expect = (file, label) => {
    if (!file || !existsSync(file)) problems.push(`缺少 ${label}`)
    else if (!binaryMatchesTarget(file, target)) problems.push(`${label} 不是 ${target.os}-${target.arch} 的二进制：${file}`)
  }
  const sharpLib = join(modules, '@img', `sharp-${id}`, 'lib')
  const sharpAddon = existsSync(sharpLib) ? readdirSync(sharpLib).find(name => name.startsWith(`sharp-${id}`) && name.endsWith('.node')) : undefined
  expect(sharpAddon && join(sharpLib, sharpAddon), `@img/sharp-${id} 的原生模块`)
  if (target.os !== 'win') {
    const libvips = join(modules, '@img', `sharp-libvips-${id}`, 'lib')
    const library = existsSync(libvips) ? readdirSync(libvips).find(name => name.startsWith('libvips-cpp.')) : undefined
    expect(library && join(libvips, library), `@img/sharp-libvips-${id} 的 libvips`)
  }
  const vectorizer = `vectorizer-${id}${vectorizerTarget[target.os]}`
  expect(join(modules, '@neplex', vectorizer, `vectorizer.${id}${vectorizerTarget[target.os]}.node`), `@neplex/${vectorizer} 的原生模块`)
  for (const [scope, prefix] of [['@img', 'sharp-'], ['@neplex', 'vectorizer-']]) {
    const directory = join(modules, scope)
    if (!existsSync(directory)) continue
    const stray = readdirSync(directory).filter(name => name.startsWith(prefix) && name !== `sharp-${id}` && name !== `sharp-libvips-${id}` && name !== vectorizer)
    if (stray.length) problems.push(`混入其它平台的原生模块：${stray.map(name => `${scope}/${name}`).join(', ')}`)
  }
  return problems
}

/** electron-builder 每个平台 files 里的排除项：electron-builder 对 node_modules 只采纳排除模式，
 *  所以先去掉其它平台的 node-pty 预编译，再去掉本平台其它架构的；目录名用 Node 的 platform-arch */
export function prebuildFilePatterns(os) {
  const platforms = { mac: 'darwin', win: 'win32', linux: 'linux' }
  const platform = platforms[os]
  if (!platform) throw new Error(`未知平台：${os}`)
  const others = Object.values(platforms).filter(name => name !== platform).join(',')
  return [`!node_modules/node-pty/prebuilds/{${others}}-*/**/*`, `!node_modules/node-pty/prebuilds/${platform}-!(\${arch})/**/*`]
}

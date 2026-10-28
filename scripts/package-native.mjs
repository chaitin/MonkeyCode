/**
 * [INPUT]: 依赖平台二进制头与打好的 app.asar.unpacked/node_modules。
 * [OUTPUT]: 提供二进制架构判断、sharp/vectorizer 的各平台文件排除规则与随包核验。
 * [POS]: 打包的原生依赖边界；构建后核验随包文件，不编译原生模块。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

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

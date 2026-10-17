/**
 * [INPUT]: 依赖 Node 参数解析与构建环境变量，无第三方依赖。
 * [OUTPUT]: 统一现代/Win7 的目标路径与命名，提供凭据隔离、更新地址和发行环境校验。
 * [POS]: 预检与打包共用的配置规则；可在安装依赖之前执行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { parseArgs } from 'node:util'
import { join } from 'node:path'
import { signingPlatform } from './win-sign.mjs'

export const desktopDirectory = (project, target = {}) => join(project, target.flavor === 'win7' ? 'apps/desktop-win7' : 'apps/desktop')
export const artifactPlatform = target => target.flavor === 'win7' ? 'win7' : target.os
export const updateBase = (env, target) => target.flavor === 'win7' ? env.MONKEYAI_WIN7_UPDATE_BASE_URL : env.MONKEYAI_UPDATE_BASE_URL

export function packageEnvironment(environment = process.env) {
  const env = { ...environment }
  // CI 缺失的 Secret 会变成空串；electron-builder 会把空 CSC_LINK 当成文件路径。
  for (const key of ['CSC_LINK', 'CSC_INSTALLER_LINK']) {
    if (env[key]?.trim() === '') delete env[key]
  }
  return env
}

/** 签名与公证凭据（含签名平台令牌）只有 electron-builder 需要；go、cargo、vite、esbuild 这些构建子进程拿不到它们 */
export const SIGNING_ENVIRONMENT = /^(CSC_|WIN_CSC_|APPLE_|WIN_SIGN_)/

export function buildEnvironment(environment = process.env) {
  return Object.fromEntries(Object.entries(packageEnvironment(environment)).filter(([key]) => !SIGNING_ENVIRONMENT.test(key)))
}

export function unsignedEnvironment(environment = process.env) {
  return { ...buildEnvironment(environment), CSC_IDENTITY_AUTO_DISCOVERY: 'false' }
}

export function parsePackageArgs(args, host = process) {
  const { values } = parseArgs({ args, options: {
    linux: { type: 'boolean', short: 'l' },
    mac: { type: 'boolean', short: 'm' },
    win: { type: 'boolean', short: 'w' },
    win7: { type: 'boolean' },
    x64: { type: 'boolean' },
    arm64: { type: 'boolean' },
    dir: { type: 'boolean' },
    unsigned: { type: 'boolean' },
    'no-update': { type: 'boolean' },
    // Windows 产物形态覆盖：默认走 electron-builder.yml 的 nsis；Linux 上交叉打包可给 zip（不需要 wine）
    'win-target': { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  } })
  const platforms = ['linux', 'mac', 'win'].filter(name => values[name])
  const architectures = ['x64', 'arm64'].filter(name => values[name])
  if (platforms.length > 1 || architectures.length > 1) throw new Error('一次指定一个平台和架构，例如 pnpm package -l --x64。')
  if (values.win7 && ((platforms.length && platforms[0] !== 'win') || values.arm64)) throw new Error('--win7 只支持 Windows x64。')
  const os = values.win7 ? 'win' : platforms[0] ?? { darwin: 'mac', win32: 'win', linux: 'linux' }[host.platform]
  const arch = values.win7 ? 'x64' : architectures[0] ?? host.arch
  if (!os || !['x64', 'arm64'].includes(arch)) throw new Error(`不支持的打包目标：${os}-${arch}`)
  let winTarget
  if (values['win-target'] !== undefined) {
    if (os !== 'win') throw new Error('--win-target 只对 Windows 目标有效。')
    const allowed = ['nsis', 'zip', 'portable', 'msi', 'squirrel']
    const list = values['win-target'].split(',').map(value => value.trim()).filter(Boolean)
    if (!list.length || list.some(value => !allowed.includes(value))) throw new Error(`--win-target 只支持 ${allowed.join('、')}（逗号分隔可多个）。`)
    winTarget = list.join(',')
  }
  if (values.win7 && winTarget && winTarget !== 'nsis') throw new Error('--win7 安装包只支持带前置检查的 NSIS；目录验证请用 --dir。')
  return { os, arch, dir: Boolean(values.dir), noUpdate: Boolean(values['no-update']), help: Boolean(values.help), ...(values.win7 ? { flavor: 'win7' } : {}), ...(values.unsigned ? { unsigned: true } : {}), ...(winTarget ? { winTarget } : {}) }
}

// 没有更新源的安装包会带上 electron-builder.yml 里的占位地址，装上后永远收不到更新，
// 而这件事要等用户装完才看得出来。所以除了本地试装，打包一开始就要求把更新根目录交出来。
export function resolveUpdateFeed(base, target) {
  // CI 里未配置的仓库变量会变成空串，跟没写一样，不能当成配置过。
  const configured = base?.trim()
  if (configured) return updateFeedUrl(configured, target)
  if (!target.dir && !target.noUpdate && target.flavor === 'win7') throw new Error('未设置 MONKEYAI_WIN7_UPDATE_BASE_URL；兼容版禁止使用现代更新源。')
  if (!target.dir && !target.noUpdate) throw new Error('未设置 MONKEYAI_UPDATE_BASE_URL，安装包只会带占位更新地址，装上之后永远收不到更新。\n发布请指定更新根目录：MONKEYAI_UPDATE_BASE_URL=https://updates.example.com pnpm package…\n确实只是本地试装，用 --no-update 或 --dir。')
  console.log(`[package] 未设置 ${target.flavor === 'win7' ? 'MONKEYAI_WIN7_UPDATE_BASE_URL' : 'MONKEYAI_UPDATE_BASE_URL'}：产物带占位更新地址，只能本地试装，不能分发`)
  return undefined
}

export function updateFeedUrl(base, target) {
  const { arch } = target
  if (!base) return undefined
  const url = new URL(base)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) || url.username || url.password || url.search || url.hash) {
    throw new Error('MONKEYAI_UPDATE_BASE_URL 应为不含凭据、查询参数的 HTTPS 根目录；本机测试可用 http://127.0.0.1。')
  }
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/${artifactPlatform(target)}/${arch}/`
  return url.href
}

/**
 * 未签名产物在文件名里带 -unsigned，避免和正式签名包混在一起被误发。
 * electron-builder 的 artifactName 模板、校验清单与更新索引都从这里取，三处不能各写一套。
 * 返回值里的 ${...} 是 electron-builder 自己的占位符，原样传递。
 */
export function artifactNameTemplate(target) {
  if (target.flavor === 'win7') return `MonkeyAI-\${version}-win7-\${arch}${target.unsigned ? '-unsigned' : ''}.\${ext}`
  return `\${productName}-\${version}-\${os}-\${arch}${target.unsigned ? '-unsigned' : ''}.\${ext}`
}

/** 产物名前缀：版本/平台/架构别名（x86_64、amd64 等）历史产物也要认得，写校验清单和更新索引时用 */
export function artifactNamePrefixes(productName, version, target) {
  const aliases = target.arch === 'x64' ? ['x64', 'x86_64', 'amd64'] : ['arm64', 'aarch64']
  const suffix = target.unsigned ? '-unsigned' : ''
  return aliases.map(arch => `${target.flavor === 'win7' ? 'MonkeyAI' : productName}-${version}-${artifactPlatform(target)}-${arch}${suffix}.`)
}

/** CI 发行入口使用显式证书；本地打包仍可使用系统钥匙串。 */
export function validateReleaseEnvironment(environment, target) {
  if (target.dir || target.noUpdate) throw new Error('tag 发行不接受 --dir 或 --no-update；本地试装请使用 pnpm package。')
  const feed = resolveUpdateFeed(updateBase(environment, target), target)
  if (target.flavor === 'win7') win7Publisher(environment, !target.unsigned)
  if (target.unsigned) return feed
  if (target.os === 'mac' && !environment.CSC_LINK?.trim()) {
    throw new Error('macOS 发行需要配置 MAC_CSC_LINK；证书有密码时同时配置 MAC_CSC_KEY_PASSWORD。安装包必须使用正式 Developer ID 签名。')
  }
  // Windows 的签名由公司签名平台完成；只配一个变量 signingPlatform 自己会报错
  if (target.os === 'win' && !signingPlatform(environment)) {
    throw new Error('Windows 发行需要签名：配置 WIN_SIGN_SERVER 与 WIN_SIGN_TOKEN，签名由公司签名平台完成。')
  }
  return feed
}

/** 发布者必须是证书的完整 Subject；构建后还要逐个与真实签名精确比较。 */
export function win7Publisher(env = process.env, required = true) {
  const subject = env.MONKEYAI_WIN7_PUBLISHER?.trim()
  if (!subject && !required) return undefined
  if (!subject || !/(?:^|,)\s*CN\s*=/i.test(subject) || !/(?:^|,)\s*O\s*=/i.test(subject) || !/(?:^|,)\s*C\s*=/i.test(subject) || /[\r\n\0]/.test(subject)) throw new Error('MONKEYAI_WIN7_PUBLISHER 必须配置签名证书的完整 Subject（含 CN、O、C）；不能只填 CN。')
  return subject
}

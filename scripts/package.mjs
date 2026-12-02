/**
 * [INPUT]: 依赖安装配置、产物清单、独立 Node 校验、发行门禁和签名校验器。
 * [OUTPUT]: 提供打包与产物验证；Linux 同架构构建验证包内图片能力；--unsigned 禁用签名公证及凭据。
 * [POS]: 安装包构建执行层；先核验显式输入再清理输出，Win7 支持原生或交叉构建。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statfsSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildInfoProblems, collectBuildInfo, readPackagedBuildInfo, writeBuildInfo } from './build-info.mjs'
import { isMain } from './is-main.mjs'
import { binaryMatchesTarget, nativeModuleProblems } from './package-native.mjs'
import { nodeRuntimeProblems } from './node-runtime.mjs'
import { officePreviewBinaryPath } from './office-preview-server.mjs'
import { runtimeBinaryPath } from './runtime-go.mjs'
import { releaseNotesFile, stageUpdateFeed } from './update-feed.mjs'
import { artifactNameTemplate, buildEnvironment, packageEnvironment, parsePackageArgs, resolveUpdateFeed, unsignedEnvironment, desktopDirectory, artifactPlatform, artifactNamePrefixes } from './package-config.mjs'
import { electronBinary, verifyFuses } from './package-fuses.mjs'
import { verifyMacIcon } from './package-icons.mjs'
import { appContentsProblems, nodeWorkerFilesProblems } from './package-contents.mjs'
import { binDirectoryProblems, binFiles, goPrograms, programFile, resourcesProblems, RUNTIME_LICENSE_FILE } from './package-manifest.mjs'
import { assertReleaseGate } from './release-gate.mjs'
import { applyDesktop, writeBrandConstants, verifyProfile } from './oem.mjs'
import ota from './ota-source.cjs'
import { requireCleanOemWorktree } from './oem-worktree.mjs'
import { updateFeedUrl } from './package-config.mjs'
import { runtimeInstallerConfig } from './runtime-installer-config.mjs'
import { goToolchainProblems } from './toolchains.mjs'
import { inspectSignature, parseDn, signatureProblems, signingPlatform } from './win-sign.mjs'

import { inspectRuntimeWinpty } from './native-win7.mjs'
import { verifyWin7Package } from './verify-win7-package.mjs'
import { inspectWin7Office, officeOutput } from './office-win7.mjs'
import { inspectWin7Ripgrep, ripgrepOutput } from './ripgrep-win7.mjs'

export { packageEnvironment, parsePackageArgs, resolveUpdateFeed } from './package-config.mjs'

const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const { load: loadYaml } = require('js-yaml')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export function packageCommands(project, target, feedUrl, notesFile, publisherName, oemConfig) {
  const signingArgs = target.unsigned
    ? ['--config.forceCodeSigning=false', ...(target.os === 'mac' ? ['--config.mac.identity=null', '--config.mac.notarize=false', '--config.dmg.sign=false'] : []), ...(target.os === 'win' ? ['--config.win.signExecutable=false'] : [])]
    : target.os === 'mac' && !target.dir ? ['--config.forceCodeSigning=true', '--config.mac.type=distribution'] : []
  // 未签名时覆盖 electron-builder.yml 的产物名，加上 -unsigned；签名走 yml 里的默认名
  const template = artifactNameTemplate(target)
  const nameArgs = target.unsigned ? ['--config.artifactName=' + (target.macBundleName ? template.replace('${productName}', 'MonkeyAI') : template)] : []
  const desktop = desktopDirectory(project, target)
  const legacy = target.flavor === 'win7'
  const publisherArgs = legacy && publisherName ? [`--config.win.signtoolOptions.publisherName=${publisherName}`] : []
  const builds = legacy ? [
    { label: '编译 agent 与 runtime', cwd: project, args: [join(project, 'scripts/go-win7.mjs')] },
    { label: '编译 office 预览服务', cwd: project, args: [join(project, 'scripts/office-win7.mjs')] },
  ] : [
    { label: '编译 agent', cwd: project, args: [join(project, 'scripts/engine.mjs'), '--os', target.os, '--arch', target.arch] },
    { label: '编译 runtime', cwd: project, args: [join(project, 'scripts/runtime-go.mjs'), '--os', target.os, '--arch', target.arch] },
    { label: '编译 office 预览服务', cwd: project, args: [join(project, 'scripts/office-preview-server.mjs'), '--os', target.os, '--arch', target.arch] },
    { label: '编译浏览器连接', cwd: project, args: [join(project, 'scripts/browser-native-host.mjs'), '--os', target.os, '--arch', target.arch] },
    ...(target.os === 'linux' ? [{ label: '准备独立 Node', cwd: project, args: [join(project, 'scripts/node-runtime.mjs'), '--arch', target.arch] }] : []),
    // DPAPI 是 Windows 的接口，只有 Windows 包里有这个程序，命令也只在这个目标里排
    ...(target.os === 'win' ? [{ label: '编译 DPAPI 解密程序', cwd: project, args: [join(project, 'scripts/dpapi.mjs'), '--os', target.os, '--arch', target.arch] }] : []),
    { label: '构建浏览器扩展', cwd: join(project, 'apps/browser-extension'), args: ['--run', 'build'] },
  ]
  return [...builds,
    { label: '构建前端', cwd: join(project, 'apps/web'), args: ['--run', legacy ? 'build:win7' : 'build'] },
    { label: '检查 desktop 类型', cwd: desktop, args: ['--run', 'typecheck'] },
    { label: '构建 desktop', cwd: desktop, args: ['--run', 'build'] },
    { label: '生成安装包', cwd: desktop, args: [join(desktop, 'node_modules/electron-builder/cli.js'), `--${target.os}`, `--${target.arch}`, ...(target.dir ? ['--dir'] : []), ...(target.os === 'win' && target.winTarget ? [`--config.win.target=${target.winTarget}`] : []), ...(oemConfig ? [`--config=${oemConfig}`] : []), ...signingArgs, ...nameArgs, ...publisherArgs, ...(feedUrl ? ['--config.publish.provider=generic', `--config.publish.url=${feedUrl}`] : []), ...(notesFile ? [`--config.releaseInfo.releaseNotesFile=${notesFile}`] : []), '--publish', 'never'] },
  ]
}

/** 一次打包要写解包目录、安装包、更新目录和 fpm 的临时文件，写到一半空间用完只会在 ar 这类工具里留下一句 exit code 1；开工前就把空间要够 */
export const MINIMUM_FREE_BYTES = 4 * 1024 ** 3

export function freeDiskBytes(path) {
  const stats = statfsSync(path)
  return Number(stats.bavail) * Number(stats.bsize)
}

const gib = bytes => `${(bytes / 1024 ** 3).toFixed(1)} GiB`


/**
 * 解析并生成 OEM 注入产物。
 *
 * 只有设置了 MONKEYAI_OEM_PROFILE 时才走 profile：默认路径完全不碰 oem/，
 * 保证现网打包（包括发行 tag）与接入前逐字节一致。
 */
export async function resolveOem(project, target) {
  const brand = process.env.MONKEYAI_OEM_PROFILE?.trim()
  if (!brand) return null
  requireCleanOemWorktree(project)
  const { problems, warnings, data } = await verifyProfile(brand, { strict: true })
  for (const warning of warnings) console.warn(`[package] OEM 警告：${warning}`)
  if (problems.length) throw new Error(`OEM profile 校验失败：\n  ${problems.join('\n  ')}`)
  mkdirSync(join(project, 'oem/generated', brand), { recursive: true })
  writeBrandConstants(brand, data)
  // win7 用独立的 electron-builder.yml 与 installer.nsh，必须按 flavor 生成对应的那份。
  const result = await applyDesktop(brand, data, { os: target.os, flavor: target.flavor === 'win7' ? 'win7' : 'modern' })
  if (target.os === 'mac' && !result.hasIcns) throw new Error('macOS 目标需要 iconutil 生成 .icns；请在 macOS 上打包，或先在本机生成 icons/icon-mac.icns')
  console.log(`[package] OEM：${brand}（${data.names.zh} / ${data.names.en}）`)
  return { brand, ...result }
}

export function verifyDiskSpace(project, minimum = MINIMUM_FREE_BYTES, free = freeDiskBytes) {
  const available = free(join(project, 'apps/desktop'))
  if (available < minimum) throw new Error(`磁盘可用空间只剩 ${gib(available)}，打包至少需要 ${gib(minimum)}。先清理空间再重试，否则会在写安装包的途中失败。`)
  console.log(`[package] 磁盘可用空间 ${gib(available)}`)
  return available
}

/**
 * electron-builder 的环境：完整凭据。Windows 目标再把 WIN_CSC_LINK 置空：electron-builder 找不到 WIN_CSC_LINK 时会退回 CSC_LINK，
 * 把 macOS 的证书文件当成 Windows 证书去导入；Windows 只经签名平台签名，证书文件不再是一条路。
 */
export function installerEnvironment(target, environment = process.env) {
  if (target.unsigned) return unsignedEnvironment(environment)
  const env = packageEnvironment(environment)
  return target.os === 'win' ? { ...env, WIN_CSC_LINK: '' } : env
}

/** 两版 Windows 共用现代宿主的 publisherName；写入各自的 app-update.yml。 */
export function windowsPublisherName(project) {
  const config = loadYaml(readFileSync(join(project, 'apps/desktop/electron-builder.yml'), 'utf8'))
  const name = config?.win?.signtoolOptions?.publisherName
  if (name === undefined || name === null) return undefined
  if (typeof name !== 'string' || !name.trim()) throw new Error('win.signtoolOptions.publisherName 要写成一个字符串：证书主题的 CN，或 "CN=…, O=…, C=…" 形式的子集。')
  return name.trim()
}

/** Windows 包签不签、怎么签，在编译任何东西之前定下来：发行包必须签且必须有 publisherName，等编完十分钟再失败太浪费 */
export function windowsSigningPlan(target, { release, env = process.env, publisherName }) {
  if (target.os !== 'win' || target.unsigned) return { sign: false }
  const platform = signingPlatform(env)
  if (release && !platform) throw new Error('Windows 发行包必须签名：配置 WIN_SIGN_SERVER 与 WIN_SIGN_TOKEN（公司签名平台）。只是本地试装请用 --no-update 或 --dir。')
  if ((release || target.flavor === 'win7' && platform) && !publisherName) throw new Error('apps/desktop/electron-builder.yml 的 win.signtoolOptions.publisherName 还没填。它写进 app-update.yml，装上的应用据此核对每次更新包的签名者，必须等于证书主题的 CN；用 node scripts/win-sign.mjs inspect <平台签过的 exe> 读出来填。')
  return { sign: Boolean(platform), platform, publisherName, release: Boolean(release) }
}

/** 必须带签名的 Windows 产物：主程序、Resources/bin 的随包程序、安装包。卸载程序和 elevate.exe 封在安装包里，装机后才看得到 */
export function windowsSignedFiles(project, target, output = join(desktopDirectory(project, target), 'dist')) {
  const { productName, version } = JSON.parse(readFileSync(join(desktopDirectory(project, target), 'package.json'), 'utf8'))
  const name = productName ?? 'MonkeyAI'
  const resources = dirname(webPayloadDir(output, target, name))
  return [
    join(dirname(resources), `${name}.exe`),
    ...binFiles('win', target.flavor).filter(file => file.endsWith('.exe')).map(file => join(resources, 'bin', file)),
    ...(target.dir ? [] : [join(output, `${target.flavor === 'win7' ? 'MonkeyAI' : name}-${version}-${artifactPlatform(target)}-${target.arch}.exe`)]),
  ]
}

/**
 * 签过的 Windows 产物逐个读回：都要有签名、签名者与 publisherName 一致，app-update.yml 带的也是同一个名字。
 * 发行包还要求签名带时间戳：没有时间戳的签名在证书过期那天一起失效，已经发出去的安装包会被系统当成无效签名。
 */
export function verifyWindowsSignatures(project, target, plan, { output = join(desktopDirectory(project, target), 'dist'), inspect = inspectSignature, env = process.env } = {}) {
  if (!plan.sign) return
  const files = windowsSignedFiles(project, target, output)
  const { problems, warnings, signers } = signatureProblems(files, { publisherName: plan.publisherName, inspect, root: project })
  if (plan.release && warnings.length && env.WIN_SIGN_ALLOW_UNTIMESTAMPED !== '1') {
    problems.push(...warnings, '发行包的签名必须带时间戳；让签名平台开时间戳，或确认后果后设 WIN_SIGN_ALLOW_UNTIMESTAMPED=1 放行')
    warnings.length = 0
  }
  if (plan.publisherName) {
    const { productName } = JSON.parse(readFileSync(join(desktopDirectory(project, target), 'package.json'), 'utf8'))
    const updateConfig = join(dirname(webPayloadDir(output, target, productName ?? 'MonkeyAI')), 'app-update.yml')
    const configured = existsSync(updateConfig) ? loadYaml(readFileSync(updateConfig, 'utf8'))?.publisherName : undefined
    const names = Array.isArray(configured) ? configured : configured === undefined ? [] : [configured]
    if (!names.includes(plan.publisherName)) problems.push(`app-update.yml 的 publisherName 是 ${JSON.stringify(configured)}，不是「${plan.publisherName}」；装上后 electron-updater 核对更新包签名者用的就是它`)
  }
  for (const warning of warnings) console.warn(`[package] 提醒：${warning}`)
  if (problems.length) throw new Error(`Windows 签名核对失败：\n  ${problems.join('\n  ')}`)
  console.log(`[package] Windows 签名核对通过：${files.length} 个文件，签名者 ${signers.join(' | ')}`)
  // 第一次接平台时还没有 publisherName：把该填的 CN 直接打出来，省得再去别处读证书
  const cn = signers.length === 1 ? parseDn(signers[0]).get('CN') : undefined
  if (!plan.publisherName && cn) console.log(`[package] 提示：把 apps/desktop/electron-builder.yml 的 win.signtoolOptions.publisherName 填成「${cn}」，装上的应用才会核对更新包的签名者`)
}

/** 目标平台的 bin 源目录；随包程序和字体映射都编到这里，再由 extraResources 按清单复制进 Resources/bin */
export function binaryDirectory(project, target) {
  return join(desktopDirectory(project, target), 'resources/bin', `${target.os}-${target.arch}`)
}

/** 每次打包都从空目录开始：bin 目录会跨分支累积旧构建，web 与扩展的 dist 会留下改名前的文件 */
export const BUILD_INPUTS = ['apps/web/dist', 'apps/browser-extension/dist', 'apps/desktop/out']

export function buildInputDirectories(project, target) {
  const inputs = target.flavor === 'win7' ? ['apps/web/dist-win7', 'apps/desktop-win7/out', 'apps/desktop-win7/resources/build', 'apps/desktop-win7/resources/licenses'] : BUILD_INPUTS
  return [binaryDirectory(project, target), ...inputs.map(path => join(project, path))]
}

/** 显式输入必须有效；默认缓存匹配源码时复用，失效时重新构建。 */
export function verifyWin7BuildInputs(project, target, { platform = process.platform, env = process.env } = {}) {
  if (target.flavor !== 'win7') return {}
  const resolved = {}
  const inputs = [
    { name: 'ripgrep', variable: 'MONKEYAI_WIN7_RIPGREP_DIR', directory: env.MONKEYAI_WIN7_RIPGREP_DIR || (project === root ? ripgrepOutput : join(project, '.cache/ripgrep-win7/output')), inspect: directory => inspectWin7Ripgrep(directory) },
    { name: 'Office', variable: 'MONKEYAI_WIN7_OFFICE_DIR', directory: env.MONKEYAI_WIN7_OFFICE_DIR || officeOutput(project), inspect: directory => inspectWin7Office(project, directory) },
  ]
  for (const input of inputs) {
    const explicit = Boolean(env[input.variable])
    if (!explicit && !existsSync(input.directory)) continue
    if (!existsSync(input.directory)) throw new Error(`Win7 可在 ${platform} 组包，但缺少已验证的 ${input.name} 输入。提供独立目录并设置 ${input.variable}：${input.directory}`)
    const source = realpathSync(input.directory)
    for (const directory of buildInputDirectories(project, target).filter(existsSync)) {
      const delta = relative(realpathSync(directory), source)
      if (delta === '' || !isAbsolute(delta) && delta !== '..' && !delta.startsWith('..' + sep)) throw new Error(`${input.variable} 不能位于将被清理的构建输出中：${source}`)
    }
    try { input.inspect(source) } catch (error) { if (explicit) throw error; continue }
    resolved[input.variable] = source
  }
  return resolved
}

export function cleanBuildInputs(project, target) {
  const directories = buildInputDirectories(project, target)
  for (const directory of directories) rmSync(directory, { recursive: true, force: true })
  return directories
}

// 钥匙串按签名身份识别更新；发行包不能混入 ad-hoc、开发证书或其他团队签名的版本。
const MAC_RELEASE_REQUIREMENT = 'identifier "com.chaitin.monkeyai" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "8Z56KX83T3"'

export function verifyMacSigning(project, target, run = execFileSync) {
  if (target.os !== 'mac' || target.dir || target.unsigned) return
  const { productName } = JSON.parse(readFileSync(join(desktopDirectory(project, target), 'package.json'), 'utf8'))
  const app = electronBinary(join(desktopDirectory(project, target), 'dist'), target, productName)
  try {
    run('codesign', ['--verify', '--deep', '--strict', '-R', '=' + MAC_RELEASE_REQUIREMENT, app], { encoding: 'utf8', stdio: 'pipe' })
  } catch (error) {
    throw new Error(`macOS 安装包必须使用团队 8Z56KX83T3 的 Developer ID 签名，且应用标识为 com.chaitin.monkeyai。请检查签名证书；本地目录测试可使用 --dir。\n${String(error.stderr ?? error.message).trim()}`, { cause: error })
  }
  console.log('[package] macOS 发行签名身份核对通过')
}

/** 配置了公证凭据的发行包必须真的带着公证票据并通过 Gatekeeper 评估；只签名不公证的包装上会被拦下 */
export function verifyMacNotarization(project, target, env = process.env, run = (command, args) => spawnSync(command, args, { encoding: 'utf8' })) {
  if (target.os !== 'mac' || target.dir || target.unsigned) return false
  if (!env.APPLE_API_KEY?.trim() && !env.APPLE_ID?.trim()) {
    console.log('[package] 未配置公证凭据：安装包只签名未公证，Gatekeeper 会拦下它，不能对外分发')
    return false
  }
  const { productName } = JSON.parse(readFileSync(join(desktopDirectory(project, target), 'package.json'), 'utf8'))
  const app = electronBinary(join(desktopDirectory(project, target), 'dist'), target, productName)
  // stapler 验证票据；spctl 把评估结果写在 stderr，两条输出一起看
  for (const [command, args, pattern] of [
    ['xcrun', ['stapler', 'validate', app], /worked/i],
    ['spctl', ['--assess', '--type', 'execute', '--verbose=2', app], /Notarized Developer ID/],
  ]) {
    const result = run(command, args)
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
    if (result.status !== 0 || !pattern.test(output)) throw new Error(`macOS 安装包没有通过公证核对（${command} ${args[0]}）：\n${output.trim() || result.error?.message || ''}`)
  }
  console.log('[package] macOS 公证票据与 Gatekeeper 评估通过')
  return true
}

/** 产物里前端文件的位置；与 electron-builder.yml 的 extraResources（../web/dist → web）对应 */
export function webPayloadDir(output, target, productName = 'MonkeyAI') {
  if (target.os === 'mac') return join(electronBinary(output, target, productName), 'Contents/Resources/web')
  const unpacked = target.os === 'win'
    ? target.arch === 'arm64' ? 'win-arm64-unpacked' : 'win-unpacked'
    : target.arch === 'arm64' ? 'linux-arm64-unpacked' : 'linux-unpacked'
  return join(output, unpacked, 'resources/web')
}

export function verifyAppContents(project, target, output = join(desktopDirectory(project, target), 'dist')) {
  const { productName } = JSON.parse(readFileSync(join(desktopDirectory(project, target), 'package.json'), 'utf8'))
  const resources = dirname(webPayloadDir(output, target, productName ?? 'MonkeyAI'))
  const problems = appContentsProblems(resources)
  if (problems.length) throw new Error(`安装包的应用文件范围不正确：\n  ${problems.join('\n  ')}\n请检查各平台 files 的正向白名单；开发缓存不能随安装包分发。`)
  console.log('[package] 应用文件白名单核对通过')
}

/** Resources 顶层与 bin 必须和清单一致：多出来的文件就是别的分支或旧构建的残留，少了装上起不来 */
export function verifyResources(project, target, output = join(desktopDirectory(project, target), 'dist')) {
  const { productName } = JSON.parse(readFileSync(join(desktopDirectory(project, target), 'package.json'), 'utf8'))
  const resources = dirname(webPayloadDir(output, target, productName ?? 'MonkeyAI'))
  const problems = resourcesProblems(resources, target.os, target.flavor)
  if (problems.length) throw new Error(`安装包的 Resources 与产物清单不一致：\n  ${problems.join('\n  ')}\n清单在 scripts/package-manifest.mjs；新增资源要同时改清单和 electron-builder.yml。`)
  console.log('[package] Resources 与 bin 清单核对通过')
}

/** electron-builder 开工前，bin 源目录必须恰好是清单上的文件 */
export function verifyBinDirectory(project, target) {
  const problems = binDirectoryProblems(binaryDirectory(project, target), target.os, target.flavor)
  if (problems.length) throw new Error(`bin 目录与产物清单不一致：\n  ${problems.join('\n  ')}\n打包只接受本次构建产出的文件；清单在 scripts/package-manifest.mjs。`)
  console.log('[package] bin 目录与清单一致')
}

/** 随包的每个 Go 程序都必须由 go.mod 固定的工具链编出来（清单按平台取，Windows 多一个 DPAPI 解密程序）；旧二进制或别的机器编的会在这里被拦下 */
export function verifyGoToolchains(project, target, run) {
  const files = goPrograms(target.os, target.flavor).map(name => join(binaryDirectory(project, target), programFile(name, target.os)))
  const problems = goToolchainProblems(project, files, run, target)
  if (problems.length) throw new Error(`Go 二进制的编译器版本与固定的工具链不符：\n  ${problems.join('\n  ')}`)
  console.log('[package] Go 二进制的工具链核对通过')
}

/** 产物里的构建信息必须就是这次写进去的 */
export function verifyBuildInfo(project, target, expected, output = join(desktopDirectory(project, target), 'dist')) {
  const { productName } = JSON.parse(readFileSync(join(desktopDirectory(project, target), 'package.json'), 'utf8'))
  const resources = dirname(webPayloadDir(output, target, productName ?? 'MonkeyAI'))
  let actual
  try { actual = readPackagedBuildInfo(resources) } catch (error) { throw new Error(`读不到产物里的构建信息：${error.message}`) }
  const problems = buildInfoProblems(actual, expected)
  if (problems.length) throw new Error(`产物里的构建信息与本次构建不符：\n  ${problems.join('\n  ')}`)
  console.log(`[package] 构建信息核对通过：${String(actual.commit).slice(0, 12)}${actual.tag ? ` ${actual.tag}` : ''}，${actual.builder}`)
}

/** index.html 里引用的根路径资源；vite 的 base 是 '/'，app://monkeyai/ 同样按根解析 */
export function indexReferences(html) {
  return [...html.matchAll(/(?:src|href)\s*=\s*["'](\/[^"'>]*)["']/g)].map(match => match[1])
}

/** 前端产物缺失或不完整的问题列表；空数组表示应用能正常启动 */
export function webPayloadProblems(directory) {
  const index = join(directory, 'index.html')
  if (!existsSync(index)) return [`缺少 ${index}`]
  const references = indexReferences(readFileSync(index, 'utf8'))
  if (!references.length) return [`${index} 没有引用任何脚本或样式`]
  // 主进程按 decodeURIComponent 后的 pathname 找文件（web-security.ts），这里用同样的方式还原
  const decode = reference => { try { return decodeURIComponent(reference) } catch { return reference } }
  return references.filter(reference => !existsSync(join(directory, decode(reference)))).map(reference => `index.html 引用的 ${reference} 不在产物里`)
}

// 前端产物 apps/web/dist 由所有目标共用，而 vite build 会先清空它再拷 public/，最后才写 index.html 和 assets/。
// 同时打包多个平台时，另一个目标的 vite build 可能正好在 electron-builder 拷贝 extraResources 的途中清空这个目录，
// 拷进去的就只剩 public/ 下的文件。这样的包能通过签名、fuses 和公证，装上却是白屏：
// app://monkeyai/ 找不到 index.html，只在控制台留下一条 404。
export function verifyWebPayload(project, target, output = join(desktopDirectory(project, target), 'dist'), background) {
  const { productName } = JSON.parse(readFileSync(join(desktopDirectory(project, target), 'package.json'), 'utf8'))
  const web = webPayloadDir(output, target, productName ?? 'MonkeyAI')
  const problems = webPayloadProblems(web)
  if (background) {
    const packed = join(web, 'oem', basename(background))
    if (!existsSync(packed) || !readFileSync(packed).equals(readFileSync(background))) throw new Error('包内 OEM 背景缺失或内容不符：' + packed)
  }
  if (problems.length) throw new Error(`产物缺少前端文件，安装后会白屏：\n  ${problems.join('\n  ')}\n同时打包多个平台会互相清空 apps/web/dist，请逐个执行 pnpm package。`)
  console.log('[package] 前端产物核对通过')
}

/** PPTX 导出同时依赖 Web 同源引擎和主进程使用的设计专家脚本，两套资源都必须进入各平台安装包。 */
export function verifyPptxPayload(project, target, output = join(desktopDirectory(project, target), 'dist')) {
  const { productName } = JSON.parse(readFileSync(join(desktopDirectory(project, target), 'package.json'), 'utf8'))
  const resources = dirname(webPayloadDir(output, target, productName ?? 'MonkeyAI'))
  const required = [
    join(resources, 'web/pptx-export/dom-to-pptx.bundle.js'),
    join(resources, 'design-expert/skills/ppt-designer/assets/dom-to-pptx.bundle.js.gz'),
    join(resources, 'design-expert/skills/ppt-designer/scripts/editable_export_core.mjs'),
    join(resources, 'design-expert/skills/ppt-designer/scripts/native_chart.mjs'),
  ]
  const missing = required.filter(file => !existsSync(file))
  if (missing.length) throw new Error(`安装包缺少 PPTX 导出资源：\n  ${missing.join('\n  ')}`)
  console.log('[package] PPTX 导出资源核对通过')
}

/** Browser control must ship both halves, with matching extension identities. */
export function verifyBrowserPayload(project, target, output = join(desktopDirectory(project, target), 'dist')) {
  const { productName } = JSON.parse(readFileSync(join(desktopDirectory(project, target), 'package.json'), 'utf8'))
  const resources = dirname(webPayloadDir(output, target, productName ?? 'MonkeyAI'))
  const extension = join(resources, 'browser-extension')
  for (const name of ['manifest.json', 'worker.js', 'popup.js', 'popup.html', 'popup.css', 'icons/16.png', 'icons/48.png', 'icons/128.png']) if (!existsSync(join(extension, name))) throw new Error(`安装包缺少浏览器扩展文件：${name}`)
  const manifest = JSON.parse(readFileSync(join(extension, 'manifest.json'), 'utf8'))
  // 清单的名称走 Chrome i18n：声明了 default_locale 就必须带该语言的 messages.json，缺了 Chrome 拒绝加载整个扩展
  if (typeof manifest.default_locale !== 'string' || !existsSync(join(extension, '_locales', manifest.default_locale, 'messages.json'))) throw new Error('浏览器扩展缺少默认语言的 _locales 消息文件')
  if (manifest.manifest_version !== 3 || !manifest.key || !manifest.icons?.['128'] || !manifest.action?.default_icon || !manifest.permissions?.includes('nativeMessaging') || !manifest.permissions?.includes('debugger')) throw new Error('浏览器扩展清单不完整')
  const extensionId = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32).replace(/[0-9a-f]/g, c => String.fromCharCode(97 + parseInt(c, 16)))
  const executable = join(resources, 'bin', target.os === 'win' ? 'monkeyai-browser-host.exe' : 'monkeyai-browser-host')
  if (!binaryMatchesTarget(executable, target) || !readFileSync(executable).includes(Buffer.from(extensionId))) throw new Error('浏览器连接组件的平台、架构或扩展身份不匹配')
  if (readdirSync(join(resources, 'bin')).some(name => name.startsWith('monkeyai-browser-host-dev'))) throw new Error('发行包混入开发版浏览器连接组件')
  console.log('[package] 浏览器扩展与连接组件核对通过')
}

/** 桌面端拉起的是 Go 运行时：产物里必须带着目标平台的 monkeyai-runtime，否则装上后登录和会话都起不来 */
export function verifyRuntimePayload(project, target, output = join(desktopDirectory(project, target), 'dist')) {
  const { productName } = JSON.parse(readFileSync(join(desktopDirectory(project, target), 'package.json'), 'utf8'))
  const executable = join(dirname(webPayloadDir(output, target, productName ?? 'MonkeyAI')), 'bin', target.os === 'win' ? 'monkeyai-runtime.exe' : 'monkeyai-runtime')
  if (!binaryMatchesTarget(executable, target)) throw new Error(`安装包缺少目标平台的运行时二进制：${executable}`)
  const source = join(binaryDirectory(project, target), RUNTIME_LICENSE_FILE)
  const packed = join(dirname(executable), RUNTIME_LICENSE_FILE)
  if (!existsSync(source) || !existsSync(packed) || !readFileSync(source).length || !readFileSync(source).equals(readFileSync(packed))) throw new Error('安装包的 runtime 许可与构建输入不一致')
  console.log('[package] 运行时二进制与许可核对通过')
}

/** 普通 Windows 包也随 runtime 带 WinPTY：1809 一代系统没有可用的 ConPTY。构建输入与产物都按锁定摘要核对，签过名的 DLL 和 agent 按未签名载荷核对 */
export function verifyRuntimeWinptyPayload(project, target, output = join(desktopDirectory(project, target), 'dist'), { inspect = inspectRuntimeWinpty } = {}) {
  const { productName } = JSON.parse(readFileSync(join(desktopDirectory(project, target), 'package.json'), 'utf8'))
  const packed = join(dirname(webPayloadDir(output, target, productName ?? 'MonkeyAI')), 'bin/winpty')
  const source = join(binaryDirectory(project, target), 'winpty')
  for (const directory of [source, packed]) if (!existsSync(directory)) throw new Error(`缺少 runtime 的 WinPTY 资源目录：${directory}`)
  inspect(source)
  inspect(packed, { allowSigned: true })
  console.log('[package] runtime 的 WinPTY 资源核对通过')
}

/** 桌面端按需拉起的是 Rust 预览服务：产物里必须带着目标平台的 office-preview-server，否则 office 文件预览不可用 */
export function verifyOfficePreviewPayload(project, target, output = join(desktopDirectory(project, target), 'dist')) {
  const { productName } = JSON.parse(readFileSync(join(desktopDirectory(project, target), 'package.json'), 'utf8'))
  const executable = join(dirname(webPayloadDir(output, target, productName ?? 'MonkeyAI')), 'bin', target.os === 'win' ? 'office-preview-server.exe' : 'office-preview-server')
  if (!binaryMatchesTarget(executable, target)) throw new Error(`安装包缺少目标平台的 office 预览服务二进制：${executable}`)
  console.log('[package] office 预览服务核对通过')
}

/** 随包字体是可选资源：仓库不带字体，目录可以为空。源目录里放了字体文件时，
 *  它们必须进入安装包；没有字体文件（例如仅有 .gitkeep）时不作要求，避免打包失败。 */
export function verifyOfficePreviewFontsPayload(project, target, output = join(desktopDirectory(project, target), 'dist')) {
  const source = join(desktopDirectory(project, target), 'resources/fonts')
  const fonts = existsSync(source)
    ? readdirSync(source).filter(name => /\.(ttf|otf|ttc)$/i.test(name))
    : []
  if (!fonts.length) {
    console.log('[package] 随包字体目录为空，跳过核对')
    return
  }
  const { productName } = JSON.parse(readFileSync(join(desktopDirectory(project, target), 'package.json'), 'utf8'))
  const dir = join(dirname(webPayloadDir(output, target, productName ?? 'MonkeyAI')), 'fonts')
  const missing = fonts.filter(name => !existsSync(join(dir, name)))
  if (missing.length) throw new Error(`安装包缺少随包字体：\n  ${missing.join('\n  ')}`)
  console.log('[package] 随包字体核对通过')
}

/**
 * electron-builder 把 nsis.include 解析成绝对路径交给 makensis，文件里的
 * `!include "${__FILEDIR__}\..."` 再由 NSIS 按该文件的目录找相对文件。
 * 少一个 NSIS 只报一行 `!include: could not find:`，看不出整个目录是什么样；
 * 这里先按同样的规则核对一遍，失败时把目录内容一起打出来。
 *
 * 路径里的反斜杠是 NSIS 的跨平台写法（Windows 上必须用它，见 windows-installer.nsh），
 * 但本仓库的 CI 也能在 Linux 上跑这个检查，所以拼路径前先把分隔符归一化到当前平台。
 */
export function verifyInstallerIncludes(project, target) {
  if (target.os !== 'win') return
  const desktop = desktopDirectory(project, target)
  const config = loadYaml(readFileSync(join(desktop, 'electron-builder.yml'), 'utf8'))
  const include = config?.nsis?.include
  if (!include) return
  const file = resolve(desktop, include)
  if (!existsSync(file)) {
    throw new Error(`找不到 NSIS 扩展脚本 ${file}（electron-builder.yml 的 nsis.include 指向 ${include}）；${dirname(file)} 下现有：${readdirSync(dirname(file)).join('、') || '（空）'}`)
  }
  const referenced = [...readFileSync(file, 'utf8').matchAll(/!include "\$\{__FILEDIR__\}([\\/][^"]+)"/g)]
    .map(match => match[1].split(/[\\/]/).filter(Boolean).join(sep))
  // 只核对最后的文件，不做越界判断：扩展脚本本来就允许引用仓库里其它目录
  const missing = referenced.map(name => join(dirname(file), name)).filter(path => !existsSync(path))
  if (missing.length) {
    throw new Error(`NSIS 扩展脚本引用的文件不存在：\n  ${missing.join('\n  ')}\n${dirname(file)} 下现有：${readdirSync(dirname(file)).join('、') || '（空）'}`)
  }
}

// sharp、vectorizer 按平台拆成可选依赖，打错平台的包照样能签名、公证，装上后 runtime 一启动就崩。
export function verifyNativeModules(project, target, output = join(desktopDirectory(project, target), 'dist')) {
  const { productName } = JSON.parse(readFileSync(join(desktopDirectory(project, target), 'package.json'), 'utf8'))
  const modules = join(dirname(webPayloadDir(output, target, productName ?? 'MonkeyAI')), 'app.asar.unpacked/node_modules')
  if (target.flavor === 'win7') {
    // 兼容版不带 Node 原生模块：终端由 runtime 持有，WinPTY 在 bin/winpty 里由 runtime 加载
    const stray = existsSync(modules) ? readdirSync(modules) : []
    if (stray.length) throw new Error(`兼容版不应带 Node 原生模块：${stray.join('、')}`)
    return
  }
  const problems = nativeModuleProblems(modules, target)
  if (problems.length) throw new Error(`产物里的原生模块与目标平台不符，runtime 会启动失败：\n  ${problems.join('\n  ')}\n请确认 pnpm-workspace.yaml 的 supportedArchitectures 生效后重新 pnpm install。`)
  console.log('[package] 原生模块核对通过')
}

export function writePackageChecksums(project, target) {
  if (target.dir) return
  const pkg = JSON.parse(readFileSync(join(desktopDirectory(project, target), 'package.json'), 'utf8'))
  const output = join(desktopDirectory(project, target), 'dist')
  const prefixes = artifactNamePrefixes(pkg.productName, pkg.version, target)
  const files = readdirSync(output).filter(name => prefixes.some(prefix => name.startsWith(prefix)) && /\.(AppImage|deb|dmg|zip|exe)$/.test(name)).sort()
  if (!files.length) throw new Error(`未找到 ${target.os}-${target.arch} 安装包：${output}`)
  const lines = files.map(name => `${createHash('sha256').update(readFileSync(join(output, name))).digest('hex')}  ${name}`)
  writeFileSync(join(output, `SHA256SUMS-${artifactPlatform(target)}-${target.arch}.txt`), lines.join('\n') + '\n')
}

async function main() {
  const target = parsePackageArgs(process.argv.slice(2))
  if (target.help) {
    console.log('--win7：独立 Windows x64 兼容版，共用 MONKEYAI_UPDATE_BASE_URL，更新目录为 /win7/x64/；签名发布者复用现代 Windows 配置。')
    console.log('--unsigned：显式禁用签名与公证及其校验；仍执行发行版本、来源、更新地址和产物门禁。')
    console.log('用法：pnpm package [-l|--linux|-m|--mac|-w|--win] [--x64|--arm64] [--dir] [--no-update] [--win-target nsis|zip,…]\n默认当前系统和架构；Linux x64 可直接运行 pnpm package:linux。\nmacOS 安装包必须使用正式 Developer ID 签名；--dir 可用于本地目录测试。\n--win-target 覆盖 Windows 产物形态（默认按 electron-builder.yml 的 nsis）；Linux 上交叉打包可给 zip。\n更新根目录用 MONKEYAI_UPDATE_BASE_URL 指定；--no-update 才允许打出带占位更新地址的包。\n配置了更新根目录就是发行包：工作区必须干净，HEAD 必须打着与版本一致的 tag 且在 origin/main 上。\n产物位于 apps/desktop/dist；只打包，不发布。')
    return
  }
  if (target.os === 'mac' && process.platform !== 'darwin') throw new Error('macOS 安装包需要在 macOS 上构建。')
  const selected = ota.profileSource()
  // 可检查更新不等于正在发布更新；仅发行入口触发原有的签名和 tag 门禁。
  const releaseFeed = selected === undefined ? resolveUpdateFeed(process.env.MONKEYAI_UPDATE_BASE_URL, target) : undefined
  const feed = selected === undefined ? releaseFeed ?? updateFeedUrl(process.env.MONKEYAI_CLIENT_UPDATE_BASE_URL, target) : updateFeedUrl(selected, target)
  if (releaseFeed) runtimeInstallerConfig(process.env, { required: true })
  const win7Inputs = verifyWin7BuildInputs(root, target)
  console.log(`[package] 目标：${target.os}-${target.arch}`)
  verifyDiskSpace(root)
  const oem = await resolveOem(root, target)
  if (oem?.macBundleName) target.macBundleName = oem.macBundleName
  const release = selected === undefined ? Boolean(releaseFeed) : Boolean(feed && !target.dir && !target.noUpdate)
  const { version } = JSON.parse(readFileSync(join(desktopDirectory(root, target), 'package.json'), 'utf8'))
  if (release) {
    assertReleaseGate(root, version)
    console.log(`[package] 发行门禁通过：v${version}`)
  }
  const signing = windowsSigningPlan(target, { release, publisherName: windowsPublisherName(root) })
  if (target.os === 'win') {
    console.log(signing.sign
      ? `[package] Windows 签名：经签名平台 ${signing.platform.server}${signing.publisherName ? `，发布者 ${signing.publisherName}` : '（未配置 publisherName，更新包不带发布者名）'}`
      : '[package] 未配置签名平台：Windows 产物不签名，只能本地试装')
  }
  const notes = releaseNotesFile(root, process.env.MONKEYAI_RELEASE_NOTES, release)
  // OEM profile：格式化后的打包配置在 resolveOem 里生成，这里只取路径。
  const commands = packageCommands(root, target, feed, notes, signing.publisherName, oem?.configFile)
  if (target.flavor === 'win7' && !(win7Inputs.MONKEYAI_WIN7_RIPGREP_DIR && win7Inputs.MONKEYAI_WIN7_OFFICE_DIR)) {
    console.log('[package] 准备 Win7 Rust 工具链')
    execFileSync(process.execPath, [join(root, 'scripts/prepare-win7-rust.mjs')], { cwd: root, stdio: 'inherit', env: buildEnvironment() })
  }
  const cleaned = cleanBuildInputs(root, target)
  console.log(`[package] 已清空构建输入：${cleaned.map(directory => relative(root, directory)).join('、')}`)
  // 构建子进程拿不到签名与公证凭据；只有最后的 electron-builder 用完整环境
  const run = ({ label, cwd, args }, env = buildEnvironment()) => {
    console.log(`[package] ${label}`)
    // 前端与桌面的构建进程都要拿到 OEM profile：Vite 与 electron-vite 在构建期内联常量。
    execFileSync(process.execPath, args, { cwd, stdio: 'inherit', env: { ...env, ...win7Inputs, MONKEYAI_CLIENT_FEED: feed ?? '', ...(oem ? { MONKEYAI_OEM_PROFILE: oem.brand } : {}) } })
    if (label === '编译浏览器连接') {
      const helper = join(binaryDirectory(root, target), programFile('monkeyai-browser-host', target.os))
      if (!binaryMatchesTarget(helper, target)) throw new Error(`浏览器连接组件的平台或架构不匹配：${helper}`)
    }
    if (label === '编译 runtime') {
      const runtime = target.flavor === 'win7' ? join(binaryDirectory(root, target), 'monkeyai-runtime.exe') : runtimeBinaryPath(root, target)
      if (!binaryMatchesTarget(runtime, target)) throw new Error(`运行时的平台或架构不匹配：${runtime}`)
    }
    if (label === '编译 office 预览服务') {
      const preview = target.flavor === 'win7' ? join(binaryDirectory(root, target), 'office-preview-server.exe') : officePreviewBinaryPath(root, target)
      if (!binaryMatchesTarget(preview, target)) throw new Error(`office 预览服务的平台或架构不匹配：${preview}`)
    }
  }
  const [agentBuild, ...rest] = commands
  const installer = rest.pop()
  run(agentBuild)
  const agent = join(binaryDirectory(root, target), programFile('ohmyagent', target.os))
  if (!binaryMatchesTarget(agent, target)) throw new Error(`agent 的平台或架构不匹配：${agent}`)
  for (const command of rest) run(command)
  verifyBinDirectory(root, target)
  verifyGoToolchains(root, target)
  verifyInstallerIncludes(root, target)
  const info = collectBuildInfo({ project: root, target, version, release })
  writeBuildInfo(root, info)
  run(installer, installerEnvironment(target))
  verifyAppContents(root, target)
  verifyResources(root, target)
  if (target.os === 'linux') {
    const resources = dirname(webPayloadDir(join(desktopDirectory(root, target), 'dist'), target, 'MonkeyAI'))
    const problems = [...nodeRuntimeProblems(join(resources, 'bin'), target.arch), ...nodeWorkerFilesProblems(resources)]
    if (problems.length) throw new Error(problems.join('\n'))
    if (process.platform === 'linux' && process.arch === target.arch) {
      execFileSync(process.execPath, [join(root, 'apps/desktop/scripts/native-images-smoke.mjs'), '--resources', resources], { stdio: 'inherit', timeout: 60_000 })
    }
  }
  verifyWebPayload(root, target, undefined, oem?.background)
  if (target.flavor !== 'win7') verifyPptxPayload(root, target)
  verifyRuntimePayload(root, target)
  if (target.os === 'win' && target.flavor !== 'win7') verifyRuntimeWinptyPayload(root, target)
  verifyOfficePreviewPayload(root, target)
  verifyOfficePreviewFontsPayload(root, target)
  if (target.flavor !== 'win7') verifyBrowserPayload(root, target)
  verifyNativeModules(root, target)
  verifyBuildInfo(root, target, info)
  verifyMacIcon(root, target)
  // 签名之前 electron-builder 已经改写了 fuses；这里读回产物核对，不一致直接失败
  await verifyFuses(root, target)
  verifyMacSigning(root, target)
  verifyMacNotarization(root, target)
  verifyWindowsSignatures(root, target, signing)
  if (target.flavor === 'win7') await verifyWin7Package(join(desktopDirectory(root, target), 'dist/win-unpacked'), { directoryOnly: target.dir, unsigned: target.unsigned, ...(signing.sign ? { publishers: [signing.publisherName] } : {}) })
  writePackageChecksums(root, target)
  stageUpdateFeed(root, target)
  console.log(`[package] 完成：${join(desktopDirectory(root, target), 'dist')}`)
}

if (isMain(import.meta.url)) {
  try { await main() } catch (error) {
    console.error(`[package] ${error.message}`)
    process.exitCode = 1
  }
}

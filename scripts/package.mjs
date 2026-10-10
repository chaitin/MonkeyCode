/**
 * [INPUT]: 依赖 package-config、各平台构建器与文件范围、资源、图标及签名校验器。
 * [OUTPUT]: 提供打包命令与产物验证；校验通过后整理更新目录。
 * [POS]: 安装包构建的执行层；更新地址规则与 CI 预检共用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { binaryMatchesTarget, nativeModuleProblems, prepareNative } from './package-native.mjs'
import { officePreviewBinaryPath } from './office-preview-server.mjs'
import { runtimeBinaryPath } from './runtime-go.mjs'
import { releaseNotesFile, stageUpdateFeed } from './update-feed.mjs'
import { packageEnvironment, parsePackageArgs, resolveUpdateFeed } from './package-config.mjs'
import { electronBinary, verifyFuses } from './package-fuses.mjs'
import { verifyMacIcon } from './package-icons.mjs'
import { appContentsProblems } from './package-contents.mjs'

export { packageEnvironment, parsePackageArgs, resolveUpdateFeed } from './package-config.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export function packageCommands(project, target, feedUrl, notesFile) {
  return [
    { label: '编译 agent', cwd: project, args: [join(project, 'scripts/engine.mjs'), '--os', target.os, '--arch', target.arch] },
    { label: '编译 runtime', cwd: project, args: [join(project, 'scripts/runtime-go.mjs'), '--os', target.os, '--arch', target.arch] },
    { label: '编译 office 预览服务', cwd: project, args: [join(project, 'scripts/office-preview-server.mjs'), '--os', target.os, '--arch', target.arch] },
    { label: '编译浏览器连接', cwd: project, args: [join(project, 'scripts/browser-native-host.mjs'), '--os', target.os, '--arch', target.arch] },
    { label: '构建浏览器扩展', cwd: join(project, 'apps/browser-extension'), args: ['--run', 'build'] },
    { label: '构建前端', cwd: join(project, 'apps/web'), args: ['--run', 'build'] },
    { label: '检查 desktop 类型', cwd: join(project, 'apps/desktop'), args: ['--run', 'typecheck'] },
    { label: '构建 desktop', cwd: join(project, 'apps/desktop'), args: ['--run', 'build'] },
    { label: '生成安装包', cwd: join(project, 'apps/desktop'), args: [join(project, 'apps/desktop/node_modules/electron-builder/cli.js'), `--${target.os}`, `--${target.arch}`, ...(target.dir ? ['--dir'] : []), ...(target.os === 'win' && target.winTarget ? [`--config.win.target=${target.winTarget}`] : []), ...(target.os === 'mac' && !target.dir ? ['--config.forceCodeSigning=true', '--config.mac.type=distribution'] : []), ...(feedUrl ? ['--config.publish.provider=generic', `--config.publish.url=${feedUrl}`] : []), ...(notesFile ? [`--config.releaseInfo.releaseNotesFile=${notesFile}`] : []), '--publish', 'never'] },
  ]
}

// 钥匙串按签名身份识别更新；发行包不能混入 ad-hoc、开发证书或其他团队签名的版本。
const MAC_RELEASE_REQUIREMENT = 'identifier "com.chaitin.monkeyai" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "8Z56KX83T3"'

export function verifyMacSigning(project, target, run = execFileSync) {
  if (target.os !== 'mac' || target.dir) return
  const { productName } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
  const app = electronBinary(join(project, 'apps/desktop/dist'), target, productName)
  try {
    run('codesign', ['--verify', '--deep', '--strict', '-R', '=' + MAC_RELEASE_REQUIREMENT, app], { encoding: 'utf8', stdio: 'pipe' })
  } catch (error) {
    throw new Error(`macOS 安装包必须使用团队 8Z56KX83T3 的 Developer ID 签名，且应用标识为 com.chaitin.monkeyai。请检查签名证书；本地目录测试可使用 --dir。\n${String(error.stderr ?? error.message).trim()}`, { cause: error })
  }
  console.log('[package] macOS 发行签名身份核对通过')
}

/** 产物里前端文件的位置；与 electron-builder.yml 的 extraResources（../web/dist → web）对应 */
export function webPayloadDir(output, target, productName = 'MonkeyAI') {
  if (target.os === 'mac') return join(output, target.arch === 'arm64' ? 'mac-arm64' : 'mac', `${productName}.app`, 'Contents/Resources/web')
  const unpacked = target.os === 'win'
    ? target.arch === 'arm64' ? 'win-arm64-unpacked' : 'win-unpacked'
    : target.arch === 'arm64' ? 'linux-arm64-unpacked' : 'linux-unpacked'
  return join(output, unpacked, 'resources/web')
}

export function verifyAppContents(project, target, output = join(project, 'apps/desktop/dist')) {
  const { productName } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
  const resources = dirname(webPayloadDir(output, target, productName ?? 'MonkeyAI'))
  const problems = appContentsProblems(resources)
  if (problems.length) throw new Error(`安装包的应用文件范围不正确：\n  ${problems.join('\n  ')}\n请检查各平台 files 的正向白名单；开发缓存不能随安装包分发。`)
  console.log('[package] 应用文件白名单核对通过')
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
export function verifyWebPayload(project, target, output = join(project, 'apps/desktop/dist')) {
  const { productName } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
  const problems = webPayloadProblems(webPayloadDir(output, target, productName ?? 'MonkeyAI'))
  if (problems.length) throw new Error(`产物缺少前端文件，安装后会白屏：\n  ${problems.join('\n  ')}\n同时打包多个平台会互相清空 apps/web/dist，请逐个执行 pnpm package。`)
  console.log('[package] 前端产物核对通过')
}

/** PPTX 导出同时依赖 Web 同源引擎和主进程使用的设计专家脚本，两套资源都必须进入各平台安装包。 */
export function verifyPptxPayload(project, target, output = join(project, 'apps/desktop/dist')) {
  const { productName } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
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
export function verifyBrowserPayload(project, target, output = join(project, 'apps/desktop/dist')) {
  const { productName } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
  const resources = dirname(webPayloadDir(output, target, productName ?? 'MonkeyAI'))
  const extension = join(resources, 'browser-extension')
  for (const name of ['manifest.json', 'worker.js', 'popup.js', 'popup.html', 'popup.css', 'icons/16.png', 'icons/48.png', 'icons/128.png']) if (!existsSync(join(extension, name))) throw new Error(`安装包缺少浏览器扩展文件：${name}`)
  const manifest = JSON.parse(readFileSync(join(extension, 'manifest.json'), 'utf8'))
  if (manifest.manifest_version !== 3 || !manifest.key || !manifest.icons?.['128'] || !manifest.action?.default_icon || !manifest.permissions?.includes('nativeMessaging') || !manifest.permissions?.includes('debugger')) throw new Error('浏览器扩展清单不完整')
  const extensionId = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32).replace(/[0-9a-f]/g, c => String.fromCharCode(97 + parseInt(c, 16)))
  const executable = join(resources, 'bin', target.os === 'win' ? 'monkeyai-browser-host.exe' : 'monkeyai-browser-host')
  if (!binaryMatchesTarget(executable, target) || !readFileSync(executable).includes(Buffer.from(extensionId))) throw new Error('浏览器连接组件的平台、架构或扩展身份不匹配')
  if (readdirSync(join(resources, 'bin')).some(name => name.startsWith('monkeyai-browser-host-dev'))) throw new Error('发行包混入开发版浏览器连接组件')
  console.log('[package] 浏览器扩展与连接组件核对通过')
}

/** 桌面端拉起的是 Go 运行时：产物里必须带着目标平台的 monkeyai-runtime，否则装上后登录和会话都起不来 */
export function verifyRuntimePayload(project, target, output = join(project, 'apps/desktop/dist')) {
  const { productName } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
  const executable = join(dirname(webPayloadDir(output, target, productName ?? 'MonkeyAI')), 'bin', target.os === 'win' ? 'monkeyai-runtime.exe' : 'monkeyai-runtime')
  if (!binaryMatchesTarget(executable, target)) throw new Error(`安装包缺少目标平台的运行时二进制：${executable}`)
  console.log('[package] 运行时二进制核对通过')
}

/** 桌面端按需拉起的是 Rust 预览服务：产物里必须带着目标平台的 office-preview-server，否则 office 文件预览不可用 */
export function verifyOfficePreviewPayload(project, target, output = join(project, 'apps/desktop/dist')) {
  const { productName } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
  const executable = join(dirname(webPayloadDir(output, target, productName ?? 'MonkeyAI')), 'bin', target.os === 'win' ? 'office-preview-server.exe' : 'office-preview-server')
  if (!binaryMatchesTarget(executable, target)) throw new Error(`安装包缺少目标平台的 office 预览服务二进制：${executable}`)
  console.log('[package] office 预览服务核对通过')
}

/** 随包字体是可选资源：仓库不带字体，目录可以为空。源目录里放了字体文件时，
 *  它们必须进入安装包；没有字体文件（例如仅有 .gitkeep）时不作要求，避免打包失败。 */
export function verifyOfficePreviewFontsPayload(project, target, output = join(project, 'apps/desktop/dist')) {
  const source = join(project, 'apps/desktop/resources/fonts')
  const fonts = existsSync(source)
    ? readdirSync(source).filter(name => /\.(ttf|otf|ttc)$/i.test(name))
    : []
  if (!fonts.length) {
    console.log('[package] 随包字体目录为空，跳过核对')
    return
  }
  const { productName } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
  const dir = join(dirname(webPayloadDir(output, target, productName ?? 'MonkeyAI')), 'fonts')
  const missing = fonts.filter(name => !existsSync(join(dir, name)))
  if (missing.length) throw new Error(`安装包缺少随包字体：\n  ${missing.join('\n  ')}`)
  console.log('[package] 随包字体核对通过')
}

// sharp、vectorizer 按平台拆成可选依赖，打错平台的包照样能签名、公证，装上后 runtime 一启动就崩。
export function verifyNativeModules(project, target, output = join(project, 'apps/desktop/dist')) {
  const { productName } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
  const modules = join(dirname(webPayloadDir(output, target, productName ?? 'MonkeyAI')), 'app.asar.unpacked/node_modules')
  const problems = nativeModuleProblems(modules, target)
  if (problems.length) throw new Error(`产物里的原生模块与目标平台不符，runtime 会启动失败：\n  ${problems.join('\n  ')}\n请确认 pnpm-workspace.yaml 的 supportedArchitectures 生效后重新 pnpm install。`)
  console.log('[package] 原生模块核对通过')
}

export function writePackageChecksums(project, target) {
  if (target.dir) return
  const { productName, version } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
  const output = join(project, 'apps/desktop/dist')
  const aliases = target.arch === 'x64' ? ['x64', 'x86_64', 'amd64'] : ['arm64', 'aarch64']
  const prefixes = aliases.map(arch => `${productName}-${version}-${target.os}-${arch}.`)
  const files = readdirSync(output).filter(name => prefixes.some(prefix => name.startsWith(prefix)) && /\.(AppImage|deb|dmg|zip|exe)$/.test(name)).sort()
  if (!files.length) throw new Error(`未找到 ${target.os}-${target.arch} 安装包：${output}`)
  const lines = files.map(name => `${createHash('sha256').update(readFileSync(join(output, name))).digest('hex')}  ${name}`)
  writeFileSync(join(output, `SHA256SUMS-${target.os}-${target.arch}.txt`), lines.join('\n') + '\n')
}

async function main() {
  const target = parsePackageArgs(process.argv.slice(2))
  if (target.help) {
    console.log('用法：pnpm package [-l|--linux|-m|--mac|-w|--win] [--x64|--arm64] [--dir] [--no-update] [--win-target nsis|zip,…]\n默认当前系统和架构；Linux x64 可直接运行 pnpm package:linux。\nmacOS 安装包必须使用正式 Developer ID 签名；--dir 可用于本地目录测试。\n--win-target 覆盖 Windows 产物形态（默认按 electron-builder.yml 的 nsis）；Linux 上交叉打包可给 zip。\n更新根目录用 MONKEYAI_UPDATE_BASE_URL 指定；--no-update 才允许打出带占位更新地址的包。\n产物位于 apps/desktop/dist；只打包，不发布。')
    return
  }
  if (target.os === 'mac' && process.platform !== 'darwin') throw new Error('macOS 安装包需要在 macOS 上构建。')
  console.log(`[package] 目标：${target.os}-${target.arch}`)
  const feed = resolveUpdateFeed(process.env.MONKEYAI_UPDATE_BASE_URL, target)
  const notes = releaseNotesFile(root, process.env.MONKEYAI_RELEASE_NOTES, Boolean(feed))
  const commands = packageCommands(root, target, feed, notes)
  const run = ({ label, cwd, args }) => {
    console.log(`[package] ${label}`)
    execFileSync(process.execPath, args, { cwd, stdio: 'inherit', env: packageEnvironment() })
    if (label === '编译浏览器连接') {
      const helper = join(root, 'apps/desktop/resources/bin', `${target.os}-${target.arch}`, target.os === 'win' ? 'monkeyai-browser-host.exe' : 'monkeyai-browser-host')
      if (!binaryMatchesTarget(helper, target)) throw new Error(`浏览器连接组件的平台或架构不匹配：${helper}`)
    }
    if (label === '编译 runtime') {
      const runtime = runtimeBinaryPath(root, target)
      if (!binaryMatchesTarget(runtime, target)) throw new Error(`运行时的平台或架构不匹配：${runtime}`)
    }
    if (label === '编译 office 预览服务') {
      const preview = officePreviewBinaryPath(root, target)
      if (!binaryMatchesTarget(preview, target)) throw new Error(`office 预览服务的平台或架构不匹配：${preview}`)
    }
  }
  run(commands[0])
  const agent = join(root, 'apps/desktop/resources/bin', `${target.os}-${target.arch}`, target.os === 'win' ? 'ohmyagent.exe' : 'ohmyagent')
  if (!binaryMatchesTarget(agent, target)) throw new Error(`agent 的平台或架构不匹配：${agent}`)
  prepareNative({ root, ...target })
  for (const command of commands.slice(1)) run(command)
  verifyAppContents(root, target)
  verifyWebPayload(root, target)
  verifyPptxPayload(root, target)
  verifyRuntimePayload(root, target)
  verifyOfficePreviewPayload(root, target)
  verifyOfficePreviewFontsPayload(root, target)
  verifyBrowserPayload(root, target)
  verifyNativeModules(root, target)
  verifyMacIcon(root, target)
  // 签名之前 electron-builder 已经改写了 fuses；这里读回产物核对，不一致直接失败
  await verifyFuses(root, target)
  verifyMacSigning(root, target)
  writePackageChecksums(root, target)
  stageUpdateFeed(root, target)
  console.log(`[package] 完成：${join(root, 'apps/desktop/dist')}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await main() } catch (error) {
    console.error(`[package] ${error.message}`)
    process.exitCode = 1
  }
}

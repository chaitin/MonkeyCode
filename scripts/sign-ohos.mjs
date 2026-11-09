#!/usr/bin/env node
/**
 * [INPUT]: 依赖 harmony-hap-sign 的签名能力与本地签名材料（证书、Profile、密钥库 p12），
 *          以及 harmony 工程里的未签名 HAP / .app 模板。
 * [OUTPUT]: 已签名的 HAP 与已签名的 .app；--install 时顺带装到已连接的设备。
 * [POS]: 本地签名入口。CI 走 package-ohos.mjs（一次性完成后半程），
 *        这个脚本只做「已有产物、补签名」—— 重新签一个已经构建好的包，不重跑 stage 与 hvigor。
 * [PROTOCOL]: 变更时更新此头部，然后检查 harmony/docs/guidelines.md
 *
 * 用法：
 *   node scripts/sign-ohos.mjs                       # 默认收集两端已有 HAP 并生成 .app
 *   node scripts/sign-ohos.mjs --mode debug          # 用 signature/debug/ 下的调试材料
 *   node scripts/sign-ohos.mjs --mode release        # 用 signature/release/ 里的上架 Profile
 *   node scripts/sign-ohos.mjs --mode targeted       # 用 signature/release/ 里的 Targeted-Release Profile
 *   node scripts/sign-ohos.mjs --hap path/to.hap     # 指定输入（单包模式，不再自动合包）
 *   node scripts/sign-ohos.mjs --hap path/to.hap --mode debug --install # 指定单包签名安装
 *   node scripts/sign-ohos.mjs --profile path.p7b    # 指定 Profile，绕开自动挑选
 *   node scripts/sign-ohos.mjs --install             # 签完装到设备并重启应用（需带设备白名单的 Profile）
 *   node scripts/sign-ohos.mjs --unsigned            # 只改名输出未签名 HAP
 *
 * 上架 Profile（app_gallery）和 Targeted-Release Profile（internaltesting，带设备白名单）
 * 都放在 signature/release/。--mode release 只用前者，--mode targeted 只用后者。
 *
 * 密码从环境变量读，不接受命令行参数（避免进 shell 历史与 ps）：
 *   OHOS_KEY_PWD / OHOS_STORE_PWD
 * 材料位置也可用环境变量覆盖：OHOS_CERT_PATH / OHOS_PROFILE_PATH / OHOS_KEYSTORE_PATH
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { isMain } from './is-main.mjs'
import { signOhosArtifacts, signOhosBundle } from './harmony-hap-sign.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** 本地签名材料的默认位置；与 signature/ 的存放约定一致 */
const MATERIAL_DIRS = {
  debug: 'signature/debug',
  release: 'signature/release',
  // targeted 与上架共用证书和密钥库，只是 Profile 不同
  targeted: 'signature/release',
}
const MODES = Object.keys(MATERIAL_DIRS)

const NO_DEVICE_INFO = { udids: [], distribution: undefined }

/**
 * 读 Profile 里的设备白名单。p7b 是 PKCS#7 签名信封，载荷是一段明文 JSON；
 * 带 debug-info.device-ids 的才装得上指定设备（AGC 的 targeted Profile）。
 * 解析失败按「不带白名单」处理：调用方只用来决定能不能 --install，不该因此签不了名。
 */
export function profileDevices(file) {
  try {
    const raw = readFileSync(file, 'latin1')
    const start = raw.indexOf('{\"version-name\"')
    if (start < 0) return NO_DEVICE_INFO
    // 用 JSON 解析器自己找结尾：证书 PEM 里有大括号，手写配对会截断
    const payload = JSON.parse(raw.slice(start, jsonEnd(raw, start) ?? raw.length))
    const udids = payload?.['debug-info']?.['device-ids']
    return {
      udids: Array.isArray(udids) ? udids : [],
      distribution: payload?.['app-distribution-type'],
      bundleName: payload?.['bundle-info']?.['bundle-name'],
    }
  } catch {
    return NO_DEVICE_INFO
  }
}

/** 从 start 起截出第一段完整 JSON 对象的长度；解析失败交给调用方兜底 */
function jsonEnd(raw, start) {
  for (let end = raw.length; end > start; end -= 1) {
    if (raw[end - 1] !== '}') continue
    try {
      JSON.parse(raw.slice(start, end))
      return end
    } catch { /* 继续往前缩 */ }
  }
  return undefined
}

/** Targeted-Release Profile：分发类型是 internaltesting，或文件名带 Targeted，或带设备白名单 */
export function isTargetedProfile(file) {
  const info = profileDevices(file)
  return info.distribution === 'internaltesting'
    || info.udids.length > 0
    || /(?:^|[-_])targeted(?:[-_.]|$)/i.test(file)
}

/**
 * 在指定目录里找签名材料。证书与 Profile 由 AGC 下载，文件名各不相同，
 * 所以按扩展名挑；verify-* 是上次 verify-app 的回读副本，必须排除。
 * 密钥库优先用与目录同级的 <mode>.p12，找不到再退回 signature/ 下的共享那份。
 *
 * release 与 targeted 共用 signature/release/，只按 Profile 分开：
 * release 用上架 Profile，targeted 用 Targeted-Release Profile。缺了不互相回退。
 */
export function discoverMaterial(mode, project = root) {
  if (!MODES.includes(mode)) throw new Error(`--mode 只支持 ${MODES.join('、')}`)
  const dir = join(project, MATERIAL_DIRS[mode])
  if (!existsSync(dir)) throw new Error(`找不到 ${relative(project, dir)}/：把 AGC 下载的证书与 Profile 放进去`)
  const pick = (suffix, prefer, { required = false, missing } = {}) => {
    const found = readdirSync(dir)
      .filter(name => name.endsWith(suffix) && !name.startsWith('verify-'))
      .sort()
    if (found.length === 0) throw new Error(`${relative(project, dir)}/ 下没有 ${suffix} 文件`)
    const preferred = prefer ? found.filter(name => prefer(join(dir, name))) : found
    if (required && preferred.length === 0) {
      throw new Error(missing ?? `${relative(project, dir)}/ 下没有符合 ${mode} 的 ${suffix}`)
    }
    const candidates = preferred.length > 0 ? preferred : found
    if (candidates.length > 1) {
      throw new Error(`${relative(project, dir)}/ 下有多个 ${suffix}：${candidates.join(', ')}；用 --profile 指定`)
    }
    return join(dir, candidates[0])
  }
  // 密钥库可能在模式目录里，也可能在 signature/ 根下（调试与发布共用一把私钥时）
  const keystoreCandidates = [
    join(dir, 'monkeyai.p12'),
    join(dir, `${mode === 'targeted' ? 'release' : mode}.p12`),
    join(project, 'signature', 'monkeyai.p12'),
  ]
  const keystore = keystoreCandidates.find(existsSync)
  if (!keystore) throw new Error(`找不到密钥库：${keystoreCandidates.map(p => relative(project, p)).join(' 或 ')}`)
  const profile = mode === 'debug'
    ? pick('.p7b')
    : pick('.p7b', file => isTargetedProfile(file) === (mode === 'targeted'), {
      required: true,
      missing: mode === 'targeted'
        ? `${relative(project, dir)}/ 下没有 Targeted-Release Profile`
        : `${relative(project, dir)}/ 下没有上架 Release Profile`,
    })
  return { cert: pick('.cer'), profile, keystore }
}

/**
 * 从已构建的 HAP 里读版本。
 * 包内 module.json 的 versionName/versionCode 是这次构建实际写进去的值，
 * 而 harmony/AppScope/app.json5 会被 package-ohos 重写、也可能被本地 git checkout 还原，
 * 与产物不同步。签名只是把已有的包改名，命名必须以包内为准。
 */
function hapVersion(hap) {
  try {
    const text = execFileSync('unzip', ['-p', hap, 'module.json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 20 })
    const app = JSON.parse(text)?.app ?? {}
    if (typeof app.versionName !== 'string' || !app.versionName) return undefined
    return { versionName: app.versionName, versionCode: Number(app.versionCode) }
  } catch {
    // 没有 unzip 或包结构不符：交给调用方回退到 app.json5
    return undefined
  }
}

/** 找最近一次构建出的未签名 HAP / .app 模板；hvigor 产物名跟工程目录走，不写死 */
function newestArtifact(dir, suffix) {
  if (!existsSync(dir)) return undefined
  const found = readdirSync(dir)
    .filter(name => name.endsWith(suffix))
    .map(name => join(dir, name))
    .sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs)
  return found.at(-1)
}

/**
 * 设备已连接时返回 { serial, udid }；没连返回 undefined。
 *
 * hdc list targets 给的是连接序列号（73P0225C16000869 那种），Profile 里的
 * debug-info.device-ids 是设备的 UDID（十六进制串），两者不是一回事：
 * 白名单只能拿 bm get --udid 的结果去比。拿序列号比会永远不匹配。
 */
function connectedDevice() {
  try {
    const out = execFileSync('hdc', ['list', 'targets'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const serial = out.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('['))
    if (!serial) return undefined
    return { serial, udid: deviceUdid(serial) }
  } catch {
    return undefined
  }
}

/**
 * 从 `bm get --udid` 的输出里取 UDID。实际输出是两行：
 *   udid of current device is :
 *   735FAE14...
 * 统一转大写，和 Profile 里的写法对齐后再比较。
 */
export function parseUdid(text) {
  const match = /[0-9A-Fa-f]{32,}/.exec(text ?? '')
  return match?.[0]?.toUpperCase()
}

/** 读设备自己的 UDID；取不到就返回 undefined，由调用方决定怎么退化 */
function deviceUdid(serial) {
  try {
    const out = execFileSync('hdc', ['-t', serial, 'shell', 'bm', 'get', '--udid'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    })
    return parseUdid(out)
  } catch {
    return undefined
  }
}

/** 默认收集所有已构建端；显式 --hap 保留单包操作，--bundle 可显式恢复自动收集。 */
export function resolveLocalInputs(project, options = {}) {
  if (options.hap && !options.bundle && !options.mobileHap) return { haps: [options.hap], bundle: false }
  const haps = [
    options.hap ?? newestArtifact(join(project, 'harmony/electron/build/default/outputs/default'), '-unsigned.hap'),
    options.mobileHap ?? newestArtifact(join(project, 'mobile/harmony/entry/build/default/outputs/default'), '-unsigned.hap'),
  ].filter(Boolean)
  if (!haps.length) throw new Error('找不到 HAP：先构建手机端或桌面端，或用 --hap 指定')
  return { haps, bundle: true }
}

export function signLocal(project, options) {
  const inputs = resolveLocalInputs(project, options)
  if (inputs.bundle && options.install) throw new Error('自动合包不选择安装目标；请用 --hap 指定设备对应 HAP 后单独签名安装')
  const mode = options.mode
  const material = options.unsigned
    ? undefined
    : options.profile
      ? { ...discoverMaterial(mode, project), profile: resolve(project, options.profile) }
      : discoverMaterial(mode, project)
  if (material?.profile && !existsSync(material.profile)) throw new Error(`找不到 Profile：${material.profile}`)

  const hap = inputs.haps[0]
  if (!hap) throw new Error('找不到未签名 HAP：先跑一次 pnpm package:ohos（或 hvigorw assembleHap），或用 --hap 指定')
  if (!existsSync(hap)) throw new Error(`找不到 ${hap}`)

  const appTemplate = options.app

  // 产物名跟 package-ohos 保持一致：MonkeyAI-<版本>-ohos-arm64-<mode>。
  // 版本以 HAP 内的 module.json 为准；app.json5 只作兜底并用于发现两边不同步。
  const appJson = readFileSync(join(project, 'harmony/AppScope/app.json5'), 'utf8')
  const appJsonVersion = /"versionName"\s*:\s*"([^"]+)"/.exec(appJson)?.[1]
  const fromHap = hapVersion(hap)
  const versionName = fromHap?.versionName ?? appJsonVersion
  if (!versionName) throw new Error('无法确定版本：HAP 的 module.json 与 harmony/AppScope/app.json5 都没有 versionName')
  if (fromHap && appJsonVersion && fromHap.versionName !== appJsonVersion) {
    // package-ohos 会重写 app.json5；本地 git checkout 还原过它时两边就会不一致，命名按 HAP 走
    console.log(`  注意：app.json5 是 ${appJsonVersion}，HAP 内是 ${fromHap.versionName}（versionCode ${fromHap.versionCode}）；按 HAP 命名`)
  }
  const basename = `MonkeyAI-${versionName}-ohos-arm64-${mode}`

  const outDir = options.outDir ?? join(project, 'apps/desktop/dist/updates/ohos/arm64')
  console.log(`签名模式：${options.unsigned ? 'unsigned（不签名）' : mode}`)
  for (const input of inputs.haps) console.log(`  输入 HAP   ${relative(project, input)}`)
  if (appTemplate) console.log(`  .app 模板  ${relative(project, appTemplate)}`)
  if (material) {
    console.log(`  证书       ${relative(project, material.cert)}`)
    console.log(`  Profile    ${relative(project, material.profile)}`)
    console.log(`  密钥库     ${relative(project, material.keystore)}`)
    const devices = profileDevices(material.profile).udids
    if (devices.length > 0) {
      console.log(`  设备白名单 ${devices.join(', ')}`)
    } else if (mode === 'release') {
      console.log('  提示：这份 Profile 没有设备白名单，签出来的包装不进设备，只能走应用市场上架')
    } else if (mode === 'targeted') {
      console.log('  提示：这份 Targeted Profile 没有设备白名单，--install 会失败')
    }
  }

  const environment = {
    ...process.env,
    ...(material ? { OHOS_CERT_PATH: material.cert, OHOS_PROFILE_PATH: material.profile, OHOS_KEYSTORE_PATH: material.keystore } : {}),
  }

  const artifacts = (inputs.bundle ? signOhosBundle : signOhosArtifacts)({
    haps: inputs.haps,
    hap,
    appTemplate,
    outDir,
    basename,
    unsigned: options.unsigned,
    // alias 与密码来自环境变量，不落盘
    alias: environment.OHOS_KEY_ALIAS || 'monkeyai',
    workDir: join(project, '.cache/ohos-signing'),
    environment,
  })

  if (options.install) {
    const device = connectedDevice()
    if (!device) throw new Error('没有连接的设备：先 hdc list targets 确认，或去掉 --install')
    if (!material) throw new Error('--unsigned 只改名输出，不能装：去掉 --unsigned 用签名材料重新签')
    // release 材料同样能装，但 Profile 必须登记了这台设备；没有白名单的只能上架
    const devices = profileDevices(material.profile).udids.map(id => id.toUpperCase())
    if (devices.length === 0) {
      throw new Error(`${relative(project, material.profile)} 没有设备白名单，装上会报 9568322：把设备 UDID 加进 AGC 的 targeted Profile 后再试`)
    }
    if (!device.udid) {
      throw new Error(`读不到 ${device.serial} 的 UDID（hdc shell bm get --udid 失败）：Profile 白名单是 ${devices.join(', ')}，无法确认能否安装`)
    }
    if (!devices.includes(device.udid)) {
      throw new Error(`Profile 的白名单是 ${devices.join(', ')}，${device.serial} 的 UDID 是 ${device.udid}：换一份 Profile，或在 AGC 里补上这个 UDID`)
    }
    console.log(`\n安装到 ${device.serial}（UDID ${device.udid}）`)
    execFileSync('hdc', ['-t', device.serial, 'install', '-r', artifacts.hap], { stdio: 'inherit' })
    restartApp(project, device.serial)
  }

  return artifacts
}

/**
 * 覆盖安装后旧进程还在跑（装的是新包，跑的是旧代码），必须停掉再起。
 * 起不来的情况不抛错：安装已经成功，启动失败要去看 bootstrap.log / main.log，不该让脚本以一个无关的失败码结束。
 */
function restartApp(project, serial) {
  const appJson = readFileSync(join(project, 'harmony/AppScope/app.json5'), 'utf8')
  const bundle = /"bundleName"\s*:\s*"([^"]+)"/.exec(appJson)?.[1]
  const moduleJson = readFileSync(join(project, 'harmony/electron/src/main/module.json5'), 'utf8')
  const ability = /"mainElement"\s*:\s*"([^"]+)"/.exec(moduleJson)?.[1]
  if (!bundle || !ability) {
    console.log('  跳过重启：app.json5 里没有 bundleName 或 module.json5 里没有 mainElement')
    return
  }
  console.log(`\n重启应用 ${bundle}`)
  try {
    const target = serial ? ['-t', serial] : []
    execFileSync('hdc', [...target, 'shell', 'aa', 'force-stop', bundle], { stdio: 'inherit' })
    execFileSync('hdc', [...target, 'shell', 'aa', 'start', '-a', ability, '-b', bundle], { stdio: 'inherit' })
  } catch (error) {
    console.log(`  重启失败（安装已完成，手动启动即可）：${error instanceof Error ? error.message : String(error)}`)
  }
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: {
    mode: { type: 'string', default: 'release' },
    hap: { type: 'string' },
    'mobile-hap': { type: 'string' },
    bundle: { type: 'boolean' },
    app: { type: 'string' },
    'out-dir': { type: 'string' },
    profile: { type: 'string' },
    install: { type: 'boolean' },
    unsigned: { type: 'boolean' },
  } })
  if (!MODES.includes(values.mode)) throw new Error(`--mode 只支持 ${MODES.join('、')}`)
  const artifacts = signLocal(root, {
    mode: values.mode,
    hap: values.hap,
    mobileHap: values['mobile-hap'],
    bundle: values.bundle,
    app: values.app,
    outDir: values['out-dir'],
    profile: values.profile,
    install: Boolean(values.install),
    unsigned: Boolean(values.unsigned),
  })
  console.log('\n产物：')
  for (const file of [...(artifacts.haps ?? [artifacts.hap]), artifacts.app].filter(Boolean)) console.log(`  ${file}`)
}

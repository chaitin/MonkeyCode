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
 *   node scripts/sign-ohos.mjs                       # 自动找未签名 HAP，按材料决定签名模式
 *   node scripts/sign-ohos.mjs --mode debug          # 用 signature/debug/ 下的调试材料
 *   node scripts/sign-ohos.mjs --mode release        # 用 signature/release/ 下的发布材料
 *   node scripts/sign-ohos.mjs --hap path/to.hap     # 指定输入
 *   node scripts/sign-ohos.mjs --install             # 签完装到设备并重启应用（仅调试材料可装）
 *   node scripts/sign-ohos.mjs --unsigned            # 只改名输出未签名 HAP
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
import { signOhosArtifacts } from './harmony-hap-sign.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** 本地签名材料的默认位置；与 signature/ 的存放约定一致 */
const MATERIAL_DIRS = {
  debug: 'signature/debug',
  release: 'signature/release',
}

/**
 * 在指定目录里找签名材料。证书与 Profile 由 AGC 下载，文件名各不相同，
 * 所以按扩展名挑；verify-* 是上次 verify-app 的回读副本，必须排除。
 * 密钥库优先用与目录同级的 <mode>.p12，找不到再退回 signature/ 下的共享那份。
 */
export function discoverMaterial(mode, project = root) {
  const dir = join(project, MATERIAL_DIRS[mode])
  if (!existsSync(dir)) throw new Error(`找不到 ${relative(project, dir)}/：把 AGC 下载的证书与 Profile 放进去`)
  const pick = (suffix) => {
    const found = readdirSync(dir)
      .filter(name => name.endsWith(suffix) && !name.startsWith('verify-'))
      .sort()
    if (found.length === 0) throw new Error(`${relative(project, dir)}/ 下没有 ${suffix} 文件`)
    if (found.length > 1) {
      throw new Error(`${relative(project, dir)}/ 下有多个 ${suffix}：${found.join(', ')}；用 --cert/--profile 指定`)
    }
    return join(dir, found[0])
  }
  // 密钥库可能在模式目录里，也可能在 signature/ 根下（调试与发布共用一把私钥时）
  const keystoreCandidates = [
    join(dir, 'monkeyai.p12'),
    join(dir, `${mode}.p12`),
    join(project, 'signature', 'monkeyai.p12'),
  ]
  const keystore = keystoreCandidates.find(existsSync)
  if (!keystore) throw new Error(`找不到密钥库：${keystoreCandidates.map(p => relative(project, p)).join(' 或 ')}`)
  return { cert: pick('.cer'), profile: pick('.p7b'), keystore }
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

/** 设备已连接时返回 UDID；没连返回 undefined */
function connectedDevice() {
  try {
    const out = execFileSync('hdc', ['list', 'targets'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const udid = out.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('['))
    return udid || undefined
  } catch {
    return undefined
  }
}

export function signLocal(project, options) {
  const mode = options.mode
  const material = options.unsigned ? undefined : discoverMaterial(mode, project)

  const hap = options.hap ?? newestArtifact(join(project, 'harmony/electron/build/default/outputs/default'), '-unsigned.hap')
  if (!hap) throw new Error('找不到未签名 HAP：先跑一次 pnpm package:ohos（或 hvigorw assembleHap），或用 --hap 指定')
  if (!existsSync(hap)) throw new Error(`找不到 ${hap}`)

  const appTemplate = options.app ?? newestArtifact(join(project, 'harmony/build/outputs/default'), '-unsigned.app')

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
  console.log(`签名模式：${options.unsigned ? 'unsigned（只改名）' : mode}`)
  console.log(`  输入 HAP   ${relative(project, hap)}`)
  if (appTemplate) console.log(`  .app 模板  ${relative(project, appTemplate)}`)
  if (material) {
    console.log(`  证书       ${relative(project, material.cert)}`)
    console.log(`  Profile    ${relative(project, material.profile)}`)
    console.log(`  密钥库     ${relative(project, material.keystore)}`)
    if (mode === 'release' && !process.env.OHOS_PROFILE_IS_RELEASE) {
      console.log('  提示：发布 Profile 才能在 AGC 上架；调试 Profile 只能装本机。用 --mode 切换。')
    }
  }

  const environment = {
    ...process.env,
    ...(material ? { OHOS_CERT_PATH: material.cert, OHOS_PROFILE_PATH: material.profile, OHOS_KEYSTORE_PATH: material.keystore } : {}),
  }

  const artifacts = signOhosArtifacts({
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
    const udid = connectedDevice()
    if (!udid) throw new Error('没有连接的设备：先 hdc list targets 确认，或去掉 --install')
    if (mode !== 'debug') {
      console.log('\n注意：发布证书签的包装不上设备（9568322，只信任应用市场来源），请用 --mode debug。')
    }
    console.log(`\n安装到 ${udid}`)
    execFileSync('hdc', ['install', '-r', artifacts.hap], { stdio: 'inherit' })
    restartApp(project)
  }

  return artifacts
}

/**
 * 覆盖安装后旧进程还在跑（装的是新包，跑的是旧代码），必须停掉再起。
 * 起不来的情况不抛错：安装已经成功，启动失败要去看 bootstrap.log / main.log，不该让脚本以一个无关的失败码结束。
 */
function restartApp(project) {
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
    execFileSync('hdc', ['shell', 'aa', 'force-stop', bundle], { stdio: 'inherit' })
    execFileSync('hdc', ['shell', 'aa', 'start', '-a', ability, '-b', bundle], { stdio: 'inherit' })
  } catch (error) {
    console.log(`  重启失败（安装已完成，手动启动即可）：${error instanceof Error ? error.message : String(error)}`)
  }
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: {
    mode: { type: 'string', default: 'release' },
    hap: { type: 'string' },
    app: { type: 'string' },
    'out-dir': { type: 'string' },
    install: { type: 'boolean' },
    unsigned: { type: 'boolean' },
  } })
  if (!['debug', 'release'].includes(values.mode)) throw new Error('--mode 只支持 debug 或 release')
  const artifacts = signLocal(root, {
    mode: values.mode,
    hap: values.hap,
    app: values.app,
    outDir: values['out-dir'],
    install: Boolean(values.install),
    unsigned: Boolean(values.unsigned),
  })
  console.log('\n产物：')
  for (const file of [artifacts.hap, artifacts.app].filter(Boolean)) console.log(`  ${file}`)
}

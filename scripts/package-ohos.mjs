/**
 * [INPUT]: 依赖 hvigor/ohpm（来自 harmonyos-app-builder 镜像）、stage 好的 harmony/ 工程、
 *          发布证书凭据（可选）与版本号环境变量。
 * [OUTPUT]: release 模式的未签名 HAP 与 .app；签名模式下是已签名的两者。
 * [POS]: 鸿蒙打包的入口，与 scripts/package.mjs 在桌面端的位置对应。
 *        不负责编译随包二进制与应用产物 —— 那些由 engine/runtime-go/office-preview-server/
 *        ohos-native-node-bin/ohos-ripgrep 与 pnpm build 产出，再由 harmony-hap-dep-seed 摆放。
 * [PROTOCOL]: 变更时更新此头部，然后检查 harmony/docs/guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { isMain } from './is-main.mjs'
import { seedHarmonyProject } from './harmony-hap-dep-seed.mjs'
import { signOhosArtifacts } from './harmony-hap-sign.mjs'
import { assertReleaseGate } from './release-gate.mjs'
import { isValidVersion, parseVersion } from './version-format.mjs'
import { resolveSigningMode } from './signing-mode.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** HarmonyOS versionCode 是 32 位有符号整数 */
const HARMONY_VERSION_CODE_MAX = 2_147_483_647

/**
 * HarmonyOS 的 versionCode 是 32 位有符号整数（上限 2147483647），且每次上架必须严格递增。
 *
 * 直接拼 YYMMDD + zz：`YY×10^6 + MM×10^4 + DD×10^2 + zz`，例 26.1016.7 → 26101607。
 * 位数固定八位，最大 99123199，远低于上限；日期位单调，zz 两位所以同一天内也单调。
 *
 * 与 desktop 的 `YY.MDD.N` 只差一个前导零：MDD 的 904 就是 MM=9、DD=04，
 * 所以这里用 parseVersion 解出来的 month/day 各补两位，不要拿 MDD 直接乘。
 *
 * zz 只留两位，因此当天第 100 个包开始无法映射 —— 上游允许到 65535，
 * 但一天发 100 个包不现实，遇到时报错好过悄悄生成重复的 versionCode。
 */
export function versionCodeOf(version) {
  const parsed = parseVersion(version)
  if (!isValidVersion(parsed)) throw new Error(`版本号 ${version} 不是合法的 YY.MDD.N，无法映射成 HarmonyOS versionCode`)
  if (parsed.build > 99) {
    throw new Error(`版本号 ${version} 的当天序号 ${parsed.build} 超过 99：HarmonyOS 的 versionCode 用两位表示当天序号（YYMMDDzz）`)
  }
  const code = (parsed.year % 100) * 1_000_000 + parsed.month * 10_000 + parsed.day * 100 + parsed.build
  if (code > HARMONY_VERSION_CODE_MAX) throw new Error(`版本号 ${version} 映射出的 versionCode ${code} 超过 HarmonyOS 上限 ${HARMONY_VERSION_CODE_MAX}`)
  return code
}

/**
 * 把版本写进 app.json5。包名可选由 OHOS_BUNDLE_NAME 覆盖（默认用仓库里的值）；
 * 版本号一律从 desktop 的 version 推导，避免两个平台发不同版本。
 */
export function applyVersion(project, environment = process.env) {
  const { version } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
  const values = {
    bundleName: environment.OHOS_BUNDLE_NAME?.trim(),
    versionCode: String(versionCodeOf(version)),
    versionName: version,
  }
  const file = join(project, 'harmony/AppScope/app.json5')
  let text = readFileSync(file, 'utf8')
  for (const [key, value] of Object.entries(values)) {
    if (!value) continue
    const pattern = new RegExp(`("${key}"\\s*:\\s*)("[^"]*"|\\d+)`)
    if (!pattern.test(text)) throw new Error(`${file} 里没有 ${key}，鸿蒙工程结构可能变了`)
    text = text.replace(pattern, `$1${key === 'versionCode' ? value : `"${value}"`}`)
  }
  writeFileSync(file, text)
  const bundle = /"bundleName"\s*:\s*"([^"]+)"/.exec(text)?.[1]
  console.log(`  包名 ${bundle}，版本 ${values.versionName}（versionCode ${values.versionCode}）`)
  return { bundle, versionCode: Number(values.versionCode), versionName: values.versionName }
}


function hvigor(project, args) {
  const dir = join(project, 'harmony')
  execFileSync('ohpm', ['install', '--all'], { cwd: dir, stdio: 'inherit' })
  execFileSync('hvigorw', args, { cwd: dir, stdio: 'inherit' })
}

/** hvigor 的产物名跟着工程目录走；固定取 outputs/default 下最新的那个 */
function findArtifact(dir, suffix) {
  if (!existsSync(dir)) return undefined
  const matches = readdirSync(dir).filter(name => name.endsWith(suffix)).sort()
  return matches.length ? join(dir, matches[matches.length - 1]) : undefined
}

/** 与桌面端的 SHA256SUMS-<os>-<arch>.txt 同格式：`<hash>  <文件名>`，供上传后校验 */
function writeChecksums(project, outDir) {
  const files = readdirSync(outDir).filter(name => !name.startsWith('SHA256') && !name.startsWith('.'))
  if (files.length === 0) throw new Error(`${outDir} 下没有产物`)
  const lines = files.sort().map(name => `${createHash('sha256').update(readFileSync(join(outDir, name))).digest('hex')}  ${name}`)
  const file = join(project, 'apps/desktop/dist/SHA256SUMS-ohos-arm64.txt')
  writeFileSync(file, lines.join('\n') + '\n')
  return file
}

export function packageOhos(project, { unsigned, environment = process.env } = {}) {
  const harmony = join(project, 'harmony')
  // 与桌面端一致的落点：artifact-webdav.mjs 按 dist/updates/<os>/<arch>/ 找产物
  const outDir = join(project, 'apps/desktop/dist/updates/ohos/arm64')

  // 与桌面端同口径：凭据不全只降级为未签名，不阻断出包；--unsigned 是强制开关。
  // 明写这一步，本地直接跑 package:ohos 时行为与 CI 一致，不会拿着空密码去调签名工具。
  const signing = resolveSigningMode({ platform: 'ohos', forced: unsigned === true, environment })
  const skipSigning = unsigned === true || signing.unsigned
  if (skipSigning) console.log(`签名：跳过（${unsigned === true ? '显式 --unsigned' : signing.reason}）`)
  else console.log(`签名：${signing.reason}`)

  const version = applyVersion(project, environment)
  const basename = `MonkeyAI-${version.versionName}-ohos-arm64`

  console.log('stage：摆放运行时与构建产物')
  seedHarmonyProject(project, { environment })

  // 清掉上一次的产物，两处都要：
  //   1. hvigor 的 outputs —— 它不删除旧的 signed hap，find 到就会签错文件
  //   2. 本脚本的输出目录 —— 版本号变了以后旧版本的 HAP 会留在 dist/updates 里被一起上传
  for (const dir of [join(harmony, 'electron/build'), join(harmony, 'build')]) {
    rmSync(join(dir, 'default/outputs'), { recursive: true, force: true })
  }
  rmSync(outDir, { recursive: true, force: true })

  console.log('build：assembleHap（release）')
  hvigor(project, ['assembleHap', '--mode', 'module', '-p', 'product=default', '-p', 'buildMode=release', '--no-daemon'])
  const hap = findArtifact(join(harmony, 'electron/build/default/outputs/default'), '-unsigned.hap')
  if (!hap) throw new Error('hvigor 没有产出未签名 HAP')
  console.log(`  ${hap}`)

  console.log('build：assembleApp（release）')
  hvigor(project, ['assembleApp', '-p', 'product=default', '-p', 'buildMode=release', '--no-daemon'])
  const appTemplate = findArtifact(join(harmony, 'build/outputs/default'), '-unsigned.app')
  if (!appTemplate) console.log('  !! 没有找到 .app 模板，只产出 HAP')

  const artifacts = signOhosArtifacts({
    hap,
    appTemplate,
    outDir,
    basename,
    unsigned: skipSigning,
    workDir: join(project, '.cache/ohos-signing'),
    environment,
  })

  const checksums = writeChecksums(project, outDir)
  console.log('\n产物：')
  for (const file of [artifacts.hap, artifacts.app, checksums].filter(Boolean)) console.log(`  ${file}`)
  return artifacts
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: {
    unsigned: { type: 'boolean' },
    'skip-gate': { type: 'boolean' },
  } })
  // 发行门禁与桌面端同口径：干净工作区、HEAD 打了 v<版本> tag、在 origin/main 上。
  // 版本与打包用的是同一个来源（apps/desktop/package.json），不会出现「tag 对但产物版本不对」。
  // 本地试打包用 --skip-gate。
  if (!values['skip-gate']) {
    const { version } = JSON.parse(readFileSync(join(root, 'apps/desktop/package.json'), 'utf8'))
    assertReleaseGate(root, version)
  }
  packageOhos(root, { unsigned: values.unsigned })
}

/**
 * [INPUT]: 依赖 hvigor/ohpm（来自 harmonyos-app-builder 镜像）、stage 好的 harmony/ 工程、
 *          runtime 安装配置与统一版本号。
 * [OUTPUT]: 使用本次环境重新编译桌面壳，生成未签名 HAP 与单端 .app 模板。
 * [POS]: 桌面鸿蒙纯构建入口；签名由 sign-ohos 或 package-ohos 编排。
 *        随包二进制与 Web 仍由前置构建提供；桌面壳在本入口重建，再由 harmony-hap-dep-seed 摆放。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from './is-main.mjs'
import { seedHarmonyProject } from './harmony-hap-dep-seed.mjs'
import { buildEnvironment } from './package-config.mjs'
import { updateFeedUrl } from './package-config.mjs'
import ota from './ota-source.cjs'
import { versionCodeOf } from './version-format.mjs'
import { writeHarmonyOhpmVersions } from './version.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// 映射规则在 version-format（纯函数、无 fs），这里转出去，调用点不用改
export { versionCodeOf }

/**
 * 把版本写进 app.json5。包名可选由 OHOS_BUNDLE_NAME 覆盖（默认用仓库里的值）；
 * 版本号一律从 desktop 的 version 推导，避免两个平台发不同版本。
 * 快捷方式里的包名必须和 app.json5 一致，否则长按图标点进去没有响应。
 * ohpm 清单的版本由 writeHarmonyOhpmVersions 写入，与发版脚本同一处。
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
  const shortcuts = join(project, 'harmony/electron/src/main/resources/base/profile/shortcuts_config.json')
  if (existsSync(shortcuts)) {
    const shortcutText = readFileSync(shortcuts, 'utf8')
    if (!/"bundleName"\s*:/.test(shortcutText)) throw new Error(`${shortcuts} 里没有 bundleName，快捷方式点不开`)
    writeFileSync(shortcuts, shortcutText.replace(/("bundleName"\s*:\s*)"[^"]*"/, `$1"${bundle}"`))
  }
  writeHarmonyOhpmVersions(project, values.versionName)
  console.log(`  包名 ${bundle}，版本 ${values.versionName}（versionCode ${values.versionCode}）`)
  return { bundle, versionCode: Number(values.versionCode), versionName: values.versionName }
}


function hvigor(project, args, environment) {
  const dir = join(project, 'harmony')
  execFileSync('ohpm', ['install', '--all'], { cwd: dir, stdio: 'inherit', env: buildEnvironment(environment) })
  execFileSync('hvigorw', args, { cwd: dir, stdio: 'inherit', env: buildEnvironment(environment) })
}

/** hvigor 的产物名跟着工程目录走；固定取 outputs/default 下最新的那个 */
function findArtifact(dir, suffix) {
  if (!existsSync(dir)) return undefined
  const matches = readdirSync(dir).filter(name => name.endsWith(suffix)).sort()
  return matches.length ? join(dir, matches[matches.length - 1]) : undefined
}

export function buildOhosDesktop(project, { environment = process.env } = {}) {
  const harmony = join(project, 'harmony')
  const version = applyVersion(project, environment)
  const basename = `MonkeyAI-${version.versionName}-ohos-arm64`

  console.log('build：使用当前安装配置重新编译桌面壳')
  rmSync(join(project, 'apps/desktop/out'), { recursive: true, force: true })
  const selected = ota.profileSource(environment, project)
  const feed = updateFeedUrl(selected === undefined ? environment.MONKEYAI_UPDATE_BASE_URL : selected, { os: 'ohos', arch: 'arm64' })
  execFileSync(process.execPath, ['--run', 'build'], { cwd: join(project, 'apps/desktop'), stdio: 'inherit', env: { ...buildEnvironment(environment), MONKEYAI_CLIENT_FEED: feed ?? '' } })

  console.log('stage：摆放运行时与构建产物')
  seedHarmonyProject(project, { environment: buildEnvironment(environment) })

  // 清除本工程旧输出，避免签到旧包；发行目录由 package-ohos 编排时清理。
  for (const dir of [join(harmony, 'electron/build'), join(harmony, 'build')]) {
    rmSync(join(dir, 'default/outputs'), { recursive: true, force: true })
  }

  console.log('build：assembleHap（release）')
  hvigor(project, ['assembleHap', '--mode', 'module', '-p', 'product=default', '-p', 'buildMode=release', '--no-daemon'], environment)
  const hap = findArtifact(join(harmony, 'electron/build/default/outputs/default'), '-unsigned.hap')
  if (!hap) throw new Error('hvigor 没有产出未签名 HAP')
  console.log(`  ${hap}`)

  console.log('build：assembleApp（release）')
  hvigor(project, ['assembleApp', '-p', 'product=default', '-p', 'buildMode=release', '--no-daemon'], environment)
  const appTemplate = findArtifact(join(harmony, 'build/outputs/default'), '-unsigned.app')
  if (!appTemplate) console.log('  !! 没有找到 .app 模板，只产出 HAP')

  return { hap, appTemplate, version, basename }
}

if (isMain(import.meta.url)) {
  buildOhosDesktop(root)
}

// [INPUT]: 依赖 Go runtime 源码、协议生成校验、Desktop 版本和固定工具链配置。
// [OUTPUT]: 拒绝过期协议产物，按目标、构建标签与输出目录编译 runtime，写入许可；Windows 同时准备锁定的 WinPTY 资源。
// [POS]: 开发与打包共用的 runtime 构建脚本；二进制写入 Desktop 平台资源目录。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
// 把 Go 内核（apps/runtime）编成当前（或指定）平台的静态二进制，放到 apps/desktop/resources/bin/<os>-<arch>/，
// 与引擎同一个目录，electron-builder 再按 ${os}-${arch} 复制到 Resources/bin/。纯 Go、CGO 关闭，任何机器都能交叉编译。
//
//   node scripts/runtime-go.mjs                      当前平台
//   node scripts/runtime-go.mjs --os win --arch x64  交叉编译
//
// 版本号取 apps/desktop/package.json 的版本注入进二进制（runtime/status 与 ready 行里报的就是它）。
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { isMain } from './is-main.mjs'
import { goEnvironment } from './toolchains.mjs'
import { buildRuntimeLicenses } from './runtime-licenses.mjs'
import { prepareRuntimeWinpty } from './native-win7.mjs'
import { buildEnvironment } from './package-config.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** 目标平台的二进制路径；desktop 开发时与打包时都从这里取 */
export function runtimeBinaryPath(project, { os, arch }) {
  return join(project, 'apps/desktop/resources/bin', `${os}-${arch}`, os === 'win' ? 'monkeyai-runtime.exe' : 'monkeyai-runtime')
}

export async function buildRuntime(project, { os, arch, output, tags = [], environment = buildEnvironment() }) {
  // ohos 用 linux/arm64：鸿蒙内核直接执行标准 ELF，CGO 关闭的静态 Go 可执行文件可直接运行。
  const GOOS = { mac: 'darwin', win: 'windows', linux: 'linux', ohos: 'linux' }[os]
  const GOARCH = { x64: 'amd64', arm64: 'arm64' }[arch]
  if (!GOOS || !GOARCH) throw new Error(`unsupported target ${os}-${arch}`)
  execFileSync(process.execPath, [join(project, 'scripts/gen-go-methods.mjs'), '--check'], { cwd: project, env: environment, stdio: 'inherit' })
  const out = output ?? runtimeBinaryPath(project, { os, arch })
  mkdirSync(dirname(out), { recursive: true })
  const { version } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
  const env = goEnvironment(project, { ...environment, CGO_ENABLED: '0', GOOS, GOARCH })
  console.log(`building monkeyai-runtime ${version} for ${GOOS}/${GOARCH} → ${out}`)
  try {
    execFileSync('go', ['build', '-trimpath', '-buildvcs=false', '-mod=readonly', ...(tags.length ? ['-tags', tags.join(',')] : []), '-ldflags', `-s -w -X github.com/chaitin/MonkeyAI/runtime/internal/app.Version=${version}`, '-o', out, './cmd/monkeyai-runtime'], {
      cwd: join(project, 'apps/runtime'),
      stdio: 'inherit',
      env,
    })
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('找不到 go：运行时是 Go 程序，请安装 Go（docs/BUILDING.md）；具体版本由 apps/runtime/go.mod 的 toolchain 行固定，go 命令会自己下载', { cause: error })
    throw error
  }
  buildRuntimeLicenses(project, { directory: dirname(out), env, tags })
  // Windows 10 1809 一代没有可用的 ConPTY，runtime 在这些系统上改用旁边 winpty/ 目录里的锁定 WinPTY；两版 Windows 包都带。
  if (os === 'win') await prepareRuntimeWinpty({ output: join(dirname(out), 'winpty') })
  console.log(`done: ${(statSync(out).size / 1024 / 1024).toFixed(1)} MB`)
  return out
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      os: { type: 'string', default: { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform] },
      arch: { type: 'string', default: process.arch === 'arm64' ? 'arm64' : 'x64' },
    },
  })
  await buildRuntime(root, values)
}

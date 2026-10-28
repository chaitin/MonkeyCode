// [INPUT]: 依赖锁定的 OhMyAgent 源码、Git 来源、目标平台和统一 Go 工具链。
// [OUTPUT]: 编译目标平台的引擎二进制，支持独立组包的输出目录，并同步两端模型能力表。
// [POS]: 开发与发行共用的引擎构建入口；构建前后复核来源，不修改引擎源码。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
// 把 ohmyagent 从源码编成当前（或指定）平台的静态二进制，放到 apps/desktop/resources/bin/<os>-<arch>/，
// electron-builder 再按 ${os}-${arch} 复制到 Resources/bin/。纯 Go、CGO 关闭，所以任何机器都能交叉编译。
//
//   node scripts/engine.mjs                      当前平台
//   node scripts/engine.mjs --os win --arch x64  交叉编译
// 默认构建 vendor/ohmyagent 子模块锁定的提交；开发时可显式设置 MONKEYAI_OHMYAGENT_SRC。
import { execFileSync } from 'node:child_process'
import { mkdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { syncEngineModels } from './engine-models.mjs'
import { resolveEngineSource } from './engine-source.mjs'
import { goEnvironment } from './toolchains.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { values } = parseArgs({
  options: {
    os: { type: 'string', default: { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform] },
    arch: { type: 'string', default: process.arch === 'arm64' ? 'arm64' : 'x64' },
    src: { type: 'string' },
    'out-dir': { type: 'string' },
  },
})

// ohos 用 linux/arm64：鸿蒙内核直接执行标准 ELF，CGO 关闭的静态 Go 可执行文件可直接运行。
const GOOS = { mac: 'darwin', win: 'windows', linux: 'linux', ohos: 'linux' }[values.os]
const GOARCH = { x64: 'amd64', arm64: 'arm64' }[values.arch]
if (!GOOS || !GOARCH) throw new Error(`unsupported target ${values.os}-${values.arch}`)
const options = { source: values.src ?? process.env.MONKEYAI_OHMYAGENT_SRC, revision: process.env.MONKEYAI_OHMYAGENT_REV }
const source = resolveEngineSource(root, options)

const outDir = values['out-dir'] ? resolve(values['out-dir']) : join(root, 'apps/desktop/resources/bin', `${values.os}-${values.arch}`)
const out = join(outDir, GOOS === 'windows' ? 'ohmyagent.exe' : 'ohmyagent')
mkdirSync(outDir, { recursive: true })

const { version, revision, dirty } = source
console.log(`building ohmyagent ${version} for ${GOOS}/${GOARCH} → ${out}`)
// 版本由上面的 Git 校验注入，避免 Go 把外层桌面仓库的 commit 当成引擎版本。
// 引擎子模块的 go.mod 没有 toolchain 行，GOTOOLCHAIN 让它也用 apps/runtime/go.mod 固定的那个 Go 版本。
execFileSync('go', ['build', '-trimpath', '-buildvcs=false', '-mod=readonly', '-ldflags', `-s -w -X github.com/chaitin/ohmyagent/internal/buildinfo.Version=${version}`, '-o', out, './cmd/ohmyagent'], {
  cwd: source.directory,
  stdio: 'inherit',
  env: goEnvironment(root, { ...process.env, CGO_ENABLED: '0', GOOS, GOARCH }),
})
console.log(`done: ${(statSync(out).size / 1024 / 1024).toFixed(1)} MB`)
const after = resolveEngineSource(root, options)
if (after.revision !== revision || after.dirty !== dirty) throw new Error('OhMyAgent source changed during the build')
syncEngineModels(source.directory, root, dirty ? revision + '-dirty' : revision)

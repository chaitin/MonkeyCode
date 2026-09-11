// 把 ohmyagent 从源码编成当前（或指定）平台的静态二进制，放到 apps/desktop/resources/bin/<os>-<arch>/，
// electron-builder 再按 ${os}-${arch} 复制到 Resources/bin/。纯 Go、CGO 关闭，所以任何机器都能交叉编译。
//
//   node scripts/engine.mjs                      当前平台
//   node scripts/engine.mjs --os win --arch x64  交叉编译
//   MONKEYAI_OHMYAGENT_SRC=/path/to/OhMyAgent    源码目录（默认 ../../chaitin/OhMyAgent，相对仓库根）
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { syncEngineThinking } from './engine-thinking.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { values } = parseArgs({
  options: {
    os: { type: 'string', default: { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform] },
    arch: { type: 'string', default: process.arch === 'arm64' ? 'arm64' : 'x64' },
    src: { type: 'string', default: process.env.MONKEYAI_OHMYAGENT_SRC ?? resolve(root, '../../chaitin/OhMyAgent') },
  },
})

const GOOS = { mac: 'darwin', win: 'windows', linux: 'linux' }[values.os]
const GOARCH = { x64: 'amd64', arm64: 'arm64' }[values.arch]
if (!GOOS || !GOARCH) throw new Error(`unsupported target ${values.os}-${values.arch}`)
if (!existsSync(join(values.src, 'go.mod'))) throw new Error(`ohmyagent source not found at ${values.src} (set MONKEYAI_OHMYAGENT_SRC)`)

const outDir = join(root, 'apps/desktop/resources/bin', `${values.os}-${values.arch}`)
const out = join(outDir, GOOS === 'windows' ? 'ohmyagent.exe' : 'ohmyagent')
mkdirSync(outDir, { recursive: true })

// 用实际源码 commit 标识引擎；工作区有未提交改动时追加 -dirty，避免和纯提交构建混淆。
const commit = execFileSync('git', ['-C', values.src, 'rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim()
const revision = execFileSync('git', ['-C', values.src, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
if (process.env.MONKEYAI_OHMYAGENT_REV && process.env.MONKEYAI_OHMYAGENT_REV !== revision) throw new Error('OhMyAgent source does not match the requested build revision')
const dirty = execFileSync('git', ['-C', values.src, 'status', '--porcelain'], { encoding: 'utf8' }).trim() !== ''
if (process.env.MONKEYAI_OHMYAGENT_REV && dirty) throw new Error('A revision-locked engine build requires a clean source tree')
const version = `${commit}${dirty ? '-dirty' : ''}`
console.log(`building ohmyagent ${version} for ${GOOS}/${GOARCH} → ${out}`)
execFileSync('go', ['build', '-trimpath', '-ldflags', `-s -w -X github.com/chaitin/ohmyagent/internal/buildinfo.Version=${version}`, '-o', out, './cmd/ohmyagent'], {
  cwd: values.src,
  stdio: 'inherit',
  env: { ...process.env, CGO_ENABLED: '0', GOOS, GOARCH },
})
console.log(`done: ${(statSync(out).size / 1024 / 1024).toFixed(1)} MB`)
syncEngineThinking(values.src, root, dirty ? revision + '-dirty' : revision)

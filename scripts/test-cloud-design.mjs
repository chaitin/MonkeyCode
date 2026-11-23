/**
 * [INPUT]: 依赖当前架构的新旧单文件 runtime 各自内嵌的引擎、Go 测试程序和 Docker。
 * [OUTPUT]: 在离线 Linux 容器内验收设计注册、选模、生成与文件读取，按原生或跨架构运行分配等待时间。
 * [POS]: 单文件设计能力的发行门禁，普通用户在未预装组件的镜像直接运行 serve。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { prepareNodeRuntime } from './node-runtime.mjs'
import { runtimeArtifactPath, runtimeTarget } from './runtime-release.mjs'
import { goEnvironment } from './toolchains.mjs'

const project = fileURLToPath(new URL('../', import.meta.url))
const { values } = parseArgs({ options: { previous: { type: 'string' }, artifact: { type: 'string' }, arch: { type: 'string', default: process.arch } } })
const { arch, goarch } = runtimeTarget(values.arch)
const { version } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
const binary = resolve(values.artifact ?? join(project, 'dist/runtime', runtimeArtifactPath(version, arch)))
const image = 'monkeyai-runtime-systemd:test-' + arch
const platform = 'linux/' + goarch
// 首次注册要解压并校验随包文件，重启还要再次校验。仿真沿用安装验收的架构判断。
const registrationSeconds = arch === process.arch ? 25 : 120
const stage = mkdtempSync(join(tmpdir(), 'monkeyai-cloud-design-'))
const run = (command, args, options = {}) => execFileSync(command, args, { cwd: project, stdio: 'inherit', ...options })

// 与云电脑宿主一样，在隔离容器内让待验二进制释放自己的引擎。
function prepareArtifact(source, name) {
  const target = join(stage, name)
  mkdirSync(target)
  const runtime = join(target, 'monkeyai-runtime')
  copyFileSync(source, runtime)
  chmodSync(runtime, 0o755)
  const engine = openSync(join(target, 'ohmyagent'), 'wx', 0o755)
  try {
    const install = '/opt/input setup --install-only --run-as "$(id -nu 1000)" --json >&2 && cat "$(dirname "$(readlink -f /usr/local/bin/monkeyai-runtime)")/ohmyagent"'
    run('docker', ['run', '--rm', '--platform', platform, '--network', 'none', '-v', runtime + ':/opt/input:ro',
      '--entrypoint', '/bin/sh', image, '-ec', install], { stdio: ['ignore', engine, 'inherit'] })
  } finally {
    closeSync(engine)
  }
}

try {
  chmodSync(stage, 0o755)
  const node = await prepareNodeRuntime(project, arch)
  copyFileSync(join(node, 'monkeyai-node'), join(stage, 'monkeyai-node'))
  const { build } = createRequire(resolve(project, 'apps/browser-extension/package.json'))('esbuild')
  await build({ entryPoints: [join(project, 'apps/design-provider/test/cloud-image-smoke.mjs')], outfile: join(stage, 'smoke.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node24' })
  run('go', ['test', '-c', '-o', join(stage, 'service.test'), './cmd/monkeyai-runtime'], {
    cwd: join(project, 'apps/runtime'),
    env: goEnvironment(project, { ...process.env, GOOS: 'linux', GOARCH: goarch, CGO_ENABLED: '0' }),
  })
  run('docker', ['build', '--platform', platform, '-t', image, '-f', 'scripts/fixtures/runtime-systemd.Dockerfile', 'scripts/fixtures'])
  prepareArtifact(binary, 'current')
  if (values.previous) prepareArtifact(resolve(values.previous), 'previous')
  run('docker', ['run', '--rm', '--platform', platform, '--network', 'none', '--user', '1000:1000',
    '-e', 'MONKEYAI_DESIGN_SMOKE_RUNTIME=/test/current/monkeyai-runtime', '-e', 'HOME=/tmp', '-e', 'TMPDIR=/tmp', '-e', 'MONKEYAI_DESIGN_SMOKE_CLIENT=/test/smoke.cjs', '-e', 'MONKEYAI_STANDALONE_ENGINE_BIN=/test/current/ohmyagent',
    '-e', `MONKEYAI_DESIGN_SMOKE_REGISTRATION_TIMEOUT=${registrationSeconds}s`,
    ...(values.previous ? ['-e', 'MONKEYAI_DESIGN_SMOKE_PREVIOUS=/test/previous/monkeyai-runtime'] : []),
    '-v', stage + ':/test:ro', '--entrypoint', '/test/service.test', image,
    '-test.run=^TestCloudDesignImagePackage$', '-test.v', `-test.timeout=${2 * registrationSeconds + 70}s`])
} finally {
  rmSync(stage, { force: true, recursive: true })
}

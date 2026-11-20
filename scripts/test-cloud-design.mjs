/**
 * [INPUT]: 依赖当前架构的云设计归档、锁定引擎、Go 测试程序和 Docker。
 * [OUTPUT]: 在离线 Linux 容器内经设备中转验收注册、选模、整图生成与文件读取。
 * [POS]: 云电脑镜像组件的发行门禁，使用普通用户和只读组件目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { runtimeTarget } from './runtime-release.mjs'
import { goEnvironment } from './toolchains.mjs'

const project = fileURLToPath(new URL('../', import.meta.url))
const { values } = parseArgs({ options: { arch: { type: 'string', default: process.arch } } })
const { arch, goarch } = runtimeTarget(values.arch)
const archive = join(project, 'dist/cloud-design', 'linux-' + arch, 'monkeyai-design-linux-' + arch + '.tar.gz')
const image = 'monkeyai-runtime-systemd:test-' + arch
const platform = 'linux/' + goarch
const stage = mkdtempSync(join(tmpdir(), 'monkeyai-cloud-design-'))
const component = join(stage, 'design')
const run = (command, args, options = {}) => execFileSync(command, args, { cwd: project, stdio: 'inherit', ...options })

try {
  chmodSync(stage, 0o755)
  mkdirSync(component)
  run('tar', ['-xzf', archive, '-C', component])
  const { build } = createRequire(resolve(project, 'apps/browser-extension/package.json'))('esbuild')
  await build({ entryPoints: [join(project, 'apps/design-provider/test/cloud-image-smoke.mjs')], outfile: join(stage, 'smoke.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node24' })
  run(process.execPath, ['scripts/engine.mjs', '--os', 'linux', '--arch', arch, '--out-dir', stage])
  run('go', ['test', '-c', '-o', join(stage, 'service.test'), './cmd/monkeyai-runtime'], {
    cwd: join(project, 'apps/runtime'),
    env: goEnvironment(project, { ...process.env, GOOS: 'linux', GOARCH: goarch, CGO_ENABLED: '0' }),
  })
  run('docker', ['build', '--platform', platform, '-t', image, '-f', 'scripts/fixtures/runtime-systemd.Dockerfile', 'scripts/fixtures'])
  run('docker', ['run', '--rm', '--platform', platform, '--network', 'none', '--user', '1000:1000',
    '-e', 'HOME=/tmp', '-e', 'TMPDIR=/tmp', '-e', 'MONKEYAI_DESIGN_SMOKE_CLIENT=/test/smoke.cjs', '-e', 'MONKEYAI_STANDALONE_ENGINE_BIN=/test/ohmyagent',
    '-v', stage + ':/test:ro', '-v', component + ':/opt/monkeyai/design:ro', '--entrypoint', '/test/service.test', image,
    '-test.run=^TestCloudDesignImagePackage$', '-test.v', '-test.timeout=2m'])
} finally {
  rmSync(stage, { force: true, recursive: true })
}

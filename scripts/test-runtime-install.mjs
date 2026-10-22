/**
 * [INPUT]: 依赖单文件产物、Docker、Go 测试与隔离 systemd 镜像。
 * [OUTPUT]: 原生验证发行签名互通、运行环境、设备证明、安装授权、升级与重启；不向容器复制签名私钥。
 * [POS]: 安装发布门禁；只复制测试程序和发行物，不挂载工作区或宿主数据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes, generateKeyPairSync } from 'node:crypto'
import { parseArgs } from 'node:util'
import { goEnvironment } from './toolchains.mjs'
import { runtimeArtifactPath, createRuntimeRelease, signRuntimeRelease } from './runtime-release.mjs'
const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { values } = parseArgs({ options: { artifact: { type: 'string' } } })
const { version } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
const artifact = resolve(values.artifact ?? join(project, 'dist/runtime', runtimeArtifactPath(version)))
if (!existsSync(artifact)) throw new Error('Build the single-file runtime before running the installation test')
const directory = join(project, '.cache/runtime-install-test')
mkdirSync(directory, { recursive: true })
const binary = join(directory, 'systemd.test'), deployment = join(directory, 'deployment.test'), distribution = join(directory, 'distribution.test')
for (const [target, module] of [[binary, './cmd/monkeyai-runtime'], [deployment, './internal/deployment'], [distribution, './internal/distribution']]) {
  execFileSync('go', ['test', '-c', '-o', target, module], { cwd: join(project, 'apps/runtime'), env: goEnvironment(project, { ...process.env, GOOS: 'linux', GOARCH: 'amd64', CGO_ENABLED: '0' }), stdio: 'inherit' })
}
const vector = join(directory, 'release-vector.json')
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const manifest = createRuntimeRelease({ version, runtimeRevision: 'node-fixture-runtime', engineRevision: 'node-fixture-engine', binary: artifact })
writeFileSync(vector, JSON.stringify({ envelope: signRuntimeRelease(manifest, privateKey.export({ type: 'pkcs8', format: 'pem' }), 'runtime-v1'), publicKey: publicKey.export({ type: 'spki', format: 'pem' }), sha256: manifest.artifacts[0].sha256 }))
const image = 'monkeyai-runtime-systemd:test', container = 'monkeyai-runtime-test-' + randomBytes(6).toString('hex')
const docker = args => execFileSync('docker', args, { cwd: project, stdio: 'inherit', timeout: 600_000 })
docker(['build', '--platform', 'linux/amd64', '-t', image, '-f', 'scripts/fixtures/runtime-systemd.Dockerfile', 'scripts/fixtures'])
try {
  docker(['run', '-d', '--name', container, '--platform', 'linux/amd64', '--privileged', '--cgroupns=private', '--tmpfs', '/run', '--tmpfs', '/run/lock', '--tmpfs', '/tmp', image])
  docker(['cp', artifact, `${container}:/opt/installer`])
  docker(['cp', binary, `${container}:/opt/systemd.test`])
  docker(['cp', deployment, `${container}:/opt/deployment.test`])
  docker(['cp', distribution, `${container}:/opt/distribution.test`])
  docker(['cp', vector, `${container}:/opt/release-vector.json`])
  docker(['exec', '-e', 'MONKEYAI_TEST_RELEASE_VECTOR=/opt/release-vector.json', container, '/opt/distribution.test', '-test.v', '-test.timeout=1m'])
  docker(['exec', container, '/opt/deployment.test', '-test.v', '-test.timeout=1m'])
  docker(['exec', '-e', 'MONKEYAI_TEST_SYSTEMD=isolated-container', '-e', 'MONKEYAI_TEST_SYSTEMD_INSTALLER=/opt/installer', container, '/opt/systemd.test', '-test.run=^(TestStandaloneSystemdInstallation|TestStandaloneWaitsForDeviceBinding)$', '-test.v', '-test.timeout=5m'])
  const status = () => JSON.parse(execFileSync('docker', ['exec', container, '/usr/local/bin/monkeyai-runtime', 'status'], { encoding: 'utf8', timeout: 15000 }))
  const before = status()
  docker(['restart', '--timeout', '20', container])
  const deadline = Date.now() + 30_000
  for (;;) {
    let after
    try { after = status() } catch {}
    if (after?.running && after.authorized && after.machineId === before.machineId) break
    if (Date.now() >= deadline) throw new Error('systemd did not restore the authorized installation after container restart')
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  const pid = execFileSync('docker', ['exec', container, 'systemctl', 'show', '-p', 'MainPID', '--value', 'monkeyai-runtime'], { encoding: 'utf8', timeout: 15000 }).trim()
  const environment = execFileSync('docker', ['exec', container, 'cat', `/proc/${pid}/environ`], { timeout: 15000 }).toString().split('\0')
  for (const value of ['HOME=/home/developer', 'WORKSPACE_TEST_ENV=from_login_profile', 'WORKSPACE_CONFIG_ENV=from_service_config']) {
    if (!environment.includes(value)) throw new Error('Rebooted service did not restore the configured user environment')
  }
  console.log('[runtime-install] container restart preserved identity and user environment; the test control plane is now offline')
} finally {
  try { docker(['stop', '--timeout', '20', container]) } finally { docker(['rm', '-f', container]) }
}

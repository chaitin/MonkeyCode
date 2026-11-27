/**
 * [INPUT]: 依赖单文件产物、Docker、Go 测试与含 bash/tcsh 的隔离 Linux 镜像。
 * [OUTPUT]: 按 --arch 在对应 Linux 容器验证 bash/tcsh 的 systemd 生命周期、手动启动、维护互斥和升级卸载。跨架构仿真单独计算整组验收时限。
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
import { runtimeTarget, runtimeArtifactPath, createRuntimeRelease, signRuntimeRelease } from './runtime-release.mjs'
const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { values } = parseArgs({ options: { artifact: { type: 'string' }, arch: { type: 'string', default: 'x64' } } })
const { arch, goarch } = runtimeTarget(values.arch)
const { version } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
const artifact = resolve(values.artifact ?? join(project, 'dist/runtime', runtimeArtifactPath(version, arch)))
if (!existsSync(artifact)) throw new Error('Build the single-file runtime before running the installation test')
const directory = join(project, '.cache/runtime-install-test', arch)
mkdirSync(directory, { recursive: true })
const binary = join(directory, 'systemd.test'), deployment = join(directory, 'deployment.test'), distribution = join(directory, 'distribution.test')
for (const [target, module] of [[binary, './cmd/monkeyai-runtime'], [deployment, './internal/deployment'], [distribution, './internal/distribution']]) {
  execFileSync('go', ['test', '-c', '-o', target, module], { cwd: join(project, 'apps/runtime'), env: goEnvironment(project, { ...process.env, GOOS: 'linux', GOARCH: goarch, CGO_ENABLED: '0' }), stdio: 'inherit' })
}
const vector = join(directory, 'release-vector.json')
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const manifest = createRuntimeRelease({ version, runtimeRevision: 'node-fixture-runtime', engineRevision: 'node-fixture-engine', binary: artifact, arch })
writeFileSync(vector, JSON.stringify({ envelope: signRuntimeRelease(manifest, privateKey.export({ type: 'pkcs8', format: 'pem' })), publicKey: publicKey.export({ type: 'spki', format: 'pem' }), sha256: manifest.artifacts[0].sha256 }))
const image = `monkeyai-runtime-systemd:test-${arch}`
const platform = `linux/${goarch}`
// 同一测试进程会执行多轮完整安装和升级，仿真时复制和校验整个发行包更慢。
const lifecycleMinutes = arch === process.arch ? 5 : 15
const lifecycleTimeout = `-test.timeout=${lifecycleMinutes}m`
const docker = (args, timeout = 600_000) => execFileSync('docker', args, { cwd: project, stdio: 'inherit', timeout })
docker(['build', '--platform', platform, '-t', image, '-f', 'scripts/fixtures/runtime-systemd.Dockerfile', 'scripts/fixtures'])
// 每种默认 shell 使用全新容器，完整生命周期不能复用上一轮的账号、安装记录或状态。
for (const shell of ['/bin/bash', '/bin/tcsh']) {
  const container = 'monkeyai-runtime-test-' + shell.slice('/bin/'.length) + '-' + randomBytes(6).toString('hex')
  console.log(`[runtime-install] verifying default shell ${shell}`)
  try {
    docker(['run', '-d', '--name', container, '--platform', platform, '--privileged', '--cgroupns=private', '--tmpfs', '/run', '--tmpfs', '/run/lock', '--tmpfs', '/tmp', image])
    docker(['cp', artifact, `${container}:/opt/installer`])
    docker(['cp', binary, `${container}:/opt/systemd.test`])
    docker(['cp', deployment, `${container}:/opt/deployment.test`])
    docker(['cp', distribution, `${container}:/opt/distribution.test`])
    docker(['cp', vector, `${container}:/opt/release-vector.json`])
    docker(['exec', '-e', 'MONKEYAI_TEST_RELEASE_VECTOR=/opt/release-vector.json', container, '/opt/distribution.test', '-test.v', '-test.timeout=1m'])
    docker(['exec', container, '/opt/deployment.test', '-test.v', '-test.timeout=1m'])
    docker(['exec', '-e', `MONKEYAI_TEST_EMULATED=${arch === process.arch ? '0' : '1'}`, '-e', 'MONKEYAI_TEST_SYSTEMD=isolated-container', '-e', 'MONKEYAI_TEST_SYSTEMD_INSTALLER=/opt/installer', '-e', `MONKEYAI_TEST_SYSTEMD_SHELL=${shell}`, container, '/opt/systemd.test', '-test.run=^(TestStandaloneSystemdInstallation|TestStandaloneWaitsForDeviceBinding)$', '-test.v', lifecycleTimeout], (lifecycleMinutes + 1) * 60_000)
    const read = args => execFileSync('docker', ['exec', container, ...args], { encoding: 'utf8', timeout: 15000 })
    const status = () => JSON.parse(read(['/usr/local/bin/monkeyai-runtime', 'status']))
    const before = status()
    docker(['exec', container, 'rm', '/home/developer/profile-uid'])
    docker(['restart', '--timeout', '20', container])
    const deadline = Date.now() + 30_000
    for (;;) {
      let after
      try { after = status() } catch {}
      if (after?.running && after.authorized && after.machineId === before.machineId) break
      if (Date.now() >= deadline) throw new Error(`${shell}: systemd did not restore the authorized installation after container restart`)
      await new Promise(resolve => setTimeout(resolve, 250))
    }
    const pid = read(['systemctl', 'show', '-p', 'MainPID', '--value', 'monkeyai-runtime']).trim()
    const environment = read(['cat', `/proc/${pid}/environ`]).split('\0')
    for (const value of ['HOME=/home/developer', `SHELL=${shell}`, 'WORKSPACE_TEST_ENV=from_login_profile', 'WORKSPACE_CONFIG_ENV=from_service_config']) {
      if (!environment.includes(value)) throw new Error(`${shell}: rebooted service did not restore ${value}`)
    }
    if (!environment.some(value => value.startsWith('PATH=/home/developer/toolbin:')) || environment.some(value => value.startsWith('ROOT_ONLY_TEST_ENV='))) throw new Error(`${shell}: rebooted service lost the user PATH or inherited root environment`)
    const processStatus = read(['cat', `/proc/${pid}/status`])
    const uid = /^Uid:\s+(.+)$/m.exec(processStatus)?.[1].trim().split(/\s+/)
    const groups = /^Groups:\s*(.*)$/m.exec(processStatus)?.[1].trim().split(/\s+/)
    if (!uid?.length || uid.some(value => value !== '1550') || !groups?.includes('1551')) throw new Error(`${shell}: rebooted service lost the selected user or supplementary groups`)
    if (read(['cat', '/home/developer/profile-uid']).trim() !== '1550') throw new Error(`${shell}: reboot did not execute the user login profile under its UID`)
    console.log(`[runtime-install] ${shell}: container restart preserved identity and user environment; the test control plane is now offline`)
  } finally {
    try { docker(['stop', '--timeout', '20', container]) } finally { docker(['rm', '-f', container]) }
  }
}

// 普通容器不启动 systemd；SYS_PTRACE 仅供测试读取降权进程的 /proc 环境。
const manualContainer = 'monkeyai-runtime-test-manual-' + randomBytes(6).toString('hex')
console.log('[runtime-install] verifying automatic manual mode without systemd')
try {
  docker(['run', '-d', '--name', manualContainer, '--platform', platform, '--tmpfs', '/run', '--cap-add=SYS_PTRACE', '--entrypoint', '/bin/sleep', image, 'infinity'])
  docker(['cp', artifact, `${manualContainer}:/opt/installer`])
  docker(['cp', binary, `${manualContainer}:/opt/manual.test`])
  docker(['exec', '-e', 'MONKEYAI_TEST_MANUAL_INSTALL=isolated-container', '-e', 'MONKEYAI_TEST_MANUAL_INSTALLER=/opt/installer', manualContainer, '/opt/manual.test', '-test.run=^TestStandaloneManualInstallation$', '-test.v', lifecycleTimeout], (lifecycleMinutes + 1) * 60_000)
  console.log('[runtime-install] manual mode preserved authorization and sessions without invoking systemctl')
} finally {
  docker(['rm', '-f', manualContainer])
}

/**
 * [INPUT]: 依赖锁定引擎、同架构设计组件、runtime 构建与许可脚本、显式发行配置和临时内嵌输入。
 * [OUTPUT]: 按 --arch 构建 Linux x64/arm64 完整包，仅替换目标架构输出，默认开发构建保护已有签名频道。正式构建先校验下载根与密钥，私钥不进入资源。
 * [POS]: Headless 发行入口；内嵌 OMA 与独立设计宿主所需资源，保持 Desktop 的独立构建方式。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, copyFileSync, chmodSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import { createPrivateKey, createPublicKey } from 'node:crypto'
import { runtimeInstallerConfig } from './runtime-installer-config.mjs'
import { buildRuntime } from './runtime-go.mjs'
import { buildRuntimeLicenses } from './runtime-licenses.mjs'
import { resolveEngineSource } from './engine-source.mjs'
import { goEnvironment } from './toolchains.mjs'
import { assertReleaseGate } from './release-gate.mjs'
import { buildEnvironment } from './package-config.mjs'
import { hash, checkDevelopmentOutput, createRuntimeRelease, signRuntimeRelease, stageRuntimeRelease, runtimeTarget, runtimeArtifactPath, runtimeLicensePath, runtimeChannelPath, runtimeDownloadBase, runtimeSigningKeyId } from './runtime-release.mjs'

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { values } = parseArgs({ options: { development: { type: 'boolean' }, out: { type: 'string' }, arch: { type: 'string', default: 'x64' } } })
const { arch, goarch } = runtimeTarget(values.arch)
if (process.env.MONKEYAI_OHMYAGENT_SRC || process.env.MONKEYAI_OHMYAGENT_REV) {
  throw new Error('Standalone runtime packages require the pinned engine; unset MONKEYAI_OHMYAGENT_SRC and MONKEYAI_OHMYAGENT_REV')
}
const output = resolve(values.out ?? join(project, 'dist/runtime'))
const protectDefaultOutput = values.development && !values.out
if (protectDefaultOutput) checkDevelopmentOutput(output, arch)
const { version } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
const signingKey = values.development ? undefined : process.env.MONKEYAI_RUNTIME_SIGNING_KEY
if (!values.development) {
  if (!signingKey?.trim()) throw new Error('MONKEYAI_RUNTIME_SIGNING_KEY is required for a published runtime')
  if (!process.env.MONKEYAI_UPDATE_BASE_URL?.trim()) throw new Error('MONKEYAI_UPDATE_BASE_URL is required for a published runtime')
}
const updates = runtimeInstallerConfig()
if (signingKey) {
  let publicKey
  try { publicKey = createPublicKey(createPrivateKey(signingKey)) } catch { throw new Error('Invalid MONKEYAI_RUNTIME_SIGNING_KEY') }
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('Invalid runtime signing configuration')
  const pem = publicKey.export({ type: 'spki', format: 'pem' })
  if (updates.keys[runtimeSigningKeyId] && updates.keys[runtimeSigningKeyId] !== pem) throw new Error('MONKEYAI_RUNTIME_PUBLIC_KEY does not match MONKEYAI_RUNTIME_SIGNING_KEY')
  updates.keys[runtimeSigningKeyId] = pem
}
const source = resolveEngineSource(project, {})
const runtimeRevision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: project, encoding: 'utf8' }).trim()
if (!values.development) {
  runtimeDownloadBase(process.env.MONKEYAI_UPDATE_BASE_URL)
  assertReleaseGate(project, version)
}
// 签名私钥仅留在本进程，所有构建子进程使用删除签名值后的环境。
const childEnvironment = buildEnvironment()
const payload = join(project, 'apps/runtime/internal/bundledengine/payload')
// 排他的构建输入目录也作为构建锁；失败不会覆盖另一轮的引擎输入。
mkdirSync(payload)
let stage
try {
  mkdirSync(output, { recursive: true })
  stage = mkdtempSync(join(output, '.stage-'))
  execFileSync(process.execPath, ['scripts/engine.mjs', '--os', 'linux', '--arch', arch, '--out-dir', stage], { cwd: project, env: childEnvironment, stdio: 'inherit' })
  execFileSync(process.execPath, ['scripts/package-cloud-design.mjs', '--arch', arch, '--out', payload], { cwd: project, env: childEnvironment, stdio: 'inherit' })
  const engine = readFileSync(join(stage, 'ohmyagent'))
  const env = goEnvironment(project, { ...childEnvironment, CGO_ENABLED: '0', GOOS: 'linux', GOARCH: goarch })
  const notice = buildRuntimeLicenses(project, { directory: stage, env, additional: [{ directory: source.directory, command: './cmd/ohmyagent', name: 'OhMyAgent', version: source.revision }] })
  const license = Buffer.concat([readFileSync(join(stage, notice.file)), readFileSync(join(payload, 'design-NOTICES.txt'))])
  writeFileSync(join(payload, 'ohmyagent.gz'), gzipSync(engine, { level: 9 }))
  writeFileSync(join(payload, 'LICENSES.txt'), license)
  writeFileSync(join(payload, 'manifest.json'), JSON.stringify({ schema: 1, development: Boolean(values.development), version, runtimeRevision, engineRevision: source.revision, os: 'linux', arch: goarch, engineSize: engine.length, engineSha256: hash(engine), licenseSha256: hash(license), updates }))
  const binary = join(stage, runtimeArtifactPath(version, arch))
  await buildRuntime(project, { os: 'linux', arch, output: binary, tags: ['bundled'], environment: childEnvironment })
  chmodSync(binary, 0o755)
  copyFileSync(join(payload, 'LICENSES.txt'), join(stage, runtimeLicensePath(version, arch)))
  rmSync(join(dirname(binary), notice.file), { force: true })
  const after = resolveEngineSource(project, {})
  if (after.revision !== source.revision || after.dirty !== source.dirty) throw new Error('Engine source changed during runtime packaging')
  if (!values.development) assertReleaseGate(project, version)
  const manifest = createRuntimeRelease({ version, runtimeRevision, engineRevision: source.revision, binary, arch })
  writeFileSync(join(dirname(binary), 'release.json'), JSON.stringify(manifest, null, 2) + '\n')
  if (signingKey) writeFileSync(join(stage, runtimeChannelPath(arch)), JSON.stringify(signRuntimeRelease(manifest, signingKey)) + '\n')
  else {
    console.log('[runtime-package] development artifact: no signed download channel; do not publish')
  }
  writeFileSync(join(dirname(binary), 'SHA256SUMS.txt'), manifest.artifacts.map(a => `${a.sha256}  ${basename(a.path)}`).join('\n') + '\n')
  if (protectDefaultOutput) checkDevelopmentOutput(output, arch)
  stageRuntimeRelease(stage, output, manifest)
  console.log(`[runtime-package] ${join(output, runtimeArtifactPath(version, arch))}`)
} finally {
  if (stage) rmSync(stage, { recursive: true, force: true })
  rmSync(payload, { recursive: true, force: true })
}

/**
 * [INPUT]: 依赖锁定引擎、runtime 构建与许可脚本、显式发行配置和临时内嵌输入。
 * [OUTPUT]: 生成引擎来源一致的 Linux x64 安装程序、签名清单及许可；拒绝环境覆盖，私钥不进入资源。
 * [POS]: Headless 发行入口；先编 OMA 再内嵌，保持 Desktop 的独立构建方式。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, rmSync, copyFileSync, chmodSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import { createPublicKey } from 'node:crypto'
import { runtimeInstallerConfig } from './runtime-installer-config.mjs'
import { buildRuntime } from './runtime-go.mjs'
import { buildRuntimeLicenses } from './runtime-licenses.mjs'
import { resolveEngineSource } from './engine-source.mjs'
import { goEnvironment } from './toolchains.mjs'
import { assertReleaseGate } from './release-gate.mjs'
import { buildEnvironment } from './package-config.mjs'
import { hash, createRuntimeRelease, signRuntimeRelease, runtimeArtifactPath, runtimeDownloadBase } from './runtime-release.mjs'

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { values } = parseArgs({ options: { development: { type: 'boolean' }, out: { type: 'string' } } })
if (process.env.MONKEYAI_OHMYAGENT_SRC || process.env.MONKEYAI_OHMYAGENT_REV) {
  throw new Error('Standalone runtime packages require the pinned engine; unset MONKEYAI_OHMYAGENT_SRC and MONKEYAI_OHMYAGENT_REV')
}
const output = resolve(values.out ?? join(project, 'dist/runtime'))
const { version } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
const source = resolveEngineSource(project, {})
const runtimeRevision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: project, encoding: 'utf8' }).trim()
const signingKey = values.development ? undefined : process.env.MONKEYAI_RUNTIME_SIGNING_KEY
const keyId = process.env.MONKEYAI_RUNTIME_KEY_ID?.trim() || 'runtime-v1'
const updates = runtimeInstallerConfig()
if (signingKey) {
  const publicKey = createPublicKey(signingKey)
  if (publicKey.asymmetricKeyType !== 'ed25519' || !/^[a-zA-Z0-9_-]{1,64}$/.test(keyId)) throw new Error('Invalid runtime signing configuration')
  updates.keys[keyId] = publicKey.export({ type: 'spki', format: 'pem' })
}
if (!values.development) {
  if (!signingKey) throw new Error('MONKEYAI_RUNTIME_SIGNING_KEY is required for a published runtime')
  runtimeDownloadBase(process.env.MONKEYAI_UPDATE_BASE_URL)
  assertReleaseGate(project, version)
}
// 签名私钥仅留在本进程，所有构建子进程使用删除签名值后的环境。
const childEnvironment = buildEnvironment()
const payload = join(project, 'apps/runtime/internal/bundledengine/payload')
// 排他的构建输入目录也作为构建锁；失败不会覆盖另一轮的引擎输入。
mkdirSync(payload)
try {
  const stage = join(output, '.stage')
  mkdirSync(stage, { recursive: true })
  execFileSync(process.execPath, ['scripts/engine.mjs', '--os', 'linux', '--arch', 'x64', '--out-dir', stage], { cwd: project, env: childEnvironment, stdio: 'inherit' })
  const engine = readFileSync(join(stage, 'ohmyagent'))
  const env = goEnvironment(project, { ...childEnvironment, CGO_ENABLED: '0', GOOS: 'linux', GOARCH: 'amd64' })
  const notice = buildRuntimeLicenses(project, { directory: stage, env, additional: [{ directory: source.directory, command: './cmd/ohmyagent', name: 'OhMyAgent', version: source.revision }] })
  const license = readFileSync(join(stage, notice.file))
  writeFileSync(join(payload, 'ohmyagent.gz'), gzipSync(engine, { level: 9 }))
  writeFileSync(join(payload, 'LICENSES.txt'), license)
  writeFileSync(join(payload, 'manifest.json'), JSON.stringify({ schema: 1, development: Boolean(values.development), version, runtimeRevision, engineRevision: source.revision, os: 'linux', arch: 'amd64', engineSize: engine.length, engineSha256: hash(engine), licenseSha256: hash(license), updates }))
  const binary = join(output, runtimeArtifactPath(version))
  await buildRuntime(project, { os: 'linux', arch: 'x64', output: binary, tags: ['bundled'], environment: childEnvironment })
  chmodSync(binary, 0o755)
  copyFileSync(join(payload, 'LICENSES.txt'), join(dirname(binary), 'LICENSES.txt'))
  const after = resolveEngineSource(project, {})
  if (after.revision !== source.revision || after.dirty !== source.dirty) throw new Error('Engine source changed during runtime packaging')
  if (!values.development) assertReleaseGate(project, version)
  const manifest = createRuntimeRelease({ version, runtimeRevision, engineRevision: source.revision, binary })
  writeFileSync(join(output, 'release.json'), JSON.stringify(manifest, null, 2) + '\n')
  mkdirSync(join(output, 'channels'), { recursive: true })
  if (signingKey) writeFileSync(join(output, 'channels/stable.json'), JSON.stringify(signRuntimeRelease(manifest, signingKey, keyId)) + '\n')
  else {
    rmSync(join(output, 'channels/stable.json'), { force: true })
    console.log('[runtime-package] development artifact: no signed download channel; do not publish')
  }
  writeFileSync(join(output, 'SHA256SUMS.txt'), manifest.artifacts.map(a => `${a.sha256}  ${a.path}`).join('\n') + '\n')
  rmSync(stage, { recursive: true, force: true })
  console.log(`[runtime-package] ${binary}`)
} finally {
  rmSync(payload, { recursive: true, force: true })
}

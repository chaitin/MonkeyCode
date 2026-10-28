/**
 * [INPUT]: 依赖发行格式、公开配置、Ed25519、隔离产物与真实组包入口。
 * [OUTPUT]: 验证路径、摘要、单公钥验签和私钥隔离；引擎来源覆盖在组包前拒绝。
 * [POS]: Headless 发布门禁的离线回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, verify } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRuntimeRelease, signRuntimeRelease, runtimeArtifactPath, verifyRuntimeArtifacts, verifyRuntimeEnvelope } from './runtime-release.mjs'
import { runtimeInstallerConfig } from './runtime-installer-config.mjs'

test('release manifest binds the exact ELF and rejects a replaced file', t => {
  const directory = mkdtempSync(join(tmpdir(), 'runtime-release-'))
  t.after(() => rmSync(directory, { force: true, recursive: true }))
  const binary = join(directory, runtimeArtifactPath('26.1019.7')), content = Buffer.alloc(64)
  content.writeUInt32BE(0x7f454c46); content[4] = 2; content.writeUInt16LE(62, 18)
  mkdirSync(dirname(binary), { recursive: true }); writeFileSync(binary, content)
  const manifest = createRuntimeRelease({ version: '26.1019.7', runtimeRevision: 'runtime', engineRevision: 'engine', binary })
  verifyRuntimeArtifacts(directory, manifest)
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const envelope = signRuntimeRelease(manifest, privateKey.export({ type: 'pkcs8', format: 'pem' }))
  assert.equal(verify(null, Buffer.from(envelope.payload, 'base64'), publicKey, Buffer.from(envelope.signature, 'base64')), true)
  const { keys } = runtimeInstallerConfig({ MONKEYAI_RUNTIME_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }) })
  assert.deepEqual(verifyRuntimeEnvelope(envelope, keys), manifest)
  assert.throws(() => verifyRuntimeEnvelope({ ...envelope, keyId: 'unknown' }, keys), /Untrusted/)
  content[50] = 1; writeFileSync(binary, content)
  assert.throws(() => verifyRuntimeArtifacts(directory, manifest), /checksum mismatch/)
})

test('client configuration accepts one public key and never inherits the signing key', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }), publicPem = publicKey.export({ type: 'spki', format: 'pem' })
  const config = runtimeInstallerConfig({ MONKEYAI_UPDATE_BASE_URL: 'https://release.test/desktop/', MONKEYAI_RUNTIME_PUBLIC_KEY: publicPem, MONKEYAI_RUNTIME_SIGNING_KEY: privatePem })
  assert.deepEqual(config, { base: 'https://release.test/desktop/runtime/', keys: { 'runtime-v1': publicPem } })
  assert.equal(JSON.stringify(config).includes('PRIVATE KEY'), false)
  assert.throws(() => runtimeInstallerConfig({ MONKEYAI_RUNTIME_PUBLIC_KEY: privatePem }), /only Ed25519 public keys/)
  assert.throws(() => runtimeInstallerConfig({ MONKEYAI_RUNTIME_PUBLIC_KEY: publicPem + privatePem }), /only Ed25519 public keys/)
  assert.deepEqual(runtimeInstallerConfig({}), { base: '', keys: {} })
})

test('standalone packaging rejects engine overrides before resolving or building sources', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  for (const key of ['MONKEYAI_OHMYAGENT_SRC', 'MONKEYAI_OHMYAGENT_REV']) {
    const environment = { ...process.env, MONKEYAI_OHMYAGENT_SRC: '', MONKEYAI_OHMYAGENT_REV: '', [key]: 'review-source-override' }
    assert.throws(() => execFileSync(process.execPath, ['scripts/package-runtime.mjs', '--development'], { cwd: root, env: environment, stdio: 'pipe' }), error => {
      assert.match(error.stderr.toString(), /Standalone runtime packages require the pinned engine/)
      assert.doesNotMatch(error.stdout.toString(), /building ohmyagent/)
      return true
    })
  }
})

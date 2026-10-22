/**
 * [INPUT]: 依赖发行格式、公开配置、真实 Ed25519 与隔离产物。
 * [OUTPUT]: 验证单文件路径、字节摘要、签名及私钥不进入客户端配置。
 * [POS]: Headless 发布门禁的离线回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, verify } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRuntimeRelease, signRuntimeRelease, runtimeArtifactPath, verifyRuntimeArtifacts } from './runtime-release.mjs'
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
  const envelope = signRuntimeRelease(manifest, privateKey.export({ type: 'pkcs8', format: 'pem' }), 'runtime-v1')
  assert.equal(verify(null, Buffer.from(envelope.payload, 'base64'), publicKey, Buffer.from(envelope.signature, 'base64')), true)
  content[50] = 1; writeFileSync(binary, content)
  assert.throws(() => verifyRuntimeArtifacts(directory, manifest), /checksum mismatch/)
})

test('client configuration accepts public keys only and never inherits the signing key', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }), publicPem = publicKey.export({ type: 'spki', format: 'pem' })
  const config = runtimeInstallerConfig({ MONKEYAI_UPDATE_BASE_URL: 'https://release.test/desktop/', MONKEYAI_RUNTIME_PUBLIC_KEY: publicPem, MONKEYAI_RUNTIME_SIGNING_KEY: privatePem })
  assert.equal(config.base, 'https://release.test/desktop/runtime/')
  assert.equal(config.keys['runtime-v1'], publicPem)
  assert.equal(JSON.stringify(config).includes('PRIVATE KEY'), false)
  assert.throws(() => runtimeInstallerConfig({ MONKEYAI_RUNTIME_PUBLIC_KEY: privatePem }), /only Ed25519 public keys/)
  assert.throws(() => runtimeInstallerConfig({ MONKEYAI_RUNTIME_PUBLIC_KEY: publicPem + privatePem }), /only Ed25519 public keys/)
  assert.deepEqual(runtimeInstallerConfig({}), { base: '', keys: {} })
})

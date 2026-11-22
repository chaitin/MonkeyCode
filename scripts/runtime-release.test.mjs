/**
 * [INPUT]: 依赖发行格式、公开配置、Ed25519、隔离产物与真实组包入口。
 * [OUTPUT]: 验证 x64/arm64 输出隔离、ELF 错配拒绝、版本文件、单公钥验签及私钥隔离，检查默认开发构建遇到签名输出即停止。未检出引擎时配置检查仍先执行，配置通过后保留来源门禁。
 * [POS]: Headless 发布门禁的离线回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, verify } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRuntimeRelease, signRuntimeRelease, stageRuntimeRelease, runtimeArtifactPath, runtimeLicensePath, runtimeChannelPath, verifyRuntimeArtifacts, verifyRuntimeEnvelope } from './runtime-release.mjs'
import { runtimeInstallerConfig } from './runtime-installer-config.mjs'

for (const arch of ['x64', 'arm64']) {
  const other = arch === 'arm64' ? 'x64' : 'arm64'
  test(`${arch}: release manifest binds the exact ELF and rejects a replaced file`, t => {
    const directory = mkdtempSync(join(tmpdir(), 'runtime-release-'))
    t.after(() => rmSync(directory, { force: true, recursive: true }))
    const binary = join(directory, runtimeArtifactPath('26.1019.7', arch)), content = Buffer.alloc(64)
    content.writeUInt32BE(0x7f454c46); content[4] = 2; content[5] = 1; content.writeUInt16LE(arch === 'arm64' ? 183 : 62, 18)
    mkdirSync(dirname(binary), { recursive: true }); writeFileSync(binary, content)
    const manifest = createRuntimeRelease({ version: '26.1019.7', runtimeRevision: 'runtime', engineRevision: 'engine', binary, arch })
    assert.throws(() => createRuntimeRelease({ ...manifest, binary, arch: other }), /must be Linux/)
    for (const change of [{ arch: other }, { os: 'darwin' }, { arch: '../x64' }]) {
      assert.throws(() => verifyRuntimeArtifacts(directory, { ...manifest, artifacts: [{ ...manifest.artifacts[0], ...change }] }), /Invalid runtime artifact manifest/)
    }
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

  test(`${arch}: staging replaces only the completed platform output and removes old development artifacts`, t => {
    const root = mkdtempSync(join(tmpdir(), 'runtime-staging-'))
    t.after(() => rmSync(root, { force: true, recursive: true }))
    const output = join(root, 'output'), platform = join(output, 'linux', arch)
    mkdirSync(platform, { recursive: true })
    mkdirSync(join(output, 'linux', other))
    writeFileSync(join(output, 'keep.txt'), 'other output')
    writeFileSync(join(output, 'linux', other, 'keep.txt'), 'other platform')
    writeFileSync(join(platform, 'monkeyai-runtime-old-development'), 'old build')
    const { privateKey } = generateKeyPairSync('ed25519')
    const prepare = (version, signed) => {
      const staged = mkdtempSync(join(root, 'prepared-')), binary = join(staged, runtimeArtifactPath(version, arch)), bytes = Buffer.alloc(64)
      bytes.writeUInt32BE(0x7f454c46); bytes[4] = 2; bytes[5] = 1; bytes.writeUInt16LE(arch === 'arm64' ? 183 : 62, 18)
      mkdirSync(dirname(binary), { recursive: true }); writeFileSync(binary, bytes)
      const manifest = createRuntimeRelease({ version, runtimeRevision: 'runtime', engineRevision: 'engine', binary, arch })
      writeFileSync(join(dirname(binary), 'release.json'), JSON.stringify(manifest))
      writeFileSync(join(staged, runtimeLicensePath(version, arch)), 'licenses')
      writeFileSync(join(dirname(binary), 'SHA256SUMS.txt'), `${manifest.artifacts[0].sha256}  ${basename(binary)}\n`)
      if (signed) writeFileSync(join(staged, runtimeChannelPath(arch)), JSON.stringify(signRuntimeRelease(manifest, privateKey.export({ type: 'pkcs8', format: 'pem' }))))
      return { staged, manifest, binary }
    }
    const first = prepare('26.1019.7', true)
    stageRuntimeRelease(first.staged, output, first.manifest)
    const expected = ['LICENSES-26.1019.7.txt', 'SHA256SUMS.txt', 'latest.json', `monkeyai-runtime-26.1019.7-linux-${arch}`, 'release.json']
    assert.deepEqual(readdirSync(platform).sort(), expected)
    const failed = prepare('26.1019.8', false)
    writeFileSync(failed.binary, 'corrupt build')
    assert.throws(() => stageRuntimeRelease(failed.staged, output, failed.manifest), /checksum mismatch/)
    assert.deepEqual(readdirSync(platform).sort(), expected)
    assert.equal(JSON.parse(readFileSync(join(platform, 'release.json'))).version, '26.1019.7')
    const next = prepare('26.1019.8', false)
    stageRuntimeRelease(next.staged, output, next.manifest)
    assert.deepEqual(readdirSync(platform).sort(), ['LICENSES-26.1019.8.txt', 'SHA256SUMS.txt', `monkeyai-runtime-26.1019.8-linux-${arch}`, 'release.json'])
    assert.equal(JSON.parse(readFileSync(join(platform, 'release.json'))).version, '26.1019.8')
    assert.equal(readFileSync(join(output, 'keep.txt'), 'utf8'), 'other output')
    assert.equal(readFileSync(join(output, 'linux', other, 'keep.txt'), 'utf8'), 'other platform')
  })

}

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

test('required installer configuration rejects missing values before creating a distributable app', () => {
  const { publicKey } = generateKeyPairSync('ed25519')
  const environment = { MONKEYAI_UPDATE_BASE_URL: 'https://download.test/', MONKEYAI_RUNTIME_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }) }
  assert.deepEqual(runtimeInstallerConfig(environment, { required: true }), runtimeInstallerConfig(environment))
  for (const name of Object.keys(environment)) {
    for (const value of [undefined, '', '   ']) assert.throws(() => runtimeInstallerConfig({ ...environment, [name]: value }, { required: true }), new RegExp(name))
  }
  assert.throws(() => runtimeInstallerConfig({ ...environment, MONKEYAI_RUNTIME_PUBLIC_KEY: '-----BEGIN PUBLIC KEY-----\nnot-a-key' }, { required: true }), /MONKEYAI_RUNTIME_PUBLIC_KEY/)
})

function standaloneFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'runtime-package-preflight-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'scripts'))
  for (const entry of readdirSync(new URL('.', import.meta.url), { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.mjs') && !entry.name.endsWith('.test.mjs')) {
      copyFileSync(new URL(entry.name, import.meta.url), join(root, 'scripts', entry.name))
    }
  }
  cpSync(new URL('../build/toolchains', import.meta.url), join(root, 'build/toolchains'), { recursive: true })
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ version: '26.1019.7' }))
  return root
}

test('packaging entry points reject missing installer trust and invalid signing input before building', t => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const standalone = standaloneFixture(t)
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }), publicPem = publicKey.export({ type: 'spki', format: 'pem' })
  const otherPublic = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' })
  const environment = { ...process.env, MONKEYAI_OHMYAGENT_SRC: '', MONKEYAI_OHMYAGENT_REV: '', MONKEYAI_RUNTIME_SIGNING_KEY: '', MONKEYAI_RUNTIME_PUBLIC_KEY: '', MONKEYAI_UPDATE_BASE_URL: '' }
  const cases = [
    ['scripts/package-runtime.mjs', ['--development', '--arch', 'amd64'], {}, /Unsupported runtime architecture/],
    ['scripts/package.mjs', ['--linux', '--x64', '--unsigned'], {}, /MONKEYAI_UPDATE_BASE_URL/],
    ['scripts/package.mjs', ['--linux', '--x64', '--unsigned'], { MONKEYAI_UPDATE_BASE_URL: 'https://download.test' }, /MONKEYAI_RUNTIME_PUBLIC_KEY/],
    ['scripts/package.mjs', ['--win7', '--unsigned'], { MONKEYAI_UPDATE_BASE_URL: 'https://download.test' }, /MONKEYAI_RUNTIME_PUBLIC_KEY/],
    ['scripts/package-ohos.mjs', [], { MONKEYAI_UPDATE_BASE_URL: 'https://download.test' }, /MONKEYAI_RUNTIME_PUBLIC_KEY/],
    ['scripts/package-runtime.mjs', [], {}, /MONKEYAI_RUNTIME_SIGNING_KEY/],
    ['scripts/package-runtime.mjs', [], { MONKEYAI_RUNTIME_SIGNING_KEY: privatePem }, /MONKEYAI_UPDATE_BASE_URL/],
    ['scripts/package-runtime.mjs', [], { MONKEYAI_UPDATE_BASE_URL: 'https://download.test', MONKEYAI_RUNTIME_SIGNING_KEY: publicPem }, /MONKEYAI_RUNTIME_SIGNING_KEY/],
    ['scripts/package-runtime.mjs', [], { MONKEYAI_UPDATE_BASE_URL: 'https://download.test', MONKEYAI_RUNTIME_SIGNING_KEY: privatePem, MONKEYAI_RUNTIME_PUBLIC_KEY: otherPublic }, /does not match/],
  ]
  for (const [script, args, changes, expected] of cases) {
    const directory = script === 'scripts/package-runtime.mjs' ? standalone : root
    assert.throws(() => execFileSync(process.execPath, [script, ...args], { cwd: directory, env: { ...environment, ...changes }, stdio: 'pipe' }), error => {
      const output = error.stdout.toString() + error.stderr.toString()
      assert.match(output, expected)
      assert.doesNotMatch(output, /building ohmyagent|building monkeyai-runtime|已清空构建输入/)
      assert.ok(!output.includes(privatePem))
      return true
    })
    if (directory === standalone) {
      assert.equal(existsSync(join(standalone, 'dist')), false)
      assert.equal(existsSync(join(standalone, 'apps/runtime/internal/bundledengine/payload')), false)
    }
  }
})

test('default development build preserves the installed signed output before any build starts', t => {
  const project = standaloneFixture(t)
  const channel = join(project, 'dist/runtime', runtimeChannelPath('arm64'))
  mkdirSync(dirname(channel), { recursive: true })
  writeFileSync(channel, 'existing signed channel')
  assert.throws(() => execFileSync(process.execPath, ['scripts/package-runtime.mjs', '--development', '--arch', 'arm64'], {
    cwd: project, env: { ...process.env, MONKEYAI_OHMYAGENT_SRC: '', MONKEYAI_OHMYAGENT_REV: '' }, stdio: 'pipe',
  }), error => /--out dist\/runtime-dev/.test(error.stderr.toString()))
  assert.equal(readFileSync(channel, 'utf8'), 'existing signed channel')
})

test('valid standalone signing configuration still requires the pinned engine before creating build inputs', t => {
  const root = standaloneFixture(t)
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const environment = { ...process.env, MONKEYAI_OHMYAGENT_SRC: '', MONKEYAI_OHMYAGENT_REV: '',
    MONKEYAI_RUNTIME_SIGNING_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    MONKEYAI_RUNTIME_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }), MONKEYAI_UPDATE_BASE_URL: 'https://download.test' }
  assert.throws(() => execFileSync(process.execPath, ['scripts/package-runtime.mjs'], { cwd: root, env: environment, stdio: 'pipe' }), error => {
    assert.match(error.stderr.toString(), /OhMyAgent submodule is not initialized/)
    assert.doesNotMatch(error.stdout.toString(), /building ohmyagent|building monkeyai-runtime/)
    return true
  })
  assert.equal(existsSync(join(root, 'dist')), false)
  assert.equal(existsSync(join(root, 'apps/runtime/internal/bundledengine/payload')), false)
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

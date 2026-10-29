/**
 * [INPUT]: 依赖公证环境、CI 打包入口与临时子进程替身。
 * [OUTPUT]: 验证默认配置校验、runtime 公钥透传、未签名凭据隔离与参数透传、密钥生命周期及退出码。
 * [POS]: CI 发行执行边界回归；所有密钥均为测试生成的数据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { withNotarizationEnvironment } from './notarization.mjs'

const runtimePublicKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' })

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
const credentials = { APPLE_API_KEY_P8: privateKey, APPLE_API_KEY_ID: 'ABC123DE45', APPLE_API_ISSUER: '11111111-2222-4333-8444-555555555555', CSC_LINK: 'fixture-signing-certificate', CSC_KEY_PASSWORD: '' }

function temporary(t) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-notarization-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('team API keys use a private temporary file, override legacy credentials, and are removed after packaging', async t => {
  const root = temporary(t)
  const source = { ...credentials, APPLE_API_KEY_P8: '\n' + privateKey, APPLE_API_KEY_ID: ' ABC123DE45 ', APPLE_ID: 'legacy@example.invalid', APPLE_APP_SPECIFIC_PASSWORD: 'legacy-fixture', APPLE_TEAM_ID: 'TEAM123456', npm_config_user_agent: 'pnpm/11.5.0', OTHER_BUILD_OPTION: 'preserved' }
  const original = { ...source }
  let file
  const result = await withNotarizationEnvironment(async env => {
    file = env.APPLE_API_KEY
    assert.equal(readFileSync(file, 'utf8'), privateKey)
    if (process.platform !== 'win32') {
      assert.equal(statSync(file).mode & 0o777, 0o600)
      assert.equal(statSync(dirname(file)).mode & 0o777, 0o700)
    }
    assert.equal(env.APPLE_API_KEY_ID, credentials.APPLE_API_KEY_ID)
    assert.equal(env.APPLE_API_ISSUER, credentials.APPLE_API_ISSUER)
    for (const name of ['APPLE_API_KEY_P8', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD']) assert.equal(Object.hasOwn(env, name), false)
    assert.equal(env.CSC_LINK, source.CSC_LINK)
    assert.equal(env.CSC_KEY_PASSWORD, '')
    assert.equal(env.OTHER_BUILD_OPTION, 'preserved')
    assert.equal(env.npm_config_user_agent, source.npm_config_user_agent)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(existsSync(file), true)
    return 'packaged'
  }, source, root)
  assert.equal(result, 'packaged')
  assert.equal(existsSync(file), false)
  assert.deepEqual(readdirSync(root), [])
  assert.deepEqual(source, original)
})

test('failed builds also remove the private key and preserve the original failure', async t => {
  const root = temporary(t)
  let file
  const failure = new Error('packaging failed')
  await assert.rejects(withNotarizationEnvironment(async env => { file = env.APPLE_API_KEY; throw failure }, credentials, root), error => error === failure)
  assert.equal(existsSync(file), false)
  assert.deepEqual(readdirSync(root), [])
})

test('missing API secrets retain the existing Apple ID or unsigned flow without creating files', async t => {
  const root = temporary(t)
  const source = { APPLE_API_KEY_P8: ' ', APPLE_API_KEY_ID: '', APPLE_API_ISSUER: '', APPLE_ID: 'owner@example.invalid', APPLE_APP_SPECIFIC_PASSWORD: 'app-specific-fixture', APPLE_TEAM_ID: 'TEAM123456' }
  await withNotarizationEnvironment(env => assert.deepEqual(env, { APPLE_API_KEY_ID: '', APPLE_API_ISSUER: '', APPLE_ID: source.APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD: source.APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID: source.APPLE_TEAM_ID }), source, root)
  await withNotarizationEnvironment(env => assert.deepEqual(env, {}), {}, root)
  assert.deepEqual(readdirSync(root), [])
})

test('partial, malformed or unsigned notarization inputs fail before packaging without printing private material', async t => {
  const root = temporary(t)
  for (const [patch, message] of [
    [{ APPLE_API_KEY_P8: '' }, /同时配置/], [{ APPLE_API_KEY_ID: '' }, /同时配置/], [{ APPLE_API_ISSUER: '' }, /同时配置/],
    [{ APPLE_API_KEY_ID: '../bad-id' }, /APPLE_API_KEY_ID/], [{ APPLE_API_ISSUER: 'TEAM123456' }, /Issuer ID/],
    [{ APPLE_API_KEY_P8: 'private-material-fixture' }, /\.p8/], [{ CSC_LINK: ' ' }, /MAC_CSC_LINK/],
  ]) {
    await assert.rejects(withNotarizationEnvironment(() => assert.fail('Invalid credentials must not reach packaging'), { ...credentials, ...patch }, root), error => {
      assert.match(error.message, message)
      assert.ok(!error.message.includes('private-material-fixture') && !error.message.includes(privateKey))
      return true
    })
    assert.deepEqual(readdirSync(root), [])
  }
})

test('the CI entry forwards build arguments and exit codes while cleaning the key after child-process failure', t => {
  const root = temporary(t)
  const scripts = join(root, 'scripts')
  const scratch = join(root, 'runner temp')
  mkdirSync(scripts)
  mkdirSync(scratch)
  copyFileSync(new URL('./package-ci.mjs', import.meta.url), join(scripts, 'package-ci.mjs'))
  copyFileSync(new URL('./notarization.mjs', import.meta.url), join(scripts, 'notarization.mjs'))
  copyFileSync(new URL('./package-config.mjs', import.meta.url), join(scripts, 'package-config.mjs'))
  // package-config 的 Windows 签名条件来自 win-sign.mjs，它再用 is-main.mjs 判断命令行入口
  for (const file of ['win-sign.mjs', 'is-main.mjs', 'runtime-installer-config.mjs', 'runtime-release.mjs']) copyFileSync(new URL('./' + file, import.meta.url), join(scripts, file))
  writeFileSync(join(scripts, 'package.mjs'), `
    import { existsSync, writeFileSync } from 'node:fs';
    writeFileSync(process.env.MONKEYAI_NOTARIZATION_REPORT, JSON.stringify({ args: process.argv.slice(2), runtimePublicKey: process.env.MONKEYAI_RUNTIME_PUBLIC_KEY, keyFile: process.env.APPLE_API_KEY, keyExists: existsSync(process.env.APPLE_API_KEY), hasRawKey: Object.hasOwn(process.env, 'APPLE_API_KEY_P8'), hasAppleId: Object.hasOwn(process.env, 'APPLE_ID') }));
    process.exit(Number(process.env.MONKEYAI_NOTARIZATION_EXIT));
  `)
  for (const exitCode of [0, 7]) {
    const report = join(root, 'report.json')
    const child = spawnSync(process.execPath, [join(scripts, 'package-ci.mjs'), '--mac', '--arm64'], { encoding: 'utf8', env: { ...process.env, ...credentials, MONKEYAI_UPDATE_BASE_URL: 'https://updates.example.test', MONKEYAI_RUNTIME_PUBLIC_KEY: runtimePublicKey, APPLE_ID: 'legacy@example.invalid', RUNNER_TEMP: scratch, MONKEYAI_NOTARIZATION_REPORT: report, MONKEYAI_NOTARIZATION_EXIT: String(exitCode) } })
    assert.ifError(child.error)
    assert.equal(child.status, exitCode, child.stderr)
    const result = JSON.parse(readFileSync(report, 'utf8'))
    assert.deepEqual(result.args, ['--mac', '--arm64'])
    assert.equal(result.runtimePublicKey, runtimePublicKey)
    assert.equal(result.keyExists, true)
    assert.equal(result.hasRawKey, false)
    assert.equal(result.hasAppleId, false)
    assert.equal(existsSync(result.keyFile), false)
    assert.deepEqual(readdirSync(scratch), [])
    assert.ok(!(child.stdout + child.stderr).includes(privateKey))
  }
})

test('incomplete Apple ID notarization is rejected before executing the build', async t => {
  const root = temporary(t)
  for (const source of [{ APPLE_ID: 'fixture@example.test' }, { APPLE_TEAM_ID: 'TEAM123456' }, { APPLE_ID: 'fixture@example.test', APPLE_APP_SPECIFIC_PASSWORD: 'fixture' }]) {
    await assert.rejects(withNotarizationEnvironment(() => assert.fail('partial credentials must not reach packaging'), source, root), /同时配置 APPLE_ID/)
  }
  assert.deepEqual(readdirSync(root), [])
})

test('CI 未签名参数透传且子进程不含签名公证凭据，默认模式仍拒绝无证书构建', t => {
  const root = temporary(t)
  const scripts = join(root, 'scripts')
  const scratch = join(root, 'runner temp')
  mkdirSync(scripts)
  mkdirSync(scratch)
  for (const file of ['package-ci.mjs', 'package-config.mjs', 'notarization.mjs', 'win-sign.mjs', 'is-main.mjs', 'runtime-installer-config.mjs', 'runtime-release.mjs']) copyFileSync(new URL('./' + file, import.meta.url), join(scripts, file))
  writeFileSync(join(scripts, 'package.mjs'), `
    import { writeFileSync } from 'node:fs';
    writeFileSync(process.env.REPORT, JSON.stringify({ args: process.argv.slice(2), runtimePublicKey: process.env.MONKEYAI_RUNTIME_PUBLIC_KEY, signing: Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(CSC_|WIN_CSC_|APPLE_|WIN_SIGN_)/.test(key))) }));
    process.exit(Number(process.env.EXIT_CODE));
  `)
  const report = join(root, 'report.json')
  const environment = { ...process.env, MONKEYAI_UPDATE_BASE_URL: 'https://updates.example.test', MONKEYAI_RUNTIME_PUBLIC_KEY: runtimePublicKey, CSC_LINK: '', WIN_CSC_LINK: 'fixture', APPLE_API_KEY_P8: 'invalid', APPLE_ID: 'partial', WIN_SIGN_TOKEN: 'partial', RUNNER_TEMP: scratch, REPORT: report }
  for (const os of ['mac', 'win', 'linux']) {
    for (const exitCode of [0, 7]) {
      const args = ['--' + os, '--x64', '--unsigned']
      const child = spawnSync(process.execPath, [join(scripts, 'package-ci.mjs'), ...args], { encoding: 'utf8', env: { ...environment, EXIT_CODE: String(exitCode) } })
      assert.ifError(child.error)
      assert.equal(child.status, exitCode, child.stderr)
      assert.deepEqual(JSON.parse(readFileSync(report, 'utf8')), { args, runtimePublicKey, signing: { CSC_IDENTITY_AUTO_DISCOVERY: 'false' } })
      assert.deepEqual(readdirSync(scratch), [])
    }
  }
  rmSync(report)
  const strict = spawnSync(process.execPath, [join(scripts, 'package-ci.mjs'), '--mac', '--x64'], { encoding: 'utf8', env: environment })
  assert.equal(strict.status, 1)
  assert.match(strict.stderr, /MAC_CSC_LINK/)
  assert.equal(existsSync(report), false)
})

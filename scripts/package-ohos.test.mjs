/**
 * [INPUT]: 依赖实际鸿蒙打包入口、Node 构建子进程和临时桌面壳。
 * [OUTPUT]: 验证旧壳重建、公钥进入新输出、签名凭据隔离，以及构建失败时停止组包。
 * [POS]: HAP 组包前的桌面壳回归；在 SDK 准备前终止，不冒充鸿蒙实机验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { packageOhos } from './package-ohos.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ohos-desktop-build-')), desktop = join(root, 'apps/desktop')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(desktop, 'out/main'), { recursive: true })
  mkdirSync(join(root, 'harmony/AppScope'), { recursive: true })
  writeFileSync(join(desktop, 'package.json'), JSON.stringify({ name: 'fixture-desktop', version: '26.1029.2', scripts: { build: 'node build.mjs' } }))
  writeFileSync(join(root, 'harmony/AppScope/app.json5'), JSON.stringify({ app: { bundleName: 'fixture.app', versionName: '0.0.0', versionCode: 1 } }))
  writeFileSync(join(desktop, 'out/main/old.js'), 'compiled without a public key')
  writeFileSync(join(desktop, 'build.mjs'), `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { runtimeInstallerConfig } from ${JSON.stringify(new URL('./runtime-installer-config.mjs', import.meta.url).href)};
    if (process.env.MONKEYAI_FIXTURE_BUILD_EXIT) process.exit(Number(process.env.MONKEYAI_FIXTURE_BUILD_EXIT));
    const config = runtimeInstallerConfig();
    mkdirSync('out/main', { recursive: true });
    writeFileSync('out/main/index.js', 'export default ' + JSON.stringify(config));
    writeFileSync('out/report.json', JSON.stringify({ config, bundle: process.env.OHOS_BUNDLE_NAME, privateNames: Object.keys(process.env).filter(key => /^(OHOS_(CERT_|PROFILE_|KEYSTORE_|KEY_PWD|STORE_PWD)|MONKEYAI_RUNTIME_SIGNING_KEY|ARTIFACTS_WEBDAV)/.test(key)) }));
  `)
  const publicKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' })
  const environment = { ...process.env, HARMONY_RUNTIME_DIR: '', MONKEYAI_UPDATE_BASE_URL: 'https://download.test', MONKEYAI_RUNTIME_PUBLIC_KEY: publicKey, OHOS_BUNDLE_NAME: 'fixture.fresh', MONKEYAI_RUNTIME_SIGNING_KEY: 'private-fixture' }
  for (const name of ['CERT', 'PROFILE', 'KEYSTORE']) {
    environment[`OHOS_${name}_BASE64`] = 'private-fixture'
    environment[`OHOS_${name}_PATH`] = 'private-fixture'
  }
  environment.OHOS_KEY_PWD = environment.OHOS_STORE_PWD = 'private-fixture'
  return { root, desktop, publicKey, environment }
}

test('HAP staging rebuilds the shell with current public configuration and no signing secrets', t => {
  const f = fixture(t)
  assert.throws(() => packageOhos(f.root, { unsigned: true, environment: f.environment }), /HARMONY_RUNTIME_DIR/)
  assert.equal(existsSync(join(f.desktop, 'out/main/old.js')), false)
  const report = JSON.parse(readFileSync(join(f.desktop, 'out/report.json'), 'utf8'))
  assert.deepEqual(report.config, { base: 'https://download.test/runtime/', keys: { 'runtime-v1': f.publicKey } })
  assert.equal(report.bundle, 'fixture.fresh')
  assert.deepEqual(report.privateNames, [])
  assert.equal(readFileSync(join(f.desktop, 'out/main/index.js'), 'utf8'), 'export default ' + JSON.stringify(report.config))
})

test('a failed desktop rebuild stops before staging a stale shell', t => {
  const f = fixture(t)
  assert.throws(() => packageOhos(f.root, { unsigned: true, environment: { ...f.environment, MONKEYAI_FIXTURE_BUILD_EXIT: '7' } }), error => Number.isInteger(error.status) && error.status > 0)
  assert.equal(existsSync(join(f.desktop, 'out/main/old.js')), false)
  assert.equal(existsSync(join(f.desktop, 'out/report.json')), false)
})

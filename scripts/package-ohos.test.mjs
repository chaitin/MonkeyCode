/**
 * [INPUT]: 依赖实际鸿蒙打包入口、Node 构建子进程及含快捷方式与 ohpm 清单的临时工程。
 * [OUTPUT]: 验证包名与版本同步、旧壳重建、公钥进入新输出、签名凭据隔离，以及构建失败时停止组包。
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

test('桌面 HAP 配置禁止压缩动态库，保留可执行文件声明', () => {
  const manifest = readFileSync(new URL('../harmony/electron/src/main/module.json5', import.meta.url), 'utf8')
  assert.match(manifest, /"compressNativeLibs"\s*:\s*false/)
  assert.match(manifest, /"executableBinaryPaths"\s*:\s*\[/)
})

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ohos-desktop-build-')), desktop = join(root, 'apps/desktop')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(desktop, 'out/main'), { recursive: true })
  mkdirSync(join(root, 'harmony/AppScope'), { recursive: true })
  mkdirSync(join(root, 'harmony/electron/src/main/resources/base/profile'), { recursive: true })
  writeFileSync(join(root, 'harmony/electron/src/main/resources/base/profile/shortcuts_config.json'), JSON.stringify({ shortcuts: [{ wants: [{ bundleName: 'fixture.app' }] }] }))
  for (const file of ['harmony/oh-package.json5', 'harmony/electron/oh-package.json5']) {
    writeFileSync(join(root, file), JSON.stringify({ version: '0.0.0' }))
  }
  writeFileSync(join(desktop, 'package.json'), JSON.stringify({ name: 'fixture-desktop', version: '26.1029.2', scripts: { build: 'node build.mjs' } }))
  writeFileSync(join(root, 'harmony/AppScope/app.json5'), JSON.stringify({ app: { bundleName: 'fixture.app', versionName: '0.0.0', versionCode: 1 } }))
  // 桌面壳的 applyVersion 会同步 ohpm 清单；缺一份就报错，所以夹具要和真实工程同构。
  for (const file of ['harmony/oh-package.json5', 'harmony/electron/oh-package.json5']) {
    mkdirSync(join(root, file, '..'), { recursive: true })
    writeFileSync(join(root, file), '{\n  "name": "fixture",\n  "version": "1.0.0",\n}\n')
  }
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
  const shortcuts = JSON.parse(readFileSync(join(f.root, 'harmony/electron/src/main/resources/base/profile/shortcuts_config.json'), 'utf8'))
  assert.equal(shortcuts.shortcuts[0].wants[0].bundleName, 'fixture.fresh')
  for (const file of ['harmony/oh-package.json5', 'harmony/electron/oh-package.json5']) {
    // 夹具按 .json5 的习惯带尾逗号，writeHarmonyOhpmVersions 只替换 version 的值、不重排格式，
    // 所以这里按文本核对；JSON.parse 会被尾逗号拒绝，那是夹具的写法而不是写回逻辑的问题。
    const text = readFileSync(join(f.root, file), 'utf8')
    assert.match(text, /"version"\s*:\s*"26\.1029\.2"/, `${file} 的 version 没有写成 26.1029.2`)
    assert.match(text, /,\n}\n$/, `${file} 的原有格式不该被重写`)
  }
  assert.deepEqual(report.privateNames, [])
  assert.equal(readFileSync(join(f.desktop, 'out/main/index.js'), 'utf8'), 'export default ' + JSON.stringify(report.config))
})

test('a failed desktop rebuild stops before staging a stale shell', t => {
  const f = fixture(t)
  assert.throws(() => packageOhos(f.root, { unsigned: true, environment: { ...f.environment, MONKEYAI_FIXTURE_BUILD_EXIT: '7' } }), error => Number.isInteger(error.status) && error.status > 0)
  assert.equal(existsSync(join(f.desktop, 'out/main/old.js')), false)
  assert.equal(existsSync(join(f.desktop, 'out/report.json')), false)
})

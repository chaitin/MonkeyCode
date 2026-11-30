/**
 * [INPUT]: 读取桌面语言清单、随包政策和原生权限配置，以临时工程执行组包准备。
 * [OUTPUT]: 验证离线正文、权限用途及范围、包名与版本同步、桌面壳重建与签名凭据隔离。
 * [POS]: 桌面 HAP 的源码资源与构建入口回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { packageOhos } from './package-ohos.mjs'
import { vendorPermissions, verifyPrivacyDocuments } from './harmony-hap-dep-seed.mjs'
import { DESKTOP_LOCALES, desktopLanguageDirection } from '../packages/protocol/src/desktop-locale.ts'

const resources = new URL('../harmony/electron/src/main/resources/', import.meta.url)
const nativeLocales = {
  'zh-CN': 'zh', 'zh-TW': 'zh_Hant', 'en-US': 'base', 'ja-JP': 'ja', 'ko-KR': 'ko',
  'es-419': 'es', 'fr-FR': 'fr', 'de-DE': 'de', 'ru-RU': 'ru', ar: 'ar',
}

function strings(file) {
  const entries = JSON.parse(readFileSync(file, 'utf8')).string
  return Object.fromEntries(entries.map(({ name, value }) => [name, value]))
}

test('每种桌面语言有完整的原生按钮、离线政策和对应书写方向', () => {
  assert.deepEqual(Object.keys(nativeLocales).sort(), DESKTOP_LOCALES.map(option => option.value).sort())
  const expected = Object.keys(strings(new URL('base/element/string.json', resources))).sort()
  const documents = new Set()
  for (const [locale, directory] of Object.entries(nativeLocales)) {
    const copy = strings(new URL(`${directory}/element/string.json`, resources))
    assert.deepEqual(Object.keys(copy).sort(), expected, locale)
    assert(Object.values(copy).every(value => typeof value === 'string' && value.trim()), locale)
    assert.notEqual(copy.privacy_agree, copy.privacy_disagree)
    assert.notEqual(copy.OpenNewWindow_label, 'OpenNewWindow')
    assert.equal(copy.EntryAbility_label, locale.startsWith('zh') ? '百智办公' : 'MonkeyAI')
    documents.add(copy.privacy_document)
    const html = readFileSync(new URL(`rawfile/${copy.privacy_document}`, resources), 'utf8')
    assert.match(html, new RegExp(`<html lang="${locale}"`))
    assert.equal(html.match(/<html[^>]* dir="([^"]+)"/)?.[1] ?? 'ltr', desktopLanguageDirection(locale))
    assert.equal(html.match(/<h2>/g)?.length, 9)
    assert.equal(html.match(/<li>/g)?.length, 20)
    assert.equal(html.match(/<h1>([^<]+)<\/h1>/)?.[1], html.match(/<title>([^<]+)<\/title>/)?.[1])
    assert.match(html, /<link rel="stylesheet" href="privacy\.css"/)
    assert.doesNotMatch(html, /<script\b|(?:href|src)="(?:https?:)?\/\//i)
  }
  assert.equal(documents.size, DESKTOP_LOCALES.length)
  assert(existsSync(new URL('rawfile/privacy.css', resources)))
})

test('构包前拒绝串用正文、错误方向和缺失的离线资源', t => {
  const project = mkdtempSync(join(tmpdir(), 'ohos-policy-'))
  t.after(() => rmSync(project, { recursive: true, force: true }))
  const root = join(project, 'harmony/electron/src/main/resources')
  cpSync(resources, root, { recursive: true })
  verifyPrivacyDocuments(project)
  const japanese = join(root, 'ja/element/string.json')
  const original = readFileSync(japanese, 'utf8')
  writeFileSync(japanese, original.replace('privacy_ja.html', 'privacy_en.html'))
  assert.throws(() => verifyPrivacyDocuments(project), /ja-JP.*privacy_en\.html/)
  writeFileSync(japanese, original)
  const arabic = join(root, 'rawfile/privacy_ar.html')
  const rtl = readFileSync(arabic, 'utf8')
  writeFileSync(arabic, rtl.replace('dir="rtl"', 'dir="ltr"'))
  assert.throws(() => verifyPrivacyDocuments(project), /ar.*privacy_ar\.html/)
  writeFileSync(arabic, rtl)
  rmSync(join(root, 'rawfile/privacy_ja.html'))
  assert.throws(() => verifyPrivacyDocuments(project), /ja 隐私政策：privacy_ja\.html/)
  cpSync(new URL('rawfile/privacy_ja.html', resources), join(root, 'rawfile/privacy_ja.html'))
  rmSync(join(root, 'rawfile/privacy.css'))
  assert.throws(() => verifyPrivacyDocuments(project), /privacy\.css/)
})

test('权限文案跟随上游实际声明，覆盖已有地区占位符和缺少的语言目录', t => {
  const project = mkdtempSync(join(tmpdir(), 'ohos-permissions-'))
  t.after(() => rmSync(project, { recursive: true, force: true }))
  const main = join(project, 'harmony/web_engine/src/main')
  const root = join(main, 'resources')
  const file = (directory) => join(root, directory, 'element/string.json')
  const manifest = join(main, 'module.json5')
  for (const directory of ['en_US', 'zh_TW', 'zh_Hans_HK', 'it']) {
    mkdirSync(join(root, directory, 'element'), { recursive: true })
    writeFileSync(file(directory), JSON.stringify({ string: [
      { name: 'microphone', value: 'upstream' }, { name: 'untouched', value: 'original' },
    ] }))
  }
  const putPermissions = names => writeFileSync(manifest, JSON.stringify({
    module: { requestPermissions: names.map(name => ({ name: 'ohos.permission.' + name })) },
  }, null, 2).replaceAll('\n', '\r\n'))
  putPermissions(['CAMERA', 'MICROPHONE', 'INTERNET'])
  vendorPermissions(project)
  let listed = JSON.parse(readFileSync(manifest, 'utf8')).module.requestPermissions
  assert.deepEqual(listed, [
    { name: 'ohos.permission.MICROPHONE', reason: '$string:microphone', usedScene: { abilities: ['EntryAbility'], when: 'inuse' } },
    { name: 'ohos.permission.INTERNET' },
  ])
  for (const directory of Object.values(nativeLocales)) {
    assert.deepEqual(Object.keys(strings(file(directory))), ['microphone'])
  }
  putPermissions(['MICROPHONE', 'READ_PASTEBOARD', 'INTERNET'])
  vendorPermissions(project)
  listed = JSON.parse(readFileSync(manifest, 'utf8')).module.requestPermissions
  assert.deepEqual(listed[1], { name: 'ohos.permission.READ_PASTEBOARD', reason: '$string:access_pasteboard', usedScene: { abilities: ['EntryAbility'], when: 'inuse' } })
  const localized = Object.values(nativeLocales).map(directory => strings(file(directory)))
  for (const key of ['microphone', 'access_pasteboard']) {
    assert(localized.every(copy => copy[key]?.trim()))
    assert.equal(new Set(localized.map(copy => copy[key])).size, localized.length)
  }
  for (const [region, fallback] of [['en_US', 'base'], ['zh_TW', 'zh_Hant'], ['zh_Hans_HK', 'zh']]) {
    assert.deepEqual(strings(file(region)), { microphone: strings(file(fallback)).microphone, untouched: 'original' })
  }
  assert.equal(strings(file('it')).microphone, 'upstream')
  const before = readFileSync(manifest, 'utf8')
  vendorPermissions(project)
  assert.equal(readFileSync(manifest, 'utf8'), before)
  assert.deepEqual(Object.values(nativeLocales).map(directory => strings(file(directory))), localized)
})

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

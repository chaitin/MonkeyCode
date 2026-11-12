import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildOhosMobile } from './build-ohos-mobile.mjs'
import { inspectHaps, signOhosBundle } from './harmony-hap-sign.mjs'
import { writeDesktopVersions } from './version.mjs'
import { discoverMaterial, resolveLocalInputs } from './sign-ohos.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-mobile-contract-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const dir of ['apps/desktop', 'mobile/harmony/AppScope', 'harmony/AppScope']) mkdirSync(join(root, dir), { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ version: '26.1031.1' }))
  writeFileSync(join(root, 'mobile/package.json'), JSON.stringify({ version: '1.0.0' }))
  for (const dir of ['harmony', 'mobile/harmony']) writeFileSync(join(root, dir, 'AppScope/app.json5'), '{"versionName":"1.0.0","versionCode":1}')
  // 发版同步会一并写 ohpm 清单；缺一份就报错，夹具要和真实工程同构。
  for (const file of ['harmony/oh-package.json5', 'harmony/electron/oh-package.json5', 'mobile/harmony/oh-package.json5', 'mobile/harmony/entry/oh-package.json5']) {
    mkdirSync(join(root, file, '..'), { recursive: true })
    writeFileSync(join(root, file), '{\n  "name": "fixture",\n  "version": "1.0.0",\n}\n')
  }
  return root
}

test('手机构建固定 prod、日期编码，透传 OTA 配置并隔离签名变量', t => {
  const root = fixture(t)
  const result = buildOhosMobile(root, { environment: { PATH: process.env.PATH, OHOS_KEY_PWD: '测试值', APP_RELEASE_URL: 'https://download.example.invalid/mobile/', APP_OTA_REQUIRED: '1' }, run(command, args, options) {
    if (command === 'unzip') {
      assert.equal(args.at(-1), 'resources/rawfile/hermes_bundle.hbc')
      return Buffer.from('c61fbc03c103191f', 'hex')
    }
    assert.equal(command, process.execPath)
    assert.deepEqual(args, ['scripts/build.mjs', '--mode', 'prod', '--version', '26.1031.1', '--version-code', '26103101'])
    assert.equal(options.cwd, join(root, 'mobile'))
    assert.equal(options.env.OHOS_KEY_PWD, undefined)
    assert.equal(options.env.APP_RELEASE_URL, 'https://download.example.invalid/mobile/')
    assert.equal(options.env.APP_OTA_REQUIRED, '1')
    const dir = join(root, 'mobile/harmony/entry/build/default/outputs/default')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'entry-default-unsigned.hap'), '')
  } })
  assert.equal(result.version, '26.1031.1')
  assert.throws(() => buildOhosMobile(root, { run() {} }), /没有产出/)
})

test('发版同步手机包和两个 AppScope', t => {
  const root = fixture(t)
  const files = writeDesktopVersions(root, '26.1102.3')
  assert.ok(files.includes('mobile/harmony/AppScope/app.json5'))
  assert.equal(JSON.parse(readFileSync(join(root, 'mobile/package.json'))).version, '26.1102.3')
  assert.equal(JSON.parse(readFileSync(join(root, 'mobile/harmony/AppScope/app.json5'))).versionCode, 26110203)
})

test('targeted Profile 仅在 targeted 模式选择，复用 release 证书和密钥库', t => {
  const root = fixture(t)
  const dir = join(root, 'signature/release')
  mkdirSync(dir, { recursive: true })
  // 仅创建空的测试文件，不读取实际签名材料。
  for (const name of ['release.cer', 'release.p12', 'normal.p7b', 'MonkeyAI-Release-TarGeted-Priv2Release.p7b', 'verify-old.p7b']) writeFileSync(join(dir, name), '')
  const normal = discoverMaterial('release', root)
  const targeted = discoverMaterial('targeted', root)
  assert.equal(normal.profile, join(dir, 'normal.p7b'))
  assert.equal(targeted.profile, join(dir, 'MonkeyAI-Release-TarGeted-Priv2Release.p7b'))
  assert.equal(targeted.cert, normal.cert)
  assert.equal(targeted.keystore, normal.keystore)
  rmSync(join(dir, 'MonkeyAI-Release-TarGeted-Priv2Release.p7b'))
  assert.throws(() => discoverMaterial('targeted', root), /没有 Targeted-Release Profile/)
  rmSync(join(dir, 'normal.p7b'))
  writeFileSync(join(dir, 'only-targeted.p7b'), '')
  assert.throws(() => discoverMaterial('release', root), /没有上架 Release Profile/)
})

test('签名默认收集找到的全部 HAP，允许仅手机端，显式 --hap 保留单包模式', t => {
  const root = fixture(t)
  assert.throws(() => resolveLocalInputs(root), /找不到 HAP/)
  const mobile = join(root, 'mobile/harmony/entry/build/default/outputs/default/entry-default-unsigned.hap')
  const desktop = join(root, 'harmony/electron/build/default/outputs/default/electron-default-unsigned.hap')
  for (const file of [mobile, desktop]) {
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, '')
    if (file === mobile) assert.deepEqual(resolveLocalInputs(root), { haps: [mobile], bundle: true })
  }
  assert.deepEqual(resolveLocalInputs(root), { haps: [desktop, mobile], bundle: true })
  assert.deepEqual(resolveLocalInputs(root, { hap: mobile }), { haps: [mobile], bundle: false })
  rmSync(mobile)
  assert.deepEqual(resolveLocalInputs(root), { haps: [desktop], bundle: true })
})

test('合包读取实际 HAP，拒绝版本/API/debug/模块名不一致', t => {
  const root = fixture(t)
  const base = { app: { bundleName: 'com.chaitin.monkeyai', bundleType: 'app', versionName: '26.1031.1', versionCode: 26103101, debug: false, buildMode: 'release', minAPIVersion: 60000020, targetAPIVersion: 260000026 }, module: { name: 'electron' } }
  const make = (name, row) => {
    const file = join(root, name + '.hap')
    execFileSync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.writestr("module.json",sys.argv[2]); z.close()', file, JSON.stringify(row)])
    return file
  }
  const a = make('desktop', base)
  const b = row => make('mobile', { ...base, module: { name: 'entry' }, ...row })
  assert.equal(inspectHaps([a, b({})]).length, 2)
  assert.throws(() => inspectHaps([a, b({ app: { ...base.app, versionCode: 1 } })]), /versionCode/)
  assert.throws(() => inspectHaps([a, b({ app: { ...base.app, debug: true } })]), /debug/)
  assert.throws(() => inspectHaps([a, b({ app: { ...base.app, minAPIVersion: 50000012 } })]), /minAPIVersion/)
  assert.throws(() => inspectHaps([a, b({ app: { ...base.app, multiAppMode: { multiAppModeType: 'multiInstance', maxCount: 1 } } })]), /multiAppMode/)
  assert.throws(() => inspectHaps([a, a]), /模块名重复/)
})

test('官方 multiApp 统一 pack.info 后，最终容器保持内层 HAP 原始字节', { skip: !process.env.DEVECO_HOME }, t => {
  const root = fixture(t)
  const haps = ['electron', 'entry'].map((name, i) => {
    const file = join(root, `${name}.hap`)
    const app = { bundleName: 'com.chaitin.monkeyai', bundleType: 'app', versionName: '26.1031.1', versionCode: 26103101, debug: false, buildMode: 'release', minAPIVersion: 60000020, targetAPIVersion: 260000026, compileSdkType: 'HarmonyOS', compileSdkVersion: '26.0.0.105' }
    const deviceType = i ? ['phone'] : ['2in1']
    const module = { name, type: 'entry', deviceTypes: deviceType, deliveryWithInstall: true, installationFree: false }
    const info = { summary: { app: { bundleName: app.bundleName, bundleType: app.bundleType, version: { code: app.versionCode, name: app.versionName } }, modules: [{ deviceType, distro: { moduleName: name, moduleType: 'entry', deliveryWithInstall: true, installationFree: false }, apiVersion: { compatible: 20, target: 26, releaseType: 'Release' } }] }, packages: [{ name, deviceType, moduleType: 'entry', deliveryWithInstall: true }] }
    execFileSync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.writestr("module.json",sys.argv[2]); z.writestr("pack.info",sys.argv[3]); z.close()', file, JSON.stringify({ app, module }), JSON.stringify(info)])
    return file
  })
  const artifacts = signOhosBundle({ haps, outDir: join(root, 'output'), basename: 'test', unsigned: true })
  const info = JSON.parse(execFileSync('unzip', ['-p', artifacts.app, 'pack.info'], { encoding: 'utf8' }))
  assert.deepEqual(info.summary.modules.map(m => m.distro.moduleName).sort(), ['electron', 'entry'])
  for (const [i, hap] of artifacts.haps.entries()) {
    const name = `${i ? 'entry' : 'electron'}.hap`
    assert.deepEqual(execFileSync('unzip', ['-p', artifacts.app, name]), readFileSync(hap))
  }
  for (const p of info.packages) assert.doesNotThrow(() => execFileSync('unzip', ['-p', artifacts.app, `${p.name}.hap`]))
  const single = signOhosBundle({ haps: [haps[1]], outDir: join(root, 'single'), basename: 'single', unsigned: true })
  const singleInfo = JSON.parse(execFileSync('unzip', ['-p', single.app, 'pack.info'], { encoding: 'utf8' }))
  assert.equal(singleInfo.summary.modules.length, 1)
  assert.equal(singleInfo.summary.modules[0].distro.moduleName, 'entry')
})

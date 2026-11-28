/**
 * [INPUT]: 依赖 scripts/oem.mjs 的校验与常量函数、仓库里的 profile。
 * [OUTPUT]: 验证 profile 结构校验、URL 规则、受限 Markdown 白名单与常量形状。
 * [POS]: OEM 注入的回归测试；不写文件、不做真实像素运算。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { brandConstants, contractProblems, listBrands, readBrand, urlProblems, verifyProfile, writeAndroidStrings } from './oem.mjs'
import ota from './ota-source.cjs'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { requireCleanOemWorktree } from './oem-worktree.mjs'
import { oemConstants } from './oem-constants.mjs'
import mobileBuild from '../mobile/scripts/oem-build.cjs'

test('Vite 默认配置加载器打包成 ESM 后仍能读取定制品牌', () => {
  const json = execFileSync(process.execPath, ['--input-type=module', '-e',
    'import { loadConfigFromFile } from "vite"; const { config } = await loadConfigFromFile({ command: "build", mode: "production" }, "vite.config.ts"); process.stdout.write(config.define.__MONKEYAI_OEM__)',
  ], { cwd: new URL('../apps/web/', import.meta.url), env: { ...process.env, MONKEYAI_OEM_PROFILE: 'government' }, encoding: 'utf8' })
  assert.deepEqual(JSON.parse(json), brandConstants(readBrand('government').data))
})

test('注入与还原的前置检查不放行未跟踪、已暂存或未暂存改动', t => {
  const root = mkdtempSync(join(tmpdir(), 'oem-guard-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe' })
  git('init', '-q')
  git('config', 'status.showUntrackedFiles', 'no')
  const file = join(root, 'resource')
  writeFileSync(file, 'original')
  assert.throws(() => requireCleanOemWorktree(root), /干净/)
  git('add', 'resource')
  assert.throws(() => requireCleanOemWorktree(root), /干净/)
  git('-c', 'user.name=Test', '-c', 'user.email=test@invalid', 'commit', '-qm', 'baseline')
  requireCleanOemWorktree(root)
  writeFileSync(file, 'changed')
  assert.throws(() => requireCleanOemWorktree(root), /干净/)
})

test('未指定桌面 profile 读取受控 default；鸿蒙无需 APP_OEM_JSON 也获得完整品牌', () => {
  assert.deepEqual(oemConstants({}), brandConstants(readBrand('default').data))
  const env = { MONKEYAI_OEM_PROFILE: 'chaitin-tavern' }
  const expected = brandConstants(readBrand(env.MONKEYAI_OEM_PROFILE).data)
  assert.deepEqual(JSON.parse(mobileBuild.mobileBrandJson(env)), expected)
  assert.deepEqual(oemConstants(env), expected)
  assert.equal(ota.profileSource({}), undefined)
})

test('未选 profile 与显式 default 不等价；非法更新源禁用而不回退', () => {
  const repo = { APP_RELEASE_URL: 'https://repo.test/mobile/', MONKEYAI_UPDATE_BASE_URL: 'https://repo.test/desktop/' }
  assert.equal(ota.profileSource(repo), undefined)
  assert.equal(ota.profileSource({ ...repo, MONKEYAI_OEM_PROFILE: 'default' }), null)
  for (const value of [undefined, null, false, {}, '', ' ', 'bad', 'http://site.test/', 'https://name:pw@site.test/', 'https://site.test/?x', 'https://site.test/#x', 'https://site.test/release-ios.json', 'https://site.test/latest.yml']) {
    assert.equal(ota.normalizeProfileUrl(value), null)
  }
  assert.equal(ota.normalizeProfileUrl(' https://customer.test/releases '), 'https://customer.test/releases/')
})

test('仓库里的每个 profile 都能通过基础校验', async () => {
  const brands = listBrands()
  assert.ok(brands.length >= 1, '至少要有一个 profile')
  assert.ok(brands.includes('default'), 'default profile 是零行为变化的基线')
  for (const brand of brands) {
    const { problems } = await verifyProfile(brand)
    assert.deepEqual(problems, [], brand + ' 不应有结构问题')
  }
})

test('default profile 的常量与现网一致', () => {
  const constants = brandConstants(readBrand('default').data)
  assert.deepEqual(constants.names, { 'zh-CN': '百智办公', 'en-US': 'MonkeyAI' })
  assert.equal(constants.allowUserAccent, true)
  assert.equal(constants.allowUserBackground, true)
  assert.equal(constants.accent, null)
  assert.equal(constants.background, null)
})

test('主题按目标客户端契约校验，不能静默忽略旧字段或新能力', () => {
  const base = readBrand('chaitin-tavern').data
  for (const key of ['tagline', 'support', 'winkLogo', 'identity', ...Object.keys(base.theme)]) {
    assert.notDeepEqual(contractProblems({ ...base, [key]: null }), [], key)
  }
  for (const theme of [null, { futureColor: '#ffffff' }, { accent: 'red' }, { allowUserAccent: 'false' },
    { background: { file: 'old.png' } }, { background: { mobile: 'phone.png' } },
    { background: { desktop: '../img.png' } }, { background: { desktop: 'bg.webp', mobile: '../phone.png' } }, { background: { desktop: 'bg.webp', opacity: 101 } }]) {
    assert.notDeepEqual(contractProblems({ ...base, theme }), [])
  }
  assert.deepEqual(contractProblems({ ...base, theme: {} }), [])
  for (const bg of [{ desktop: 'wide.webp' }, { desktop: 'wide.webp', mobile: 'phone.png' }]) {
    assert.deepEqual(contractProblems({ ...base, theme: { background: bg } }), [])
  }
  assert.notDeepEqual(contractProblems({ ...base, schema: 1 }), [])
  const constants = brandConstants(base)
  assert.equal(constants.accent, base.theme.accent)
  assert.equal(constants.allowUserAccent, false)
  assert.equal(constants.background.opacity, base.theme.background.opacity)
})

test('forceColorTheme 只允许 light/dark，省略则不锁定主题', () => {
  const base = readBrand('default').data
  for (const forceColorTheme of ['light', 'dark', 'system', null, true]) {
    const data = { ...base, theme: { forceColorTheme } }
    const valid = forceColorTheme === 'light' || forceColorTheme === 'dark'
    assert.equal(contractProblems(data).length === 0, valid)
    if (valid) assert.equal(brandConstants(data).forceColorTheme, forceColorTheme)
  }
  assert.equal(brandConstants({ ...base, theme: {} }).forceColorTheme, undefined)
})

test('服务器品牌覆盖仅显式 true 时启用', () => {
  const base = readBrand('default').data
  for (const server of [undefined, {}, { acceptBrandOverride: false }, { acceptBrandOverride: true }]) {
    const profile = { ...base, server }
    assert.deepEqual(contractProblems(profile), [])
    assert.equal(brandConstants(profile).acceptBrandOverride, server?.acceptBrandOverride === true)
  }
  assert.notDeepEqual(contractProblems({ ...base, server: { acceptBrandOverride: 'false' } }), [])
})

test('固定服务器登录只接受显式布尔 true 和有效地址', () => {
  const base = readBrand('default').data
  for (const server of [undefined, {}, { allowCustomUrl: false }]) assert.equal(brandConstants({ ...base, server }).allowCustomUrl, false)
  for (const server of [{ allowCustomUrl: 'true' }, { allowCustomUrl: true }, { allowCustomUrl: true, url: 'bad' }]) assert.notDeepEqual(contractProblems({ ...base, server }), [])
  assert.equal(brandConstants(readBrand('chaitin-tavern').data).allowCustomUrl, true)
})

test('URL 规则：只接受 HTTPS，本机回环允许 http', () => {
  assert.deepEqual(urlProblems('https://example.com', 'server.url'), [])
  assert.deepEqual(urlProblems('http://localhost:8080', 'server.url'), [])
  assert.deepEqual(urlProblems('http://127.0.0.1', 'server.url'), [])
  assert.equal(urlProblems('http://example.com', 'server.url').length, 1, '公网 http 不安全')
  assert.equal(urlProblems('ftp://example.com', 'server.url').length, 1)
  assert.equal(urlProblems('not a url', 'server.url').length, 1)
  assert.equal(urlProblems('https://user:pw@example.com', 'server.url').length, 1, '不能带凭据')
  assert.equal(urlProblems('https://example.com?a=1', 'server.url').length, 1, '不能带查询参数')
  assert.equal(urlProblems('https://example.com#x', 'server.url').length, 1, '不能带片段')
})

test('OEM 写入的 Android strings 同时保留 app_name 与 app_name_dev', () => {
  // build.gradle 的 appLabel 在非 tag 构建里指向 app_name_dev；
  // 这里整份覆盖 strings.xml，少写一条就会让 OEM 分支包在 aapt2 链接时失败。
  const dir = mkdtempSync(join(tmpdir(), 'oem-android-strings-'))
  try {
    writeAndroidStrings(dir, '百智办公')
    const xml = readFileSync(join(dir, 'strings.xml'), 'utf8')
    assert.match(xml, /<string name="app_name">百智办公<\/string>/)
    assert.match(xml, /<string name="app_name_dev">百智办公 \(dev\)<\/string>/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

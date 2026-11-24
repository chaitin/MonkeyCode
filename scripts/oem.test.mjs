/**
 * [INPUT]: 依赖 scripts/oem.mjs 的校验与常量函数、仓库里的 profile。
 * [OUTPUT]: 验证 profile 结构校验、URL 规则、受限 Markdown 白名单与常量形状。
 * [POS]: OEM 注入的回归测试；不写文件、不做真实像素运算。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { brandConstants, contractProblems, listBrands, readBrand, urlProblems, verifyProfile } from './oem.mjs'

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
    { background: { file: '../img.png' } }, { background: { file: 'bg.webp', opacity: 101 } }]) {
    assert.notDeepEqual(contractProblems({ ...base, theme }), [])
  }
  assert.deepEqual(contractProblems({ ...base, theme: {} }), [])
  assert.notDeepEqual(contractProblems({ ...base, schema: 1 }), [])
  const constants = brandConstants(base)
  assert.equal(constants.accent, base.theme.accent)
  assert.equal(constants.allowUserAccent, false)
  assert.equal(constants.background.opacity, base.theme.background.opacity)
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

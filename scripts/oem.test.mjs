/**
 * [INPUT]: 依赖 scripts/oem.mjs 的校验与常量函数、仓库里的 profile。
 * [OUTPUT]: 验证 profile 结构校验、URL 规则、受限 Markdown 白名单与常量形状。
 * [POS]: OEM 注入的回归测试；不写文件、不做真实像素运算。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { brandConstants, listBrands, supportCheckerAvailable, supportProblems, urlProblems, verifyProfile } from './oem.mjs'

// 与 scripts/oem.mjs 用同一个解析器：白名单按 token 类型卡，换版本就不再代表真实行为。
const MarkdownIt = createRequire(new URL('../package.json', import.meta.url))('markdown-it')

const BT = String.fromCharCode(96)
const BT3 = BT + BT + BT
const NLc = String.fromCharCode(10)
const DOLLAR2 = String.fromCharCode(36, 36)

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
  const constants = brandConstants({ id: 'default', names: { zh: '百智办公', en: 'MonkeyAI' }, tagline: { zh: '企业级 AI 办公工作台', en: 'Enterprise AI Workspace' } })
  assert.deepEqual(constants.names, { 'zh-CN': '百智办公', 'en-US': 'MonkeyAI' })
  // 没有显式关闭的项默认是「允许」：现网行为不能被 profile 缺失的字段改掉。
  assert.equal(constants.allowUserAccent, true)
  assert.equal(constants.allowUserBackground, true)
  assert.equal(constants.winkLogo, true)
  assert.equal(constants.accent, null)
  assert.equal(constants.support, null)
  assert.equal(constants.background, null)
})

test('comment 与 tagline 相互独立', () => {
  // 现网 .desktop 的 Comment 是 Workbench，tagline 是 Workspace：两者不能互相推导。
  const constants = brandConstants({ id: 'x', names: { zh: '名', en: 'Name' }, tagline: { zh: '标语', en: 'Slogan' }, comment: { zh: '副标题', en: 'Subtitle' } })
  assert.equal(constants.comment.zh, '副标题')
  assert.equal(constants.tagline.zh, '标语')
  assert.equal(brandConstants({ id: 'x', names: { zh: '名', en: 'Name' } }).comment.zh, '')
})

test('support 为空与未设置等价', () => {
  assert.equal(brandConstants({ id: 'x', names: { zh: 'a', en: 'b' }, support: { zh: '', en: '' } }).support?.zh, '')
  assert.equal(brandConstants({ id: 'x', names: { zh: 'a', en: 'b' } }).support, null)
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

test('support 的语法检查以手机端渲染能力为准', () => {
  // 手机 convert() 只有段落/标题/代码块/列表/引用/表格；其余块级 token 会被静默丢弃。
  for (const ok of ['**粗体**', '`代码`', '- 一项' + NLc + '- 另一项', '> 引用', '| a | b |' + NLc + '|---|---|' + NLc + '| 1 | 2 |', '### 三级标题']) {
    assert.deepEqual(supportProblems(ok, 'support.zh'), [], '应接受：' + JSON.stringify(ok.slice(0, 16)))
  }
  // 分隔线是最容易踩的：桌面端会渲染出一条线，手机端整块消失。
  const rule = supportProblems('---' + NLc + 'a', 'support.zh')
  assert.equal(rule.length, 1)
  assert.match(rule[0], /分隔线/)
  assert.match(rule[0], /段落、标题、代码块、列表、引用、表格/)
  // 代码块是支持的，不能因为白名单漏写 fence 就误拦。
  assert.deepEqual(supportProblems(BT3 + NLc + 'c' + NLc + BT3, 'support.zh'), [])
  assert.notDeepEqual(supportProblems('#### 四级标题', 'support.zh'), [], '标题层级超过 3')
  assert.notDeepEqual(supportProblems('![图](https://e/a.png)', 'support.zh'), [], '图片不在手机端的块级语法里')
})

test('support 的链接必须能被两端真正打开', () => {
  assert.deepEqual(supportProblems('[工单](https://example.com)', 'support.zh'), [])
  // 桌面 shell:openExternal 只放行 ^https?://，手机 Linking 同样会失败。
  for (const href of ['mailto:a@b.com', 'tel:8001']) {
    const problems = supportProblems('[x](' + href + ')', 'support.zh')
    assert.equal(problems.length, 1, '应拒绝：' + href)
    assert.match(problems[0], /点击不会打开/)
  }
})

test('没有 mobile 依赖时降级为只查长度，并明确告知', async () => {
  // 桌面打包 job 只装根依赖。此处只断言公开契约：函数可用性与返回值形状。
  // 真正的降级路径由 CI 的 desktop job 覆盖（那里确实没有 mobile/node_modules）。
  assert.equal(typeof supportCheckerAvailable(), 'boolean')
  if (!supportCheckerAvailable()) {
    assert.deepEqual(supportProblems('---', 'support.zh'), [], '无解析器时不报语法问题')
    assert.equal(supportProblems('a'.repeat(8193), 'support.zh').length, 1, '长度检查仍然生效')
  }
})

test('support 有 8 KiB 上限', () => {
  assert.equal(supportProblems('a'.repeat(8193), 'support.zh').length, 1)
  assert.deepEqual(supportProblems('a'.repeat(8000), 'support.zh'), [])
})

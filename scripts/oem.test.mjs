/**
 * [INPUT]: 依赖 scripts/oem.mjs 的校验与常量函数、仓库里的 profile。
 * [OUTPUT]: 验证 profile 结构校验、URL 规则、受限 Markdown 白名单与常量形状。
 * [POS]: OEM 注入的回归测试；不写文件、不做真实像素运算。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { brandConstants, listBrands, supportProblems, urlProblems, verifyProfile } from './oem.mjs'

const MarkdownIt = createRequire(new URL('../mobile/package.json', import.meta.url))('markdown-it')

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

test('support 只放行白名单里的 Markdown 语法', () => {
  assert.deepEqual(supportProblems('**粗体** 与 ' + BT + '代码' + BT, 'support.zh'), [])
  assert.deepEqual(supportProblems('| a | b |' + NLc + '|---|---|' + NLc + '| 1 | 2 |', 'support.zh'), [])
  assert.deepEqual(supportProblems('- 一项' + NLc + '- 另一项', 'support.zh'), [])
  assert.deepEqual(supportProblems('> 引用', 'support.zh'), [])
  // 图片在 inline.children 里，只扫顶层 token 会整类漏掉——这是真实踩过的坑。
  assert.notDeepEqual(supportProblems('![图](https://example.com/a.png)', 'support.zh'), [], '图片必须被拒绝')
  // html: false 时标签退化成纯文本 token，渲染时被转义；确认它不会变成 HTML 节点。
  const htmlTokens = new MarkdownIt({ html: false, linkify: false }).parse('<div>x</div>', {}).map(t => t.type)
  assert.ok(!htmlTokens.includes('html_block') && !htmlTokens.includes('html_inline'), '原始 HTML 不能成为 HTML 节点')
  assert.notDeepEqual(supportProblems(BT3 + NLc + '代码块' + NLc + BT3, 'support.zh'), [], '代码块必须被拒绝')
  assert.notDeepEqual(supportProblems('#### 四级标题', 'support.zh'), [], '四级标题必须被拒绝')
  // hr 在白名单里（分隔线是安全的排版元素），这里确认它被接受而不是被误拦。
  assert.deepEqual(supportProblems('---' + NLc + 'a', 'support.zh'), [])
})

test('support 的链接必须是 http(s)', () => {
  assert.deepEqual(supportProblems('[工单](https://example.com)', 'support.zh'), [])
  // 这些会被解析成 link_open，必须按 href 拒绝；mailto 与 tel 在桌面端点了没反应。
  for (const href of ['mailto:a@b.com', 'tel:8001']) {
    const problems = supportProblems('[x](' + href + ')', 'support.zh')
    assert.equal(problems.length, 1, '应拒绝：' + href)
    assert.match(problems[0], /不是 http\(s\)/)
  }
  // markdown-it 把 javascript: 与 file: 当普通文本，不生成链接节点，本身已经安全。
  assert.deepEqual(supportProblems('[x](javascript:alert(1))', 'support.zh'), [])
  assert.deepEqual(supportProblems('[x](file:///etc/passwd)', 'support.zh'), [])
})

test('support 有 8 KiB 上限', () => {
  assert.equal(supportProblems('a'.repeat(8193), 'support.zh').length, 1)
  assert.deepEqual(supportProblems('a'.repeat(8000), 'support.zh'), [])
})

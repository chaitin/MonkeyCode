/**
 * [INPUT]: 依赖隔离 HTML 页面与设备作用域。
 * [OUTPUT]: 验证页面访问、大小和账号、设备、会话、文件来源隔离。
 * [POS]: HTML 预览来源边界回归，不运行用户页面脚本。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_RENDER_BYTES, HtmlPreviewPages } from '../src/main/html-preview.ts'

function fixture() {
  return { pages: new HtmlPreviewPages() }
}
const scope = { accountId: 'account-a', sessionId: 'session-a' }
const content = '<!doctype html><canvas></canvas><script>localStorage.setItem("score", "5")</script>'

test('the same session and path on different devices never share a preview origin', () => {
  const { pages } = fixture()
  const device = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003' }
  const first = pages.create(1, { ...scope, device }, 'game.html', content)
  const refresh = pages.create(1, { ...scope, device }, 'game.html', content)
  const second = pages.create(2, { ...scope, device: { ...device, machineId: '20000000-0000-4000-8000-000000000003' } }, 'game.html', content)
  const local = pages.create(3, scope, 'game.html', content)
  assert.equal(new URL(first).host, new URL(refresh).host)
  assert.equal(new Set([first, second, local].map(url => new URL(url).host)).size, 3)
})

test('preview URLs serve only the registered document and preserve its doctype', async () => {
  const { pages } = fixture()
  const url = pages.create(1, scope, '/project/game.html', content)
  const response = pages.response(new Request(url))
  assert.equal(pages.response(new Request(url), 'other-account').status, 404)
  assert.equal(await response.text(), content)
  assert.match(response.headers.get('content-security-policy'), /script-src 'unsafe-inline'/)
  assert.match(response.headers.get('content-security-policy'), /connect-src 'none'/)
  assert.match(response.headers.get('content-security-policy'), /img-src[^;]*http:\/\/127\.0\.0\.1:\*\/files\//)
  assert.doesNotMatch(response.headers.get('content-security-policy'), /http:\/\/127\.0\.0\.1:\*(?:\s|;)/)
  assert.match(response.headers.get('content-security-policy'), /sandbox allow-scripts allow-same-origin/)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  for (const input of [new URL('/game.js', url), new URL('/../../private/file', url), url + '?other', 'app://monkeyai/'])
    assert.equal(pages.response(new Request(input)).status, 404)
  assert.equal(pages.response(new Request(url, { method: 'POST', body: 'data' })).status, 404)
  assert.equal(pages.response(new Request(url + '#board')).status, 200)
  pages.revoke(2, url)
  assert.equal(pages.response(new Request(url)).status, 200)
  pages.revoke(1, url)
  assert.equal(pages.response(new Request(url)).status, 404)
})

test('refresh preserves storage origin while files, accounts and sessions have separate origins', () => {
  const { pages } = fixture()
  const url = pages.create(1, scope, '/project/game.html', content)
  const refresh = pages.create(1, scope, '/project/game.html', content + '\n')
  assert.notEqual(url, refresh)
  assert.equal(new URL(url).host, new URL(refresh).host)
  const others = [
    pages.create(1, scope, '/project/other.html', content),
    pages.create(1, { ...scope, accountId: 'account-b' }, '/project/game.html', content),
    pages.create(1, { ...scope, sessionId: 'session-b' }, '/project/game.html', content),
  ]
  assert.equal(new Set([url, ...others].map(value => new URL(value).host)).size, 4)
  const restarted = new HtmlPreviewPages()
  assert.equal(new URL(restarted.create(1, scope, '/project/game.html', content)).host, new URL(url).host)
})

test('interactive preview input stays bounded while offscreen renders accept inlined images', () => {
  const { pages } = fixture()
  assert.throws(() => pages.create(1, scope, '', content), /invalid_html_preview/)
  assert.throws(() => pages.create(1, scope, '/game.html', null), /invalid_html_preview/)
  const inlinedImage = '好'.repeat(1024 * 1024)
  assert.throws(() => pages.create(1, scope, '/game.html', inlinedImage), /invalid_html_preview/)
  assert.doesNotThrow(() => pages.create(1, scope, '/render.html', inlinedImage, MAX_RENDER_BYTES))
})

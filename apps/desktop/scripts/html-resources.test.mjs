/**
 * [INPUT]: 依赖 HTML 资源范围与真实页面注册表。
 * [OUTPUT]: 验证目录限制、编码拒绝、来源隔离、账号知识库的独立页面及页面关闭取消。 区分默认 CSP 与用户授权后的内嵌脚本策略。
 * [POS]: 原生 HTML 相对资源边界回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { htmlResource } from '../src/main/html-resources.ts'
import { HtmlPreviewPages } from '../src/main/html-preview.ts'

const device = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003' }
const entry = { ...device, sessionId: 'session', path: 'site/index.html' }

test('resources resolve only within the artifact directory and use known browser types', () => {
  assert.deepEqual(htmlResource(entry, 'assets/photo%20%231.png'), { fileRef: { ...entry, path: 'site/assets/photo #1.png' }, contentType: 'image/png' })
  assert.equal(htmlResource(entry, 'styles/main.css').contentType, 'text/css; charset=utf-8')
  assert.equal(htmlResource(entry, 'module.mjs').contentType, 'text/javascript; charset=utf-8')
  for (const path of ['../secret.js', '%2e%2e/secret.js', '/root.js', 'a%2fb.js', 'a%5cb.js', 'a//b.js', 'private.txt', 'other.html']) assert.throws(() => htmlResource(entry, path))
})

test('relative URLs stay in a version prefix and cannot read another artifact or expired page', async () => {
  const pages = new HtmlPreviewPages(), calls = [], scope = { accountId: 'account', sessionId: 'session', device }
  let signal
  const first = pages.create(1, scope, entry.path, '<link href="style.css">', undefined, async (path, _request, active) => { calls.push(path); signal = active; return new Response('body') })
  const root = await pages.response(new Request(first), 'account')
  assert.match(root.headers.get('Content-Security-Policy'), /script-src 'self'/)
  assert.match(root.headers.get('Content-Security-Policy'), /connect-src 'none'/)
  const css = new URL('style.css?v=2', first)
  assert.equal(await (await pages.response(new Request(css), 'account')).text(), 'body')
  assert.deepEqual(calls, ['style.css'])
  assert.equal((await pages.response(new Request(css), 'other-account')).status, 404)
  assert.equal((await pages.response(new Request(new URL('../secret.js', first)), 'account')).status, 404)
  const second = pages.create(2, { ...scope, device: { ...device, machineId: device.serverId } }, entry.path, 'second')
  assert.notEqual(new URL(first).host, new URL(second).host)
  pages.revoke(1, first)
  assert.equal(signal.aborted, true)
  assert.equal((await pages.response(new Request(css), 'account')).status, 404)
})

test('知识库正文只对当前账号可见，每次打开分配新来源且仅允许内嵌资源', async () => {
  const pages = new HtmlPreviewPages(), scope = { accountId: 'account' }
  assert.throws(() => pages.create(1, scope, 'document.html', '', undefined, async () => new Response('workspace asset')))
  const page = pages.create(1, scope, 'document.html', '<h1>报价</h1>')
  const second = pages.create(1, scope, 'document.html', 'second')
  assert.notEqual(new URL(page).host, new URL(second).host)
  assert.equal((await pages.response(new Request(page), scope.accountId)).status, 404)
  const work = pages.create(1, { ...scope, sessionId: 'work' }, 'file.html', 'workspace')
  assert.equal((await pages.response(new Request(work), scope.accountId, true)).status, 404)
  const result = await pages.response(new Request(page), scope.accountId, true)
  assert.equal(await result.text(), '<h1>报价</h1>')
  const policy = result.headers.get('Content-Security-Policy')
  assert.match(policy, /^sandbox;.*script-src 'none';/)
  const active = pages.create(1, { ...scope, runScripts: true }, 'document.html', 'quote')
  const activePolicy = (await pages.response(new Request(active), scope.accountId, true)).headers.get('Content-Security-Policy')
  assert.match(activePolicy, /^sandbox allow-scripts;.*script-src 'unsafe-inline';/)
  assert.match(policy, /img-src data:;/)
  assert.match(policy, /connect-src 'none'/)
  assert.equal((await pages.response(new Request(page), 'another-account', true)).status, 404)
  assert.equal((await pages.response(new Request(new URL('photo.jpg', page)), scope.accountId, true)).status, 404)
  pages.revoke(1, page)
  assert.equal((await pages.response(new Request(page), scope.accountId, true)).status, 404)
})

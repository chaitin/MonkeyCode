/**
 * [INPUT]: 依赖 HTML 资源范围与真实页面注册表。
 * [OUTPUT]: 验证目录限制、编码拒绝、来源隔离和页面关闭取消。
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

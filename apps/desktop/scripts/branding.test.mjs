/**
 * [INPUT]: 依赖公开品牌读取函数、本机 HTTP 服务与可控响应。
 * [OUTPUT]: 验证接口路径、Logo 转换与版本、无凭据请求、证书错误透传、有界读取及独立图片回退。
 * [POS]: 宿主桥的品牌传输回归；不连接真实团队服务器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { CodedError, ErrorCode } from '@monkeyai/protocol'
import { DEFAULT_BRANDING, defaultBranding, readServerBranding } from '../../../packages/host-bridge/src/branding.ts'

const logo = readFileSync(new URL('../../../packages/ui/src/assets/logo.png', import.meta.url))
const logoDataUrl = `data:image/png;base64,${logo.toString('base64')}`

test('宿主识别的证书错误透传给登录页，不折叠为未知品牌', async () => {
  await assert.rejects(readServerBranding('https://team.invalid', async () => { throw new CodedError(ErrorCode.certificateUntrusted) }), { code: ErrorCode.certificateUntrusted })
})

test('登录前读取根对象，保留部署前缀且不发送认证信息', async t => {
  const requests = []
  const server = createServer((req, res) => {
    requests.push({ path: req.url, method: req.method, authorization: req.headers.authorization, cookie: req.headers.cookie })
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ workspace_name: '长亭科技', product_name: '百智办公' }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const url = `http://127.0.0.1:${server.address().port}/team/`
  assert.deepEqual(await readServerBranding(url), { productName: '百智办公', workspaceName: '长亭科技' })
  assert.deepEqual(requests, [{ path: '/team/api/auth/v1/branding', method: 'GET', authorization: undefined, cookie: undefined }])
})

test('未知接口、网络失败、错误 JSON 与字段类型不进入品牌状态', async () => {
  for (const response of [
    () => new Response('', { status: 404 }),
    () => new Response('', { status: 503 }),
    () => new Response('<html>sign in</html>'),
    () => Response.json({ branding: { product_name: '错层级', workspace_name: '错层级' } }),
    () => Response.json({ product_name: 42, workspace_name: '团队' }),
    () => Response.json({ product_name: '产品' }),
    () => Response.json(null),
    () => { throw new Error('offline') },
  ]) {
    assert.equal(await readServerBranding('https://team.invalid', async () => response()), null)
  }
  assert.deepEqual(await readServerBranding('https://team.invalid', async () => Response.json({ product_name: '  ', workspace_name: ' 长亭科技 ' })), { productName: '', workspaceName: '长亭科技' }, '产品名留空原样交给界面按语言兜底，团队名照常保留')
})

test('服务器地址禁止凭据、查询和非 HTTP 协议', async () => {
  for (const url of ['file:///tmp/server', 'javascript:alert(1)', 'https://user:secret@team.invalid', 'https://team.invalid?token=secret', 'https://team.invalid#fragment', 'invalid']) {
    await assert.rejects(readServerBranding(url, async () => { assert.fail('不应发起请求') }), /invalid_server/)
  }
})

test('品牌请求不使用 Cookie、不跟随重定向，超时取消并回退', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = readServerBranding('https://team.invalid', (_url, init) => {
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.deepEqual(init.headers, { Accept: 'application/json' })
    return new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
  })
  t.mock.timers.tick(5_000)
  assert.equal(await pending, null)
})

test('超大响应停止读取，不作为品牌展示', async () => {
  let cancelled = false
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(64 * 1024 + 1)) },
    cancel() { cancelled = true },
  })
  assert.equal(await readServerBranding('https://team.invalid', async () => new Response(body)), null)
  assert.equal(cancelled, true)
})

test('错误状态立即取消仍在发送的响应体', async () => {
  let cancelled = false
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('service unavailable')) },
    cancel() { cancelled = true },
  })
  assert.equal(await readServerBranding('https://team.invalid', async () => new Response(body, { status: 503 })), null)
  assert.equal(cancelled, true, '不再读取的错误响应必须释放连接')
})

test('默认品牌按语言取：zh 开头的任何标签都是百智办公，其余 MonkeyAI；同一语言返回同一个对象', () => {
  assert.equal(defaultBranding('zh-CN').productName, '百智办公')
  assert.equal(defaultBranding('zh-TW').productName, '百智办公')
  assert.equal(defaultBranding('en-US').productName, 'MonkeyAI')
  assert.equal(defaultBranding('ja').productName, 'MonkeyAI')
  assert.equal(defaultBranding('en-US'), DEFAULT_BRANDING, '英文沿用原来的常量，旧调用方不受影响')
  assert.equal(defaultBranding('zh-CN'), defaultBranding('zh'), '引用稳定，zustand 选择器拿同一个对象才不会反复渲染')
  assert.deepEqual(defaultBranding('zh-CN'), { productName: '百智办公', workspaceName: '' })
})

test('Logo 沿用连接地址和部署前缀，公开版本经同一宿主传输转为 PNG data URL', async t => {
  const requests = []
  let version = 'first'
  const server = createServer((req, res) => {
    requests.push({ path: req.url, authorization: req.headers.authorization, cookie: req.headers.cookie })
    if (req.url.startsWith('/team/api/auth/v1/branding/logo?')) {
      res.writeHead(200, { 'Content-Type': 'image/png' })
      res.end(logo)
      return
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ product_name: '', workspace_name: '团队', logo_url: version ? `https://public.example/api/auth/v1/branding/logo?v=${version}` : '' }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const url = `http://127.0.0.1:${server.address().port}/team/`
  const transport = (input, init) => {
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.equal(init.cache, 'no-store')
    return fetch(input, init)
  }
  assert.deepEqual(await readServerBranding(url, transport), { productName: '', workspaceName: '团队', logoDataUrl })
  version = 'second'
  assert.equal((await readServerBranding(url, transport)).logoDataUrl, logoDataUrl)
  version = ''
  assert.deepEqual(await readServerBranding(url, transport), { productName: '', workspaceName: '团队' })
  assert.deepEqual(requests.map(request => request.path), [
    '/team/api/auth/v1/branding', '/team/api/auth/v1/branding/logo?v=first',
    '/team/api/auth/v1/branding', '/team/api/auth/v1/branding/logo?v=second',
    '/team/api/auth/v1/branding',
  ])
  assert.ok(requests.every(request => !request.authorization && !request.cookie))
})

test('缺失、错误类型和非公开 Logo 路径不触发图片请求，名称仍有效', async () => {
  for (const logo_url of [undefined, null, 42, '', ' ', 'file:///api/auth/v1/branding/logo', 'data:image/png;base64,abc', 'https://other.example/private.png', 'https://user:secret@team.invalid/api/auth/v1/branding/logo']) {
    let requests = 0
    const value = await readServerBranding('https://team.invalid', async () => {
      requests++
      return Response.json({ product_name: '产品', workspace_name: '团队', logo_url })
    })
    assert.deepEqual(value, { productName: '产品', workspaceName: '团队' })
    assert.equal(requests, 1)
  }
})

test('Logo 读取失败、重定向、错误内容和超限只移除图片，不丢失名称', async () => {
  for (const response of [
    () => new Response(null, { status: 404 }),
    () => new Response(null, { status: 302, headers: { Location: 'https://other.invalid' } }),
    () => new Response('<svg/>', { headers: { 'Content-Type': 'image/svg+xml' } }),
    () => new Response('<html>login</html>', { headers: { 'Content-Type': 'image/png' } }),
    () => new Response(logo, { headers: { 'Content-Type': 'image/png', 'Content-Length': String(8 * 1024 * 1024 + 1) } }),
    () => { throw new Error('offline') },
    () => { throw new CodedError(ErrorCode.certificateUntrusted) },
  ]) {
    const value = await readServerBranding('https://team.invalid', async (url) => url.endsWith('/branding')
      ? Response.json({ product_name: '产品', workspace_name: '团队', logo_url: '/api/auth/v1/branding/logo?v=1' })
      : response())
    assert.deepEqual(value, { productName: '产品', workspaceName: '团队' })
  }
})

test('Logo 流超限立即取消；图片读取超时仍返回已确认名称', async t => {
  let cancelled = false
  const oversized = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(8 * 1024 * 1024 + 1)) },
    cancel() { cancelled = true },
  })
  const branding = () => Response.json({ product_name: '产品', workspace_name: '团队', logo_url: '/api/auth/v1/branding/logo?v=1' })
  const expected = { productName: '产品', workspaceName: '团队' }
  assert.deepEqual(await readServerBranding('https://team.invalid', async url => url.endsWith('/branding') ? branding() : new Response(oversized, { headers: { 'Content-Type': 'image/png' } })), expected)
  assert.equal(cancelled, true)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let started
  const loading = new Promise(resolve => { started = resolve })
  const pending = readServerBranding('https://team.invalid', async (url, init) => {
    if (url.endsWith('/branding')) return branding()
    started()
    return new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
  })
  await loading
  t.mock.timers.tick(5_000)
  assert.deepEqual(await pending, expected)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:https'
import { requestFetch, uploadResourceZip } from './upload-resource-oss.mjs'
import { tlsFixture } from './fixtures/tls.mjs'

test('签发和直传使用独立凭据，保留原始签名参数和 OEM 文件名', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'oss-upload-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const name = 'brand-v26.1130.3.zip', file = join(dir, name)
  const data = Buffer.from([0, 255, 10]); await writeFile(file, data)
  const api = 'https://svc:k%40y@api.test/oss-url', url = 'https://oss.test/files/pkg.zip?signature=a%2Fb%2Bc'
  let calls = 0
  await uploadResourceZip(file, api, 'brand', async (dest, init) => {
    calls++
    assert.equal(init.redirect, 'error')
    if (init.method === 'POST') {
      assert.equal(dest.href, 'https://api.test/oss-url')
      assert.equal(init.headers.Authorization, 'Basic ' + Buffer.from('svc:k@y').toString('base64'))
      assert.deepEqual(JSON.parse(init.body), { perm: 'write', target: 'release-cust', ttl: 600, path: name })
      return Response.json({ url, method: 'PUT', ttl: 600 })
    }
    assert.equal(dest, url); assert.equal(init.method, 'PUT')
    assert.deepEqual(init.headers, { 'Content-Length': String(data.length) })
    const parts = []; for await (const part of init.body) parts.push(part)
    assert.deepEqual(Buffer.concat(parts), data)
    return new Response(null, { status: 200 })
  })
  assert.equal(calls, 2)
  for (const reply of [new Response(null, { status: 403 }), Response.json({ url, method: 'GET', ttl: 600 })]) {
    let count = 0
    await assert.rejects(uploadResourceZip(file, api, '', async (_, init) => {
      count++; assert.equal(JSON.parse(init.body).target, 'release-default'); return reply
    }), /签发/)
    assert.equal(count, 1)
  }
  await assert.rejects(uploadResourceZip(file, api, '', async (_, init) => init.method === 'POST'
    ? Response.json({ url, method: 'PUT', ttl: 600 }) : new Response('signature=secret', { status: 403 })), { message: 'OSS PUT 返回 HTTP 403' })
})

test('上传后签发读链接并把下载地址回传平台', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'oss-callback-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const name = 'brand-v26.1130.3.zip', file = join(dir, name)
  await writeFile(file, Buffer.from([1, 2, 3]))
  const api = 'https://svc:key@api.test/oss-url'
  const download = 'https://oss.test/files/pkg.zip?signature=x'
  const callback = 'https://skin.test/openapi/v1/oem-builds/b-0123456789abcdef01234567/callback?ticket=abc'
  const seen = []
  const before = Math.floor(Date.now() / 1000)
  await uploadResourceZip(file, api, 'brand', async (dest, init) => {
    if (init.method === 'POST' && String(dest).startsWith('https://api.test')) {
      const payload = JSON.parse(init.body)
      seen.push(payload.perm)
      assert.equal(payload.ttl, payload.perm === 'write' ? 600 : 1209600)
      return payload.perm === 'write'
        ? Response.json({ url: 'https://oss.test/files/pkg.zip?put=1', method: 'PUT', ttl: 600 })
        : Response.json({ url: download, method: 'GET', ttl: 1209600 })
    }
    if (init.method === 'PUT') return new Response(null, { status: 200 })
    assert.equal(String(dest), callback)
    assert.equal(init.method, 'POST')
    const body = JSON.parse(init.body)
    assert.equal(body.url, download)
    assert.ok(body.expiresAt >= before + 1209600 && body.expiresAt <= Math.floor(Date.now() / 1000) + 1209600, '下载链接应带上真实有效期')
    return new Response(null, { status: 204 })
  }, callback)
  assert.deepEqual(seen, ['write', 'read'])
})

test('回传地址必须带 ticket 且平台拒绝时构建失败', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'oss-callback-bad-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'pkg.zip')
  await writeFile(file, Buffer.from([1]))
  const api = 'https://svc:key@api.test/oss-url'
  const request = async (dest, init) => {
    if (init.method === 'POST' && String(dest).startsWith('https://api.test')) {
      return JSON.parse(init.body).perm === 'write'
        ? Response.json({ url: 'https://oss.test/a.zip', method: 'PUT', ttl: 600 })
        : Response.json({ url: 'https://oss.test/a.zip', method: 'GET', ttl: 60 })
    }
    if (init.method === 'PUT') return new Response(null, { status: 200 })
    return new Response(null, { status: 409 })
  }
  await assert.rejects(uploadResourceZip(file, api, '', request, 'https://skin.test/callback'), /OEM_CALLBACK_URL/)
  await assert.rejects(uploadResourceZip(file, api, '', request, 'https://skin.test/callback?ticket=t'), /HTTP 409/)
})

test('自签证书场景下 insecure fetch 可访问，默认 fetch 仍严格校验', async t => {
  const requests = []
  const instance = createServer(tlsFixture, async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    requests.push({ method: req.method, body: Buffer.concat(chunks).toString() })
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')
  })
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { instance.close(resolve); instance.closeAllConnections?.() }))
  const url = 'https://127.0.0.1:' + instance.address().port + '/oss-url'
  await expectStrictRejects(fetch(url, { method: 'POST', body: '{}' }))
  const response = await requestFetch(true)(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"perm":"write"}',
  })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true })
  assert.deepEqual(requests, [{ method: 'POST', body: '{"perm":"write"}' }])
})

async function expectStrictRejects(promise) {
  await assert.rejects(promise)
}

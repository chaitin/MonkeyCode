import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { uploadResourceZip } from './upload-resource-oss.mjs'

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

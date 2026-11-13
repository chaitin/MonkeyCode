import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { publicationRequest } from './mobile-webdav-state.mjs'

test('WebDAV 请求转发方法与正文、不跟随重定向、按流量限大小', async t => {
  let redirected = false
  const seen = []
  const server = createServer((request, response) => {
    const chunks = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', () => {
      seen.push({ method: request.method, path: request.url, authorization: request.headers.authorization, body: Buffer.concat(chunks).toString() })
      if (request.url === '/redirect') { response.writeHead(302, { Location: '/target' }).end(); return }
      if (request.url === '/big') { response.end('0123456789'); return }
      response.end('ok')
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const root = `http://127.0.0.1:${server.address().port}`
  const authorization = `Basic ${Buffer.from('fixture:fixture-password').toString('base64')}`

  const put = await publicationRequest(`${root}/state.json`, { method: 'PUT', authorization, body: Buffer.from('{"a":1}') })
  assert.equal(put.status, 200)
  assert.deepEqual(seen.at(-1), { method: 'PUT', path: '/state.json', authorization, body: '{"a":1}' })

  const propfind = await publicationRequest(`${root}/release/`, { method: 'PROPFIND', authorization, headers: { Depth: '1' } })
  assert.equal(propfind.status, 200)
  assert.deepEqual(seen.at(-1), { method: 'PROPFIND', path: '/release/', authorization, body: '' })

  // 302 原样返回，绝不跟到别的地址。
  assert.equal((await publicationRequest(`${root}/redirect`, { authorization })).status, 302)
  assert.equal(redirected, false)
  assert.equal(seen.some(entry => entry.path === '/target'), false)

  await assert.rejects(publicationRequest(`${root}/big`, { limit: 2 }), /大小限制/)
  await assert.rejects(publicationRequest('http://127.0.0.1:1/none', { authorization }), error => !error.message.includes('fixture-password'))
})

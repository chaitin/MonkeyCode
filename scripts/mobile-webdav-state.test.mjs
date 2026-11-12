import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createWebdavPublicationStore, publicationRequest } from './mobile-webdav-state.mjs'

test('WebDAV 状态按分发目录隔离，GET/MKCOL/条件 PUT/读回完整执行，凭据不写入文件', async t => {
  let bytes = null
  let generation = 0
  const calls = []
  const server = createServer((request, response) => {
    calls.push({ method: request.method, path: request.url, headers: request.headers })
    if (request.method === 'MKCOL') { response.writeHead(405).end(); return }
    if (request.method === 'GET') {
      if (!bytes) response.writeHead(404).end()
      else response.writeHead(200, { ETag: `"${generation}"` }).end(bytes)
      return
    }
    const chunks = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', () => {
      const allowed = !bytes ? request.headers['if-none-match'] === '*' : request.headers['if-match'] === `"${generation}"`
      if (!allowed) { response.writeHead(412).end(); return }
      bytes = Buffer.concat(chunks)
      generation++
      response.writeHead(201).end()
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const environment = { ARTIFACTS_WEBDAV: `http://fixture:fixture-password@127.0.0.1:${server.address().port}/dav/`, OTA_PUBLIC_BASE_URL: 'https://download.example.invalid/mobile/' }
  const source = createWebdavPublicationStore(environment)
  assert.equal(await source.load(), null)
  const state = { updatedAt: '2026-11-11T08:00:00Z', versions: {} }
  await source.save(state, null)
  const first = await source.load()
  assert.equal(first.etag, '"1"')
  assert.deepEqual(first.state, { ...state, publicBase: environment.OTA_PUBLIC_BASE_URL })
  await source.save({ ...state, updatedAt: '2026-11-12T08:00:00Z' }, first.etag)
  await assert.rejects(source.save(state, first.etag), /412/)
  assert.equal((await source.load()).etag, '"2"')
  assert.equal(calls.find(call => call.method === 'PUT').headers['if-none-match'], '*')
  assert.equal(calls.filter(call => call.method === 'PUT')[1].headers['if-match'], '"1"')
  assert.equal(calls.find(call => call.method === 'PUT').headers['cache-control'], 'no-store')
  assert.ok(calls.every(call => call.headers.authorization === `Basic ${Buffer.from('fixture:fixture-password').toString('base64')}`))
  assert.ok(calls.every(call => !call.path.includes('release/v') && !call.path.includes('/versions/')))
  assert.ok(!bytes.toString().includes('fixture-password'))
  let otherPath
  await createWebdavPublicationStore({ ...environment, OTA_PUBLIC_BASE_URL: 'https://download.example.invalid/other/' }, async (url) => { otherPath = new URL(url).pathname; return { status: 404 } }).load()
  assert.notEqual(otherPath, calls[0].path)
})

test('WebDAV 状态拒绝无强 ETag、错误 JSON、错目录、重定向及异常状态，不泄露凭据', async () => {
  const environment = { ARTIFACTS_WEBDAV: 'https://fixture:fixture-password@example.invalid/dav/', OTA_PUBLIC_BASE_URL: 'https://download.example.invalid/mobile/' }
  const state = Buffer.from(JSON.stringify({ publicBase: environment.OTA_PUBLIC_BASE_URL, versions: {}, updatedAt: '2026-11-11T08:00:00Z' }))
  for (const response of [
    { status: 200, bytes: state }, { status: 200, bytes: state, etag: 'W/"weak"' },
    { status: 200, bytes: Buffer.from('not-json'), etag: '"1"' },
    { status: 200, bytes: Buffer.from('{"publicBase":"https://wrong.invalid/"}'), etag: '"1"' },
    { status: 302 }, { status: 403 }, { status: 500 },
  ]) {
    const source = createWebdavPublicationStore(environment, async () => response)
    await assert.rejects(source.load(), error => !error.message.includes('fixture-password'))
  }
  const source = createWebdavPublicationStore(environment, async () => { throw new Error('fixture-password 原始异常') })
  await assert.rejects(source.load(), error => !error.message.includes('fixture-password'))
})

test('WebDAV 状态请求不跟随重定向，按流量限大小，条件写入失败不读回假装成功', async t => {
  let redirected = false
  const server = createServer((request, response) => {
    if (request.url === '/redirect') response.writeHead(302, { Location: '/target' }).end()
    else { redirected = true; response.end('123456789') }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const root = `http://127.0.0.1:${server.address().port}`
  assert.equal((await publicationRequest(root + '/redirect', { authorization: 'Basic fixture' })).status, 302)
  assert.equal(redirected, false)
  await assert.rejects(publicationRequest(root + '/target', { limit: 2 }), /大小限制/)
  const methods = []
  const source = createWebdavPublicationStore({ ARTIFACTS_WEBDAV: root, OTA_PUBLIC_BASE_URL: 'https://download.example.invalid/mobile/' }, async (_url, options) => {
    methods.push(options.method)
    return { status: options.method === 'MKCOL' ? 201 : 412 }
  })
  await assert.rejects(source.save({ updatedAt: '2026-11-11T08:00:00Z', versions: {} }, null), /412/)
  assert.deepEqual(methods, ['MKCOL', 'PUT'])
})

test('WebDAV PUT 成功但读回内容不一致时仍失败，且不把状态写到 tag 候选目录', async () => {
  const environment = { ARTIFACTS_WEBDAV: 'https://example.invalid/dav/', OTA_PUBLIC_BASE_URL: 'https://download.example.invalid/mobile/' }
  const methods = []
  const source = createWebdavPublicationStore(environment, async (url, options) => {
    assert.ok(new URL(url).pathname.startsWith('/dav/.mobile-release-state/'))
    methods.push(options.method)
    return options.method === 'GET'
      ? { status: 200, etag: '"new"', bytes: Buffer.from(JSON.stringify({ publicBase: environment.OTA_PUBLIC_BASE_URL, updatedAt: '2026-11-11T08:00:00Z', versions: { unexpected: {} } })) }
      : { status: 201 }
  })
  await assert.rejects(source.save({ updatedAt: '2026-11-11T08:00:00Z', versions: {} }, null), /读回校验失败/)
  assert.deepEqual(methods, ['MKCOL', 'PUT', 'GET'])
})

/**
 * [INPUT]: 依赖真实 HTTP 服务模拟 AGC 三个接口，以及本地 .app 夹具。
 * [OUTPUT]: 验证配置校验、三步上传顺序、请求头透传、摘要与大小、失败路径。
 * [POS]: 应用市场上传的回归；凭据只在鉴权请求里出现，平台令牌不能发往文件服务器。
 * [PROTOCOL]: 变更时检查 scripts/guidelines.md 与 mobile/docs/OTA.md。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, constants, generateKeyPairSync, verify } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appGalleryConfiguration, serviceAccountCredential, serviceAccountToken, uploadAppPackage } from './harmonyos-appgallery.mjs'

const config = { clientId: 'client-id', clientSecret: 'client-secret', appId: '123456789' }
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

/**
 * 一个最小的 AGC 替身：令牌、取上传地址、文件 PUT、登记应用文件信息。
 * 每个请求都记账，测试据此断言顺序、请求头与请求体。
 */
function agc(t, { pack = Buffer.from('App Pack 占位内容'), uploadStatus = 200, retCode = 0, tokenStatus = 200 } = {}) {
  const calls = []
  const server = createServer((request, response) => {
    const chunks = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks)
      calls.push({ method: request.method, url: request.url, headers: request.headers, body })
      const json = value => { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)) }
      if (request.url.startsWith('/api/oauth2/v1/token')) {
        if (tokenStatus !== 200) { response.writeHead(tokenStatus); response.end('{}'); return }
        json({ access_token: 'token-value', expires_in: 172800, token_type: 'Bearer' })
        return
      }
      if (request.url.startsWith('/api/publish/v2/upload-url/for-obs')) {
        json({ ret: { code: retCode, msg: 'x' }, urlInfo: { objectId: 'CN/20261119/uploaded.app', method: 'PUT', url: `http://127.0.0.1:${server.address().port}/obs/pack.app`, headers: { 'x-amz-date': '20260101T000000Z', 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD' } } })
        return
      }
      if (request.url === '/obs/pack.app') {
        response.writeHead(uploadStatus, { 'Content-Type': 'application/xml' })
        response.end(uploadStatus === 200 ? '' : '<Error><Code>SignatureDoesNotMatch</Code><Message>签名不匹配</Message></Error>')
        return
      }
      if (request.url.startsWith('/api/publish/v3/app-package-info')) {
        json({ ret: { code: retCode, msg: 'x' }, packageId: '1573000000005952' })
        return
      }
      response.writeHead(404)
      response.end()
    })
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    t.after(() => server.close())
    resolve({ calls, baseUrl: `http://127.0.0.1:${server.address().port}`, pack })
  }))
}

function fixture(t, name = 'MonkeyAI-26.1119.1-ohos-arm64.app', contents = Buffer.from('App Pack 占位内容')) {
  const directory = mkdtempSync(join(tmpdir(), 'agc-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, name)
  writeFileSync(file, contents)
  return file
}

test('配置只认环境变量，缺项与包名都给明确错误', () => {
  assert.deepEqual(appGalleryConfiguration({ AGC_CLIENT_ID: ' a ', AGC_CLIENT_SECRET: 'b', AGC_APP_ID: '123' }), { clientId: 'a', clientSecret: 'b', appId: '123' })
  for (const missing of ['AGC_CLIENT_ID', 'AGC_CLIENT_SECRET', 'AGC_APP_ID']) {
    const environment = { AGC_CLIENT_ID: 'a', AGC_CLIENT_SECRET: 'b', AGC_APP_ID: '123' }
    delete environment[missing]
    assert.throws(() => appGalleryConfiguration(environment), new RegExp(missing))
  }
  // appId 是数字串；误填包名要在本地就拦住，别等 AGC 回一个语焉不详的错误码。
  assert.throws(() => appGalleryConfiguration({ AGC_CLIENT_ID: 'a', AGC_CLIENT_SECRET: 'b', AGC_APP_ID: 'com.chaitin.monkeyai' }), /应用 ID/)
})

test('三步上传：鉴权、取地址、PUT、登记，顺序与请求头都正确', async t => {
  const agcServer = await agc(t)
  const contents = Buffer.from('正式签名的 App Pack')
  const file = fixture(t, 'MonkeyAI-26.1119.1-ohos-arm64.app', contents)
  const progress = []
  const result = await uploadAppPackage(file, {
    config, baseUrl: agcServer.baseUrl,
    onProgress: bytes => progress.push(bytes),
  })

  assert.equal(result.fileName, 'MonkeyAI-26.1119.1-ohos-arm64.app')
  assert.equal(result.size, contents.length)
  assert.equal(result.sha256, sha256(contents))
  assert.deepEqual(agcServer.calls.map(call => call.url.split('?')[0]), [
    '/api/oauth2/v1/token',
    '/api/publish/v2/upload-url/for-obs',
    '/obs/pack.app',
    '/api/publish/v3/app-package-info',
  ])

  // 鉴权请求带 client_secret，这是它唯一该出现的地方。
  const token = agcServer.calls[0]
  assert.equal(token.method, 'POST')
  assert.deepEqual(JSON.parse(token.body.toString()), { grant_type: 'client_credentials', client_id: 'client-id', client_secret: 'client-secret' })

  // 取地址请求带平台令牌和 client_id，并把大小与摘要交给 AGC 校验。
  const request = agcServer.calls[1]
  const query = new URL(`http://x${request.url}`).searchParams
  assert.equal(request.headers.authorization, 'Bearer token-value')
  assert.equal(request.headers.client_id, 'client-id')
  assert.equal(query.get('appId'), '123456789')
  assert.equal(query.get('fileName'), 'MonkeyAI-26.1119.1-ohos-arm64.app')
  assert.equal(query.get('contentLength'), String(contents.length))
  assert.equal(query.get('sha256'), sha256(contents))

  // 文件 PUT 只带 AGC 返回的签名头，平台令牌不能跟过去。
  const upload = agcServer.calls[2]
  assert.equal(upload.method, 'PUT')
  assert.equal(upload.headers['x-amz-date'], '20260101T000000Z')
  assert.equal(upload.headers['content-type'], 'application/octet-stream')
  assert.equal(upload.headers['content-length'], String(contents.length))
  assert.equal(upload.headers.authorization, undefined, '平台令牌不能发往文件服务器')
  assert.equal(upload.headers.client_id, undefined)
  assert.deepEqual(upload.body, contents)

  // 登记软件包：v3 app-package-info，靠 objectId 定位对象，不是上传地址。
  const bind = agcServer.calls[3]
  assert.equal(bind.method, 'PUT')
  const bindQuery = new URL(`http://x${bind.url}`).searchParams
  assert.equal(bindQuery.get('appId'), '123456789')
  assert.deepEqual(JSON.parse(bind.body.toString()), {
    fileName: 'MonkeyAI-26.1119.1-ohos-arm64.app',
    objectId: 'CN/20261119/uploaded.app',
  })
  // packageId 回传给调用方，后续可查编译状态。
  assert.equal(result.packageId, '1573000000005952')

  assert.equal(progress.at(-1), contents.length)
  assert.ok(progress.every(value => value <= contents.length), '进度不能超过文件大小')
})

test('未签名与非法扩展名在发请求之前就被拒绝', async t => {
  const agcServer = await agc(t)
  for (const [name, pattern] of [
    ['MonkeyAI-26.1119.1-ohos-arm64-unsigned.app', /未签名/],
    ['MonkeyAI-26.1119.1-ohos-arm64-entry.hap', /只支持上传鸿蒙 App Pack/],
  ]) {
    await assert.rejects(uploadAppPackage(fixture(t, name), { config, baseUrl: agcServer.baseUrl }), pattern)
  }
  assert.equal(agcServer.calls.length, 0, '本地校验失败时不应发出任何请求')
})

test('鉴权失败不继续取上传地址', async t => {
  const agcServer = await agc(t, { tokenStatus: 401 })
  await assert.rejects(uploadAppPackage(fixture(t), { config, baseUrl: agcServer.baseUrl }), /AGC 鉴权失败/)
  assert.equal(agcServer.calls.length, 1)
})

test('上传地址返回非零 ret.code 时停止，不尝试上传', async t => {
  const agcServer = await agc(t, { retCode: 2001 })
  await assert.rejects(uploadAppPackage(fixture(t), { config, baseUrl: agcServer.baseUrl }), /ret\.code=2001/)
  assert.deepEqual(agcServer.calls.map(call => call.url.split('?')[0]), ['/api/oauth2/v1/token', '/api/publish/v2/upload-url/for-obs'])
})

test('文件服务器返回非 200 时不登记应用文件信息', async t => {
  const agcServer = await agc(t, { uploadStatus: 403 })
  const error = await uploadAppPackage(fixture(t), { config, baseUrl: agcServer.baseUrl }).catch(value => value)
  assert.match(error.message, /文件上传失败（HTTP 403）/)
  // 对象存储的错误 XML 是排查签名/桶问题的唯一线索，必须原样带出来。
  assert.match(error.message, /文件服务器原始响应/)
  assert.match(error.message, /SignatureDoesNotMatch/)
  assert.equal(agcServer.calls.some(call => call.url.startsWith('/api/publish/v3/app-package-info')), false, '包没传上去就不能登记')
})

test('错误信息不含凭据', async t => {
  const agcServer = await agc(t, { tokenStatus: 500 })
  const error = await uploadAppPackage(fixture(t), { config, baseUrl: agcServer.baseUrl }).catch(value => value)
  assert.ok(error instanceof Error)
  assert.doesNotMatch(error.message, /client-secret|token-value/)
})

test('登记用 objectId，不能拿带签名的上传地址冒充；缺 objectId 时提前失败', async t => {
  // 回归：曾经把 urlInfo.url 当登记标识传给 app-file-info，AGC 回
  // 204144699 get download url failed —— 包传上去了却登记不上。
  const server = createServer((request, response) => {
    const chunks = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', () => {
      const json = value => { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)) }
      if (request.url.startsWith('/api/oauth2/v1/token')) { json({ access_token: 'token-value' }); return }
      if (request.url.startsWith('/api/publish/v2/upload-url/for-obs')) {
        // 故意让 url 长得像对象路径，确认登记用的不是它。
        json({ ret: { code: 0 }, urlInfo: { objectId: 'CN/2026111902/1731912345678.app', method: 'PUT', url: `http://127.0.0.1:${server.address().port}/obs/CN/2026111902/1731912345678.app?X-Amz-Signature=secret`, headers: {} } })
        return
      }
      if (request.url.startsWith('/obs/')) { response.writeHead(200).end(); return }
      if (request.url.startsWith('/api/publish/v3/app-package-info')) {
        const body = JSON.parse(Buffer.concat(chunks).toString())
        assert.equal(body.objectId, 'CN/2026111902/1731912345678.app', '登记必须用 objectId')
        assert.doesNotMatch(JSON.stringify(body), /X-Amz-Signature|http/, '带签名的上传地址不能进登记请求')
        json({ ret: { code: 0 }, packageId: '1573' })
        return
      }
      response.writeHead(404).end()
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const result = await uploadAppPackage(fixture(t), { config, baseUrl: `http://127.0.0.1:${server.address().port}` })
  assert.equal(result.packageId, '1573')

  // 上传地址响应里没有 objectId：在传那 251 MB 之前就失败，别白传一遍。
  const bare = createServer((request, response) => {
    const json = value => { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)) }
    if (request.url.startsWith('/api/oauth2/v1/token')) { json({ access_token: 'token-value' }); return }
    json({ ret: { code: 0 }, urlInfo: { method: 'PUT', url: `http://127.0.0.1:${bare.address().port}/obs/x.app`, headers: {} } })
  })
  await new Promise(resolve => bare.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { bare.close(resolve); bare.closeAllConnections() }))
  await assert.rejects(uploadAppPackage(fixture(t), { config, baseUrl: `http://127.0.0.1:${bare.address().port}` }), /没有 objectId/)
})

test('分步日志让卡住的那一步可见', async t => {
  const agcServer = await agc(t)
  const lines = []
  await uploadAppPackage(fixture(t), { config, baseUrl: agcServer.baseUrl, log: line => lines.push(line) })
  assert.equal(lines[0].startsWith('[1/4] 计算 App Pack 摘要'), true)
  assert.equal(lines[1].startsWith('[2/4] 向应用市场鉴权'), true)
  assert.equal(lines[2].startsWith('[3/4] 获取文件上传地址'), true)
  assert.equal(lines[3].startsWith('[4/4] 上传 App Pack'), true)
  assert.match(lines.at(-1), /^✓ 应用市场已接收/)
})

test('鉴权失败时把 AGC 的 ret.code 与描述带出来', async t => {
  // 真实 AGC 令牌接口出错时仍回 200，错误只在 ret 里；这条断言守住那个分支。
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ ret: { code: 203882498, msg: '[AppGalleryConnectApiPermissionService]invalid client id' } }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const error = await uploadAppPackage(fixture(t), { config, baseUrl: `http://127.0.0.1:${server.address().port}` }).catch(value => value)
  assert.match(error.message, /ret\.code=203882498/)
  assert.match(error.message, /invalid client id/)
  // 提示里要有「检查什么」，不能只说失败。
  assert.match(error.message, /AGC_CLIENT_ID/)
})

test('报错时回显响应原文，但抹掉令牌与对象存储签名', async t => {
  // ret 之外还有 requestId、原始字段名等线索，只有原文能带出来；
  // 这些内容会进 CI 日志，所以令牌与签名参数必须脱敏。
  const server = createServer((request, response) => {
    if (request.url.startsWith('/api/oauth2/v1/token')) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ access_token: 'token-value' }))
      return
    }
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({
      ret: { code: 2001, msg: 'app not found' },
      requestId: 'req-123',
      urlInfo: { method: 'PUT', url: 'https://obs.example/pack.app?X-Amz-Signature=abcdef123456&flag=1', headers: {} },
    }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const error = await uploadAppPackage(fixture(t), { config, baseUrl: `http://127.0.0.1:${server.address().port}` }).catch(value => value)
  assert.match(error.message, /AGC 原始响应/)
  assert.match(error.message, /req-123/)
  assert.match(error.message, /X-Amz-Signature=\*\*\*/)
  assert.doesNotMatch(error.message, /abcdef123456/)
  assert.doesNotMatch(error.message, /token-value/)
})

test('响应不是 JSON 时也把原文带出来', async t => {
  // 网关 502、登录页、代理页都会走到这里：只有原文能说明实际拿到了什么。
  const server = createServer((_request, response) => {
    response.writeHead(502, { 'Content-Type': 'text/html' })
    response.end('<html><body>Bad Gateway from reverse proxy</body></html>')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const error = await uploadAppPackage(fixture(t), { config, baseUrl: `http://127.0.0.1:${server.address().port}` }).catch(value => value)
  assert.match(error.message, /不是 JSON（HTTP 502）/)
  assert.match(error.message, /Bad Gateway from reverse proxy/)
})

test('错误里带请求行与 Authorization 形态，但不泄露凭据本身', async t => {
  // 令牌没带上、被截断、混进空白、或把 OBS 签名当平台令牌 —— 都只能从请求头形态看出来。
  const token = 'eyJhbGciOiJIUzUxMiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl'
  const server = createServer((request, response) => {
    if (request.url.startsWith('/api/oauth2/v1/token')) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ access_token: token }))
      return
    }
    response.writeHead(403, { 'Content-Length': '0' })
    response.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const error = await uploadAppPackage(fixture(t), { config, baseUrl: `http://127.0.0.1:${server.address().port}` }).catch(value => value)
  // 请求行：方法、完整路径与 query（appId / fileName / contentLength / sha256）
  assert.match(error.message, /请求：GET http:\/\/127\.0\.0\.1:\d+\/api\/publish\/v2\/upload-url\/for-obs\?appId=123456789/)
  assert.match(error.message, /fileName=MonkeyAI-26\.1119\.1-ohos-arm64\.app/)
  assert.match(error.message, /client_id: client-id/)
  // Authorization 只给形态与指纹
  assert.match(error.message, /Authorization: Bearer <JWT，3 段，\d+ 字符，指纹 [0-9a-f]{8}>/)
  assert.doesNotMatch(error.message, new RegExp(token.slice(0, 24)))
  assert.doesNotMatch(error.message, /client-secret/)
})

test('AGC_DEBUG=1 时每个请求在发出前就打出来', async t => {
  const server = createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(request.url.startsWith('/api/oauth2/v1/token')
      ? JSON.stringify({ access_token: 'token-value' })
      : JSON.stringify({ ret: { code: 0 }, urlInfo: { method: 'PUT', url: `http://127.0.0.1:${server.address().port}/obs/x.app`, headers: {} } }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const lines = []
  const original = console.error
  process.env.AGC_DEBUG = '1'
  console.error = line => lines.push(String(line))
  try {
    // 上传步骤会连到 /obs/x.app，那里的响应不是 200；这里只关心请求行的打印。
    await uploadAppPackage(fixture(t), { config, baseUrl: `http://127.0.0.1:${server.address().port}` }).catch(() => null)
  } finally {
    console.error = original
    delete process.env.AGC_DEBUG
  }
  assert.ok(lines.some(line => line.includes('请求：POST') && line.includes('/api/oauth2/v1/token')))
  assert.ok(lines.some(line => line.includes('请求：GET') && line.includes('/api/publish/v2/upload-url/for-obs')))
  assert.ok(lines.every(line => !line.includes('token-value')), '调试输出不能带令牌原文')
})

test('400 级空响应也要说清楚是空的，并带上响应头与请求路径', async t => {
  // 真实遇到过：upload-url 直接回 403 且 body 为空。AGC 自己不会那样回，
  // 所以「空」必须显式说出来，响应头（server / x-request-id）是判断被谁拦下的唯一线索。
  const reached = []
  const server = createServer((request, response) => {
    reached.push(request.url.split('?')[0])
    if (request.url.startsWith('/api/oauth2/v1/token')) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ access_token: 'token-value' }))
      return
    }
    request.resume()
    response.writeHead(403, { Server: 'openresty', 'X-Request-Id': 'req-403-abc', 'Set-Cookie': 'session=secret-value', 'Content-Length': '0' })
    response.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const error = await uploadAppPackage(fixture(t), { config, baseUrl: `http://127.0.0.1:${server.address().port}` }).catch(value => value)
  assert.deepEqual(reached, ['/api/oauth2/v1/token', '/api/publish/v2/upload-url/for-obs'])
  assert.match(error.message, /不是 JSON（HTTP 403）/)
  assert.match(error.message, /响应体为空（0 字节）/)
  assert.match(error.message, /\/api\/publish\/v2\/upload-url\/for-obs/)
  assert.match(error.message, /server: openresty/)
  assert.match(error.message, /x-request-id: req-403-abc/)
  // 会话 Cookie 不能进 CI 日志。
  assert.doesNotMatch(error.message, /secret-value/)
  assert.doesNotMatch(error.message, /token-value/)
})

/** 一次性 RSA 密钥对：服务账号的 JWT 由私钥签，测试用公钥验签。 */
function serviceAccountKeys() {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
}

function serviceAccountFixture(t) {
  const keys = serviceAccountKeys()
  const credential = { key_id: '79abc', private_key: keys.privateKey, sub_account: '10xyz', token_uri: 'https://oauth-login.cloud.huawei.com/oauth2/v3/token' }
  return { keys, credential, json: JSON.stringify(credential) }
}

test('服务账号凭证支持 JSON 文本、base64 与文件路径，缺字段直接拒绝', t => {
  const { credential, json } = serviceAccountFixture(t)
  const expected = { keyId: '79abc', subAccount: '10xyz', privateKey: credential.private_key.trim() }
  // 三种给法都是为了适应「CI 存 base64、本地放文件、临时贴 JSON」三类场景。
  assert.deepEqual(serviceAccountCredential({ AGC_SERVICE_ACCOUNT: json }), expected)
  assert.deepEqual(serviceAccountCredential({ AGC_SERVICE_ACCOUNT: Buffer.from(json).toString('base64') }), expected)
  const directory = mkdtempSync(join(tmpdir(), 'sa-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'monkeyai-private.json')
  writeFileSync(file, json)
  assert.deepEqual(serviceAccountCredential({ AGC_SERVICE_ACCOUNT: file }), expected)
  // 没配就是没有，env 里有空串也算没配。
  assert.equal(serviceAccountCredential({}), null)
  assert.equal(serviceAccountCredential({ AGC_SERVICE_ACCOUNT: '   ' }), null)
  // 缺字段、私钥不是 PEM、压根不是 JSON：都在本地报错，别等到签名时才崩。
  assert.throws(() => serviceAccountCredential({ AGC_SERVICE_ACCOUNT: JSON.stringify({ ...credential, key_id: '' }) }), /key_id/)
  assert.throws(() => serviceAccountCredential({ AGC_SERVICE_ACCOUNT: JSON.stringify({ ...credential, private_key: 'not-pem' }) }), /PEM 私钥/)
  assert.throws(() => serviceAccountCredential({ AGC_SERVICE_ACCOUNT: 'not base64 or json' }), /不是合法 JSON|既不是文件/)
})

test('服务账号优先于 API 客户端，凭证与 appId 各自必填', t => {
  const { json } = serviceAccountFixture(t)
  const config = appGalleryConfiguration({ AGC_APP_ID: '123456789', AGC_SERVICE_ACCOUNT: json })
  assert.equal(config.appId, '123456789')
  assert.equal(config.serviceAccount.keyId, '79abc')
  assert.equal(config.clientId, undefined, '服务账号方式不需要 client_id')
  // 同时配了两种就按官方推荐走服务账号。
  const both = appGalleryConfiguration({ AGC_APP_ID: '123', AGC_SERVICE_ACCOUNT: json, AGC_CLIENT_ID: 'a', AGC_CLIENT_SECRET: 'b' })
  assert.ok(both.serviceAccount)
  assert.equal(both.clientId, undefined)
  // appId 不在凭证里：它来自应用本身，两种方式都要。
  assert.throws(() => appGalleryConfiguration({ AGC_SERVICE_ACCOUNT: json }), /AGC_APP_ID/)
  assert.throws(() => appGalleryConfiguration({ AGC_APP_ID: 'com.chaitin.monkeyai' }), /应用 ID/)
  // 两种都没配时，提示里要把两个名字都带上，否则不知道该查哪一项。
  const error = (() => { try { appGalleryConfiguration({ AGC_APP_ID: '123' }) } catch (e) { return e } })()
  assert.match(error.message, /AGC_CLIENT_ID/)
  assert.match(error.message, /AGC_SERVICE_ACCOUNT/)
})

test('服务账号 JWT：PS256 签名、kid/iss/aud/exp 正确，公钥验签通过', t => {
  const { keys, credential } = serviceAccountFixture(t)
  const now = Date.UTC(2026, 10, 19, 10, 0, 0)
  const token = serviceAccountToken({ keyId: credential.key_id, subAccount: credential.sub_account, privateKey: credential.private_key }, { now: () => now })
  const [header, payload, signature] = token.split('.')
  assert.equal(token.split('.').length, 3)
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url').toString()), { alg: 'PS256', kid: '79abc', typ: 'JWT' })
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
  assert.equal(claims.aud, 'https://oauth-login.cloud.huawei.com/oauth2/v3/token')
  assert.equal(claims.iss, '10xyz', 'iss 是 sub_account')
  assert.equal(claims.iat, Math.floor(now / 1000))
  assert.equal(claims.exp - claims.iat, 3600, '有效期 3600 秒')
  // PS256 = RSA-PSS + SHA-256 + MGF1-SHA256，salt 长度等于摘要长度。
  assert.equal(verify('sha256', Buffer.from(`${header}.${payload}`), {
    key: keys.publicKey,
    padding: constants.RSA_PKCS1_PSS_PADDING,
    saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
  }, Buffer.from(signature, 'base64url')), true)
  // 换一个时间去签，令牌不同（iat/exp 变了）。
  assert.notEqual(token, serviceAccountToken({ keyId: credential.key_id, subAccount: credential.sub_account, privateKey: credential.private_key }, { now: () => now + 1000 }))
})

test('服务账号方式不调 token 接口，直接把 JWT 当 Bearer，且不带 client_id', async t => {
  const { keys, json } = serviceAccountFixture(t)
  const calls = []
  const server = createServer((request, response) => {
    const chunks = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', () => {
      calls.push({ method: request.method, url: request.url.split('?')[0], headers: request.headers, body: Buffer.concat(chunks) })
      const json_ = value => { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)) }
      if (request.url.startsWith('/api/publish/v2/upload-url/for-obs')) {
        json_({ ret: { code: 0 }, urlInfo: { objectId: 'CN/20261119/uploaded.app', method: 'PUT', url: `http://127.0.0.1:${server.address().port}/obs/pack.app`, headers: { 'x-amz-date': '20260101T000000Z' } } })
        return
      }
      if (request.url === '/obs/pack.app') { response.writeHead(200).end(); return }
      if (request.url.startsWith('/api/publish/v3/app-package-info')) { json_({ ret: { code: 0 }, packageId: '1573000000005952' }); return }
      response.writeHead(404).end()
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const config = appGalleryConfiguration({ AGC_APP_ID: '123456789', AGC_SERVICE_ACCOUNT: json })
  const contents = Buffer.from('正式签名的 App Pack')
  const file = fixture(t, 'MonkeyAI-26.1119.1-ohos-arm64.app', contents)
  const result = await uploadAppPackage(file, { config, baseUrl: `http://127.0.0.1:${server.address().port}` })
  assert.equal(result.sha256, sha256(contents))
  // 关键差异：没有 /api/oauth2/v1/token 这一步。
  assert.deepEqual(calls.map(call => call.url), [
    '/api/publish/v2/upload-url/for-obs',
    '/obs/pack.app',
    '/api/publish/v3/app-package-info',
  ])
  // 服务账号的身份在 JWT 里，不再发 client_id 头。
  const target = calls[0]
  assert.equal(target.headers.client_id, undefined)
  const bearer = /^Bearer (.+)$/.exec(target.headers.authorization)?.[1]
  assert.ok(bearer, 'Authorization 必须是 Bearer')
  const [header, payload, signature] = bearer.split('.')
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url').toString()).kid, '79abc')
  assert.equal(verify('sha256', Buffer.from(`${header}.${payload}`), {
    key: keys.publicKey,
    padding: constants.RSA_PKCS1_PSS_PADDING,
    saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
  }, Buffer.from(signature, 'base64url')), true)
  // 登记请求同样用服务账号身份。
  assert.notEqual(calls[2].headers.authorization, undefined)
  assert.equal(calls[2].headers.client_id, undefined)
})

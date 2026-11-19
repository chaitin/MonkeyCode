/**
 * [INPUT]: 依赖真实 HTTP 服务模拟 AGC 三个接口，以及本地 .app 夹具。
 * [OUTPUT]: 验证配置校验、三步上传顺序、请求头透传、摘要与大小、失败路径。
 * [POS]: 应用市场上传的回归；凭据只在鉴权请求里出现，平台令牌不能发往文件服务器。
 * [PROTOCOL]: 变更时检查 scripts/guidelines.md 与 mobile/docs/OTA.md。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appGalleryConfiguration, uploadAppPackage } from './harmonyos-appgallery.mjs'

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
        json({ ret: { code: retCode, msg: 'x' }, urlInfo: { method: 'PUT', url: `http://127.0.0.1:${server.address().port}/obs/pack.app`, headers: { 'x-amz-date': '20260101T000000Z', 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD' } } })
        return
      }
      if (request.url === '/obs/pack.app') {
        response.writeHead(uploadStatus)
        response.end()
        return
      }
      if (request.url.startsWith('/api/publish/v2/app-file-info')) {
        json({ ret: { code: retCode, msg: 'x' } })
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
    '/api/publish/v2/app-file-info',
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

  // 登记请求把上传地址回填，AGC 才知道包在哪。
  const bind = agcServer.calls[3]
  assert.equal(bind.method, 'PUT')
  assert.deepEqual(JSON.parse(bind.body.toString()), {
    fileType: 5,
    files: [{ fileName: 'MonkeyAI-26.1119.1-ohos-arm64.app', fileDestUrl: `http://127.0.0.1:${new URL(agcServer.baseUrl).port}/obs/pack.app` }],
  })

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
  await assert.rejects(uploadAppPackage(fixture(t), { config, baseUrl: agcServer.baseUrl }), /文件上传失败：HTTP 403/)
  assert.equal(agcServer.calls.some(call => call.url.startsWith('/api/publish/v2/app-file-info')), false, '包没传上去就不能登记')
})

test('错误信息不含凭据', async t => {
  const agcServer = await agc(t, { tokenStatus: 500 })
  const error = await uploadAppPackage(fixture(t), { config, baseUrl: agcServer.baseUrl }).catch(value => value)
  assert.ok(error instanceof Error)
  assert.doesNotMatch(error.message, /client-secret|token-value/)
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

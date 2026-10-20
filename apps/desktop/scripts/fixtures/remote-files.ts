/**
 * [INPUT]: 依赖真实 Electron 平台、RemoteFiles、签名格式样例与本机 HTTP 服务。
 * [OUTPUT]: 验证统一代理路径、连接 ticket、中文文件、预览、下载、HEAD、Range 和失败诊断。
 * [POS]: 主进程文件网络回归；服务仅开放带 ticket 的代理入口，所有文件仅写临时目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, session } from 'electron'
import type { DeviceFileLink, FilePurpose } from '@monkeyai/protocol'
import vector from '../../../../packages/contract/vectors/file-grants.json'
import { RemoteFiles } from '../../src/main/remote-files'
import { modernPlatform } from '../../src/platform/modern'

const directory = process.argv[2]
app.setPath('userData', join(directory, 'profile'))
app.setPath('sessionData', join(directory, 'profile'))

async function run(): Promise<void> {
  await app.whenReady()
  app.dock?.hide()
  const content = Buffer.from('来自 Mac 工作区的正文。\n')
  const target = { serverId: vector.claims.authorization.server_id, userId: vector.claims.authorization.owner_user_id, machineId: vector.claims.authorization.machine_id }
  const proxyPath = `/api/v1/endpoints/${target.machineId}/proxy/`
  const ticket = 'test-connection-ticket'.repeat(2)
  const requests: { path: string; url: string; method?: string; cookie?: string; authorization?: string }[] = []
  const server = createServer((request, response) => {
    const path = decodeURIComponent(request.url!.split('/').at(-1)!)
    requests.push({ path, url: request.url!, method: request.method, cookie: request.headers.cookie, authorization: request.headers.authorization })
    if (!request.url!.startsWith(proxyPath + 'files/')) { response.writeHead(404); response.end(); return }
    if (request.headers.authorization !== `Bearer ${ticket}`) { response.writeHead(401); response.end(); return }
    if (path === 'reset.txt') { request.socket.destroy(); return }
    if (path === 'redirect.txt') { response.writeHead(302, { Location: '/redirect-target' }); response.end(); return }
    if (path === 'http-error.txt') { response.writeHead(502); response.end('upstream unavailable'); return }
    response.setHeader('Content-Type', 'text/plain; charset=utf-8')
    response.setHeader('Content-Disposition', 'attachment')
    response.setHeader('Content-Security-Policy', "sandbox; default-src 'none'")
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('ETag', 'W/"fixture"')
    response.setHeader('Accept-Ranges', 'bytes')
    let body = content
    if (request.headers.range === 'bytes=0-5') {
      response.statusCode = 206
      body = content.subarray(0, 6)
      response.setHeader('Content-Range', `bytes 0-5/${content.length}`)
    }
    response.setHeader('Content-Length', String(body.length))
    response.end(request.method === 'HEAD' ? undefined : body)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const origin = `http://127.0.0.1:${address.port}`
  function link(path = '目录/文件 100%.txt', purpose: FilePurpose = 'resource'): DeviceFileLink {
    const claims = { ...vector.claims, session_id: 'session', path, purpose }
    const token = `fg1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${'a'.repeat(86)}`
    return {
      fileRef: { ...target, sessionId: 'session', path },
      url: `${origin}/endpoints/${target.machineId}/files/${token}/${path.split('/').map(encodeURIComponent).join('/')}`,
      expires_at: '2026-10-20T00:05:00Z', expires_in: 299,
    }
  }
  const diagnostics: string[] = []
  const files = new RemoteFiles({
    target, assertCurrent: () => {},
    endpoint: async () => ({ target: { ...target, transport: 'relay', name: 'Mac' }, token: ticket, httpBase: origin + proxyPath, filesOrigin: origin }),
    fetch: (url, init) => modernPlatform.fetch(url, init),
    log: message => diagnostics.push(message),
  })
  try {
    await session.defaultSession.cookies.set({ url: origin, name: 'session', value: 'must-not-be-sent' })
    const preview = await files.preview(link())
    assert.equal(preview.kind, 'text')
    assert.ok('content' in preview)
    assert.equal(preview.content, content.toString('utf8'))
    const download = link(undefined, 'download')
    const destination = join(directory, '保存的文件.txt')
    await writeFile(destination, 'original')
    await files.save(files.choose(download.fileRef, destination), download)
    assert.deepEqual(await readFile(destination), content)
    const descriptor = await files.describe(download)
    assert.deepEqual(descriptor, { size: content.length, fingerprint: 'W/"fixture"' })
    await files.stage(download, destination, descriptor.fingerprint)
    assert.deepEqual(await readFile(destination), content)
    const resource = await files.asset(link(), 'text/plain; charset=utf-8', new Request('https://preview.invalid/asset', { headers: { Range: 'bytes=0-5' } }), new AbortController().signal)
    assert.equal(resource.status, 206)
    assert.equal(resource.headers.get('Content-Range'), `bytes 0-5/${content.length}`)
    assert.deepEqual(Buffer.from(await resource.arrayBuffer()), content.subarray(0, 6))
    assert.equal(diagnostics.length, 0)

    for (const name of ['reset.txt', 'redirect.txt', 'http-error.txt']) {
      await assert.rejects(files.preview(link(name)), { message: 'file_read_failed' })
      const failedDownload = link(name, 'download')
      await assert.rejects(files.save(files.choose(failedDownload.fileRef, destination), failedDownload), { message: 'file_read_failed' })
      assert.deepEqual(await readFile(destination), content)
    }
    assert.equal(diagnostics.length, 6)
    const decoded = diagnostics.map(value => JSON.parse(value.slice('[remote-files] '.length)))
    assert.equal(decoded[0].stage, 'request')
    assert.match(decoded[0].error.code, /^ERR_(?:EMPTY_RESPONSE|CONNECTION_RESET)$/)
    assert.equal(decoded[1].purpose, 'download')
    assert.equal(decoded[2].error.reason, 'redirect')
    assert.equal(decoded[4].stage, 'response')
    assert.equal(decoded[4].status, 502)
    assert.ok(requests.every(request => !request.cookie && request.authorization === `Bearer ${ticket}` && request.url.startsWith(proxyPath + 'files/')))
    assert.ok(requests.some(request => request.path === '文件 100%.txt' && request.method === 'GET'))
    assert.ok(requests.some(request => request.method === 'HEAD'))
    assert.ok(!requests.some(request => request.path === 'redirect-target'))
    assert.ok(!(await readdir(directory)).some(name => name.endsWith('.part')))
    assert.doesNotMatch(diagnostics.join('\n'), /fg1\.|must-not-be-sent|文件 100%/)
    assert.ok(!diagnostics.join('\n').includes(ticket))
    process.stdout.write('远端文件原生冒烟通过：统一代理路径、ticket、中文路径、预览、下载、HEAD、Range 及失败诊断\n')
  } finally {
    await files.close()
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
}

void run().then(() => app.exit(0)).catch(error => { process.stderr.write(String(error.stack ?? error) + '\n'); app.exit(1) })

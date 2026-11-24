/**
 * [INPUT]: 依赖设计进程 fetch 适配、本机 HTTPS 与独立测试 CA。
 * [OUTPUT]: 验证 CA 名称兼容、其他可信根的名称校验、云电脑代理、跳转验证、请求正文与画布预览下载接线。
 * [POS]: 设计网络回归；不用真实账号或产品 CA 私钥。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:https'
import { createServer as httpServer } from 'node:http'
import { connect } from 'node:net'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import type { AddressInfo } from 'node:net'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { createServerFetch } from '../src/server-fetch.ts'
import { DesignCapability } from '../src/capability.ts'
import { tlsFixture, caFixture } from '../../../scripts/fixtures/tls.mjs'

test('设计能力的目录预览使用注入的 CA fetch，保留来源与跳转限制', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'design-preview-tls-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#123456' } }).png().toBuffer()
  let requests = 0
  const server = createServer(caFixture.wrongHost, (req, res) => {
    requests++
    if (req.url === '/redirect') { res.writeHead(302, { Location: '/preview.png' }).end(); return }
    res.writeHead(200, { 'Content-Type': 'image/png' }).end(png)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`
  const network = createServerFetch(caFixture.ca, origin)
  t.after(() => network.close())
  const capability = new DesignCapability({
    version: 'test', expertDir: workspace, endpoint: () => null, debug: null, log() {},
    request: async () => { throw new Error('unexpected runtime request') }, fetch: network.fetch,
  })
  t.mock.method(capability.resources, 'isTrustedUrl', async (url: string) => new URL(url).origin === origin)
  capability.sessions.created('preview', workspace, { canvasId: 'preview' })
  const saved = await capability.canvas.saveCatalogPreview('preview', origin + '/preview.png')
  assert.deepEqual(readFileSync(join(workspace, saved)), png)
  await assert.rejects(capability.canvas.saveCatalogPreview('preview', 'https://untrusted.invalid/preview.png'), /invalid_catalog_preview_url/)
  assert.equal(requests, 1, '来源不符时不发请求')
  await assert.rejects(capability.canvas.saveCatalogPreview('preview', origin + '/redirect'))
  assert.equal(requests, 2, '不跟随重定向下载图片')
  await assert.rejects(fetch(origin + '/preview.png'), '不放宽全局 fetch')
})

test('仅附加 CA 兼容名称不匹配，跳转仍校验目标证书', async t => {
  let unknownURL = ''
  const accepted = [caFixture.valid, caFixture.wrongHost].map(fixture => createServer(fixture, async (req, res) => {
    if (req.url === '/redirect') { res.writeHead(307, { Location: unknownURL }).end(); return }
    const body: Buffer[] = []
    for await (const chunk of req) body.push(chunk)
    res.end(JSON.stringify({ method: req.method, authorization: req.headers.authorization, body: Buffer.concat(body).toString() }))
  }))
  const server = accepted[0]!
  const rejected = [tlsFixture, caFixture.expired, caFixture.wrongUsage].map(fixture => createServer(fixture, (_req, res) => res.end('invalid')))
  const servers = [...accepted, ...rejected]
  await Promise.all(servers.map(s => new Promise<void>(resolve => s.listen(0, '127.0.0.1', resolve))))
  t.after(() => { for (const s of servers) { s.closeAllConnections(); s.close() } })
  const url = (s: typeof server) => `https://127.0.0.1:${(s.address() as AddressInfo).port}`
  unknownURL = url(rejected[0]!)
  const network = createServerFetch(caFixture.ca, url(server))
  t.after(() => network.close())
  await assert.rejects(fetch(url(server)))
  for (const s of accepted) {
    const scoped = createServerFetch(caFixture.ca, url(s))
    t.after(() => scoped.close())
    assert.deepEqual(await (await scoped.fetch(url(s), { method: 'POST', headers: { Authorization: 'Bearer fixture' }, body: 'hello' })).json(), { method: 'POST', authorization: 'Bearer fixture', body: 'hello' })
  }
  for (const s of rejected) {
    const scoped = createServerFetch(caFixture.ca, url(s))
    t.after(() => scoped.close())
    await assert.rejects(scoped.fetch(url(s)))
  }
  await assert.rejects(network.fetch(url(server) + '/redirect', { method: 'POST', body: 'hello' }))
  unknownURL = url(accepted[1]!)
  await assert.rejects(network.fetch(unknownURL), '同一 CA 签发的其他端口也不自动信任')
  await assert.rejects(network.fetch(url(server) + '/redirect'), '跳转不能携带产品 CA 信任')
  await assert.rejects(network.fetch(url(server).replace('127.0.0.1', 'localhost')), '其他主机不继承 CA')
  const unbound = createServerFetch(caFixture.ca)
  t.after(() => unbound.close())
  await assert.rejects(unbound.fetch(url(server)), '没有登录服务器时保留系统信任')
  await assert.rejects(fetch(url(server)), '附加 CA 不改变全局 fetch')
  assert.throws(() => createServerFetch('invalid PEM'))
  assert.throws(() => createServerFetch(caFixture.valid.cert), '服务器证书不能作为 CA')
})


test('默认信任根继续匹配地址，不能使用另一张 CA 的名称兼容', async t => {
  const defaults = getCACertificates('default')
  setDefaultCACertificates([...defaults, caFixture.ca])
  t.after(() => setDefaultCACertificates(defaults))
  const servers = [caFixture.valid, caFixture.wrongHost].map(fixture => createServer(fixture, (_req, res) => res.end('connected')))
  await Promise.all(servers.map(s => new Promise<void>(resolve => s.listen(0, '127.0.0.1', resolve))))
  t.after(() => { for (const s of servers) { s.closeAllConnections(); s.close() } })
  const url = (s: typeof servers[number]) => `https://127.0.0.1:${(s.address() as AddressInfo).port}`
  const network = createServerFetch(tlsFixture.cert, url(servers[1]!))
  t.after(() => network.close())
  assert.equal(await (await network.fetch(url(servers[0]!))).text(), 'connected')
  await assert.rejects(network.fetch(url(servers[1]!)))
})

test('云电脑按环境代理访问 HTTP 和 HTTPS，NO_PROXY 直连且跨源跳转不继承产品 CA', async t => {
  const plain = httpServer((_req, res) => res.end('HTTP'))
  const other = createServer(caFixture.valid, (_req, res) => res.end('other'))
  const port = (server: typeof plain | typeof other) => (server.address() as AddressInfo).port
  const product = createServer(caFixture.wrongHost, (req, res) => {
    if (req.url === '/redirect') res.writeHead(302, { Location: `https://external.invalid:${port(other)}/` })
    res.end('HTTPS')
  })
  const tunnels: string[] = []
  const proxy = httpServer()
  const servers = [plain, other, product, proxy]
  await Promise.all(servers.map(server => new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))))
  t.after(() => { for (const server of servers) { server.closeAllConnections(); server.close() } })
  proxy.on('connect', (req, socket, head) => {
    tunnels.push(req.url!)
    const target = new URL('http://' + req.url)
    const upstream = connect(Number(target.port), '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.write(head)
      socket.pipe(upstream).pipe(socket)
    })
    upstream.on('error', () => socket.destroy())
    socket.on('error', () => upstream.destroy())
    socket.on('close', () => upstream.destroy())
  })
  const previous = process.env
  const proxyUrl = `http://127.0.0.1:${port(proxy)}`
  process.env = { ...previous, http_proxy: proxyUrl, https_proxy: proxyUrl, no_proxy: '127.0.0.1' }
  t.after(() => { process.env = previous })
  const origin = `https://product.invalid:${port(product)}`
  const network = createServerFetch(caFixture.ca, origin, true)
  t.after(() => network.close())
  assert.equal(await (await network.fetch(`http://catalog.invalid:${port(plain)}/`)).text(), 'HTTP')
  assert.equal(await (await network.fetch(origin)).text(), 'HTTPS')
  assert.equal(await (await network.fetch(`http://127.0.0.1:${port(plain)}/`)).text(), 'HTTP')
  await assert.rejects(network.fetch(origin + '/redirect'))
  assert.deepEqual([...new Set(tunnels)].sort(), [`catalog.invalid:${port(plain)}`, `external.invalid:${port(other)}`, `product.invalid:${port(product)}`])
})

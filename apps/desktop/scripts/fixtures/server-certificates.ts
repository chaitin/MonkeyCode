/**
 * [INPUT]: 依赖真实 Electron、runtime 离线验证器与测试 CA 签发的 HTTPS/HTTP2 服务。
 * [OUTPUT]: 验证私服图片、HTTPS/WSS、来源切换与隔离；响应按需读取，图片拒绝和取消及时断开。
 * [POS]: 原生证书夹具；只使用临时 profile 和测试 CA，不读取用户账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:https'
import { createSecureServer, type Http2ServerResponse, type ServerHttp2Session } from 'node:http2'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app, BrowserWindow, session } from 'electron'
import { readServerBranding } from '@monkeyai/host-bridge'
import { ErrorCode } from '@monkeyai/protocol'
import { tlsFixture, caFixture } from '../../../../scripts/fixtures/tls.mjs'
import { readBuiltinCertificates, fetchWithServerCertificate, setupWorkbenchCertificates } from '../../src/main/server-certificates'
import { deviceSession } from '../../src/main/device-session'
import { desktopPlatform, installDesktopPlatform } from '../../src/platform'
import { modernPlatform } from '../../src/platform/modern'
import { fetchRemoteImage } from '../../src/main/images'

app.setPath('userData', join(process.argv[2], 'profile'))
app.setPath('sessionData', join(process.argv[2], 'profile'))
app.commandLine.appendSwitch('host-resolver-rules', 'MAP unrelated-tls.invalid 127.0.0.1')

async function assertRefreshKeepsRequests(window: BrowserWindow, refresh: () => Promise<void>, select: (url: string) => void, nextServer: string): Promise<void> {
  let response: Http2ServerResponse | undefined
  const connections = new Set<ServerHttp2Session>()
  const server = createSecureServer(caFixture.valid, (_req, res) => {
    response = res
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Cache-Control', 'no-store')
    res.write('first')
  })
  server.on('session', connection => {
    connections.add(connection)
    connection.once('close', () => connections.delete(connection))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `https://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`
  try {
    select(origin)
    await Promise.all([refresh(), refresh()])
    assert.equal(await window.webContents.executeJavaScript(`(async () => {
      const response = await fetch(${JSON.stringify(origin)}, { cache: 'no-store' });
      const reader = response.body.getReader();
      const first = await reader.read();
      globalThis.certificateRemainder = reader.read().then(result => new TextDecoder().decode(result.value)).catch(() => 'rejected');
      return new TextDecoder().decode(first.value);
    })()`), 'first')
    // ---- 同一来源的账号通知和路径变化不能打断正文 ----
    select(origin + '/api/v1')
    await Promise.all([refresh(), refresh()])
    response!.end('last')
    assert.equal(await window.webContents.executeJavaScript('globalThis.certificateRemainder'), 'last', '同来源刷新必须保留正在读取的 HTTP/2 响应')
    // ---- 切换后仍需关闭旧连接，撤销旧来源 ----
    select(nextServer)
    await refresh()
    assert.equal(await window.webContents.executeJavaScript(`fetch(${JSON.stringify(origin)}).then(() => 'connected').catch(() => 'rejected')`), 'rejected', '旧来源不能复用已经允许的 HTTP/2 连接')
  } finally {
    for (const connection of connections) connection.destroy()
    server.close()
  }
}

async function assertResponseFlow(): Promise<void> {
  const total = 32 * 1024 * 1024
  const chunk = Buffer.alloc(64 * 1024, 120)
  const transfers = new Map<string, { sent: number; closed: Promise<void> }>()
  const sockets = new Set<import('node:net').Socket>()
  const server = createServer(caFixture.valid, (req, res) => {
    const path = req.url!
    if (path === '/valid') { res.writeHead(200, { 'Content-Type': 'image/png' }).end('fixture'); return }
    const transfer = { sent: 0, closed: new Promise<void>(resolve => res.once('close', resolve)) }
    transfers.set(path, transfer)
    res.writeHead(path === '/error' ? 500 : 200, {
      'Content-Type': path === '/unsupported' || path === '/stream' || path === '/cancel' ? 'application/octet-stream' : 'image/png',
      ...(path === '/unknown-size' ? {} : { 'Content-Length': String(total) }),
    })
    const send = () => {
      while (!res.destroyed && transfer.sent < total) {
        transfer.sent += chunk.length
        if (!res.write(chunk)) { res.once('drain', send); return }
      }
      if (!res.destroyed) res.end()
    }
    send()
  })
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `https://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`
  const fetch = (input: string | Request, init?: RequestInit) => fetchWithServerCertificate(input, init, origin)
  const closed = async (path: string) => {
    const transfer = transfers.get(path)!
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([transfer.closed, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`response did not close: ${path}`)), 3_000) })])
      assert.ok(transfer.sent < total, `${path} must close before downloading the whole response`)
    } finally { clearTimeout(timer) }
  }
  try {
    const response = await fetch(origin + '/stream')
    await delay(250)
    assert.ok(transfers.get('/stream')!.sent < total, '停止消费时不能持续缓存整个响应')
    const bytes = new Uint8Array(await response.arrayBuffer())
    assert.equal(bytes.length, total, '恢复消费后正文不能丢失或截断')
    assert.ok(bytes.every(value => value === 120))

    const abort = new AbortController()
    const pending = await fetch(origin + '/cancel', { signal: abort.signal })
    abort.abort()
    await assert.rejects(pending.text())
    await closed('/cancel')

    for (const [path, reason] of [['/unsupported', 'unsupported'], ['/too-large', 'too_large'], ['/error', 'missing'], ['/unknown-size', 'too_large']] as const) {
      assert.deepEqual(await fetchRemoteImage(origin + path, fetch), { kind: 'unavailable', reason })
      await closed(path)
    }
    assert.deepEqual(await fetchRemoteImage(origin + '/valid', fetch), { kind: 'image', dataUrl: `data:image/png;base64,${Buffer.from('fixture').toString('base64')}` })
    process.stdout.write('响应流：暂停消费时有界缓存，恢复后正文完整；取消、图片拒绝及超限立即关闭连接\n')
  } finally {
    for (const socket of sockets) socket.destroy()
    server.close()
  }
}

async function run() {
  await app.whenReady()
  app.dock?.hide()
  installDesktopPlatform(modernPlatform)
  assert.equal(await readBuiltinCertificates(), caFixture.ca)
  await assertResponseFlow()
  let unknownURL = '', unrelatedURL = '', otherPortURL = ''
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRZsAAAAASUVORK5CYII=', 'base64')
  const sockets = new Set<import('node:stream').Duplex>()
  const accepted = [caFixture.valid, caFixture.wrongHost].map(fixture => createServer(fixture, (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Cache-Control', 'no-store')
    if (req.url === '/redirect') res.writeHead(302, { Location: unknownURL }).end()
    else if (req.url === '/other-host') res.writeHead(302, { Location: unrelatedURL }).end()
    else if (req.url === '/other-port') res.writeHead(302, { Location: otherPortURL }).end()
    else if (req.url === '/same-origin') res.writeHead(302, { Location: '/result' }).end()
    else if (req.url === '/preview.png') res.writeHead(200, { 'Content-Type': 'image/png' }).end(png)
    else res.end('connected')
  }))
  const server = accepted[0]!
  for (const instance of accepted) instance.on('upgrade', (req, socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    socket.on('data', () => socket.end())
  })
  const rejected = [tlsFixture, caFixture.expired, caFixture.wrongUsage].map(fixture => createServer(fixture, (_req, res) => res.end('invalid')))
  const servers = [...accepted, ...rejected]
  await Promise.all(servers.map(s => new Promise<void>(resolve => s.listen(0, '127.0.0.1', resolve))))
  const url = (s: typeof server) => `https://127.0.0.1:${(s.address() as import('node:net').AddressInfo).port}`
  unknownURL = url(rejected[0]!)
  unrelatedURL = url(accepted[1]!).replace('127.0.0.1', 'unrelated-tls.invalid')
  otherPortURL = url(accepted[1]!)
  const target = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', transport: 'relay' as const, name: 'TLS fixture' }
  let selected = url(server)
  const device = deviceSession('tls-fixture-account', target, selected, process.argv[2])
  const windows = [
    new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } }),
    new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, partition: 'persist:monkeyai-browser-certificate-test' } }),
    new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, session: device } }),
  ]
  const refresh = [windows[0]!, windows[2]!].map(window => setupWorkbenchCertificates(window.webContents, () => selected))
  try {
    const scoped = (target: string) => fetchWithServerCertificate(target, undefined, new URL(target).origin)
    for (const s of accepted) assert.equal(await (await scoped(url(s))).text(), 'connected')
    for (const s of rejected) await assert.rejects(scoped(url(s)), { code: ErrorCode.certificateUntrusted })
    await assert.rejects(readServerBranding(unknownURL, (input, init) => fetchWithServerCertificate(input, init, unknownURL)), { code: ErrorCode.certificateUntrusted })
    await assert.rejects(scoped(url(server) + '/redirect'), { code: ErrorCode.certificateUntrusted })
    await assert.rejects(scoped(url(server) + '/other-host'), { code: ErrorCode.certificateUntrusted })
    await assert.rejects(scoped(url(server) + '/other-port'), { code: ErrorCode.certificateUntrusted })
    assert.equal(await (await scoped(url(server) + '/same-origin')).text(), 'connected')
    await assert.rejects(fetchWithServerCertificate(url(accepted[1]!), undefined, url(server)), { code: ErrorCode.certificateUntrusted })
    await assert.rejects(fetchWithServerCertificate(unrelatedURL, undefined, url(server)), { code: ErrorCode.certificateUntrusted })
    const updater = session.fromPartition('electron-updater')
    for (const target of [url(server), url(accepted[1]!), unrelatedURL]) {
      await assert.rejects(fetchWithServerCertificate(target), { code: ErrorCode.certificateUntrusted })
      await assert.rejects(desktopPlatform().fetch(target, undefined, updater), /net::ERR_CERT_/)
    }
    process.stdout.write('主进程：同源请求和跳转成功；跨主机/端口跳转、非服务器请求、更新与错误证书保持系统验证\n')

    for (const window of windows) {
      await window.loadURL('data:text/html,<html>certificate fixture</html>')
      const read = (target: string) => window.webContents.executeJavaScript(`fetch(${JSON.stringify(target)}, { cache: 'no-store', credentials: 'omit' }).then(r => r.text()).catch(() => 'rejected')`)
      const socket = (target: string) => window.webContents.executeJavaScript(`new Promise(resolve => { const ws = new WebSocket(${JSON.stringify(target.replace('https:', 'wss:'))}); const timer = setTimeout(() => { ws.close(); resolve(false) }, 3000); ws.onopen = () => { clearTimeout(timer); ws.close(); resolve(true) }; ws.onerror = () => { clearTimeout(timer); resolve(false) }; })`)
      const image = (target: string) => window.webContents.executeJavaScript(`new Promise(resolve => { const image = new Image(); image.onload = () => resolve(true); image.onerror = () => resolve(false); image.src = ${JSON.stringify(target + '/preview.png')}; })`)
      const allowed = window !== windows[1]
      for (const s of accepted) {
        selected = url(s)
        assert.equal(deviceSession('tls-fixture-account', target, selected, process.argv[2]), device, '服务端变更保留设备存储分区')
        await Promise.all(refresh.map(fn => fn()))
        assert.equal(await read(selected), allowed ? 'connected' : 'rejected')
        assert.equal(await image(selected), allowed, '本机与设备工作台可显示私服图片')
        assert.equal(await socket(selected), allowed)
        const unselected = url(accepted.find(value => value !== s)!)
        assert.equal(await read(unselected), 'rejected', '旧服务器或同主机另一端口不能继承信任')
        assert.equal(await socket(unselected), false)
        assert.equal(await read(unrelatedURL), 'rejected')
        assert.equal(await read(selected + '/redirect'), 'rejected')
        assert.equal(await read(selected + '/other-host'), 'rejected')
        await assert.rejects(fetchWithServerCertificate(selected), { code: ErrorCode.certificateUntrusted })
        await assert.rejects(desktopPlatform().fetch(selected, undefined, updater), /net::ERR_CERT_/)
      }
      for (const s of rejected) {
        selected = url(s)
        await Promise.all(refresh.map(fn => fn()))
        assert.equal(await read(selected), 'rejected', '选定服务端仍必须验证 CA、有效期和用途')
      }
      assert.equal(await socket(unknownURL), false)
      assert.equal(await socket(unrelatedURL), false)
    }
    process.stdout.write('页面：本机/设备私服图片和 HTTPS/WSS 成功；切换来源撤销旧信任且保留存储，第三方和错误证书仍拒绝\n')
    for (const [index, window] of [windows[0]!, windows[2]!].entries()) {
      await assertRefreshKeepsRequests(window, refresh[index]!, value => { selected = value }, url(server))
    }
    process.stdout.write('刷新：本机/设备工作台同来源重复通知保留 HTTP/2 响应；切换后旧来源仍被拒绝\n')
  } finally {
    for (const window of windows) window.destroy()
    for (const socket of sockets) socket.destroy()
    for (const instance of servers) { instance.closeAllConnections?.(); instance.close() }
  }
}

void run().then(() => app.exit(0)).catch(error => { process.stderr.write(`${error.stack ?? error}\n`); app.exit(1) })

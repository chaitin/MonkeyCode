/**
 * [INPUT]: 依赖实际文件读取器、签名格式样例、临时目录和可控响应。
 * [OUTPUT]: 验证统一代理路由、票据隔离与轮换、预览限额、多图读取排队、下载原子替换及失败诊断脱敏。
 * [POS]: Desktop 文件消费的网络与磁盘边界回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RemoteFiles } from '../src/main/remote-files.ts'
import { checkedDeviceFileLink } from '@monkeyai/protocol'

const vector = JSON.parse(readFileSync(new URL('../../../packages/contract/vectors/file-grants.json', import.meta.url), 'utf8'))
const auth = vector.claims.authorization
const target = { serverId: auth.server_id, userId: auth.owner_user_id, machineId: auth.machine_id }
const origin = 'https://files.test'
const ticket = 'test-connection-ticket'.repeat(2)
function endpointFor(filesOrigin = origin) {
  return { httpBase: `${filesOrigin.replace('files.test', 'control.test')}/api/v1/endpoints/${target.machineId}/proxy/`, token: ticket, target: { ...target, transport: 'relay', name: 'Win' }, filesOrigin }
}
function proxyLink(value, endpoint = endpointFor()) {
  return { ...value, url: endpoint.httpBase + new URL(value.url).pathname.slice(`/endpoints/${target.machineId}/`.length) }
}
function link(path = 'result.txt', purpose = 'resource', filesOrigin = origin) {
  const claims = { ...vector.claims, session_id: 'session', path, purpose }
  const token = `fg1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${'a'.repeat(86)}`
  return { fileRef: { ...target, sessionId: 'session', path }, url: `${filesOrigin}/endpoints/${target.machineId}/files/${token}/${path.split('/').map(encodeURIComponent).join('/')}`, expires_at: '2026-10-13T00:05:00Z', expires_in: 299 }
}
function fixture(t, fetch, filesOrigin = origin) {
  let current = true
  const logs = []
  const endpoint = endpointFor(filesOrigin)
  const reader = new RemoteFiles({ target, assertCurrent: () => { if (!current) throw new Error('device_target_changed') }, endpoint: async () => endpoint, fetch, log: message => logs.push(message) })
  t.after(() => reader.close())
  return { reader, logs, endpoint, changeTarget: () => { current = false } }
}
async function directory(t) {
  const path = await mkdtemp(join(tmpdir(), 'monkeyai-file-consumer-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}

test('canvas and slide preview bursts share the existing resource queue instead of failing after eight reads', async t => {
  let release, active = 0, maximum = 0, requests = 0
  const gate = new Promise(resolve => { release = resolve })
  const f = fixture(t, async () => {
    requests++; active++; maximum = Math.max(maximum, active)
    await gate
    active--
    return new Response('<main>slide</main>')
  })
  const pending = Promise.allSettled(Array.from({ length: 16 }, (_, index) => f.reader.preview(link(`slide-${index}.html`))))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(requests, 8, '保留原有并发预算')
  release()
  const results = await pending
  assert.equal(maximum, 8)
  assert.equal(requests, 16)
  assert.ok(results.every(result => result.status === 'fulfilled' && result.value.kind === 'html'))
})

for (const scheme of ['http', 'https']) test(`${scheme} file links must agree with the trusted origin, device, session and path`, () => {
  const filesOrigin = `${scheme}://files.test`
  const valid = link('result.txt', 'resource', filesOrigin)
  const endpoint = endpointFor(filesOrigin), canonical = proxyLink(valid, endpoint)
  assert.deepEqual(checkedDeviceFileLink(valid, target, endpoint, 'resource'), canonical)
  assert.deepEqual(checkedDeviceFileLink(canonical, target, { httpBase: endpoint.httpBase }, 'resource'), canonical)
  for (const invalid of [
    { ...valid, url: valid.url.replace(filesOrigin, `${scheme}://untrusted.test`) },
    { ...valid, url: valid.url.replace(`${scheme}:`, scheme === 'https' ? 'http:' : 'https:') },
    { ...valid, url: valid.url + '?redirect=elsewhere' },
    { ...valid, fileRef: { ...valid.fileRef, sessionId: 'other' } },
    { ...valid, fileRef: { ...valid.fileRef, path: 'other.txt' } },
    { ...valid, fileRef: { ...valid.fileRef, machineId: target.serverId } },
    { ...valid, expires_in: 301 },
  ]) assert.throws(() => checkedDeviceFileLink(invalid, target, endpoint, 'resource'), /invalid_file_link|invalid_device/)
  assert.throws(() => checkedDeviceFileLink(valid, target, endpoint, 'download'), /invalid_file_link/)
})

for (const scheme of ['http', 'https']) test(`${scheme} previews use the existing device proxy with its ticket and no cookies or redirects`, async t => {
  const filesOrigin = `${scheme}://files.test`, address = link('result.txt', 'resource', filesOrigin)
  const content = 'x'.repeat(1536 * 1024), calls = []
  const f = fixture(t, async (url, options) => { calls.push([url, options]); return new Response(content, { headers: { 'Content-Length': String(content.length) } }) }, filesOrigin)
  const preview = await f.reader.preview(address)
  assert.equal(calls[0][0], proxyLink(address, f.endpoint).url)
  assert.equal(preview.kind, 'text'); assert.equal(preview.content, content)
  assert.equal(calls[0][1].credentials, 'omit'); assert.equal(calls[0][1].redirect, 'error')
  assert.equal(new Headers(calls[0][1].headers).get('Authorization'), `Bearer ${ticket}`)
  assert.equal(new Headers(calls[0][1].headers).get('Cookie'), null)
  assert.deepEqual(f.logs, [])
})

test('downloads use the current ticket and a canonical link without requiring a file origin', async t => {
  const root = await directory(t), destination = join(root, 'saved.txt'), requests = []
  const f = fixture(t, async (url, options) => {
    requests.push({ url, ticket: new Headers(options.headers).get('Authorization') })
    return new Response(options.method === 'HEAD' ? null : 'bytes', { headers: { 'Content-Length': '5' } })
  })
  const address = proxyLink(link('result.txt', 'download'))
  delete f.endpoint.filesOrigin
  await f.reader.describe(address)
  const renewed = 'renewed-connection-ticket'.repeat(2)
  f.endpoint.token = renewed
  await f.reader.save(f.reader.choose(address.fileRef, destination), address)
  assert.deepEqual(requests, [{ url: address.url, ticket: `Bearer ${ticket}` }, { url: address.url, ticket: `Bearer ${renewed}` }])
  assert.equal(await readFile(destination, 'utf8'), 'bytes')
})

test('untrusted links, mismatched proxy paths and missing tickets fail before sending credentials', async t => {
  let requests = 0
  const f = fixture(t, async () => { requests++; return new Response('unexpected') })
  const signed = link('目录/文件 100% #.txt')
  for (const invalid of [
    { ...signed, url: signed.url.replace('files.test', 'untrusted.test') },
    { ...signed, url: signed.url.replace(`/endpoints/${target.machineId}/`, `/endpoints/${target.serverId}/`) },
    { ...proxyLink(signed), url: proxyLink(signed).url.replace('control.test', 'untrusted.test') },
    { ...signed, url: signed.url + '?ticket=leak' },
  ]) await assert.rejects(f.reader.preview(invalid), /invalid_file_link/)
  const base = f.endpoint.httpBase
  for (const invalid of [base.replace(target.machineId, target.serverId), base.replace('/proxy/', '/'), base + '?ticket=leak', base.replace('https:', 'file:')]) {
    f.endpoint.httpBase = invalid
    await assert.rejects(f.reader.preview(signed), /invalid_file_link/)
  }
  f.endpoint.httpBase = base
  f.endpoint.token = ''
  await assert.rejects(f.reader.preview(signed), /invalid_device_ticket/)
  assert.equal(requests, 0)
})

test('canonical proxy links preserve a configured server path prefix and encoded filenames', () => {
  const endpoint = endpointFor(), value = link('目录/文件 100% #.txt')
  endpoint.httpBase = endpoint.httpBase.replace('/api/v1/', '/monkeyai/api/v1/')
  const canonical = checkedDeviceFileLink(value, target, endpoint, 'resource')
  assert.equal(canonical.url, proxyLink(value, endpoint).url)
  assert.deepEqual(checkedDeviceFileLink(canonical, target, endpoint, 'resource'), canonical)
})

test('network failures retain Chromium or Node error codes without exposing signed URLs or credentials', async t => {
  const address = link('private-name.txt')
  const failures = [
    [new Error(`net::ERR_CERT_AUTHORITY_INVALID at ${address.url}`), { name: 'Error', code: 'ERR_CERT_AUTHORITY_INVALID' }],
    [new Error("Attempted to redirect, but redirect policy was 'error'"), { name: 'Error', reason: 'redirect' }],
    [new TypeError('fetch failed', { cause: Object.assign(new Error(address.url), { code: 'ECONNRESET' }) }), { name: 'TypeError', cause: { name: 'Error', code: 'ECONNRESET' } }],
    [Object.assign(new Error(address.url, { cause: new Error('must-not-be-sent') }), { name: address.url, code: address.url }), { name: 'Error', cause: { name: 'Error' } }],
  ]
  for (const [error, expected] of failures) {
    const f = fixture(t, async () => { throw error })
    await assert.rejects(f.reader.preview(address), { message: 'file_read_failed' })
    assert.equal(f.logs.length, 1)
    const diagnostic = JSON.parse(f.logs[0].slice('[remote-files] '.length))
    assert.deepEqual(diagnostic.error, expected)
    assert.equal(diagnostic.stage, 'request')
    assert.equal(diagnostic.origin, new URL(f.endpoint.httpBase).origin)
    assert.equal(diagnostic.method, 'GET')
    assert.equal(diagnostic.purpose, 'resource')
    assert.equal(diagnostic.machineId, target.machineId)
    assert.equal(diagnostic.aborted, false)
    assert.ok(diagnostic.elapsedMs >= 0)
    assert.doesNotMatch(f.logs[0], /fg1\.|private-name|must-not-be-sent/)
  }
})

test('HTTP failures record status and cancel the response while preserving the existing error contract', async t => {
  for (const [status, code] of [[401, 'file_access_denied'], [403, 'file_access_denied'], [404, 'file_unavailable'], [410, 'file_grant_expired'], [502, 'file_read_failed'], [503, 'device_offline']]) {
    let cancelled = false
    const f = fixture(t, async () => new Response(new ReadableStream({ cancel() { cancelled = true } }), { status }))
    await assert.rejects(f.reader.preview(link()), { message: code })
    const diagnostic = JSON.parse(f.logs[0].slice('[remote-files] '.length))
    assert.equal(diagnostic.stage, 'response')
    assert.equal(diagnostic.status, status)
    assert.equal(cancelled, true)
  }
})

test('invalid references do not consume transfer capacity and oversized previews cancel the response', async t => {
  let cancelled = false, requests = 0
  const f = fixture(t, async () => { requests++; return new Response(new ReadableStream({ cancel() { cancelled = true } }), { headers: { 'Content-Length': String(3 * 1024 * 1024) } }) })
  for (let i = 0; i < 10; i++) await assert.rejects(f.reader.preview({ ...link(), fileRef: { ...link().fileRef, machineId: target.serverId } }), /device_target_changed/)
  const preview = await f.reader.preview(link())
  assert.equal(preview.reason, 'too_large'); assert.equal(cancelled, true); assert.equal(requests, 1)
})

test('a truncated download preserves the previous file and removes its temporary copy', async t => {
  const root = await directory(t), destination = join(root, 'saved.txt')
  await writeFile(destination, 'original')
  const f = fixture(t, async () => new Response('partial', { headers: { 'Content-Length': '50' } }))
  const download = link('result.txt', 'download'), id = f.reader.choose(download.fileRef, destination)
  await assert.rejects(f.reader.save(id, download), /file_download_failed/)
  assert.equal(await readFile(destination, 'utf8'), 'original')
  assert.deepEqual(await readdir(root), ['saved.txt'])
})

test('expired links preserve the chosen destination for a single renewal and successful data replaces it', async t => {
  const root = await directory(t), destination = join(root, 'saved.txt')
  await writeFile(destination, 'original')
  let calls = 0
  const f = fixture(t, async () => ++calls === 1 ? new Response('expired', { status: 410 }) : new Response('complete'))
  const download = link('result.txt', 'download'), id = f.reader.choose(download.fileRef, destination)
  await assert.rejects(f.reader.save(id, download), /file_grant_expired/)
  assert.equal(await readFile(destination, 'utf8'), 'original')
  await f.reader.save(id, download)
  assert.equal(await readFile(destination, 'utf8'), 'complete')
  assert.deepEqual(await readdir(root), ['saved.txt'])
})

test('closing the window interrupts a download before replacing the destination', async t => {
  const root = await directory(t), destination = join(root, 'saved.txt')
  await writeFile(destination, 'original')
  let enter
  const entered = new Promise(resolve => { enter = resolve })
  const f = fixture(t, async (_url, options) => new Response(new ReadableStream({ start(controller) {
    controller.enqueue(new TextEncoder().encode('partial'))
    options.signal.addEventListener('abort', () => controller.error(new Error('aborted')), { once: true })
    enter()
  } })))
  const download = link('result.txt', 'download'), id = f.reader.choose(download.fileRef, destination)
  const save = f.reader.save(id, download), rejected = assert.rejects(save, /aborted|device_target_changed/)
  await entered
  await f.reader.close(); await rejected
  assert.equal(await readFile(destination, 'utf8'), 'original')
  assert.deepEqual(await readdir(root), ['saved.txt'])
})

test('a late preview cannot return bytes after the target changes', async t => {
  let reply
  const f = fixture(t, () => new Promise(resolve => { reply = resolve }))
  const preview = f.reader.preview(link()), rejected = assert.rejects(preview, /device_target_changed/)
  await new Promise(resolve => setImmediate(resolve))
  f.changeTarget(); reply(new Response('previous target bytes'))
  await rejected
})

test('Office staging rejects a source that changes during transfer', async t => {
  const root = await directory(t), destination = join(root, 'preview.docx')
  const requests = []
  const f = fixture(t, async (_url, options) => {
    requests.push(options.method)
    if (options.method === 'HEAD') return new Response(null, { headers: { ETag: 'W/"new"', 'Content-Length': '5' } })
    return new Response('bytes', { headers: { ETag: 'W/"old"', 'Content-Length': '5' } })
  })
  await assert.rejects(f.reader.stage(link('report.docx', 'download'), destination, 'W/"old"'), /file_changed/)
  assert.deepEqual(requests, ['GET', 'HEAD'])
  assert.deepEqual(await readdir(root), [])
})

test('Office metadata and staged bytes use the same authenticated file fingerprint', async t => {
  const root = await directory(t), destination = join(root, 'preview.docx')
  const f = fixture(t, async (_url, options) => new Response(options.method === 'HEAD' ? null : 'bytes', { headers: { ETag: 'W/"same"', 'Content-Length': '5' } }))
  const descriptor = await f.reader.describe(link('report.docx', 'download'))
  assert.deepEqual(descriptor, { size: 5, fingerprint: 'W/"same"' })
  await f.reader.stage(link('report.docx', 'download'), destination, descriptor.fingerprint)
  assert.equal(await readFile(destination, 'utf8'), 'bytes')
})

test('HTML resource streams use the connection ticket and retain safe type and range headers', async t => {
  const f = fixture(t, async (_url, options) => {
    assert.equal(options.headers.Range, 'bytes=2-4')
    assert.equal(new Headers(options.headers).get('Authorization'), `Bearer ${ticket}`)
    return new Response('234', { status: 206, headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': '3', 'Content-Range': 'bytes 2-4/10', 'Set-Cookie': 'secret=1' } })
  })
  const response = await f.reader.asset(link('app.js'), 'text/javascript; charset=utf-8', new Request('https://preview.invalid/app.js', { headers: { Range: 'bytes=2-4' } }), new AbortController().signal)
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('Content-Type'), 'text/javascript; charset=utf-8')
  assert.equal(response.headers.get('Set-Cookie'), null)
  assert.equal(response.headers.get('Content-Range'), 'bytes 2-4/10')
  assert.equal(await response.text(), '234')
})

test('resource bursts queue behind active streams and page cancellation releases their slots', async t => {
  let requests = 0
  const f = fixture(t, async () => { requests++; return new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1])) } })) })
  const active = new AbortController(), requestsToClose = []
  for (let i = 0; i < 8; i++) requestsToClose.push(await f.reader.asset(link('app.js'), 'text/javascript', new Request('https://preview.invalid/app.js'), active.signal))
  const waitingSignal = new AbortController()
  const waiting = f.reader.asset(link('app.js'), 'text/javascript', new Request('https://preview.invalid/app.js'), waitingSignal.signal)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(requests, 8)
  active.abort()
  const next = await waiting
  assert.equal(requests, 9)
  waitingSignal.abort()
  await Promise.allSettled([...requestsToClose, next].map(response => response.body?.cancel()))
})

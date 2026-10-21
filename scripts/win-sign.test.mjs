/**
 * [INPUT]: 依赖 win-sign 模块、临时文件系统与本机 http 服务；真实签名文件只在本机存在时核对。
 * [OUTPUT]: 验证签名平台配置、上传与轮询取回、原子替换、PE 签名与时间戳解析、Windows 漏判回退及发布者匹配。
 * [POS]: Windows 签名实现的测试；不访问真实签名平台。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { authenticodeBlob, authenticodeTable, derObjectLength, describeCertificate, hasAuthenticodeTimestamp, inspectSignature, multipartBody, parseDn, publisherMatches, signFileWithPlatform, signatureProblems, signerOf, signingPlatform, windowsSubject } from './win-sign.mjs'

function temporary(t) {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-win-sign-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

/** 最小的 PE32+：MZ 头、PE 头、可选头和 16 个数据目录；signed 时在末尾挂一个 WIN_CERTIFICATE */
export function fakePe({ signed = false, blob = Buffer.from('fake-pkcs7') } = {}) {
  const peOffset = 0x80
  const optionalSize = 112 + 16 * 8
  const bodyEnd = peOffset + 24 + optionalSize + 64
  const certificate = signed ? Buffer.concat([Buffer.alloc(8), blob]) : Buffer.alloc(0)
  if (signed) {
    certificate.writeUInt32LE(8 + blob.length, 0)
    certificate.writeUInt16LE(0x200, 4)
    certificate.writeUInt16LE(2, 6)
  }
  const file = Buffer.alloc(bodyEnd + certificate.length)
  file.writeUInt16LE(0x5a4d, 0)
  file.writeUInt32LE(peOffset, 0x3c)
  file.writeUInt32LE(0x4550, peOffset)
  file.writeUInt16LE(0x8664, peOffset + 4)
  file.writeUInt16LE(optionalSize, peOffset + 20)
  file.writeUInt16LE(0x20b, peOffset + 24)
  const security = peOffset + 24 + 112 + 4 * 8
  if (signed) {
    file.writeUInt32LE(bodyEnd, security)
    file.writeUInt32LE(certificate.length, security + 4)
  }
  certificate.copy(file, bodyEnd)
  return file
}

test('the signing platform is off when both variables are absent, misconfigured when only one is, and normalized otherwise', () => {
  assert.equal(signingPlatform({}), null)
  assert.equal(signingPlatform({ WIN_SIGN_SERVER: ' ', WIN_SIGN_TOKEN: '' }), null)
  assert.throws(() => signingPlatform({ WIN_SIGN_SERVER: 'https://sign.example.test' }), /同时配置/)
  assert.throws(() => signingPlatform({ WIN_SIGN_TOKEN: 'secret' }), /同时配置/)
  assert.throws(() => signingPlatform({ WIN_SIGN_SERVER: 'sign.example.test', WIN_SIGN_TOKEN: 'secret' }), /http/)
  assert.throws(() => signingPlatform({ WIN_SIGN_SERVER: 'https://user:pass@sign.example.test', WIN_SIGN_TOKEN: 'secret' }), /凭据/)
  assert.throws(() => signingPlatform({ WIN_SIGN_SERVER: 'https://sign.example.test', WIN_SIGN_TOKEN: 'secret', WIN_SIGN_CA: '/missing/ca.pem' }), /WIN_SIGN_CA/)
  assert.deepEqual(
    signingPlatform({ WIN_SIGN_SERVER: ' https://sign.example.test:8443/ ', WIN_SIGN_TOKEN: ' secret ', WIN_SIGN_INSECURE: 'true', WIN_SIGN_BLOB: 'true', WIN_SIGN_DESC: 'MonkeyAI' }),
    { server: 'https://sign.example.test:8443', token: 'secret', desc: 'MonkeyAI', blob: 'true', ca: undefined, insecure: true },
  )
  assert.deepEqual(signingPlatform({ WIN_SIGN_SERVER: 'http://10.0.0.5:8000', WIN_SIGN_TOKEN: 'secret' }), { server: 'http://10.0.0.5:8000', token: 'secret', desc: '', blob: 'false', ca: undefined, insecure: false })
})

test('the PE certificate table is found in PE32+ headers, absent on unsigned files, and non-PE input is rejected', () => {
  assert.equal(authenticodeTable(fakePe()), null)
  assert.equal(authenticodeBlob(fakePe()), null)
  const signed = fakePe({ signed: true, blob: Buffer.from('signature-bytes') })
  assert.equal(authenticodeTable(signed).size, 8 + 'signature-bytes'.length)
  assert.equal(authenticodeBlob(signed).toString(), 'signature-bytes')
  assert.throws(() => authenticodeTable(Buffer.from('not a pe file at all, just text that is long enough to read a header from.............')), /MZ/)
  assert.throws(() => authenticodeTable(signed.subarray(0, signed.length - 4)), /截断/)
  // 签名平台把 dwLength 按 8 字节对齐，DER 后面跟着填充；取出来的必须是按 DER 头截准的那一段
  const der = Buffer.from([0x30, 0x82, 0x00, 0x03, 0x02, 0x01, 0x05]) // SEQUENCE(长编码) { INTEGER 5 }
  assert.deepEqual(authenticodeBlob(fakePe({ signed: true, blob: Buffer.concat([der, Buffer.alloc(1)]) })), der)
  assert.deepEqual(authenticodeBlob(fakePe({ signed: true, blob: Buffer.concat([der, Buffer.alloc(7)]) })), der)
  assert.equal(derObjectLength(Buffer.from([0x30, 0x03, 0x02, 0x01, 0x05, 0x00])), 5)
  assert.equal(derObjectLength(Buffer.from([0x30, 0x03, 0x02])), null, '长度越界不截')
  assert.equal(derObjectLength(Buffer.from('plain')), null)
})

function der(tag, ...parts) {
  const content = Buffer.concat(parts)
  const length = content.length < 128 ? [content.length] : content.length < 256 ? [0x81, content.length] : [0x82, content.length >> 8, content.length & 0xff]
  return Buffer.concat([Buffer.from([tag, ...length]), content])
}

const oid = hex => der(0x06, Buffer.from(hex, 'hex'))
const signedDataOid = () => oid('2a864886f70d010702')
const rfc3161Oid = () => oid('2b060104018237030301')
const counterSignatureOid = () => oid('2a864886f70d010906')
const tstInfoOid = () => oid('2a864886f70d0109100104')
const sequence = (...parts) => der(0x30, ...parts)
const set = (...parts) => der(0x31, ...parts)
const version = () => der(0x02, Buffer.from([1]))

function signatureFixture({ attributes = [], attributeTag = 0xa1, signature = Buffer.alloc(256) } = {}) {
  const signer = sequence(version(), sequence(), sequence(), der(0x04, signature), ...(attributes.length ? [der(attributeTag, ...attributes)] : []))
  return sequence(signedDataOid(), der(0xa0, sequence(version(), set(), sequence(), set(signer))))
}

function timestampAttribute(type = 'rfc3161') {
  const token = sequence(signedDataOid(), der(0xa0, sequence(version(), set(), sequence(tstInfoOid(), der(0xa0, der(0x04, sequence(version())))), set())))
  return sequence(type === 'rfc3161' ? rfc3161Oid() : counterSignatureOid(), set(type === 'rfc3161' ? token : sequence(version())))
}

test('时间戳解析识别 RFC 3161 和传统副署，不把其它位置的 OID 当成时间戳', () => {
  for (const type of ['rfc3161', 'legacy']) {
    assert.equal(hasAuthenticodeTimestamp(signatureFixture({ attributes: [timestampAttribute(type)] })), true)
  }
  assert.equal(hasAuthenticodeTimestamp(signatureFixture()), false)
  assert.equal(hasAuthenticodeTimestamp(signatureFixture({ signature: timestampAttribute() })), false, '签名值中的相同字节不算时间戳')
  assert.equal(hasAuthenticodeTimestamp(signatureFixture({ attributes: [timestampAttribute()], attributeTag: 0xa0 })), false, '签名属性不是未签名副署属性')
  assert.equal(hasAuthenticodeTimestamp(signatureFixture({ attributes: [sequence(rfc3161Oid(), set())] })), false, '空属性不算时间戳')
  assert.equal(hasAuthenticodeTimestamp(signatureFixture({ attributes: [sequence(rfc3161Oid(), set(sequence(version())))] })), false, 'RFC 3161 值必须是携带 TSTInfo 的 SignedData')
  const truncated = signatureFixture({ attributes: [timestampAttribute()] }).subarray(0, -1)
  assert.throws(() => hasAuthenticodeTimestamp(truncated), /截断/)
})

test('Windows 未返回时间戳证书时读取内嵌时间戳，并保留系统签名状态与发布者校验', t => {
  const file = join(temporary(t), 'signed.exe')
  let status = 'Valid'
  let timestamped = false
  const run = command => {
    assert.equal(command, 'powershell.exe', 'Windows 检测不依赖 OpenSSL')
    return JSON.stringify({ status, subject: 'CN=Chaitin, C=CN', issuer: 'CN=CA', timestamped })
  }
  const inspect = path => inspectSignature(path, { platform: 'win32', run })
  writeFileSync(file, fakePe({ signed: true, blob: signatureFixture({ attributes: [timestampAttribute()] }) }))
  assert.equal(inspect(file).timestamped, true)
  assert.equal(inspect(file).valid, true)
  assert.deepEqual(signatureProblems([file], { publisherName: 'Chaitin', inspect }).warnings, [])
  assert.match(signatureProblems([file], { publisherName: 'Someone Else', inspect }).problems[0], /不一致/)
  status = 'NotTrusted'
  assert.equal(inspect(file).timestamped, true)
  assert.equal(inspect(file).valid, false)
  assert.match(signatureProblems([file], { inspect }).problems[0], /签名无效/)
  writeFileSync(file, fakePe({ signed: true, blob: signatureFixture() }))
  assert.equal(inspect(file).timestamped, false, '确实没有时间戳的签名仍然不通过时间戳门禁')
  timestamped = true
  assert.equal(inspect(file).timestamped, true, '保留系统已识别的时间戳')
})

test('subjects from openssl and from Windows parse to the same map and match publisher names the way electron-updater does', () => {
  const openssl = windowsSubject('CN=Chaitin Tech. Co.\\, Ltd.,O=Chaitin Tech. Co.\\, Ltd.,L=Beijing,ST=Beijing,C=CN')
  const windows = 'CN="Chaitin Tech. Co., Ltd.", O="Chaitin Tech. Co., Ltd.", L=Beijing, S=Beijing, C=CN'
  for (const subject of [openssl, windows]) {
    const dn = parseDn(subject)
    assert.equal(dn.get('CN'), 'Chaitin Tech. Co., Ltd.')
    assert.equal(dn.get('S'), 'Beijing')
    assert.equal(dn.get('ST'), undefined)
    assert.ok(publisherMatches('Chaitin Tech. Co., Ltd.', dn))
    assert.ok(publisherMatches('CN=Chaitin Tech. Co.\\, Ltd., O=Chaitin Tech. Co.\\, Ltd., C=CN', dn))
    assert.ok(publisherMatches('CN="Chaitin Tech. Co., Ltd.", C=CN', dn))
    assert.equal(publisherMatches('Chaitin', dn), false)
    assert.equal(publisherMatches('CN=Chaitin Tech. Co.\\, Ltd., C=US', dn), false)
  }
  // RFC2253 的十六进制转义（openssl 不带 -esc_msb 时的写法）也认
  assert.equal(parseDn('CN=\\e9\\95\\bf').get('CN'), String.fromCharCode(0xe9, 0x95, 0xbf))
  // 只改州名的 ST；jurisdictionST 是别的字段
  assert.equal(windowsSubject('CN=a,ST=Ohio,jurisdictionST=Ohio'), 'CN=a,S=Ohio,jurisdictionST=Ohio')
})

test('the signer is the code-signing leaf; timestamp chains and intermediate CAs are ignored', () => {
  const leaf = describeCertificate('Certificate:\n    Data:\n        Issuer: CN=DigiCert EV Code Signing CA (SHA2),O=DigiCert Inc,C=US\n        Subject: CN=WireGuard LLC,O=WireGuard LLC,ST=Colorado,C=US\n        Subject Public Key Info:\n        X509v3 extensions:\n            X509v3 Extended Key Usage: \n                Code Signing\n')
  assert.deepEqual(leaf, { subject: 'CN=WireGuard LLC,O=WireGuard LLC,ST=Colorado,C=US', issuer: 'CN=DigiCert EV Code Signing CA (SHA2),O=DigiCert Inc,C=US', codeSigning: true })
  assert.equal(describeCertificate('        X509v3 Extended Key Usage: critical\n                1.3.6.1.5.5.7.3.3\n').codeSigning, true)
  assert.equal(describeCertificate('        X509v3 Extended Key Usage: \n                Time Stamping\n').codeSigning, false)
  const ca = { subject: leaf.issuer, issuer: 'CN=DigiCert High Assurance EV Root CA,O=DigiCert Inc,C=US', codeSigning: true }
  const timestamp = { subject: 'CN=DigiCert Timestamp 2021,O=DigiCert\\, Inc.,C=US', issuer: 'CN=DigiCert SHA2 Assured ID Timestamping CA,O=DigiCert Inc,C=US', codeSigning: false }
  assert.equal(signerOf([timestamp, ca, leaf]).subject, leaf.subject)
  assert.equal(signerOf([leaf, leaf]).subject, leaf.subject, '双签同一证书不算多个签名者')
  assert.throws(() => signerOf([timestamp]), /找不到/)
  assert.throws(() => signerOf([leaf, { ...leaf, subject: 'CN=Someone Else,C=US' }]), /多个签名者/)
})

test('the upload body is a well-formed multipart form with desc, blob and the file', () => {
  const { body, contentType } = multipartBody({ desc: 'MonkeyAI 26.1012.1 MonkeyAI.exe', blob: 'false' }, { name: 'Monkey"AI.exe', content: Buffer.from([0x4d, 0x5a, 0, 0xff]) })
  const boundary = contentType.match(/^multipart\/form-data; boundary=(.+)$/)[1]
  const text = body.toString('latin1')
  assert.ok(text.startsWith(`--${boundary}\r\nContent-Disposition: form-data; name="desc"\r\n\r\nMonkeyAI 26.1012.1 MonkeyAI.exe\r\n`))
  assert.ok(text.includes('name="blob"\r\n\r\nfalse\r\n'))
  assert.ok(text.includes(`name="file"; filename="Monkey_AI.exe"\r\nContent-Type: application/octet-stream\r\n\r\nMZ\0\u00ff\r\n--${boundary}--\r\n`))
})

function signingServer(t, { pendingRounds = 1, result, uploadFailures = 0 }) {
  const seen = { uploads: [], downloads: 0, authorization: [] }
  const server = createServer((request, response) => {
    seen.authorization.push(request.headers.authorization)
    const chunks = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks)
      if (request.method === 'POST' && request.url === '/upload') {
        seen.uploads.push({ contentType: request.headers['content-type'], body })
        if (seen.uploads.length <= uploadFailures) { response.writeHead(500, { 'content-type': 'application/json' }).end('{"msg":"exit status 1"}'); return }
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'job-7', status: 'accepted' }))
      } else if (request.method === 'GET' && request.url === '/download?id=job-7') {
        seen.downloads++
        if (seen.downloads <= pendingRounds) response.writeHead(404).end('not ready')
        else response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(result())
      } else response.writeHead(400).end('bad request')
    })
  })
  t.after(() => server.close())
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ seen, platform: { server: `http://127.0.0.1:${server.address().port}`, token: 'secret-token', desc: '', blob: 'false', insecure: false } })))
}

test('signing uploads the file, polls until the platform returns a signed PE, then replaces the file atomically', async t => {
  const directory = temporary(t)
  const file = join(directory, 'MonkeyAI.exe')
  const unsigned = fakePe()
  const signed = fakePe({ signed: true })
  writeFileSync(file, unsigned)
  chmodSync(file, 0o755)
  const { seen, platform } = await signingServer(t, { pendingRounds: 2, result: () => signed })
  const log = []
  const sleeps = []
  const result = await signFileWithPlatform(file, platform, { desc: 'MonkeyAI 26.1012.1 MonkeyAI.exe', sleep: ms => { sleeps.push(ms) }, attempts: 5, log: line => log.push(line) })
  assert.deepEqual(result, { id: 'job-7', size: signed.length, attempts: 3 })
  assert.deepEqual(readFileSync(file), signed)
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o755)
  assert.deepEqual(readdirSync(directory), ['MonkeyAI.exe'], '临时文件不留下')
  assert.deepEqual(sleeps, [2000, 4000, 6000])
  assert.ok(seen.authorization.every(value => value === 'secret-token'))
  assert.equal(seen.uploads.length, 1)
  assert.match(seen.uploads[0].contentType, /^multipart\/form-data; boundary=/)
  const upload = seen.uploads[0].body.toString('latin1')
  assert.ok(upload.includes('name="desc"\r\n\r\nMonkeyAI 26.1012.1 MonkeyAI.exe'))
  assert.ok(upload.includes('name="blob"\r\n\r\nfalse'))
  assert.ok(upload.includes('filename="MonkeyAI.exe"'))
  assert.ok(seen.uploads[0].body.includes(unsigned))
  assert.ok(log.some(line => line.includes('id=job-7')))
  assert.ok(log.every(line => !line.includes('secret-token')), '日志里不能有令牌')
})

test('a 5xx from the platform at upload time is retried with backoff; a persistent one fails after the retries', async t => {
  const directory = temporary(t)
  const file = join(directory, 'office-preview-server.exe')
  const unsigned = fakePe()
  const signed = fakePe({ signed: true })
  writeFileSync(file, unsigned)
  const sleeps = []
  const log = []
  const sleep = ms => { sleeps.push(ms) }
  // 第一次 500，第二次成功
  let { seen, platform } = await signingServer(t, { pendingRounds: 0, result: () => signed, uploadFailures: 1 })
  const result = await signFileWithPlatform(file, platform, { sleep, attempts: 3, log: line => log.push(line) })
  assert.equal(result.id, 'job-7')
  assert.equal(seen.uploads.length, 2)
  assert.deepEqual(sleeps, [5000, 2000], '先等 5s 重传，再等 2s 取回')
  assert.ok(log.some(line => line.includes('exit status 1') && line.includes('第 2/3 次')), log.join('\n'))
  assert.deepEqual(readFileSync(file), signed)
  // 一直 500：三次之后放弃，原文件不动
  writeFileSync(file, unsigned)
  ;({ seen, platform } = await signingServer(t, { pendingRounds: 0, result: () => signed, uploadFailures: 99 }))
  await assert.rejects(signFileWithPlatform(file, platform, { sleep, attempts: 3 }), /拒绝上传.*HTTP 500.*exit status 1.*已重试 2 次/)
  assert.equal(seen.uploads.length, 3)
  assert.deepEqual(readFileSync(file), unsigned)
  // 连接被拒（平台没起来）同样重试后放弃
  const closed = createServer(() => {})
  await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve))
  const port = closed.address().port
  await new Promise(resolve => closed.close(resolve))
  await assert.rejects(signFileWithPlatform(file, { ...platform, server: `http://127.0.0.1:${port}` }, { sleep, attempts: 3, uploadAttempts: 2 }), /ECONNREFUSED.*已重试 1 次/)
})

test('an unsigned or non-PE result, a rejected upload, or a hard download error leaves the original file untouched', async t => {
  const directory = temporary(t)
  const file = join(directory, 'tool.exe')
  const unsigned = fakePe()
  writeFileSync(file, unsigned)
  const sleep = () => {}
  // 平台一直返回没签名的原文件：轮次用完报错
  let { platform } = await signingServer(t, { pendingRounds: 0, result: () => unsigned })
  await assert.rejects(signFileWithPlatform(file, platform, { sleep, attempts: 3 }), /等了 3 轮/)
  // 返回的不是 PE（比如 HTML 错误页）
  ;({ platform } = await signingServer(t, { pendingRounds: 0, result: () => Buffer.from('<html>error</html>') }))
  await assert.rejects(signFileWithPlatform(file, platform, { sleep, attempts: 3 }), /不是 PE 文件/)
  // 令牌错：上传被拒
  const rejecting = createServer((_request, response) => response.writeHead(401).end('unauthorized'))
  t.after(() => rejecting.close())
  await new Promise(resolve => rejecting.listen(0, '127.0.0.1', resolve))
  await assert.rejects(signFileWithPlatform(file, { ...platform, server: `http://127.0.0.1:${rejecting.address().port}` }, { sleep }), /拒绝上传.*401/)
  // 下载接口的真错误（不是"还没签完"）立刻停
  const fetch = async url => (url.endsWith('/upload') ? { status: 200, body: Buffer.from('{"id":"x"}') } : { status: 500, body: Buffer.from('boom') })
  await assert.rejects(signFileWithPlatform(file, platform, { sleep, fetch }), /下载失败.*500/)
  // 上传返回的不是 JSON 或没有 id
  await assert.rejects(signFileWithPlatform(file, platform, { sleep, fetch: async () => ({ status: 200, body: Buffer.from('<ok/>') }) }), /不是 JSON/)
  await assert.rejects(signFileWithPlatform(file, platform, { sleep, fetch: async () => ({ status: 200, body: Buffer.from('{"status":"queued"}') }) }), /任务 id/)
  // 不是 PE 的文件不送去签
  writeFileSync(join(directory, 'notes.txt'), 'hello')
  await assert.rejects(signFileWithPlatform(join(directory, 'notes.txt'), platform, { sleep }), /MZ/)
  assert.deepEqual(readFileSync(file), unsigned)
  assert.deepEqual(readdirSync(directory).sort(), ['notes.txt', 'tool.exe'])
})

test('signature problems cover missing, unsigned, invalid and wrongly signed files; missing timestamps are only warnings', t => {
  const directory = temporary(t)
  for (const name of ['a.exe', 'b.exe', 'c.exe', 'd.exe', 'e.exe']) writeFileSync(join(directory, name), fakePe({ signed: name !== 'b.exe' }))
  const chaitin = parseDn('CN=Chaitin, O=Chaitin, C=CN')
  const inspect = file => ({
    'a.exe': { signed: true, subject: 'CN=Chaitin, O=Chaitin, C=CN', dn: chaitin, timestamped: true },
    'b.exe': { signed: false },
    'c.exe': { signed: true, subject: 'CN=Someone Else, C=US', dn: parseDn('CN=Someone Else, C=US'), timestamped: true },
    'd.exe': { signed: true, subject: 'CN=Chaitin, O=Chaitin, C=CN', dn: chaitin, timestamped: false, status: 'NotTrusted', valid: false },
    'e.exe': { signed: true, subject: 'CN=Chaitin, O=Chaitin, C=CN', dn: chaitin, timestamped: false },
  })[basename(file)]
  const files = ['a.exe', 'b.exe', 'c.exe', 'd.exe', 'e.exe', 'missing.exe'].map(name => join(directory, name))
  const { problems, warnings } = signatureProblems(files, { publisherName: 'Chaitin', inspect, root: directory })
  assert.deepEqual(problems, ['没有签名：b.exe', '签名者「CN=Someone Else, C=US」与 publisherName「Chaitin」不一致：c.exe', '签名无效（NotTrusted）：d.exe', '缺少文件：missing.exe'])
  assert.deepEqual(warnings, ['签名没有时间戳，证书过期后系统会把它当成无效签名：d.exe', '签名没有时间戳，证书过期后系统会把它当成无效签名：e.exe'])
  assert.deepEqual(signatureProblems([files[0]], { inspect }), { problems: [], warnings: [], signers: ['CN=Chaitin, O=Chaitin, C=CN'] })
  assert.deepEqual(signatureProblems(files, { publisherName: 'Chaitin', inspect, root: directory }).signers, ['CN=Chaitin, O=Chaitin, C=CN', 'CN=Someone Else, C=US'], '签名者去重列出')
  // 真实读签名：没签名的 PE 直接判定，不用 openssl
  assert.deepEqual(signatureProblems([files[1]], {}).problems, [`没有签名：${files[1]}`])
})

test('a real Authenticode signature is read with the system tools when a signed binary is available', t => {
  const candidates = process.platform === 'win32'
    ? ['C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'C:\\Program Files\\nodejs\\node.exe', 'C:\\Program Files\\Git\\cmd\\git.exe']
    : [join(homedir(), 'Library/Caches/cargo-xwin/xwin/crt/lib/x86_64/Microsoft.VisualC.STLCLR.dll')]
  const checked = candidates.map(candidate => {
    try {
      const present = existsSync(candidate)
      return { candidate, present, table: present && authenticodeTable(readFileSync(candidate)) !== null }
    } catch (error) {
      return { candidate, present: false, table: false, error: error.message }
    }
  })
  const file = checked.find(item => item.table)?.candidate
  if (!file) { t.skip(`本机没有带 Authenticode 签名的文件：${JSON.stringify(checked)}`); return }
  // 失败时把候选、文件、原始主题和状态全打出来：这条只在 Windows 上跑，
  // 之前只报「读不出 CN：」加一个空串，完全看不出是哪个文件、PowerShell 报了什么。
  let info
  try {
    info = inspectSignature(file)
  } catch (error) {
    assert.fail(`读取签名失败：file=${file} error=${error.message} candidates=${JSON.stringify(checked)}`)
  }
  const detail = () => `file=${file} status=${JSON.stringify(info.status)} signed=${info.signed} subject=${JSON.stringify(info.subject)} timestamped=${JSON.stringify(info.timestamped)} candidates=${JSON.stringify(checked)}`
  assert.equal(info.signed, true, detail())
  assert.ok(info.dn.get('CN'), '读不出 CN：' + detail())
  // 状态可能为空（cmdlet 没给结论），此时 valid 不应被判定成 false
  if (!info.status) assert.equal(info.valid, undefined, '状态缺失时不能断言签名无效')
  assert.ok(publisherMatches(info.dn.get('CN'), info.dn))
  assert.equal(typeof info.timestamped, 'boolean')
})

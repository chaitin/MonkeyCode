/**
 * [INPUT]: 依赖真实本地 HTTP/WebDAV 替身、发行签名和隔离产物。
 * [OUTPUT]: 验证固定平台目录和带版本文件，公开下载后才更新 latest.json，损坏与同版本覆盖会停止发布。
 * [POS]: Headless 发布链路回归；不访问或写入正式下载源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRuntimeRelease, signRuntimeRelease, runtimeArtifactPath, runtimeLicensePath, runtimeChannelPath } from './runtime-release.mjs'
import { publishRuntime } from './publish-runtime.mjs'

async function fixture(t, { fallback = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'runtime-publish-')), files = new Map(), calls = [], collections = new Set(['/upload/'])
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  let corrupt = false
  const server = createServer(async (req, res) => {
    const upload = req.url.startsWith('/upload/')
    const relative = upload ? req.url.slice('/upload/'.length) : (fallback ? 'runtime/' : '') + req.url.slice('/public/runtime/'.length)
    calls.push(`${req.method} ${req.url}`)
    if (upload && req.headers.authorization !== 'Basic ' + Buffer.from('user:test-password').toString('base64')) { res.writeHead(401); res.end(); return }
    if (!upload) assert.equal(req.headers.authorization, undefined)
    if (req.method === 'MKCOL') {
      const parent = req.url.replace(/[^/]+\/$/, '')
      const status = collections.has(req.url) ? 405 : collections.has(parent) ? 201 : 409
      if (status === 201) collections.add(req.url)
      res.writeHead(status); res.end(); return
    }
    if (req.method === 'PUT') {
      if (!collections.has(req.url.slice(0, req.url.lastIndexOf('/') + 1))) { res.writeHead(409); res.end(); return }
      if (req.headers['if-none-match'] === '*' && files.has(relative)) { res.writeHead(412); res.end(); return }
      const chunks = []; for await (const chunk of req) chunks.push(chunk)
      files.set(relative, Buffer.concat(chunks)); res.writeHead(201); res.end(); return
    }
    const data = files.get(relative)
    if (!data) { res.writeHead(404); res.end(); return }
    res.writeHead(200)
    res.end(corrupt && relative.includes('/monkeyai-runtime-') ? Buffer.from('corrupt') : data)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}`
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const version = '26.1019.7', binary = join(directory, runtimeArtifactPath(version)), data = Buffer.alloc(128)
  data.writeUInt32BE(0x7f454c46); data[4] = 2; data.writeUInt16LE(62, 18)
  mkdirSync(dirname(binary), { recursive: true }); writeFileSync(binary, data); writeFileSync(join(directory, runtimeLicensePath(version)), 'fixture licenses')
  const manifest = createRuntimeRelease({ version, runtimeRevision: 'runtime', engineRevision: 'engine', binary })
  writeFileSync(join(directory, runtimeChannelPath), JSON.stringify(signRuntimeRelease(manifest, privateKey.export({ type: 'pkcs8', format: 'pem' }))))
  const environment = { MONKEYAI_UPDATE_BASE_URL: base + '/public', [fallback ? 'ARTIFACTS_WEBDAV' : 'MONKEYAI_RUNTIME_UPLOAD_URL']: base.replace('://', '://user:test-password@') + '/upload/', MONKEYAI_RUNTIME_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }) }
  const next = version => {
    const binary = join(directory, runtimeArtifactPath(version))
    writeFileSync(binary, data)
    writeFileSync(join(directory, runtimeLicensePath(version)), 'next licenses')
    const release = createRuntimeRelease({ version, runtimeRevision: 'next-runtime', engineRevision: 'engine', binary })
    writeFileSync(join(directory, runtimeChannelPath), JSON.stringify(signRuntimeRelease(release, privateKey.export({ type: 'pkcs8', format: 'pem' }))))
    return release
  }
  return { directory, files, calls, environment, manifest, next, corrupt: () => { corrupt = true } }
}

test('first publication from the shared WebDAV root creates runtime before its descendants', async t => {
  const f = await fixture(t, { fallback: true })
  await publishRuntime(f.directory, { environment: f.environment, log() {} })
  assert.ok(f.calls.indexOf('MKCOL /upload/runtime/') < f.calls.indexOf('MKCOL /upload/runtime/linux/'))
  assert.ok(f.files.has('runtime/linux/x64/latest.json'))
  assert.ok(f.files.has('runtime/linux/x64/monkeyai-runtime-26.1019.7-linux-x64'))
  assert.ok(f.files.has('runtime/linux/x64/LICENSES-26.1019.7.txt'))
  await publishRuntime(f.directory, { environment: f.environment, log() {} })
})

test('publishing verifies the user-facing artifact before uploading the channel', async t => {
  const f = await fixture(t)
  const result = await publishRuntime(f.directory, { environment: f.environment, log() {} })
  assert.equal(result.version, f.manifest.version)
  const check = f.calls.indexOf('GET /public/runtime/' + f.manifest.artifacts[0].path)
  const channel = f.calls.indexOf('PUT /upload/linux/x64/latest.json')
  assert.ok(check >= 0 && channel > check)
  await publishRuntime(f.directory, { environment: f.environment, log() {} })
  assert.ok(f.files.has('linux/x64/latest.json'))
})

test('a corrupt public route cannot promote a downloaded version', async t => {
  const f = await fixture(t); f.corrupt()
  await assert.rejects(publishRuntime(f.directory, { environment: f.environment, log() {} }), /checksum mismatch/)
  assert.equal(f.files.has('linux/x64/latest.json'), false)
})

test('immutable versions are not overwritten when a different file already exists', async t => {
  const f = await fixture(t), path = f.manifest.artifacts[0].path
  f.files.set(path, Buffer.from('previous artifact'))
  await assert.rejects(publishRuntime(f.directory, { environment: f.environment, log() {} }), /checksum mismatch/)
  assert.equal(f.files.get(path).toString(), 'previous artifact')
  assert.equal(f.files.has('linux/x64/latest.json'), false)
})

test('new releases share a platform directory and retain earlier versioned files', async t => {
  const f = await fixture(t)
  await publishRuntime(f.directory, { environment: f.environment, log() {} })
  const previous = Buffer.from(f.files.get('linux/x64/monkeyai-runtime-26.1019.7-linux-x64'))
  f.next('26.1019.8')
  await publishRuntime(f.directory, { environment: f.environment, log() {} })
  assert.deepEqual(f.files.get('linux/x64/monkeyai-runtime-26.1019.7-linux-x64'), previous)
  assert.ok(f.files.has('linux/x64/monkeyai-runtime-26.1019.8-linux-x64'))
  assert.ok(f.files.has('linux/x64/LICENSES-26.1019.7.txt'))
  assert.ok(f.files.has('linux/x64/LICENSES-26.1019.8.txt'))
  const envelope = JSON.parse(f.files.get('linux/x64/latest.json'))
  assert.equal(JSON.parse(Buffer.from(envelope.payload, 'base64')).version, '26.1019.8')
})

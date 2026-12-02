import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { handoff } from './resource-webdav.mjs'

test('共享 WebDAV：复用原安装包，按运行清单收包，拒绝被覆盖的文件', async t => {
  const root = await mkdtemp(join(tmpdir(), 'resource-dav-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const files = new Map(), puts = []
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(req.url)
    if (req.method === 'MKCOL') return res.writeHead(201).end()
    if (req.method === 'PUT') {
      const chunks = []; for await (const chunk of req) chunks.push(chunk)
      files.set(path, Buffer.concat(chunks)); puts.push(path)
      return res.writeHead(201).end()
    }
    res.writeHead(files.has(path) ? 200 : 404).end(files.get(path))
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(() => server.close())
  const env = { ARTIFACTS_WEBDAV: 'http://127.0.0.1:' + server.address().port + '/dav/', GITHUB_RUN_ID: '438', GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v1.2.3', ARTIFACTS_WEBDAV_VERSION_DIR: 'v1.2.3', MONKEYAI_OEM_PROFILE: 'brand' }
  async function file(path, data) { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), data) }
  await file('apps/desktop/package.json', '{"version":"1.2.3"}')
  for (const id of ['win-x64', 'win7-x64', 'mac-x64', 'mac-arm64', 'linux-x64', 'linux-arm64', 'android']) {
    const [os, arch = 'arm64'] = id.split('-')
    const app = id === 'android' ? 'mobile' : os === 'win7' ? 'apps/desktop-win7' : 'apps/desktop'
    const name = '产品 ' + id + (os === 'android' ? '.apk' : '.bin')
    await file(app + '/dist/updates/' + os + '/' + arch + '/' + name, id)
    files.set('/dav/release/v1.2.3/' + os + '/' + arch + '/' + name, Buffer.from(id))
    if (os === 'android') {
      await file('mobile/dist/resource-android/release-android.json', '{}')
      for (const name of ['brand.json', 'icon-1024.png']) await file('oem/brand/' + name, 'brand')
    }
    await handoff('record', id, env, root)
  }
  for (const arch of ['x64', 'arm64']) {
    await file('dist/runtime/linux/' + arch + '/release.json', arch)
    if (arch === 'x64') files.set('/dav/release/v1.2.3/runtime/linux/x64/release.json', Buffer.from(arch))
    await handoff('record', 'runtime-' + arch, { ...env, RUNTIME_IN_SHARED: String(arch === 'x64') }, root)
  }
  assert.ok(!puts.some(path => /\.(apk|bin)$/.test(path)))
  await handoff('collect', null, env, root)
  assert.equal(await readFile(join(root, 'dist/resource-input/resource-android/apk/产品 android.apk'), 'utf8'), 'android')
  await rm(join(root, 'dist/resource-input'), { recursive: true })
  files.set('/dav/release/v1.2.3/win/x64/产品 win-x64.bin', Buffer.from('bad-x64'))
  await assert.rejects(handoff('collect', null, env, root), /产物已改变/)
  files.set('/dav/builds/.resource-input/438/win7-x64.json', Buffer.from('<!doctype html>private-login-content'))
  await assert.rejects(handoff('collect', null, { ...env, BUILD_PLATFORMS: '["win7"]' }, root), err => {
    assert.ok(err.message.includes('builds/.resource-input/438/win7-x64.json'))
    assert.match(err.message, /HTTP 200.*HTML 页面/)
    assert.doesNotMatch(err.message, /private-login-content/)
    return true
  })
})

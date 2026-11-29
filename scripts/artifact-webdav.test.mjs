/**
 * [INPUT]: 依赖 WebDAV 上传模块、临时产物目录、本地 HTTP/HTTPS 服务与仅用于测试的自签名证书。
 * [OUTPUT]: 验证两版产物隔离、OEM profile 留档、TLS 开关、Basic Auth、目录层次、流式内容、重试、凭据脱敏和 GitHub 回退。
 * [POS]: WebDAV 发行上传回归；不访问真实服务器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { artifactFiles, artifactSlug, artifactSources, defaultArtifactPrefix, uploadArtifacts, uploadMobileReleaseInfo, uploadOemProfile, webdavConfiguration, webdavConfigured, webdavDestination, webdavRequest } from './artifact-webdav.mjs'

import { tlsFixture } from './fixtures/tls.mjs'

function fixture(t, target = { os: 'win', arch: 'x64' }) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-webdav-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const desktop = target.flavor === 'win7' ? 'apps/desktop-win7' : 'apps/desktop'
  mkdirSync(join(root, desktop), { recursive: true })
  writeFileSync(join(root, desktop, 'package.json'), JSON.stringify({ version: '26.1016.5' }))
  const sources = artifactSources(root, target)
  mkdirSync(join(sources.updates, '附加文件'), { recursive: true })
  writeFileSync(join(sources.updates, 'MonkeyAI installer #1.exe'), Buffer.from([0, 1, 2, 255]))
  writeFileSync(join(sources.updates, '附加文件', 'a+b.blockmap'), 'blockmap')
  writeFileSync(join(sources.updates, 'latest.yml'), 'version: 26.1016.5\n')
  writeFileSync(sources.checksums, 'deadbeef  installer.exe\n')
  return { root, target, sources }
}

async function server(t, respond = () => 201) {
  const requests = []
  const instance = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const record = { method: req.method, path: req.url, authorization: req.headers.authorization, length: req.headers['content-length'], body: Buffer.concat(chunks) }
    requests.push(record)
    res.writeHead(respond(record, requests)).end()
  })
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { instance.close(resolve); instance.closeAllConnections() }))
  return { requests, base: `http://127.0.0.1:${instance.address().port}` }
}

test('Win7 上传只读取独立宿主，并落在版本下的 win7/x64 目录', async t => {
  const { root, target, sources } = fixture(t, { os: 'win', arch: 'x64', flavor: 'win7' })
  assert.equal(sources.updates, join(root, 'apps/desktop-win7/dist/updates/win7/x64'))
  assert.equal(sources.checksums, join(root, 'apps/desktop-win7/dist/SHA256SUMS-win7-x64.txt'))
  const remote = await server(t)
  // 前缀不显式给时按 main 分支推导成 builds/main。
  const result = await uploadArtifacts(root, target, { environment: { ARTIFACTS_WEBDAV: remote.base + '/dav/', GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'main' }, log: () => {} })
  assert.equal(result.destination, remote.base + '/dav/builds/main/26.1016.5/win7/x64/')
  assert.equal(remote.requests.filter(request => request.method === 'PUT').length, 4)
  assert.ok(remote.requests.filter(request => request.method === 'PUT').every(request => request.path.startsWith('/dav/builds/main/26.1016.5/win7/x64/')))
  assert.throws(() => webdavDestination('26.1016.5', { ...target, arch: 'arm64' }, remote.base), /Windows x64/)
})

test('Android 从 mobile/dist 上传，PR/main 前缀隔离且不改变正式发行目录', async t => {
  const { root, target, sources } = fixture(t, { os: 'android', arch: 'arm64' })
  assert.equal(sources.updates, join(root, 'mobile/dist/updates/android/arm64'))
  const remote = await server(t)
  const environment = { ARTIFACTS_WEBDAV: remote.base + '/dav/', ARTIFACTS_WEBDAV_PREFIX: 'builds/pr-42/123-1' }
  const result = await uploadArtifacts(root, target, { environment, log: () => {} })
  assert.equal(result.destination, remote.base + '/dav/builds/pr-42/123-1/26.1016.5/android/arm64/')
  assert.ok(remote.requests.filter(r => r.method === 'PUT').every(r => r.path.startsWith('/dav/builds/pr-42/123-1/')))
  assert.equal(webdavDestination('26.1016.5', { os: 'ohos', arch: 'arm64' }, remote.base + '/dav/'), remote.base + '/dav/26.1016.5/ohos/arm64/')
  for (const prefix of ['../escape', '/absolute', 'a//b', 'a/%2e%2e', 'a?b', 'a#b']) {
    assert.throws(() => webdavDestination('26.1016.5', target, remote.base, prefix), /前缀无效/)
  }
})

test('tag 发行统一落在 release/<tag>/<平台>/<架构>，PR/main 仍按包版本隔离', async t => {
  const { root, target } = fixture(t)
  const remote = await server(t)
  const environment = { ARTIFACTS_WEBDAV: remote.base + '/dav/', ARTIFACTS_WEBDAV_PREFIX: 'release', ARTIFACTS_WEBDAV_VERSION_DIR: 'v26.1016.5' }
  const result = await uploadArtifacts(root, target, { environment, log: () => {} })
  assert.equal(result.destination, remote.base + '/dav/release/v26.1016.5/win/x64/')
  assert.ok(remote.requests.filter(request => request.method === 'PUT').every(request => request.path.startsWith('/dav/release/v26.1016.5/win/x64/')))
  assert.equal(webdavDestination('26.1016.5', { os: 'ohos', arch: 'arm64' }, remote.base + '/dav/', 'release', 'v26.1016.5'), remote.base + '/dav/release/v26.1016.5/ohos/arm64/')
  for (const directory of ['../v26.1016.5', 'v26.1016', '26.1016.5.1', '/v26.1016.5', 'v26.1016.5/x']) {
    assert.throws(() => webdavDestination('26.1016.5', target, remote.base, 'release', directory), /版本目录无效/)
  }
})

test('移动候选写入 tag 下的 .mobile-release-info，Markdown 先于候选 JSON 上传', async t => {
  const { root } = fixture(t, { os: 'android', arch: 'arm64' })
  const directory = join(root, 'mobile/dist/.mobile-release-info')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'changelog.md'), '解决了一些已知问题。\n')
  writeFileSync(join(directory, 'release-entry.json'), '{"schemaVersion":1}\n')
  const remote = await server(t)
  const environment = { ARTIFACTS_WEBDAV: remote.base + '/dav/', ARTIFACTS_WEBDAV_PREFIX: 'release', ARTIFACTS_WEBDAV_VERSION_DIR: 'v26.1016.5' }
  await uploadMobileReleaseInfo(root, { environment, log() {} })
  assert.deepEqual(remote.requests.filter(request => request.method === 'PUT').map(request => request.path), [
    '/dav/release/v26.1016.5/.mobile-release-info/changelog.md',
    '/dav/release/v26.1016.5/.mobile-release-info/release-entry.json',
  ])
  await assert.rejects(uploadMobileReleaseInfo(root, { environment: { ...environment, ARTIFACTS_WEBDAV_PREFIX: 'builds/main' } }), /正式 tag/)
})

test('平台派发的 OEM profile 原样归档到构建目录下的 .oem-profile', async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-oem-profile-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const profile = 'p-' + 'a'.repeat(24)
  const job = 'b-' + 'b'.repeat(24)
  const directory = join(root, 'oem', profile)
  mkdirSync(join(directory, 'strings'), { recursive: true })
  const brand = JSON.stringify({ schema: 2, id: profile })
  writeFileSync(join(directory, 'brand.json'), brand)
  writeFileSync(join(directory, 'icon-1024.png'), Buffer.from([1, 2, 3]))
  writeFileSync(join(directory, 'strings', 'en-US.json'), '{"name":"Bank"}\n')
  const remote = await server(t)
  const environment = { ARTIFACTS_WEBDAV: remote.base + '/dav/', ARTIFACTS_WEBDAV_PREFIX: `builds/oem/${profile}/${job}` }
  const result = await uploadOemProfile(root, profile, { environment, log: () => {} })
  assert.equal(result.destination, `${remote.base}/dav/builds/oem/${profile}/${job}/.oem-profile/`)
  const puts = remote.requests.filter(request => request.method === 'PUT')
  const paths = puts.map(request => request.path)
  assert.deepEqual(paths.slice().sort(), [
    `/dav/builds/oem/${profile}/${job}/.oem-profile/brand.json`,
    `/dav/builds/oem/${profile}/${job}/.oem-profile/icon-1024.png`,
    `/dav/builds/oem/${profile}/${job}/.oem-profile/strings/en-US.json`,
  ].sort())
  // brand.json 是 profile 完整的标志，必须最后写。
  assert.equal(paths.at(-1), `/dav/builds/oem/${profile}/${job}/.oem-profile/brand.json`)
  assert.equal(puts.find(request => request.path.endsWith('brand.json')).body.toString(), brand)
  assert.deepEqual(puts.find(request => request.path.endsWith('.png')).body, Buffer.from([1, 2, 3]))

  const stop = () => assert.fail('本地检查失败时不能发请求')
  await assert.rejects(uploadOemProfile(root, profile, { environment: { ...environment, ARTIFACTS_WEBDAV_PREFIX: '' }, request: stop }), /ARTIFACTS_WEBDAV_PREFIX/)
  await assert.rejects(uploadOemProfile(root, 'p-' + 'c'.repeat(24), { environment, request: stop }), /目录不存在/)
  rmSync(join(directory, 'brand.json'))
  await assert.rejects(uploadOemProfile(root, profile, { environment, request: stop }), /brand\.json/)
})

test('ARTIFACTS_WEBDAV 是唯一开关，支持带编码凭据和端口的 HTTP/HTTPS URL', () => {
  for (const value of [undefined, '', '  ']) assert.equal(webdavConfigured({ ARTIFACTS_WEBDAV: value }), false)
  assert.equal(webdavConfigured({ ARTIFACT_OSS_ENDPOINT: 'old.example' }), false)
  const config = webdavConfiguration({ ARTIFACTS_WEBDAV: ' http://user%40team:p%3Aa%2Fss%40@localhost:8080/dav/releases/// ' })
  assert.equal(config.base, 'http://localhost:8080/dav/releases/')
  assert.equal(config.authorization, `Basic ${Buffer.from('user@team:p:a/ss@').toString('base64')}`)
  assert.deepEqual(webdavConfiguration({ ARTIFACTS_WEBDAV: 'https://example.com/dav' }), { base: 'https://example.com/dav/', authorization: undefined, insecure: false })
  assert.equal(webdavConfigured({ ARTIFACTS_WEBDAV: 'https://example.com' }), true)
})

test('只有显式设置 ARTIFACTS_WEBDAV_INSECURE=1 才跳过证书校验，且不能单独启用上传', () => {
  for (const value of [undefined, '', '0', 'false']) {
    assert.equal(webdavConfiguration({ ARTIFACTS_WEBDAV: 'https://host/dav/', ARTIFACTS_WEBDAV_INSECURE: value }).insecure, false)
  }
  assert.equal(webdavConfiguration({ ARTIFACTS_WEBDAV: 'https://host/dav/', ARTIFACTS_WEBDAV_INSECURE: '1' }).insecure, true)
  assert.equal(webdavConfigured({ ARTIFACTS_WEBDAV_INSECURE: '1' }), false)
})

test('自签名 HTTPS 默认拒绝，显式跳过后能完成 MKCOL/PUT，随后默认请求仍严格校验', async t => {
  const { root, target } = fixture(t)
  const requests = []
  const instance = createHttpsServer(tlsFixture, async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    requests.push({ method: req.method, path: req.url, body: Buffer.concat(chunks) })
    res.writeHead(201).end()
  })
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { instance.close(resolve); instance.closeAllConnections() }))
  const environment = { ARTIFACTS_WEBDAV: `https://127.0.0.1:${instance.address().port}/dav/` }
  const options = { environment, attempts: 1, log: () => {} }
  await assert.rejects(uploadArtifacts(root, target, options), /网络请求失败/)
  assert.equal(requests.length, 0, '未通过 TLS 校验时不能发送 HTTP 请求')
  const result = await uploadArtifacts(root, target, { ...options, environment: { ...environment, ARTIFACTS_WEBDAV_INSECURE: '1' } })
  assert.equal(result.count, 4)
  assert.ok(requests.some(request => request.method === 'MKCOL'))
  assert.equal(requests.filter(request => request.method === 'PUT').length, 4)
  assert.deepEqual(requests.find(request => request.path.endsWith('.exe')).body, Buffer.from([0, 1, 2, 255]))
  const count = requests.length
  await assert.rejects(uploadArtifacts(root, target, options), /网络请求失败/)
  assert.equal(requests.length, count, '跳过校验不影响后续严格请求，不修改全局 TLS 设置')
})

test('配置错误不泄露原始 URL 或密码，目标按版本、平台、架构隔离', () => {
  assert.throws(() => webdavConfiguration({}), /未设置 ARTIFACTS_WEBDAV/)
  for (const value of ['not a url', 'ftp://user:secret@host/dav', 'http://user:secret@host/dav?x=1', 'http://user:secret@host/dav#fragment', 'http://user:%ZZ@host/dav', 'http://u%3As:secret@host/dav']) {
    assert.throws(() => webdavConfiguration({ ARTIFACTS_WEBDAV: value }), error => !error.message.includes('secret') && !error.message.includes(value))
  }
  for (const os of ['mac', 'win', 'linux']) {
    assert.equal(webdavDestination('26.1016.5', { os, arch: 'x64' }, 'http://host:8080/dav/team/'), `http://host:8080/dav/team/26.1016.5/${os}/x64/`)
  }
  assert.throws(() => webdavDestination('../escape', { os: 'win', arch: 'x64' }, 'http://host/'), /无效/)
})

test('本地 HTTP WebDAV 收到正确的 MKCOL、Basic Auth、编码路径及二进制 PUT，索引最后上传', async t => {
  const { root, target } = fixture(t)
  const { requests, base } = await server(t, request => {
    assert.ok(request.path.startsWith('/dav/team/'), '不对 WebDAV 根目录或服务路由前缀发 MKCOL')
    return request.method === 'MKCOL' && request.path === '/dav/team/builds/main/26.1016.5/' ? 405 : 201
  })
  const url = new URL('/dav/team/', base)
  url.username = 'user%40team'
  url.password = 'p%3Ass%40'
  const logs = []
  const result = await uploadArtifacts(root, target, { environment: { ARTIFACTS_WEBDAV: url.href, GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'main' }, log: line => logs.push(line) })
  assert.deepEqual(result, { version: '26.1016.5', destination: `${base}/dav/team/builds/main/26.1016.5/win/x64/`, count: 4 })
  const dirs = requests.filter(request => request.method === 'MKCOL').map(request => request.path)
  // 前缀本身的两级目录（builds、builds/main）同理由 MKCOL 建出来。
  assert.deepEqual(dirs, ['/dav/team/builds/', '/dav/team/builds/main/', '/dav/team/builds/main/26.1016.5/', '/dav/team/builds/main/26.1016.5/win/', '/dav/team/builds/main/26.1016.5/win/x64/', '/dav/team/builds/main/26.1016.5/win/x64/%E9%99%84%E5%8A%A0%E6%96%87%E4%BB%B6/'])
  assert.ok(requests.every(request => request.authorization === `Basic ${Buffer.from('user@team:p:ss@').toString('base64')}`))
  const puts = requests.filter(request => request.method === 'PUT')
  assert.equal(puts.length, 4)
  assert.equal(puts.at(-1).path, '/dav/team/builds/main/26.1016.5/win/x64/latest.yml')
  assert.deepEqual(puts.find(request => request.path.endsWith('MonkeyAI%20installer%20%231.exe')).body, Buffer.from([0, 1, 2, 255]))
  assert.equal(puts.find(request => request.path.endsWith('a%2Bb.blockmap')).body.toString(), 'blockmap')
  assert.equal(puts.find(request => request.path.endsWith('SHA256SUMS-win-x64.txt')).body.toString(), 'deadbeef  installer.exe\n')
  assert.ok(puts.every(request => Number(request.length) === request.body.length))
  assert.ok(logs.every(line => !line.includes('user') && !line.includes('p:ss@') && !line.includes('Basic')))
})

test('5xx 重试 PUT 时重新读取完整文件，不重复创建已完成的目录', async t => {
  const { root, target } = fixture(t)
  let failed = false
  const { requests, base } = await server(t, request => {
    if (request.method === 'PUT' && !failed) { failed = true; return 503 }
    return 201
  })
  const sleeps = []
  await uploadArtifacts(root, target, { environment: { ARTIFACTS_WEBDAV: base }, sleep: ms => sleeps.push(ms), log: () => {} })
  assert.deepEqual(sleeps, [1000])
  const puts = requests.filter(request => request.method === 'PUT')
  assert.equal(puts.length, 5)
  assert.equal(puts[0].path, puts[1].path)
  assert.deepEqual(puts[0].body, puts[1].body)
})

test('认证失败、重定向和多状态响应均失败，不回退或向别处转发凭据', async t => {
  const { root, target } = fixture(t)
  for (const status of [401, 403, 301, 207]) {
    let calls = 0
    await assert.rejects(uploadArtifacts(root, target, {
      environment: { ARTIFACTS_WEBDAV: 'http://user:secret@host/dav/' },
      request: async () => { calls++; return status },
      sleep: () => assert.fail('这些错误不能重试'), log: () => {},
    }), new RegExp(`HTTP ${status}`))
    assert.equal(calls, 1)
  }
})

test('网络错误有限次重试且不回显底层错误中的凭据，超时终止请求', async t => {
  const { root, target } = fixture(t)
  let calls = 0
  await assert.rejects(uploadArtifacts(root, target, {
    environment: { ARTIFACTS_WEBDAV: 'http://user:secret@host/dav/' },
    request: async () => { calls++; throw new Error('http://user:secret@host/') }, sleep: async () => {}, log: () => {},
  }), error => /已尝试 3 次/.test(error.message) && !error.message.includes('secret'))
  assert.equal(calls, 3)
  const instance = createServer(() => {})
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { instance.close(resolve); instance.closeAllConnections() }))
  await assert.rejects(webdavRequest(`http://127.0.0.1:${instance.address().port}/`, { method: 'MKCOL', timeout: 30 }), /网络请求失败/)
})

test('产物缺失或递归目录为空时在发请求之前失败', async t => {
  const { root, target, sources } = fixture(t)
  assert.equal(artifactFiles(sources).length, 4)
  const request = () => assert.fail('本地检查失败时不能发请求')
  const environment = { ARTIFACTS_WEBDAV: 'http://host/' }
  writeFileSync(sources.checksums, '')
  await assert.rejects(uploadArtifacts(root, target, { environment, request }), /校验清单/)
  writeFileSync(sources.checksums, 'checksums')
  rmSync(sources.updates, { recursive: true })
  await assert.rejects(uploadArtifacts(root, target, { environment, request }), /更新目录不存在/)
  mkdirSync(join(sources.updates, 'empty'), { recursive: true })
  await assert.rejects(uploadArtifacts(root, target, { environment, request }), /没有可上传/)
  await assert.rejects(uploadArtifacts(root, target, { environment: {}, request }), /未设置 ARTIFACTS_WEBDAV/)
})

test('未配置时 CLI 不要求产物存在并写 configured=false 供 GitHub artifact 回退', t => {
  const { root } = fixture(t)
  const output = join(root, 'github-output')
  const result = execFileSync(process.execPath, ['scripts/artifact-webdav.mjs', '--os', 'win', '--arch', 'x64'], {
    env: { ...process.env, ARTIFACTS_WEBDAV: ' ', GITHUB_OUTPUT: output }, encoding: 'utf8',
  })
  assert.match(result, /使用 GitHub artifact/)
  assert.equal(readFileSync(output, 'utf8'), 'configured=false\n')
})

test('没给前缀时按触发方式推导：tag 发行、main 主目录、其他分支隔离', () => {
  assert.equal(defaultArtifactPrefix({ GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v26.1016.5' }), 'release')
  assert.equal(defaultArtifactPrefix({ GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'main' }), 'builds/main')
  // 手动跑某个 PR 分支：必须与 main 分开，否则会覆盖 main 的产物。
  assert.equal(defaultArtifactPrefix({ GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'fix/ci-win7-go-download' }), 'builds/manual/fix-ci-win7-go-download')
  assert.equal(defaultArtifactPrefix({ GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'feat/a.b_c' }), 'builds/manual/feat-a-b_c')
  // 拿不到 ref 名时也不生成非法目录。
  assert.equal(defaultArtifactPrefix({}), 'builds/manual/unknown')
  for (const value of ['', '   ', '///', '..', '../../etc']) {
    assert.match(artifactSlug(value), /^[a-zA-Z0-9_-]+$/)
  }
})

test('显式前缀仍然优先，手动分支前缀能通过目录校验', async t => {
  const { root, target } = fixture(t)
  const remote = await server(t)
  const environment = { ARTIFACTS_WEBDAV: remote.base + '/dav/', GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'fix/ci-win7-go-download' }
  const result = await uploadArtifacts(root, target, { environment, log: () => {} })
  assert.equal(result.destination, remote.base + '/dav/builds/manual/fix-ci-win7-go-download/26.1016.5/win/x64/')
  // 显式给了就用给的（CI 里 tag 明确传 release）。
  const explicit = await uploadArtifacts(root, target, { environment: { ...environment, ARTIFACTS_WEBDAV_PREFIX: 'release', ARTIFACTS_WEBDAV_VERSION_DIR: 'v26.1016.5' }, log: () => {} })
  assert.equal(explicit.destination, remote.base + '/dav/release/v26.1016.5/win/x64/')
})

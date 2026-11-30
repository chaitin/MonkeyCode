/**
 * [INPUT]: 依赖 Go 共用的发行契约用例、实际单公钥构建配置、Ed25519、HTTP 下载替身和隔离 shell 进程。
 * [OUTPUT]: 隔离回环下载的代理环境，验证 x64/arm64 平台索引、实际保存名称与安装命令及跨架构拒绝；root 无 sudo 与普通用户路径均执行真实 shell；版本查询复用清单与产物检查。安装发现使用限定 CA，发行下载保持系统校验，摘要错误不执行。
 * [POS]: 设备添加的下载边界回归；shell 只执行测试脚本，不安装服务或提权。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { generateKeyPairSync, createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { signRuntimeRelease } from '../../../scripts/runtime-release.mjs'
import { runtimeInstallerConfig } from '../../../scripts/runtime-installer-config.mjs'
const require = createRequire(import.meta.url)
const ts = require('typescript'), exports = {}
const code = ts.transpileModule(readFileSync(new URL('../src/main/runtime-installer-release.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 } }).outputText
new Function('require', 'exports', code)(require, exports)
const { verifyRuntimeRelease, installOffer, loadRuntimeRelease, validateInstallServer } = exports
const verifyInstallOffer = (raw, config, target, now, arch = 'x64') => installOffer(verifyRuntimeRelease(raw, config, arch, now), target)
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const pem = privateKey.export({ format: 'pem', type: 'pkcs8' })
const target = { server: 'http://server.test', serverId: '00000000-0000-4000-8000-000000000001', userId: '00000000-0000-4000-8000-000000000002' }
const config = runtimeInstallerConfig({ MONKEYAI_UPDATE_BASE_URL: 'https://download.test', MONKEYAI_RUNTIME_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }) })
const checksum = data => createHash('sha256').update(data).digest('hex')
function manifest(data = Buffer.from('artifact'), arch = 'x64') {
  return { schema: 1, version: '26.1019.7', runtimeRevision: 'runtime', engineRevision: 'engine', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400_000).toISOString(), artifacts: [{ os: 'linux', arch, path: `linux/${arch}/monkeyai-runtime-26.1019.7-linux-${arch}`, size: data.length, sha256: checksum(data) }] }
}
const signed = value => signRuntimeRelease(value, pem)

test('desktop and standalone runtime agree on signed release validation', () => {
  const fixture = JSON.parse(readFileSync(new URL('../../runtime/internal/distribution/release-validation.json', import.meta.url), 'utf8'))
  for (const row of fixture.cases) {
    const doc = { ...manifest(), createdAt: fixture.createdAt, expiresAt: fixture.expiresAt, ...row.manifest }
    if (row.omit) delete doc[row.omit]
    Object.assign(doc.artifacts[0], row.artifact)
    const raw = { ...signed(doc), ...row.envelope }
    const verify = () => verifyRuntimeRelease(raw, config, 'x64', Date.parse(fixture.now))
    if (row.result === 'ok') assert.equal(verify().version, doc.version, row.name)
    else assert.throws(verify, { reason: row.result === 'expired' ? 'release_expired' : 'invalid_release' }, row.name)
  }
})

test('only trusted, unexpired Linux artifacts generate installation commands', () => {
  const source = manifest(), envelope = signed(source), result = verifyInstallOffer(envelope, config, target)
  assert.equal(result.url, 'https://download.test/runtime/linux/x64/monkeyai-runtime-26.1019.7-linux-x64')
  assert.match(result.command, /sha256sum --check --status/)
  assert.match(result.command, /--server 'http:\/\/server.test'/)
  assert.equal(Object.hasOwn(result, 'localCommand'), false)
  assert.equal(exports.runtimeInstallerFilename(result.version), 'monkeyai-runtime-26.1019.7-linux-x64')
  assert.throws(() => verifyInstallOffer({ ...envelope, signature: Buffer.alloc(64).toString('base64') }, config, target), /invalid_release/)
  assert.throws(() => verifyInstallOffer(envelope, { ...config, keys: {} }, target), /invalid_release/)
  assert.throws(() => verifyInstallOffer(signed({ ...source, createdAt: new Date(Date.now()-86400_000).toISOString(), expiresAt: new Date(Date.now()-1000).toISOString() }), config, target), /release_expired/)
  assert.throws(() => verifyInstallOffer(signed({ ...source, artifacts: [{ ...source.artifacts[0], path: '../other' }] }), config, target), /invalid_release/)
  assert.throws(() => verifyInstallOffer(signed({ ...source, artifacts: [{ ...source.artifacts[0], path: '26.1019.7/linux/x64/monkeyai-runtime' }] }), config, target), /invalid_release/)
  assert.throws(() => verifyInstallOffer(signed({ ...source, artifacts: [{ ...source.artifacts[0], size: 2 ** 40 }] }), config, target), /invalid_release/)
})

test('unpublished files and unsupported servers never produce an actionable offer', async () => {
  const envelope = signed(manifest()), calls = []
  const fetch = async (url, init) => { calls.push({ url, init }); return new Response(init.method === 'HEAD' ? null : JSON.stringify(envelope), { status: init.method === 'HEAD' ? 404 : 200 }) }
  await assert.rejects(loadRuntimeRelease(config, fetch, 'x64'), /not_published/)
  assert.equal(calls[0].url, 'https://download.test/runtime/linux/x64/latest.json')
  assert.equal(calls.length, 2)
  assert.ok(calls.every(call => call.init.credentials === 'omit' && call.init.redirect === 'error'))
  assert.throws(() => validateInstallServer({ issuer: target.server, monkeyai_runtime: { server_id: target.serverId, features: { runtime_relay: true, device_grant: false } } }, target), /server_unsupported/)
})

test('GET-only mirrors use a canceled single-byte probe and validate the signed total size', async () => {
  const source = manifest(), envelope = signed(source), size = source.artifacts[0].size
  const cases = [
    [405, 206, { 'Content-Range': `bytes 0-0/${size}`, 'Content-Length': '1' }],
    [501, 200, { 'Content-Length': String(size) }],
    [405, 200, {}],
    [405, 206, {}, 'invalid_release'],
    [405, 206, { 'Content-Range': `bytes 0-1/${size}` }, 'invalid_release'],
    [405, 206, { 'Content-Range': `bytes 0-0/${size + 1}` }, 'invalid_release'],
    [405, 206, { 'Content-Range': `bytes 0-0/${size}`, 'Content-Length': String(size) }, 'invalid_release'],
    [501, 200, { 'Content-Length': '1' }, 'invalid_release'],
    [405, 404, {}, 'not_published'],
    [403, null, {}, 'network_error'],
    [500, null, {}, 'network_error'],
  ]
  for (const [head, status, headers, reason] of cases) {
    const methods = []
    let canceled = false
    const fetch = async (url, init) => {
      if (url.endsWith('latest.json')) return Response.json(envelope)
      assert.equal(url, config.base + source.artifacts[0].path)
      methods.push(init.method)
      assert.equal(init.redirect, 'error')
      assert.equal(init.credentials, 'omit')
      assert.equal(init.cache, 'no-store')
      if (init.method === 'HEAD') return new Response(null, { status: head })
      assert.equal(new Headers(init.headers).get('range'), 'bytes=0-0')
      return new Response(new ReadableStream({ cancel() { canceled = true } }), { status, headers })
    }
    const release = loadRuntimeRelease(config, fetch, 'x64')
    if (reason) await assert.rejects(release, { reason })
    else assert.equal((await release).version, source.version)
    assert.deepEqual(methods, status ? ['HEAD', 'GET'] : ['HEAD'])
    assert.equal(canceled, !!status)
  }
})

test('the requested architecture binds the channel, signed artifact and generated command', async () => {
  for (const arch of ['x64', 'arm64']) {
    const envelope = signed(manifest(undefined, arch)), calls = []
    const fetch = async (url, init) => {
      calls.push(url)
      return new Response(init.method === 'HEAD' ? null : JSON.stringify(envelope))
    }
    const result = installOffer(await loadRuntimeRelease(config, fetch, arch), target)
    assert.equal(result.arch, arch)
    assert.equal(calls[0], config.base + `linux/${arch}/latest.json`)
    assert.match(result.command, arch === 'arm64' ? /aarch64/ : /x86_64/)
    const other = arch === 'arm64' ? 'x64' : 'arm64'
    await assert.rejects(loadRuntimeRelease(config, fetch, other), /invalid_release/)
  }
  assert.throws(() => exports.runtimeInstallArch('../x64'), /invalid_release/)
})

for (const arch of ['x64', 'arm64']) {
  test(`${arch}: copied command downloads one file and quotes control plane arguments; checksum failures do not execute`, { skip: process.platform === 'win32' }, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'runtime-command-'))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    const capture = join(directory, 'arguments'), injected = join(directory, 'injected')
    const artifact = Buffer.from(`#!/bin/sh\nprintf '%s\\n' "$@" > '${capture}'\n`)
    const server = createServer((_req, res) => { res.writeHead(200, { 'content-length': artifact.length }); res.end(artifact) })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    t.after(() => server.close())
    writeFileSync(join(directory, 'uname'), `#!/bin/sh\nif [ "$1" = -s ]; then echo Linux; else echo ${arch === 'arm64' ? 'aarch64' : 'x86_64'}; fi\n`, { mode: 0o755 })
    writeFileSync(join(directory, 'id'), '#!/bin/sh\necho 0\n', { mode: 0o755 })
    if (process.platform === 'darwin') writeFileSync(join(directory, 'sha256sum'), '#!/bin/sh\nif [ "$#" -eq 0 ]; then exec /usr/bin/shasum -a 256; else exec /usr/bin/shasum -a 256 -c; fi\n', { mode: 0o755 })
    const env = { ...process.env, PATH: `${directory}:${process.env.PATH}`, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' }
    const source = manifest(artifact, arch)
    const malicious = { ...target, server: `http://server.test/a'\";$(touch ${injected})` }
    const local = { ...config, base: `http://127.0.0.1:${server.address().port}/runtime/` }
    const offer = verifyInstallOffer(signed(source), local, malicious, Date.now(), arch)
    await promisify(execFile)('/bin/sh', ['-c', offer.command], { env, timeout: 15000 })
    assert.deepEqual(readFileSync(capture, 'utf8').trim().split('\n'), ['setup', '--server', malicious.server, '--server-id', target.serverId, '--user', target.userId])
    assert.equal(existsSync(injected), false)
    rmSync(capture)
    // root 环境不保证安装 sudo；替身一旦被调用便失败。
    writeFileSync(join(directory, 'sudo'), '#!/bin/sh\nexit 97\n', { mode: 0o755 })
    writeFileSync(join(directory, 'root-installer'), artifact, { mode: 0o600 })
    await promisify(execFile)('/bin/sh', ['-c', exports.localInstallationCommand(offer, 'root-installer')], { cwd: directory, env, timeout: 15000 })
    assert.deepEqual(readFileSync(capture, 'utf8').trim().split('\n'), ['setup', '--server', malicious.server, '--server-id', target.serverId, '--user', target.userId])
    rmSync(capture)
    // 日常用户继续通过 sudo 交接；实际提权仍由测试脚本替代。
    writeFileSync(join(directory, 'id'), '#!/bin/sh\necho 1000\n', { mode: 0o755 })
    writeFileSync(join(directory, 'sudo'), '#!/bin/sh\nif [ "$1" = -- ]; then shift; fi\nexec "$@"\n', { mode: 0o755 })
    for (const filename of [exports.runtimeInstallerFilename(offer.version, arch), '我的 runtime', "runtime 'quoted'\\line\nnext"]) {
      writeFileSync(join(directory, filename), artifact, { mode: 0o600 })
      const command = exports.localInstallationCommand(offer, filename)
      const options = { cwd: directory, env, timeout: 15000 }
      await promisify(execFile)('/bin/sh', ['-c', command], options)
      assert.deepEqual(readFileSync(capture, 'utf8').trim().split('\n'), ['setup', '--server', malicious.server, '--server-id', target.serverId, '--user', target.userId])
      assert.equal(existsSync(injected), false)
      rmSync(capture)
      writeFileSync(join(directory, filename), 'tampered')
      await assert.rejects(promisify(execFile)('/bin/sh', ['-c', command], options))
      assert.equal(existsSync(capture), false)
    }
    const invalid = verifyInstallOffer(signed({ ...source, artifacts: [{ ...source.artifacts[0], sha256: '0'.repeat(64) }] }), local, target, Date.now(), arch)
    await assert.rejects(promisify(execFile)('/bin/sh', ['-c', invalid.command], { env, timeout: 15000 }))
    assert.equal(existsSync(capture), false)
    writeFileSync(join(directory, 'uname'), '#!/bin/sh\necho wrong-architecture\n', { mode: 0o755 })
    await assert.rejects(promisify(execFile)('/bin/sh', ['-c', offer.command], { env, timeout: 15000 }))
    await assert.rejects(promisify(execFile)('/bin/sh', ['-c', exports.localInstallationCommand(offer, 'missing-installer')], { cwd: directory, env, timeout: 15000 }))
    assert.equal(existsSync(capture), false)
  })

  test(`${arch}: native installer IPC isolates accounts and returns an offline command for the actual saved name`, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'runtime-native-download-'))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    const native = ts.transpileModule(readFileSync(new URL('../src/main/runtime-installer.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 } }).outputText
    const handlers = new Map(), out = {}
    const offer = verifyInstallOffer(signed(manifest(undefined, arch)), config, target, Date.now(), arch)
    let current = { id: 'a', server: { url: target.server }, user: { id: target.userId } }, release, shown = 0, savedPath
    const window = { sender: {} }, frame = {}
    const dependencies = {
      electron: { dialog: { showSaveDialog: async (_window, options) => { assert.equal(options.defaultPath, `monkeyai-runtime-26.1019.7-linux-${arch}`); shown++; return savedPath ? { canceled: false, filePath: savedPath } : { canceled: true } } } },
      './accounts': { currentAccount: () => current },
      './ipc': { captureMainFrame: () => frame, mainFrameAlive: () => true, trustedWindow: () => ({}), none: () => [], text: value => value, handle: (name, validate, fn) => handlers.set(name, (...args) => fn(window, ...validate(args))) },
      './runtime': { runtimeDevices: async () => ({ supported: true, serverId: target.serverId }) },
      '../platform': { desktopPlatform: () => ({ fetch(url) { assert.equal(url, offer.url); return Promise.resolve(new Response('artifact')) } }) },
      './server-certificates': { fetchWithServerCertificate() { throw Error('unexpected discovery fetch') } },
      './locale': { oemBrand: () => ({ id: 'default' }) },
      './update-source': { clientUpdatesFor: async () => ({ state: 'absent' }) },
      './runtime-installer-release': { ...exports, readInstallDocument: async () => ({ issuer: target.server, monkeyai_runtime: { server_id: target.serverId, features: { runtime_relay: true, device_grant: true } }, grant_types_supported: ['urn:ietf:params:oauth:grant-type:device_code'], device_authorization_endpoint: target.server + '/device' }), loadRuntimeRelease: (_config, _fetch, selected) => { assert.equal(selected, arch); return release } },
    }
    new Function('require', 'exports', '__MONKEYAI_RUNTIME_DISTRIBUTION__', native)(name => dependencies[name] ?? require(name), out, config)
    out.setupRuntimeInstaller()
    let resolve
    release = new Promise(done => { resolve = done })
    const pending = handlers.get('devices:installation')(arch)
    await new Promise(done => setImmediate(done))
    current = { ...current, id: 'b' }
    resolve(offer)
    await assert.rejects(pending, /device_target_changed/)
    release = Promise.resolve(offer)
    await assert.rejects(handlers.get('devices:download-installer')(offer.version, '0'.repeat(64), arch), /runtime_release_changed/)
    assert.equal(shown, 0)
    assert.deepEqual(await handlers.get('devices:download-installer')(offer.version, offer.sha256, arch), { saved: false })
    assert.equal(shown, 1)
    savedPath = join(directory, 'my renamed runtime')
    const result = await handlers.get('devices:download-installer')(offer.version, offer.sha256, arch)
    assert.deepEqual(result, { saved: true, localCommand: exports.localInstallationCommand(offer, 'my renamed runtime') })
    assert.equal(readFileSync(savedPath, 'utf8'), 'artifact')
    assert.equal(result.localCommand.includes('./monkeyai-runtime-26.1019.7'), false)
  })

}

test('installer discovery uses the selected server CA while release requests stay strict', async () => {
  const native = ts.transpileModule(readFileSync(new URL('../src/main/runtime-installer.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 } }).outputText
  const selected = { ...target, server: 'https://private.test' }
  const discoveryUrl = selected.server + '/.well-known/oauth-authorization-server'
  for (const base of [config.base, selected.server + '/runtime/']) {
    const releaseConfig = { ...config, base }, envelope = signed(manifest())
    const expected = verifyInstallOffer(envelope, releaseConfig, selected)
    const account = { id: 'private', server: { url: selected.server }, user: { id: selected.userId } }
    const handlers = new Map(), out = {}, scoped = [], strict = []
    let rejectRelease = false
    const dependencies = {
      electron: { dialog: {} },
      './accounts': { currentAccount: () => account },
      './ipc': { captureMainFrame: () => ({}), mainFrameAlive: () => true, trustedWindow: () => ({}), none: () => [], text: value => value, handle: (name, _validate, fn) => handlers.set(name, fn) },
      './runtime': { runtimeDevices: async () => ({ supported: true, serverId: selected.serverId }) },
      './server-certificates': { fetchWithServerCertificate: async (url, init, server) => {
        scoped.push({ url, server })
        assert.equal(url, discoveryUrl)
        assert.equal(server, selected.server)
        assert.equal(init.redirect, 'error')
        return Response.json({ issuer: selected.server, monkeyai_runtime: { server_id: selected.serverId, features: { runtime_relay: true, device_grant: true } }, grant_types_supported: ['urn:ietf:params:oauth:grant-type:device_code'], device_authorization_endpoint: selected.server + '/device' })
      } },
      '../platform': { desktopPlatform: () => ({ fetch: async (url, init) => {
        strict.push(url)
        assert.notEqual(url, discoveryUrl, '私服发现不能走系统请求')
        assert.equal(init.redirect, 'error')
        assert.equal(init.credentials, 'omit')
        if (rejectRelease) throw Error('net::ERR_CERT_AUTHORITY_INVALID')
        if (init.method === 'HEAD') { assert.equal(url, expected.url); return new Response(null, { headers: { 'content-length': String(expected.size) } }) }
        return Response.json(envelope)
      } }) },
      './update-source': { clientUpdatesFor: async () => ({ state: 'absent' }) },
      './runtime-installer-release': exports,
      './locale': { oemBrand: () => ({ id: 'default' }) },
    }
    new Function('require', 'exports', '__MONKEYAI_RUNTIME_DISTRIBUTION__', native)(name => dependencies[name] ?? require(name), out, releaseConfig)
    out.setupRuntimeInstaller()
    assert.deepEqual(await handlers.get('devices:installation')({ sender: {} }), expected)
    assert.equal(scoped.length, 1)
    assert.equal(strict.length, 2, '发行清单和产物 HEAD 必须使用系统请求，包括与服务器同源时')
    assert.equal(await handlers.get('devices:runtime-release')({ sender: {} }, 'x64'), expected.version)
    assert.equal(scoped.length, 1, '读取版本无需安装授权发现')
    assert.equal(strict.length, 4)
    rejectRelease = true
    assert.equal(await handlers.get('devices:runtime-release')({ sender: {} }, 'x64'), null)
    assert.deepEqual(await handlers.get('devices:installation')({ sender: {} }), { available: false, reason: 'network_error' })
  }
})

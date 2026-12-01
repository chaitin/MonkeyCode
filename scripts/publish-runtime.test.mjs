/**
 * [INPUT]: 依赖真实本地 HTTP/WebDAV 替身、发行签名和隔离产物。
 * [OUTPUT]: 验证 CI 编译前检查设计包类型，按目标架构验收随包设计并上传单一 runtime。共享 WebDAV 按发行 tag 和架构分别保存快照与索引，专用根校验公开下载。
 * [POS]: Headless 发布链路回归；不访问或写入正式下载源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRuntimeRelease, signRuntimeRelease, runtimeArtifactPath, runtimeLicensePath, runtimeChannelPath } from './runtime-release.mjs'
import { archiveRuntimeBuild, publishRuntime } from './publish-runtime.mjs'
import { webdavRequest } from './artifact-webdav.mjs'

const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const { load } = require('js-yaml')

async function fixture(t, { fallback = false, arch = 'x64' } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'runtime-publish-')), files = new Map(), calls = [], collections = new Set(['/upload/'])
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  let corrupt = false
  const server = createServer(async (req, res) => {
    const upload = req.url.startsWith('/upload/')
    const relative = upload ? req.url.slice('/upload/'.length) : req.url.slice('/public/runtime/'.length)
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
  const version = '26.1019.7', binary = join(directory, runtimeArtifactPath(version, arch)), data = Buffer.alloc(128)
  data.writeUInt32BE(0x7f454c46); data[4] = 2; data[5] = 1; data.writeUInt16LE(arch === 'arm64' ? 183 : 62, 18)
  mkdirSync(dirname(binary), { recursive: true }); writeFileSync(binary, data); writeFileSync(join(directory, runtimeLicensePath(version, arch)), 'fixture licenses')
  const manifest = createRuntimeRelease({ version, runtimeRevision: 'runtime', engineRevision: 'engine', binary, arch })
  writeFileSync(join(directory, runtimeChannelPath(arch)), JSON.stringify(signRuntimeRelease(manifest, privateKey.export({ type: 'pkcs8', format: 'pem' }))))
  const environment = { MONKEYAI_UPDATE_BASE_URL: base + '/public', [fallback ? 'ARTIFACTS_WEBDAV' : 'MONKEYAI_RUNTIME_UPLOAD_URL']: base.replace('://', '://user:test-password@') + '/upload/', MONKEYAI_RUNTIME_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }) }
  // 共享根的前缀按触发方式推导，与 build.yml 同一套。默认按 tag 发行，用例可覆盖成 main 或分支。
  Object.assign(environment, { GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v26.1019.7' })
  const next = (version, targetArch = arch) => {
    const binary = join(directory, runtimeArtifactPath(version, targetArch)), bytes = Buffer.from(data)
    bytes.writeUInt16LE(targetArch === 'arm64' ? 183 : 62, 18)
    mkdirSync(dirname(binary), { recursive: true })
    writeFileSync(binary, bytes)
    writeFileSync(join(directory, runtimeLicensePath(version, targetArch)), 'next licenses')
    const release = createRuntimeRelease({ version, runtimeRevision: 'next-runtime', engineRevision: 'engine', binary, arch: targetArch })
    writeFileSync(join(directory, runtimeChannelPath(targetArch)), JSON.stringify(signRuntimeRelease(release, privateKey.export({ type: 'pkcs8', format: 'pem' }))))
    return release
  }
  return { directory, files, calls, environment, manifest, next, corrupt: () => { corrupt = true } }
}

test('分支归档只写共享 WebDAV 的对应版本与架构，不发布频道', async t => {
  for (const [ref, arch, prefix] of [['main', 'x64', 'builds/main'], ['fix/test', 'arm64', 'builds/manual/fix-test']]) {
    const f = await fixture(t, { fallback: true, arch })
    const platform = join(f.directory, 'linux', arch)
    writeFileSync(join(platform, 'release.json'), JSON.stringify(f.manifest))
    writeFileSync(join(platform, 'SHA256SUMS.txt'), f.manifest.artifacts[0].sha256)
    await archiveRuntimeBuild(f.directory, arch, { ARTIFACTS_WEBDAV: f.environment.ARTIFACTS_WEBDAV, GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: ref }, { log() {} })
    const base = prefix + '/' + f.manifest.version + '/runtime/linux/' + arch + '/'
    assert.deepEqual([...f.files.keys()].sort(), ['monkeyai-runtime-' + f.manifest.version + '-linux-' + arch, 'LICENSES-' + f.manifest.version + '.txt', 'SHA256SUMS.txt', 'release.json'].map(name => base + name).sort())
  }
})

test('publishing arm64 preserves the x64 channel and refuses a misplaced signed envelope', async t => {
  const f = await fixture(t)
  await publishRuntime(f.directory, { environment: f.environment, log() {} })
  const previous = Buffer.from(f.files.get(runtimeChannelPath()))
  f.next('26.1019.7', 'arm64')
  await publishRuntime(f.directory, { arch: 'arm64', environment: f.environment, log() {} })
  assert.deepEqual(f.files.get(runtimeChannelPath()), previous)
  assert.ok(f.files.has(runtimeChannelPath('arm64')))
  writeFileSync(join(f.directory, runtimeChannelPath('arm64')), readFileSync(join(f.directory, runtimeChannelPath())))
  const count = f.calls.length
  await assert.rejects(publishRuntime(f.directory, { arch: 'arm64', environment: f.environment, log() {} }), /architecture mismatch/)
  assert.equal(f.calls.length, count)
})

for (const arch of ['x64', 'arm64']) {
  for (const phase of ['artifact', 'channel']) {
    test(`${arch}: rebuilding local output before ${phase} upload cannot change the verified release`, async t => {
      const f = await fixture(t, { arch })
      const uploadedFiles = []
      let rebuilt = false
      const result = await publishRuntime(f.directory, { arch, environment: f.environment, log() {}, request: async (url, options) => {
        if (options.file) uploadedFiles.push(options.file)
        if (options.method === 'PUT' && url.endsWith(phase === 'channel' ? '/latest.json' : '/' + runtimeArtifactPath(f.manifest.version, arch).split('/').at(-1))) {
          rmSync(join(f.directory, 'linux', arch), { recursive: true })
          f.next('26.1019.8')
          rebuilt = true
        }
        return webdavRequest(url, options)
      } })
      assert.equal(rebuilt, true)
      assert.equal(result.version, '26.1019.7')
      const published = JSON.parse(f.files.get(runtimeChannelPath(arch)))
      assert.equal(JSON.parse(Buffer.from(published.payload, 'base64')).version, '26.1019.7')
      assert.equal(f.files.has(runtimeArtifactPath('26.1019.8', arch)), false)
      assert.ok(uploadedFiles.length > 0 && uploadedFiles.every(path => !existsSync(path)), 'publication removes its private snapshot')
    })
  }

  test(`${arch}: shared WebDAV keeps a signed snapshot per release tag across retries and new versions`, async t => {
    const f = await fixture(t, { fallback: true, arch })
    await publishRuntime(f.directory, { arch, environment: f.environment, log() {} })
    const first = `release/v26.1019.7/runtime/linux/${arch}`
    assert.deepEqual([...f.files.keys()], [
      `${first}/monkeyai-runtime-26.1019.7-linux-${arch}`,
      `${first}/LICENSES-26.1019.7.txt`,
      `${first}/release.json`,
      `${first}/latest.json`,
    ])
    // 共享根没有公开映射：上传后不访问公开产物，也不回读公开索引；上传前只读取一次频道以拒绝降级。
    assert.equal(f.calls.includes('GET /public/runtime/' + runtimeArtifactPath(f.manifest.version, arch)), false)
    assert.equal(f.calls.filter(call => call === 'GET /public/runtime/' + runtimeChannelPath(arch)).length, 1)
    const firstSnapshot = new Map(f.files)
    assert.deepEqual(JSON.parse(f.files.get(first + '/release.json')), f.manifest)
    await publishRuntime(f.directory, { arch, environment: f.environment, log() {} })
    assert.deepEqual(f.files, firstSnapshot)
    const next = f.next('26.1119.3')
    await publishRuntime(f.directory, { arch, environment: f.environment, log() {} })
    for (const [path, bytes] of firstSnapshot) assert.deepEqual(f.files.get(path), bytes)
    const prefix = 'release/v26.1119.3/runtime/'
    for (const path of [next.artifacts[0].path, runtimeLicensePath(next.version, arch)]) {
      assert.deepEqual(f.files.get(prefix + path), readFileSync(join(f.directory, path)))
    }
    const channel = runtimeChannelPath(arch)
    assert.deepEqual(JSON.parse(f.files.get(prefix + channel)), JSON.parse(readFileSync(join(f.directory, channel))))
  })

  test(`${arch}: publishing verifies the user-facing artifact before uploading the channel`, async t => {
    const f = await fixture(t, { arch })
    const result = await publishRuntime(f.directory, { arch, environment: f.environment, log() {} })
    assert.equal(result.version, f.manifest.version)
    const check = f.calls.indexOf('GET /public/runtime/' + f.manifest.artifacts[0].path)
    const channel = f.calls.indexOf(`PUT /upload/linux/${arch}/latest.json`)
    assert.ok(check >= 0 && channel > check)
    await publishRuntime(f.directory, { arch, environment: f.environment, log() {} })
    assert.ok(f.files.has(`linux/${arch}/latest.json`))
  })

  for (const name of ['binary', 'license']) {
    test(`${arch}: shared WebDAV refuses a conflicting ${name} before updating the channel`, async t => {
      const f = await fixture(t, { arch, fallback: true })
      const relative = name === 'binary' ? f.manifest.artifacts[0].path : runtimeLicensePath(f.manifest.version, arch)
      const existing = Buffer.from(readFileSync(join(f.directory, relative)))
      existing[0] ^= 1
      const prefix = `release/v${f.manifest.version}/runtime/`
      f.files.set(prefix + relative, existing)
      await assert.rejects(publishRuntime(f.directory, { arch, environment: f.environment, log() {} }), /checksum mismatch/)
      assert.deepEqual(f.files.get(prefix + relative), existing)
      assert.ok(!f.calls.includes(`PUT /upload/${prefix}${runtimeChannelPath(arch)}`))
    })
  }

  test(`${arch}: a corrupt public route cannot promote a downloaded version`, async t => {
    const f = await fixture(t, { arch }); f.corrupt()
    const uploadedFiles = []
    await assert.rejects(publishRuntime(f.directory, { arch, environment: f.environment, log() {}, request: async (url, options) => {
      if (options.file) uploadedFiles.push(options.file)
      return webdavRequest(url, options)
    } }), /checksum mismatch/)
    assert.equal(f.files.has(`linux/${arch}/latest.json`), false)
    assert.ok(uploadedFiles.length > 0 && uploadedFiles.every(path => !existsSync(path)), 'failed publication removes its private snapshot')
  })

  test(`${arch}: immutable versions are not overwritten when a different file already exists`, async t => {
    const f = await fixture(t, { arch }), path = f.manifest.artifacts[0].path
    f.files.set(path, Buffer.from('previous artifact'))
    await assert.rejects(publishRuntime(f.directory, { arch, environment: f.environment, log() {} }), /checksum mismatch/)
    assert.equal(f.files.get(path).toString(), 'previous artifact')
    assert.equal(f.files.has(`linux/${arch}/latest.json`), false)
  })

  test(`${arch}: new releases share a platform directory and retain earlier versioned files`, async t => {
    const f = await fixture(t, { arch })
    await publishRuntime(f.directory, { arch, environment: f.environment, log() {} })
    const previous = Buffer.from(f.files.get(`linux/${arch}/monkeyai-runtime-26.1019.7-linux-${arch}`))
    f.next('26.1019.8')
    await publishRuntime(f.directory, { arch, environment: f.environment, log() {} })
    assert.deepEqual(f.files.get(`linux/${arch}/monkeyai-runtime-26.1019.7-linux-${arch}`), previous)
    assert.ok(f.files.has(`linux/${arch}/monkeyai-runtime-26.1019.8-linux-${arch}`))
    assert.ok(f.files.has(`linux/${arch}/LICENSES-26.1019.7.txt`))
    assert.ok(f.files.has(`linux/${arch}/LICENSES-26.1019.8.txt`))
    const envelope = JSON.parse(f.files.get(`linux/${arch}/latest.json`))
    assert.deepEqual(JSON.parse(f.files.get(`linux/${arch}/release.json`)), JSON.parse(Buffer.from(envelope.payload, 'base64')))
    assert.equal(JSON.parse(Buffer.from(envelope.payload, 'base64')).version, '26.1019.8')
  })

}

test('配置了上传根才算交付给 WebDAV，未配置时工作流仍归档 GitHub artifact', async () => {
  const { publicDownloadConfigured } = await import('./publish-runtime.mjs')
  // 专用上传根优先；没有时回落到共用的 ARTIFACTS_WEBDAV。
  assert.equal(publicDownloadConfigured({ MONKEYAI_RUNTIME_UPLOAD_URL: 'https://dav.example.test/rt/' }), true)
  assert.equal(publicDownloadConfigured({ ARTIFACTS_WEBDAV: 'https://dav.example.test/artifacts/' }), true)
  assert.equal(publicDownloadConfigured({ MONKEYAI_RUNTIME_UPLOAD_URL: 'https://dav.example.test/rt/', ARTIFACTS_WEBDAV: 'https://dav.example.test/artifacts/' }), true)
  // 空串与纯空白等同于未配置，不要把一个空格当成上传根。
  for (const environment of [{}, { ARTIFACTS_WEBDAV: '' }, { MONKEYAI_RUNTIME_UPLOAD_URL: '   ' }, { ARTIFACTS_WEBDAV: '  ', MONKEYAI_RUNTIME_UPLOAD_URL: '' }]) {
    assert.equal(publicDownloadConfigured(environment), false, JSON.stringify(environment))
  }
})

test('runtime 工作流按架构构建、验收和上传，设计与 runtime 共用一个发行文件', () => {
  const workflow = load(readFileSync(new URL('../.github/workflows/runtime.yml', import.meta.url), 'utf8'))
  const job = workflow.jobs.linux
  assert.deepEqual(job.strategy.matrix.arch, ['x64', 'arm64'])
  assert.equal(job.env.RUNTIME_ARCH, '${{ matrix.arch }}')
  const build = job.steps.find(step => step.name === 'Build single-file runtime')
  const ci = load(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'))
  const checks = ci.jobs['runtime-test']
  assert.ok(ci.jobs.check.needs.includes('runtime-test'))
  assert.deepEqual(checks.strategy.matrix.arch, ['x64', 'arm64'])
  assert.ok(checks.steps.some(step => step.run?.includes('pnpm --filter @monkeyai/design-provider typecheck')))
  assert.ok(!job.steps.some(step => step.run?.includes('node --test') || step.run?.includes('scripts/test-')))
  assert.match(build.run, /package-runtime\.mjs --arch "\$RUNTIME_ARCH"/)
  assert.match(build.run, /package-runtime\.mjs --development --arch "\$RUNTIME_ARCH"/)
  const verify = checks.steps.find(step => step.run?.includes('scripts/test-runtime-install.mjs'))
  assert.match(verify.run, /--arch "\$RUNTIME_ARCH"/)
  const publish = job.steps.find(step => step.name === 'Publish and verify public downloads')
  assert.equal(publish.id, 'publish')
  assert.equal(publish.run, 'node scripts/publish-runtime.mjs --arch "$RUNTIME_ARCH"')
  const uploads = job.steps.filter(step => step.uses?.startsWith('actions/upload-artifact@'))
  const design = checks.steps.find(step => step.run?.includes('scripts/test-cloud-design.mjs'))
  assert.match(design.run, /--arch "\$RUNTIME_ARCH"/)
  const testBuild = checks.steps.findIndex(step => step.run?.includes('package-runtime.mjs --development'))
  assert.ok(testBuild >= 0 && checks.steps.indexOf(verify) > testBuild && checks.steps.indexOf(design) > testBuild)
  assert.equal(uploads.length, 0)
  const handoff = job.steps.find(step => step.run?.includes('resource-webdav.mjs record'))
  assert.ok(job.steps.indexOf(publish) < job.steps.indexOf(handoff))
  const archive = job.steps.find(step => step.id === 'archive')
  assert.equal(archive.if, "github.ref_type == 'branch'")
  assert.ok(job.steps.indexOf(archive) < job.steps.indexOf(handoff))
})

test('CI 未配置 WebDAV 时明确失败，不回退 GitHub Artifact', t => {
  const directory = mkdtempSync(join(tmpdir(), 'runtime-publish-ci-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const output = join(directory, 'output')
  const script = fileURLToPath(new URL('./publish-runtime.mjs', import.meta.url))
  assert.throws(() => execFileSync(process.execPath, [script, '--arch', 'arm64'], { env: { GITHUB_OUTPUT: output }, stdio: 'pipe' }), /未配置 runtime 的 WebDAV/)
  assert.equal(readFileSync(output, 'utf8').trim(), 'configured=false')
})

test('共享根按触发方式选择前缀：main 进 builds/main，其余分支进 builds/manual/<slug>', async t => {
  for (const [ref, prefix] of [['main', 'builds/main'], ['feat/Design Canvas', 'builds/manual/feat-Design-Canvas']]) {
    const f = await fixture(t, { fallback: true })
    const environment = { ...f.environment, GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: ref }
    await publishRuntime(f.directory, { environment, log() {} })
    const base = `${prefix}/v${f.manifest.version}/runtime/linux/x64`
    assert.deepEqual([...f.files.keys()].sort(), [
      `${base}/LICENSES-${f.manifest.version}.txt`,
      `${base}/latest.json`,
      `${base}/monkeyai-runtime-${f.manifest.version}-linux-x64`,
      `${base}/release.json`,
    ])
    // 分支构建不得落进正式发行目录。
    assert.equal([...f.files.keys()].some(path => path.startsWith('release/')), false)
  }
})

test('设计组件与 runtime 同目录发布，重跑不覆盖、内容被改则拒绝', async t => {
  const f = await fixture(t, { fallback: true })
  const component = join(f.directory, 'monkeyai-design-linux-x64.tar.gz')
  writeFileSync(component, 'design component bytes')
  await publishRuntime(f.directory, { environment: f.environment, log() {}, design: component })
  const directory = `release/v${f.manifest.version}/runtime/linux/x64`
  // 与 monkeyai-runtime 落在同一个目录，文件名沿用构建产物原名。
  assert.equal(f.files.get(`${directory}/monkeyai-design-linux-x64.tar.gz`)?.toString(), 'design component bytes')
  assert.ok(f.files.has(`${directory}/monkeyai-runtime-${f.manifest.version}-linux-x64`))
  // 重跑幂等：同名同内容时服务端返回 412，脚本回读校验后继续。
  const before = new Map(f.files)
  await publishRuntime(f.directory, { environment: f.environment, log() {}, design: component })
  assert.deepEqual(f.files, before)
  // 同名文件已被别的字节占用时不能覆盖。
  writeFileSync(component, 'tampered component bytes')
  await assert.rejects(publishRuntime(f.directory, { environment: f.environment, log() {}, design: component }), /checksum mismatch/)
})

test('没有设计组件时发布照常成立，目录里不出现 design 文件', async t => {
  const f = await fixture(t, { fallback: true })
  await publishRuntime(f.directory, { environment: f.environment, log() {} })
  assert.equal([...f.files.keys()].some(path => path.includes('monkeyai-design-')), false)
})

/**
 * [INPUT]: 依赖已签名 runtime 产物、可选的云电脑设计组件、公开下载配置和现有 WebDAV 上传器。
 * [OUTPUT]: 按 --arch 将已签名快照与可选的设计组件上传到共享根（按触发方式分 release/、builds/main/、builds/manual/<分支>/）或专用根。重跑时核验已有程序、许可与组件的大小及 SHA-256，再更新索引。
 * [POS]: Headless 的发布步骤；专用根才承诺归档即公开可下载，失败时不推广新版本；共享根的公开发布由外部流程完成。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { readFileSync, lstatSync, mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { defaultArtifactPrefix, uploadWebdavFiles, webdavConfigured, webdavConfiguration, webdavRequest } from './artifact-webdav.mjs'
import { runtimeInstallerConfig } from './runtime-installer-config.mjs'
import { hash, verifyRuntimeArtifacts, verifyRuntimeEnvelope, runtimeArtifactPath, runtimeLicensePath, runtimeChannelPath } from './runtime-release.mjs'
import { compareVersions } from './version-format.mjs'
import { isMain } from './is-main.mjs'

async function publicDocument(url, fetch) {
  const response = await fetch(url, { redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(15000) })
  if (response.status === 404) { await response.body?.cancel(); return null }
  if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error('Public runtime channel is unavailable') }
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) { bytes += chunk.length; if (bytes > 96*1024) throw new Error('Public runtime channel is too large'); chunks.push(chunk) }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function verifyArtifactBytes(body, expected) {
  const digest = createHash('sha256')
  let size = 0
  for await (const chunk of body) {
    size += chunk.length
    if (size > expected.size) throw new Error('Runtime artifact exceeds its declared size')
    digest.update(chunk)
  }
  if (size !== expected.size || digest.digest('hex') !== expected.sha256) throw new Error('Runtime artifact checksum mismatch')
}

async function verifyPublicArtifact(url, artifact, fetch) {
  const response = await fetch(url, { redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(300_000) })
  if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error('Uploaded runtime is not downloadable from the configured public URL') }
  await verifyArtifactBytes(response.body, artifact)
}

export async function publishRuntime(directory, { arch = 'x64', design, environment = process.env, request = webdavRequest, fetchImpl = fetch, log = console.log } = {}) {
  const channel = runtimeChannelPath(arch)
  const release = runtimeInstallerConfig(environment, { required: true })
  // 专用根承诺直接对应公开的 /runtime/；共享根只作暂存，公开发布由外部流程完成。
  const uploadUrl = environment.MONKEYAI_RUNTIME_UPLOAD_URL?.trim()
  const upload = webdavConfiguration({ ...environment, ARTIFACTS_WEBDAV: uploadUrl || environment.ARTIFACTS_WEBDAV })
  const channelFile = join(directory, channel)
  if (!lstatSync(channelFile).isFile() || lstatSync(channelFile).size > 96*1024) throw new Error('Signed runtime channel is missing or invalid')
  const envelope = JSON.parse(readFileSync(channelFile, 'utf8'))
  const manifest = verifyRuntimeEnvelope(envelope, release.keys)
  if (!Number.isFinite(Date.parse(manifest.expiresAt)) || Date.parse(manifest.expiresAt) <= Date.now()) throw new Error('Runtime release has expired')
  verifyRuntimeArtifacts(directory, manifest)
  if (manifest.artifacts[0].arch !== arch) throw new Error('Runtime channel architecture mismatch')
  // 共享根与 build.yml 同一套前缀推导：tag 进 release/，main 进 builds/main/，其余分支进
  // builds/manual/<slug>/。分支上的手动发布因此不会污染正式发行目录。专用根直接映射公开
  // 的 /runtime/，不加前缀。
  const uploadPrefix = uploadUrl ? '' : `${defaultArtifactPrefix(environment)}/v${manifest.version}/runtime/`
  // 设计组件与 runtime 同目录：镜像维护者在一个目录里就能取到程序、许可和组件。版本隔离由
  // 上级 v<version> 目录负责，所以文件名沿用构建产物原名（monkeyai-design-linux-<arch>.tar.gz）。
  // 它不在签名清单里，因此只做同名同内容的回读校验，不参与频道签名。
  let component
  if (design) {
    const path = resolve(design), info = lstatSync(path)
    if (!info.isFile() || info.size < 1) throw new Error('Cloud design component is not a regular file')
    // 用 '/' 拼接：relative 之后还会被 split('/') 逐级建目录，不能出现反斜杠。
    component = { path, relative: `${dirname(runtimeArtifactPath(manifest.version, arch))}/monkeyai-design-linux-${arch}.tar.gz`, size: info.size, sha256: hash(readFileSync(path)) }
  }
  // 组包会替换平台目录；首次联网前冻结全部上传输入，网络等待期间不再读原目录。
  const snapshot = mkdtempSync(join(tmpdir(), 'monkeyai-runtime-publish-'))
  try {
    const artifact = manifest.artifacts[0]
    const releasePath = `${dirname(artifact.path)}/release.json`
    const license = runtimeLicensePath(manifest.version, arch)
    mkdirSync(join(snapshot, dirname(channel)), { recursive: true })
    for (const relative of [artifact.path, license]) {
      const source = join(directory, relative)
      if (!lstatSync(source).isFile()) throw new Error('Runtime upload source is not a regular file')
      copyFileSync(source, join(snapshot, relative))
    }
    if (component) copyFileSync(component.path, join(snapshot, component.relative))
    writeFileSync(join(snapshot, channel), JSON.stringify(envelope) + '\n', { flag: 'wx' })
    verifyRuntimeArtifacts(snapshot, manifest)
    // 使用已验签的快照，与打包步骤输出的 release.json 格式一致。
    const releaseBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n')
    writeFileSync(join(snapshot, releasePath), releaseBytes, { flag: 'wx' })
    const active = await publicDocument(new URL(channel, release.base).href, fetchImpl)
    if (active && compareVersions(verifyRuntimeEnvelope(active, release.keys).version, manifest.version) > 0) throw new Error('Refusing to replace a newer runtime release')
    const connection = { authorization: upload.authorization, insecure: upload.insecure }
    const ensure = async relative => {
      let url = upload.base
      for (const segment of relative.split('/').slice(0, -1)) {
        url = new URL(segment + '/', url).href
        const status = await request(url, { ...connection, method: 'MKCOL' })
        if (!(status >= 200 && status < 300) && status !== 405) throw new Error(`Runtime upload directory failed: HTTP ${status}`)
      }
    }
    const put = async (relative, expected) => {
      const path = join(snapshot, relative)
      if (!lstatSync(path).isFile()) throw new Error('Runtime upload source is not a regular file')
      const remotePath = uploadPrefix + relative
      await ensure(remotePath)
      const url = new URL(remotePath, upload.base).href
      const status = await request(url, { ...connection, method: 'PUT', file: path, headers: expected ? { 'If-None-Match': '*' } : {} })
      if (expected && status === 412) {
        const readStatus = await request(url, { ...connection, method: 'GET', headers: { 'Cache-Control': 'no-cache' }, verifyResponse: body => verifyArtifactBytes(body, expected) })
        if (readStatus !== 200) throw new Error(`Existing runtime artifact could not be verified: HTTP ${readStatus}`)
        return
      }
      if (!(status >= 200 && status < 300) || status === 207) throw new Error(`Runtime upload failed: HTTP ${status}`)
    }
    await put(artifact.path, artifact)
    const licenseBytes = readFileSync(join(snapshot, license))
    await put(license, { size: licenseBytes.length, sha256: hash(licenseBytes) })
    if (component) await put(component.relative, { size: component.size, sha256: component.sha256 })
    // 共享根没有公开映射，无法验证公开下载；只保证暂存快照完整。
    if (uploadUrl) {
      await verifyPublicArtifact(new URL(artifact.path, release.base).href, artifact, fetchImpl)
      if (component) await verifyPublicArtifact(new URL(component.relative, release.base).href, component, fetchImpl)
    } else log('::warning::MONKEYAI_RUNTIME_UPLOAD_URL is not configured; the runtime is only staged in the shared WebDAV without public download verification')
    await put(releasePath, uploadUrl ? undefined : { size: releaseBytes.length, sha256: hash(releaseBytes) })
    // 一个签名信封原子替换，避免正文和签名来自不同版本。
    await put(channel)
    if (uploadUrl) {
      const published = await publicDocument(new URL(channel, release.base).href, fetchImpl)
      if (JSON.stringify(published) !== JSON.stringify(envelope)) throw new Error('Public runtime channel has not updated to the uploaded release')
    }
    log(uploadUrl ? `[runtime-release] published ${new URL(artifact.path, release.base).href}` : `[runtime-release] staged ${new URL(uploadPrefix + channel, upload.base).href} for external publication`)
    return { version: manifest.version, url: new URL(artifact.path, release.base).href }
  } finally { rmSync(snapshot, { recursive: true, force: true }) }
}

/**
 * 本次发布是否已经交给 WebDAV。
 *
 * 与 `webdavConfiguration` 的取值口径一致：专用上传根（MONKEYAI_RUNTIME_UPLOAD_URL）
 * 优先，其次共用的 ARTIFACTS_WEBDAV。工作流拿这个输出决定还要不要再传 GitHub artifact，
 * 避免同一份产物存两份。
 */
export function publicDownloadConfigured(environment = process.env) {
  return Boolean(environment.MONKEYAI_RUNTIME_UPLOAD_URL?.trim()) || webdavConfigured(environment)
}

export async function archiveRuntimeBuild(directory, arch, environment = process.env, options = {}) {
  if (environment.GITHUB_REF_TYPE !== 'branch') throw new Error('开发包只能归档到分支目录')
  const config = webdavConfiguration(environment)
  const platform = dirname(runtimeChannelPath(arch))
  const manifest = JSON.parse(readFileSync(join(directory, platform, 'release.json'), 'utf8'))
  if (!/^[0-9]+[.][0-9]+[.][0-9]+$/.test(manifest.version) || manifest.artifacts?.[0]?.arch !== arch) throw new Error('开发包版本或架构不符')
  verifyRuntimeArtifacts(directory, manifest)
  const files = [runtimeArtifactPath(manifest.version, arch), runtimeLicensePath(manifest.version, arch), platform + '/SHA256SUMS.txt', platform + '/release.json'].map(relative => {
    const path = join(directory, relative)
    if (!lstatSync(path).isFile()) throw new Error('开发包归档文件无效')
    return { path, relative: relative.split('/') }
  })
  const destination = new URL(defaultArtifactPrefix(environment) + '/' + manifest.version + '/runtime/', config.base).href
  return uploadWebdavFiles(config, destination, files, options)
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: { directory: { type: 'string' }, arch: { type: 'string', default: 'x64' }, design: { type: 'string' }, 'archive-build': { type: 'boolean' } } })
  // 发布历史独立组件时可显式传 --design；单文件工作流只传 --arch。
  const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const archive = values['archive-build']
  const configured = archive ? webdavConfigured() : publicDownloadConfigured()
  const output = process.env.GITHUB_OUTPUT
  if (output) appendFileSync(output, `configured=${configured}\n`)
  if (!configured) throw new Error('未配置 runtime 的 WebDAV 上传目标')
  const directory = resolve(values.directory ?? join(project, 'dist/runtime'))
  if (archive) await archiveRuntimeBuild(directory, values.arch)
  else await publishRuntime(directory, { arch: values.arch, design: values.design })
}

/**
 * [INPUT]: 依赖已签名 runtime 产物、公开下载配置和现有 WebDAV 上传器。
 * [OUTPUT]: 从上传根创建 runtime 子目录，上传并核验用户下载地址后最后发布频道。
 * [POS]: Headless 的发布步骤；归档成功不等于下载成功，失败时不推广新版本。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import { readFileSync, lstatSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { webdavConfiguration, webdavRequest } from './artifact-webdav.mjs'
import { runtimeInstallerConfig } from './runtime-installer-config.mjs'
import { verifyRuntimeArtifacts, verifyRuntimeEnvelope } from './runtime-release.mjs'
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

async function verifyPublicArtifact(url, artifact, fetch) {
  const response = await fetch(url, { redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(300_000) })
  if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error('Uploaded runtime is not downloadable from the configured public URL') }
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of response.body) { size += chunk.length; if (size > artifact.size) throw new Error('Public runtime artifact exceeds its declared size'); hash.update(chunk) }
  if (size !== artifact.size || hash.digest('hex') !== artifact.sha256) throw new Error('Public runtime artifact checksum mismatch')
}

export async function publishRuntime(directory, { environment = process.env, request = webdavRequest, fetchImpl = fetch, log = console.log } = {}) {
  const release = runtimeInstallerConfig(environment)
  if (!release.base || !Object.keys(release.keys).length) throw new Error('Runtime download root and public signing keys are required')
  const upload = webdavConfiguration({ ...environment, ARTIFACTS_WEBDAV: environment.MONKEYAI_RUNTIME_UPLOAD_URL || environment.ARTIFACTS_WEBDAV })
  const base = environment.MONKEYAI_RUNTIME_UPLOAD_URL ? upload.base : new URL('runtime/', upload.base).href
  const channelFile = join(directory, 'channels/stable.json')
  if (!lstatSync(channelFile).isFile() || lstatSync(channelFile).size > 96*1024) throw new Error('Signed runtime channel is missing or invalid')
  const envelope = JSON.parse(readFileSync(channelFile, 'utf8'))
  const manifest = verifyRuntimeEnvelope(envelope, release.keys)
  if (!Number.isFinite(Date.parse(manifest.expiresAt)) || Date.parse(manifest.expiresAt) <= Date.now()) throw new Error('Runtime release has expired')
  verifyRuntimeArtifacts(directory, manifest)
  const active = await publicDocument(new URL('channels/stable.json', release.base).href, fetchImpl)
  if (active && compareVersions(verifyRuntimeEnvelope(active, release.keys).version, manifest.version) > 0) throw new Error('Refusing to replace a newer runtime release')
  const artifact = manifest.artifacts[0]
  const ensure = async relative => {
    const segments = [...(environment.MONKEYAI_RUNTIME_UPLOAD_URL ? [] : ['runtime']), ...relative.split('/').slice(0, -1)]
    let url = upload.base
    for (const segment of segments) {
      url = new URL(segment + '/', url).href
      const status = await request(url, { method: 'MKCOL', authorization: upload.authorization, insecure: upload.insecure })
      if (!(status >= 200 && status < 300) && status !== 405) throw new Error(`Runtime upload directory failed: HTTP ${status}`)
    }
  }
  const put = async (relative, path, immutable) => {
    if (!lstatSync(path).isFile()) throw new Error('Runtime upload source is not a regular file')
    await ensure(relative)
    const status = await request(new URL(relative, base).href, { method: 'PUT', authorization: upload.authorization, file: path, insecure: upload.insecure, headers: immutable ? { 'If-None-Match': '*' } : {} })
    if (immutable && status === 412) return
    if (!(status >= 200 && status < 300) || status === 207) throw new Error(`Runtime upload failed: HTTP ${status}`)
  }
  await put(artifact.path, join(directory, artifact.path), true)
  await put(artifact.path.replace(/monkeyai-runtime$/, 'LICENSES.txt'), join(directory, artifact.path.replace(/monkeyai-runtime$/, 'LICENSES.txt')), true)
  await verifyPublicArtifact(new URL(artifact.path, release.base).href, artifact, fetchImpl)
  // 一个签名信封原子替换，避免正文和签名来自不同版本。
  await put('channels/stable.json', channelFile, false)
  const published = await publicDocument(new URL('channels/stable.json', release.base).href, fetchImpl)
  if (JSON.stringify(published) !== JSON.stringify(envelope)) throw new Error('Public runtime channel has not updated to the uploaded release')
  log(`[runtime-release] published ${new URL(artifact.path, release.base).href}`)
  return { version: manifest.version, url: new URL(artifact.path, release.base).href }
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: { directory: { type: 'string' } } })
  const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  await publishRuntime(resolve(values.directory ?? join(project, 'dist/runtime')))
}

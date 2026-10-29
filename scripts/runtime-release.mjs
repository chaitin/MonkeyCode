/**
 * [INPUT]: 依赖发行产物、Node Ed25519、SHA-256 和显式下载根。
 * [OUTPUT]: 提供平台路径、签名索引和字节校验；完整暂存产物通过校验后替换本地待上传目录。
 * [POS]: 独立 runtime 的发行格式与本地输出边界；不修改远端历史文件，不读取业务 OAuth。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { readFileSync, statSync, lstatSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export const hash = data => createHash('sha256').update(data).digest('hex')
export const runtimeArtifactPath = version => `linux/x64/monkeyai-runtime-${version}-linux-x64`
export const runtimeLicensePath = version => `linux/x64/LICENSES-${version}.txt`
export const runtimeChannelPath = 'linux/x64/latest.json'
export const runtimeSigningKeyId = 'runtime-v1'

export function runtimeDownloadBase(base) {
  let url
  try { url = new URL(base) } catch { throw new Error('Invalid runtime download root') }
  if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash) throw new Error('Invalid runtime download root')
  url.pathname = url.pathname.replace(/\/+$/, '') + '/runtime/'
  return url.href
}

export function createRuntimeRelease({ version, runtimeRevision, engineRevision, binary, createdAt = new Date(), lifetimeDays = 90 }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid runtime release version')
  const info = lstatSync(binary)
  if (!info.isFile() || info.size < 1 || info.size > 1024 ** 3) throw new Error('Invalid runtime artifact')
  const data = readFileSync(binary)
  if (data.subarray(0, 4).toString('hex') !== '7f454c46' || data[4] !== 2 || data.readUInt16LE(18) !== 62) throw new Error('Runtime release must be Linux x64 ELF')
  return { schema: 1, version, runtimeRevision, engineRevision, createdAt: createdAt.toISOString(), expiresAt: new Date(+createdAt + lifetimeDays * 86400_000).toISOString(), artifacts: [{ os: 'linux', arch: 'x64', path: runtimeArtifactPath(version), size: info.size, sha256: hash(data) }] }
}

export function signRuntimeRelease(manifest, pem) {
  const key = createPrivateKey(pem)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Runtime release key must be Ed25519')
  const payload = Buffer.from(JSON.stringify(manifest))
  const signature = sign(null, payload, key)
  if (!verify(null, payload, createPublicKey(key), signature)) throw new Error('Runtime release signature verification failed')
  return { keyId: runtimeSigningKeyId, payload: payload.toString('base64'), signature: signature.toString('base64') }
}

export function verifyRuntimeArtifacts(directory, manifest) {
  if (manifest.schema !== 1 || !/^\d+\.\d+\.\d+$/.test(manifest.version) || !Array.isArray(manifest.artifacts) || manifest.artifacts.length !== 1 || manifest.artifacts[0].path !== runtimeArtifactPath(manifest.version)) throw new Error('Invalid runtime artifact manifest')
  for (const artifact of manifest.artifacts) {
    const path = join(directory, artifact.path)
    if (!lstatSync(path).isFile() || statSync(path).size !== artifact.size || hash(readFileSync(path)) !== artifact.sha256) throw new Error('Runtime artifact checksum mismatch')
  }
}

export function stageRuntimeRelease(staged, output, manifest) {
  if (resolve(staged) === resolve(output)) throw new Error('Runtime staging must be separate from its output')
  verifyRuntimeArtifacts(staged, manifest)
  const platform = dirname(runtimeArtifactPath(manifest.version))
  for (const file of ['release.json', runtimeLicensePath(manifest.version), join(platform, 'SHA256SUMS.txt')]) {
    const info = lstatSync(join(staged, file))
    if (!info.isFile() || info.size === 0) throw new Error('Runtime staging is incomplete')
  }
  const destination = join(output, platform)
  mkdirSync(dirname(destination), { recursive: true })
  rmSync(destination, { recursive: true, force: true })
  renameSync(join(staged, platform), destination)
  renameSync(join(staged, 'release.json'), join(output, 'release.json'))
}

export function verifyRuntimeEnvelope(envelope, keys) {
  if (!envelope || !Object.hasOwn(keys, envelope.keyId) || typeof envelope.payload !== 'string' || envelope.payload.length > 90_000 || typeof envelope.signature !== 'string') throw new Error('Untrusted runtime release signature')
  const payload = Buffer.from(envelope.payload, 'base64'), signature = Buffer.from(envelope.signature, 'base64')
  const key = createPublicKey(keys[envelope.keyId])
  if (key.asymmetricKeyType !== 'ed25519' || signature.length !== 64 || !verify(null, payload, key, signature)) throw new Error('Invalid runtime release signature')
  return JSON.parse(payload.toString('utf8'))
}

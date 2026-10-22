/**
 * [INPUT]: 依赖发行产物、Node Ed25519、SHA-256 和显式下载根。
 * [OUTPUT]: 生成固定下载路径与单文件签名清单，校验待发布的本地文件。
 * [POS]: 独立 runtime 的发行格式；上传入口复用此清单，不读取业务 OAuth。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { readFileSync, statSync, lstatSync } from 'node:fs'
import { join } from 'node:path'

export const hash = data => createHash('sha256').update(data).digest('hex')
export const runtimeArtifactPath = version => `${version}/linux/x64/monkeyai-runtime`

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

export function signRuntimeRelease(manifest, pem, keyId) {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(keyId)) throw new Error('Invalid runtime release key ID')
  const key = createPrivateKey(pem)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Runtime release key must be Ed25519')
  const payload = Buffer.from(JSON.stringify(manifest))
  const signature = sign(null, payload, key)
  if (!verify(null, payload, createPublicKey(key), signature)) throw new Error('Runtime release signature verification failed')
  return { keyId, payload: payload.toString('base64'), signature: signature.toString('base64') }
}

export function verifyRuntimeArtifacts(directory, manifest) {
  if (manifest.schema !== 1 || !/^\d+\.\d+\.\d+$/.test(manifest.version) || !Array.isArray(manifest.artifacts) || manifest.artifacts.length !== 1 || manifest.artifacts[0].path !== runtimeArtifactPath(manifest.version)) throw new Error('Invalid runtime artifact manifest')
  for (const artifact of manifest.artifacts) {
    const path = join(directory, artifact.path)
    if (!lstatSync(path).isFile() || statSync(path).size !== artifact.size || hash(readFileSync(path)) !== artifact.sha256) throw new Error('Runtime artifact checksum mismatch')
  }
}

export function verifyRuntimeEnvelope(envelope, keys) {
  if (!envelope || !Object.hasOwn(keys, envelope.keyId) || typeof envelope.payload !== 'string' || envelope.payload.length > 90_000 || typeof envelope.signature !== 'string') throw new Error('Untrusted runtime release signature')
  const payload = Buffer.from(envelope.payload, 'base64'), signature = Buffer.from(envelope.signature, 'base64')
  const key = createPublicKey(keys[envelope.keyId])
  if (key.asymmetricKeyType !== 'ed25519' || signature.length !== 64 || !verify(null, payload, key, signature)) throw new Error('Invalid runtime release signature')
  return JSON.parse(payload.toString('utf8'))
}

/**
 * [INPUT]: 依赖公开下载根和单个发行公钥的构建配置。
 * [OUTPUT]: 生成固定签名标识的 runtime 下载配置；正式打包拒绝缺少下载根或公钥，私钥始终拒绝。
 * [POS]: Electron 构建与发行预检共用的安装配置；开发模式允许配置为空。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createPublicKey } from 'node:crypto'
import { runtimeDownloadBase, runtimeSigningKeyId } from './runtime-release.mjs'

export function runtimeInstallerConfig(environment = process.env, { required = false } = {}) {
  const base = environment.MONKEYAI_UPDATE_BASE_URL?.trim() ? runtimeDownloadBase(environment.MONKEYAI_UPDATE_BASE_URL) : ''
  if (required && !base) throw new Error('MONKEYAI_UPDATE_BASE_URL is required for runtime installer downloads')
  const keys = {}, pem = environment.MONKEYAI_RUNTIME_PUBLIC_KEY
  if (!pem || typeof pem === 'string' && !pem.trim()) {
    if (required) throw new Error('MONKEYAI_RUNTIME_PUBLIC_KEY is required to build an app with runtime installer verification')
    return { base, keys }
  }
  const invalid = () => new Error('MONKEYAI_RUNTIME_PUBLIC_KEY accepts only Ed25519 public keys')
  if (typeof pem !== 'string' || !pem.trim().startsWith('-----BEGIN PUBLIC KEY-----') || pem.includes('PRIVATE KEY')) throw invalid()
  let key
  try { key = createPublicKey(pem) } catch { throw invalid() }
  if (key.asymmetricKeyType !== 'ed25519') throw invalid()
  keys[runtimeSigningKeyId] = key.export({ type: 'spki', format: 'pem' })
  return { base, keys }
}

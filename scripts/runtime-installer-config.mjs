/**
 * [INPUT]: 依赖公开下载根、发行公钥和 keyId 的构建配置。
 * [OUTPUT]: 生成 Desktop 可内嵌的 runtime 下载配置，绝不接收私钥。
 * [POS]: 两版 Electron 共用的安装入口配置；缺省为空，由界面明确报告未发布。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createPublicKey } from 'node:crypto'
import { runtimeDownloadBase } from './runtime-release.mjs'

export function runtimeInstallerConfig(environment = process.env) {
  const base = environment.MONKEYAI_UPDATE_BASE_URL?.trim() ? runtimeDownloadBase(environment.MONKEYAI_UPDATE_BASE_URL) : ''
  let keys
  try { keys = environment.MONKEYAI_RUNTIME_PUBLIC_KEYS ? JSON.parse(environment.MONKEYAI_RUNTIME_PUBLIC_KEYS) : {} }
  catch { throw new Error('Invalid runtime public key configuration') }
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) throw new Error('Invalid runtime public key configuration')
  if (environment.MONKEYAI_RUNTIME_PUBLIC_KEY) keys[environment.MONKEYAI_RUNTIME_KEY_ID || 'runtime-v1'] = environment.MONKEYAI_RUNTIME_PUBLIC_KEY
  for (const [id, pem] of Object.entries(keys)) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id) || typeof pem !== 'string' || !pem.trim().startsWith('-----BEGIN PUBLIC KEY-----') || pem.includes('PRIVATE KEY') || createPublicKey(pem).asymmetricKeyType !== 'ed25519') throw new Error('Runtime installer configuration accepts only Ed25519 public keys')
    keys[id] = createPublicKey(pem).export({ type: 'spki', format: 'pem' })
  }
  return { base, keys }
}

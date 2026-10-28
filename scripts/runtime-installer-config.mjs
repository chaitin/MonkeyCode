/**
 * [INPUT]: 依赖公开下载根和单个发行公钥的构建配置。
 * [OUTPUT]: 生成固定签名标识的 runtime 下载配置，绝不接收私钥。
 * [POS]: 两版 Electron 共用的安装入口配置；缺省为空，由界面明确报告未发布。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createPublicKey } from 'node:crypto'
import { runtimeDownloadBase, runtimeSigningKeyId } from './runtime-release.mjs'

export function runtimeInstallerConfig(environment = process.env) {
  const base = environment.MONKEYAI_UPDATE_BASE_URL?.trim() ? runtimeDownloadBase(environment.MONKEYAI_UPDATE_BASE_URL) : ''
  const keys = {}, pem = environment.MONKEYAI_RUNTIME_PUBLIC_KEY
  if (pem) {
    if (typeof pem !== 'string' || !pem.trim().startsWith('-----BEGIN PUBLIC KEY-----') || pem.includes('PRIVATE KEY')) throw new Error('Runtime installer configuration accepts only Ed25519 public keys')
    const key = createPublicKey(pem)
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('Runtime installer configuration accepts only Ed25519 public keys')
    keys[runtimeSigningKeyId] = key.export({ type: 'spki', format: 'pem' })
  }
  return { base, keys }
}

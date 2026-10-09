/**
 * [INPUT]: 依赖 Apple 公证配置、签名证书入口与 Node 私钥解析。
 * [OUTPUT]: 提供 withNotarizationEnvironment，校验配置并隔离临时私钥。
 * [POS]: 发行预检与打包共用的公证边界；结束时删除临时密钥文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createPrivateKey } from 'node:crypto'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export async function withNotarizationEnvironment(run, source = process.env, temporaryRoot = source.RUNNER_TEMP || tmpdir()) {
  const env = { ...source }
  delete env.APPLE_API_KEY_P8
  const key = source.APPLE_API_KEY_P8?.trim()
  const keyId = source.APPLE_API_KEY_ID?.trim()
  const issuer = source.APPLE_API_ISSUER?.trim()
  if (!key && !keyId && !issuer) {
    const legacy = [source.APPLE_ID, source.APPLE_APP_SPECIFIC_PASSWORD, source.APPLE_TEAM_ID].map(value => Boolean(value?.trim()))
    if (legacy.some(Boolean) && !legacy.every(Boolean)) throw new Error('邮箱公证需要同时配置 APPLE_ID、APPLE_APP_SPECIFIC_PASSWORD 和 APPLE_TEAM_ID。')
    return run(env)
  }
  if (!key || !keyId || !issuer) throw new Error('API Key 公证需要同时配置 APPLE_API_KEY_P8、APPLE_API_KEY_ID 和 APPLE_API_ISSUER。')
  if (!/^[A-Z0-9]{10}$/.test(keyId)) throw new Error('APPLE_API_KEY_ID 应为 Apple 提供的 10 位大写字母或数字。')
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(issuer)) throw new Error('APPLE_API_ISSUER 应为团队密钥页面上的 Issuer ID（UUID）。')
  let validKey = false
  try {
    const parsed = createPrivateKey(key)
    validKey = key.startsWith('-----BEGIN PRIVATE KEY-----') && parsed.asymmetricKeyType === 'ec' && parsed.asymmetricKeyDetails?.namedCurve === 'prime256v1'
  } catch {}
  if (!validKey) throw new Error('APPLE_API_KEY_P8 应为 App Store Connect 下载的 .p8 文件完整内容，包含 BEGIN/END PRIVATE KEY 两行。')
  if (!env.CSC_LINK?.trim()) throw new Error('API Key 用于公证；CI 签名仍需配置 MAC_CSC_LINK 证书。')

  const directory = mkdtempSync(join(resolve(temporaryRoot), 'monkeyai-notarization-'))
  try {
    chmodSync(directory, 0o700)
    const file = join(directory, 'AuthKey.p8')
    writeFileSync(file, key + '\n', { mode: 0o600, flag: 'wx' })
    env.APPLE_API_KEY = file
    env.APPLE_API_KEY_ID = keyId
    env.APPLE_API_ISSUER = issuer
    // electron-builder prefers Apple ID credentials; clear them when a team API key is selected.
    delete env.APPLE_ID
    delete env.APPLE_APP_SPECIFIC_PASSWORD
    return await run(env)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

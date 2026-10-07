import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { GatewayKey } from '@monkeyai/protocol'
import { open, seal } from '../crypto.ts'
import { readJson, writeJson } from '../store/files.ts'
import { discoverEndpoints, isTokenSet, OAuthError, refreshTokens, revokeToken, type OAuthEndpoints, type TokenSet } from './oauth.ts'

// 身份归 runtime（docs/RUNTIME-ARCHITECTURE.md 第 7 节）：OAuth token 与网关调用密钥由 runtime 保管、续期、撤销。
// 凭据文件 <profile>/credentials.enc.json 用数据密钥封装（AES-256-GCM，与 mcp.enc.json 同一个信封）；宿主只在启动时交来数据密钥，
// 刚登录时再把 token 一起交来。凭据记着属于哪台服务器，和当前服务器不一致的一律不用，免得把 token 发给别的主机。

export const CREDENTIALS_FILE = 'credentials.enc.json'
/** access token 到期前多久换新 */
const REFRESH_BEFORE_MS = 5 * 60_000
/** 续期失败时，旧 access token 至少还剩这么久才继续用 */
const STALE_GRACE_MS = 30_000

export interface StoredCredentials {
  server: string
  tokens?: TokenSet
  gatewayKey?: GatewayKey
}

/** 宿主交来的凭据：刚登录拿到的 token，或旧版本存在宿主那边、还没交给 runtime 的 */
export interface CredentialHandoff {
  server: string
  tokens?: TokenSet
  gatewayKey?: GatewayKey
}

export function isCredentialHandoff(value: unknown): value is CredentialHandoff {
  const handoff = value as Partial<CredentialHandoff> | null
  if (typeof handoff?.server !== 'string' || !handoff.server) return false
  if (handoff.tokens !== undefined && !isTokenSet(handoff.tokens)) return false
  return handoff.gatewayKey === undefined || (typeof handoff.gatewayKey?.id === 'string' && typeof handoff.gatewayKey.api_key === 'string')
}

export interface IdentityOptions {
  profileDir: string
  dataKey: Buffer
  serverUrl: string | null
  log(line: string): void
  /** 密钥只在内存里（stdio 没给 MONKEYAI_DATA_KEY）：不读也不写凭据文件 */
  ephemeral?: boolean
  /** stdio 用环境变量给的固定 access token，不续期 */
  accessToken?: string
}

export class Identity {
  private readonly o: IdentityOptions
  private readonly file: string
  private state: StoredCredentials | null
  private endpoints: Promise<OAuthEndpoints> | null = null
  private refreshing: Promise<string | null> | null = null

  constructor(options: IdentityOptions) {
    this.o = options
    this.file = join(options.profileDir, CREDENTIALS_FILE)
    this.state = options.ephemeral ? null : this.read()
    if (this.state && this.state.server !== options.serverUrl) options.log('stored credentials belong to another server; ignoring them')
  }

  /** 并入宿主交来的凭据；同一台服务器上已有的网关密钥保留 */
  adopt(handoff: CredentialHandoff): void {
    const previous = this.state?.server === handoff.server ? this.state : null
    const tokens = handoff.tokens ?? previous?.tokens
    const gatewayKey = handoff.gatewayKey ?? previous?.gatewayKey
    this.save({ server: handoff.server, ...(tokens ? { tokens } : {}), ...(gatewayKey ? { gatewayKey } : {}) })
  }

  /** 当前可用的 access token：快到期就先换新。拿不到返回 null，调用方提示重新登录 */
  accessToken(): Promise<string | null> {
    if (this.o.accessToken) return Promise.resolve(this.o.accessToken)
    this.refreshing ??= this.fresh().finally(() => { this.refreshing = null })
    return this.refreshing
  }

  readonly keys = {
    get: (): GatewayKey | null => this.current()?.gatewayKey ?? null,
    set: async (key: GatewayKey | null): Promise<void> => {
      const server = this.o.serverUrl
      if (!server) return
      const { gatewayKey: _previous, ...rest } = this.current() ?? { server }
      this.save({ ...rest, ...(key ? { gatewayKey: key } : {}) })
      if (key && this.o.ephemeral) this.o.log('gateway credential created but not persisted: set MONKEYAI_DATA_KEY to keep it across restarts')
    },
  }

  /** 删掉本地凭据，再去服务端撤销 token；网关密钥要在这之前由 ConfigSync.revokeKey 撤销（它还需要 access token） */
  async logout(): Promise<void> {
    const tokens = this.current()?.tokens
    this.save(null)
    const server = this.o.serverUrl
    if (!tokens || !server) return
    const endpoints = await discoverEndpoints(server)
    await Promise.all([revokeToken(endpoints, tokens.refreshToken), revokeToken(endpoints, tokens.accessToken)])
  }

  private current(): StoredCredentials | null {
    return this.state && this.state.server === this.o.serverUrl ? this.state : null
  }

  private async fresh(): Promise<string | null> {
    const server = this.o.serverUrl
    const tokens = this.current()?.tokens
    if (!server || !tokens) return null
    const left = Date.parse(tokens.expiresAt) - Date.now()
    if (left > REFRESH_BEFORE_MS) return tokens.accessToken
    let renewed: TokenSet
    try {
      this.endpoints ??= discoverEndpoints(server)
      renewed = await refreshTokens(await this.endpoints, tokens.refreshToken)
    } catch (error) {
      const code = error instanceof OAuthError ? error.code : 'network_error'
      this.o.log(`access token refresh failed: ${code}`)
      // refresh token 已失效，再试也没用：丢掉 token，等用户重新登录
      if (code === 'invalid_grant' && this.current()?.tokens === tokens) {
        const { tokens: _dead, ...rest } = this.current()!
        this.save(rest)
        return null
      }
      return Date.parse(tokens.expiresAt) - Date.now() > STALE_GRACE_MS ? tokens.accessToken : null
    }
    // 续期期间退出了登录：不把新 token 写回去
    const latest = this.current()
    if (latest?.tokens !== tokens) return latest?.tokens?.accessToken ?? null
    this.save({ ...latest, tokens: renewed })
    return renewed.accessToken
  }

  private read(): StoredCredentials | null {
    try {
      const stored = readJson<{ version?: number; nonce?: string; ciphertext?: string }>(this.file)
      if (!stored) return null
      if (stored.version !== 1 || typeof stored.nonce !== 'string' || typeof stored.ciphertext !== 'string') throw new Error('unsupported format')
      const value = JSON.parse(open(this.o.dataKey, { nonce: Buffer.from(stored.nonce, 'base64'), ciphertext: Buffer.from(stored.ciphertext, 'base64') })) as StoredCredentials
      if (typeof value?.server !== 'string') throw new Error('unsupported format')
      return { server: value.server, ...(isTokenSet(value.tokens) ? { tokens: value.tokens } : {}), ...(value.gatewayKey ? { gatewayKey: value.gatewayKey } : {}) }
    } catch (error) {
      // 解不开（数据密钥换过）或损坏：当作没有凭据，下次保存时覆盖
      this.o.log(`credentials unreadable: ${error instanceof Error && error.message === 'unsupported format' ? 'unsupported format' : 'cannot decrypt'}`)
      return null
    }
  }

  private save(value: StoredCredentials | null): void {
    this.state = value
    if (this.o.ephemeral) return
    if (!value) { rmSync(this.file, { force: true }); return }
    const sealed = seal(this.o.dataKey, JSON.stringify(value))
    writeJson(this.file, { version: 1, nonce: sealed.nonce.toString('base64'), ciphertext: sealed.ciphertext.toString('base64') })
  }
}

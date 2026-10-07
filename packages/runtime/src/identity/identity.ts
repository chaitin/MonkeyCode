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

  /**
   * 并入宿主交来的凭据；同一台服务器上已有的网关密钥保留。
   * 两套 token 都在时留到期晚的那套：真正的新登录总是更晚到期，而宿主在 ready 之前崩溃后重交的旧副本不能顶掉这边已经续期过的
   */
  adopt(handoff: CredentialHandoff): void {
    const previous = this.state?.server === handoff.server ? this.state : null
    const tokens = newer(handoff.tokens, previous?.tokens)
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
    await revokeTokens(await this.endpointsOf(server), tokens)
  }

  /** 端点只缓存服务器明确答复过的；网络不通时退回的约定路径下次再问 */
  private async endpointsOf(server: string): Promise<OAuthEndpoints> {
    if (this.endpoints) return this.endpoints
    const found = await discoverEndpoints(server)
    if (found.settled) this.endpoints = Promise.resolve(found)
    return found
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
    let endpoints: OAuthEndpoints | undefined
    try {
      endpoints = await this.endpointsOf(server)
      renewed = await refreshTokens(endpoints, tokens.refreshToken)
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
    // 续期期间退出了登录（或换了新登录）：新 token 不写回去，也不能留在服务端
    const latest = this.current()
    if (latest?.tokens !== tokens) {
      void revokeTokens(endpoints, renewed)
      return latest?.tokens?.accessToken ?? null
    }
    this.save({ ...latest, tokens: renewed })
    return renewed.accessToken
  }

  private read(): StoredCredentials | null {
    try {
      return readCredentials(this.file, this.o.dataKey)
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

/** 读凭据文件；没有返回 null，格式不对或解不开抛错 */
function readCredentials(file: string, dataKey: Buffer): StoredCredentials | null {
  const stored = readJson<{ version?: number; nonce?: string; ciphertext?: string }>(file)
  if (!stored) return null
  if (stored.version !== 1 || typeof stored.nonce !== 'string' || typeof stored.ciphertext !== 'string') throw new Error('unsupported format')
  const value = JSON.parse(open(dataKey, { nonce: Buffer.from(stored.nonce, 'base64'), ciphertext: Buffer.from(stored.ciphertext, 'base64') })) as StoredCredentials
  if (typeof value?.server !== 'string') throw new Error('unsupported format')
  return { server: value.server, ...(isTokenSet(value.tokens) ? { tokens: value.tokens } : {}), ...(value.gatewayKey ? { gatewayKey: value.gatewayKey } : {}) }
}

function newer(a: TokenSet | undefined, b: TokenSet | undefined): TokenSet | undefined {
  if (!a || !b) return a ?? b
  return Date.parse(b.expiresAt) > Date.parse(a.expiresAt) ? b : a
}

async function revokeTokens(endpoints: OAuthEndpoints | undefined, tokens: TokenSet): Promise<void> {
  if (!endpoints) return
  await Promise.all([revokeToken(endpoints, tokens.refreshToken), revokeToken(endpoints, tokens.accessToken)])
}

/**
 * 宿主在 runtime 没法应答退出登录时（还没起来、崩溃退避中、超时）自己撤销 runtime 保管的凭据：
 * 先用 access token 删这台设备的网关密钥，再撤销两个 token，最后删文件。顺序和 runtime 自己退出登录时一样。
 * 文件解不开或没有就只删文件；撤销请求失败不抛，本地退出不能被它挡住
 */
export async function revokeStoredCredentials(options: { profileDir: string; dataKey: Buffer; log(line: string): void }): Promise<void> {
  const file = join(options.profileDir, CREDENTIALS_FILE)
  let stored: StoredCredentials | null = null
  try { stored = readCredentials(file, options.dataKey) }
  catch { options.log('stored credentials unreadable; deleting them without revocation') }
  rmSync(file, { force: true })
  if (!stored?.tokens) return
  const { server, tokens, gatewayKey } = stored
  if (gatewayKey) {
    try {
      await fetch(`${server.replace(/\/+$/, '')}/api/v1/api-keys/${encodeURIComponent(gatewayKey.id)}`, { method: 'DELETE', headers: { authorization: `Bearer ${tokens.accessToken}` }, signal: AbortSignal.timeout(15_000) })
    } catch {
      options.log('gateway key revocation failed; it expires on its own')
    }
  }
  await revokeTokens(await discoverEndpoints(server), tokens)
}

/**
 * [INPUT]: 依赖进程环境与 node:crypto。
 * [OUTPUT]: 提供非生产环境的 respub 直连调试配置，以及 HS256 短期 token 的本地签发。
 * [POS]: 设计资源的调试入口；生产构建由宿主禁止，绝不内置 secret。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHmac } from 'node:crypto'

const TOKEN_TTL_SECONDS = 600
const DEFAULT_INSTANCE_ID = 'debug-instance'
const DEFAULT_CLIENT_ID = 'debug-desktop'

/**
 * 内置的云端设计资源 base。客户端默认直接用它，不依赖服务端 config 下发的 respub 地址；
 * 只有探测失败才回退到服务端快照。debug 环境变量可覆盖，便于联调其它部署。
 */
export { DEFAULT_DESIGN_RESPUB_BASE_URL as DEFAULT_RESPUB_BASE_URL, DEFAULT_DESIGN_OHMYINSPIRE_BASE_URL as DEFAULT_OHMYINSPIRE_BASE_URL } from '@monkeyai/protocol'

export interface DesignDebugConfig {
  /** 完整 base，已归一化掉尾斜杠 */
  baseUrl: string
  jwtSecret: string
  instanceId: string
  clientId: string
}

export interface DesignDebugOptions {
  /** 宿主判定当前不是生产构建；false 时环境变量一律忽略 */
  allowed: boolean
  env?: NodeJS.ProcessEnv
  now?: () => number
}

/**
 * 读取调试配置：只有同时设置 base 与 secret 才生效。
 * 生产构建、或 NODE_ENV=production 时直接返回 null，不读取、不缓存 secret。
 */
export function readDesignDebugConfig(options: DesignDebugOptions): DesignDebugConfig | null {
  if (!options.allowed) return null
  const env = options.env ?? process.env
  if (env.NODE_ENV === 'production') return null
  const rawBase = env.MONKEYAI_DESIGN_RESPUB_BASEURL ?? env.MONKEYAI_DESIGN_RESPUB_URL
  const secret = env.MONKEYAI_DESIGN_RESPUB_JWT_SECRET
  if (!rawBase) return null
  if (!secret) throw new Error('MONKEYAI_DESIGN_RESPUB_JWT_SECRET is required when the debug respub base URL is set')
  return {
    baseUrl: normalizeDebugBase(rawBase),
    jwtSecret: secret,
    instanceId: env.MONKEYAI_DESIGN_RESPUB_INSTANCE_ID?.trim() || DEFAULT_INSTANCE_ID,
    clientId: env.MONKEYAI_DESIGN_RESPUB_CLIENT_ID?.trim() || DEFAULT_CLIENT_ID,
  }
}

/** 完整 base：绝对 http(s) URL、非空 path、无 userinfo/query/fragment；尾斜杠只做归一化。 */
export function normalizeDebugBase(raw: string): string {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    throw new Error('MONKEYAI_DESIGN_RESPUB_BASEURL must be an absolute http(s) URL')
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password || parsed.search || parsed.hash || !parsed.pathname || parsed.pathname === '/') {
    throw new Error('MONKEYAI_DESIGN_RESPUB_BASEURL must be an absolute http(s) URL with a path and no credentials, query or fragment')
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '')
}

export interface SignedRespubToken {
  token: string
  expires_at: string
}

/** 本地签发 respub HS256 token：iss=monkeyai、aud=respub-design，有效期 10 分钟。 */
export function signRespubToken(config: DesignDebugConfig, now: number = Date.now()): SignedRespubToken {
  const issuedAt = Math.floor(now / 1000)
  const expiresAt = issuedAt + TOKEN_TTL_SECONDS
  const header = { alg: 'HS256', typ: 'JWT' }
  const payload = {
    iss: 'monkeyai',
    aud: 'respub-design',
    instance_id: config.instanceId,
    client_id: config.clientId,
    iat: issuedAt,
    exp: expiresAt,
  }
  const unsigned = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`
  const signature = createHmac('sha256', config.jwtSecret).update(unsigned).digest('base64url')
  return { token: `${unsigned}.${signature}`, expires_at: new Date(expiresAt * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z') }
}

function base64url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url')
}

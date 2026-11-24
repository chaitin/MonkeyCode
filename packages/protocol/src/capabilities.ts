/**
 * [INPUT]: 依赖字符串校验和能力会话约定。
 * [OUTPUT]: 定义、校验并导出能力清单及 Schema，包含远程逐工具策略与内部写入服务约束。
 * [POS]: 能力提供方与 runtime 的共享契约；远程读取不授予能力进程身份。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 能力协议（docs/RUNTIME-ARCHITECTURE.md 第 4 节）：能力就是一组 MCP 服务加一份清单。
// 能力进程以 ACP 客户端身份连 runtime 注册清单；runtime 按清单把能力装进会话，并在会话状态变化时请求能力进程。

import { codePointLength } from './text.ts'
import { parseRemoteCapabilityPolicy, REMOTE_CAPABILITY_POLICY_SCHEMA, type RemoteCapabilityPolicy } from './capability-policy.ts'

/** 按会话装进引擎的服务带上这个头，能力进程据此知道请求属于哪个会话 */
export const CAPABILITY_SESSION_HEADER = 'X-MonkeyAI-Session-ID'

export interface CapabilityMcpServer {
  /** 引擎配置里的服务名，也是 /cap/<name>/mcp 的路径段 */
  name: string
  /** 只接受本机 http 地址 */
  url: string
  headers?: Record<string, string>
  /** 是否注入引擎配置；界面专用的服务为 false */
  agent?: boolean
  /** 服务的全部工具均只读，允许经远程入口访问；不能与 agent 同时为 true。 */
  remote_read?: boolean
  remote?: RemoteCapabilityPolicy
  tools: string[]
}

export interface CapabilityRule {
  id: string
  /** 支持 ${cwd}、${sessionId}、${capability.<字段>} 插值 */
  path: string
}

export interface CapabilityProfile {
  /** 会话没有显式选专家时用这个专家 */
  expert?: string
  rules?: CapabilityRule[]
  /** 要装的服务及各自的工具白名单（省略 whitelist 即该服务的全部工具，不能是空数组）；省略时装上所有 agent 服务 */
  mcp?: Record<string, { whitelist?: string[] }>
  preload_tools?: string[]
  builtin_tools?: { whitelist?: string[] }
  /** 按会话负载里的字段追加预加载工具 */
  variants?: { when: Record<string, string | number | boolean>; preload_tools?: string[] }[]
  /** 会话里别的 MCP 服务若开放了 match 里的全部工具，就只留 whitelist（例如设计会话收窄 OhMyDesign 连接器） */
  restrict_servers?: { match: string[]; whitelist: string[] }[]
}

export interface CapabilityManifest {
  schema_version: 1
  kind: 'capability'
  id: string
  version: string
  provides: {
    mcp?: CapabilityMcpServer[]
    experts?: { id: string; path: string }[]
  }
  requires?: { capabilities?: string[] }
  /** 会话状态变化时是否收 _monkeyai/capability/session */
  lifecycle?: boolean
  session?: {
    /** 装进每个会话；否则只装进 _meta.capabilities 点名的会话 */
    auto?: boolean
    profiles?: Record<string, CapabilityProfile>
  }
}

/**
 * creating：新会话在引擎建会话之前，只发给点名它的能力；能力在这里准备自己的文件，应答可以补充负载（CapabilityCreateResponse）。
 * preparing：引擎采用新配置之前，只收窄不放宽；active：引擎采用之后；stopped / resumed：本轮被取消、下一轮开始；
 * closed：会话关闭；released：会话删除。
 */
export type CapabilityPhase = 'input' | 'creating' | 'preparing' | 'active' | 'stopped' | 'resumed' | 'closed' | 'released'

/** creating 的应答：并进会话负载（浅合并），之后的规则插值、生命周期请求与 session/list 都用合并后的 */
export interface CapabilityCreateResponse {
  payload?: Record<string, unknown>
}

export interface CapabilityServerAccess {
  enabled: boolean
  tools: string[]
}

export interface CapabilitySessionRequest {
  capability: string
  selection?: { nodeIds: string[]; focusedNodeId?: string }
  sessionId: string
  cwd: string
  phase: CapabilityPhase
  mode: string
  model: { supportsImages: boolean }
  stopped: boolean
  /** 本能力装进这个会话的服务各自是否启用、开放哪些工具 */
  servers: Record<string, CapabilityServerAccess>
  /** session/new 时 _meta.capabilities 里给这个能力的负载 */
  payload?: Record<string, unknown>
}

/** 引擎重启：能力作废旧凭据并重新注册，应答后 runtime 才按新清单装配会话 */
export interface CapabilityResetRequest {
  capability: string
}

export interface CapabilityStatus {
  /** 注册表公开的逐服务远程工具，旧 runtime 省略。 */
  remoteTools?: Record<string, string[]>
  id: string
  version: string
  servers: string[]
  /** degraded：依赖的能力不在线 */
  state: 'ready' | 'degraded'
  missing?: string[]
  /** 此刻是否真能装进会话；不能时给出原因（见 CapabilityAvailability） */
  available?: boolean
  reason?: string
}

export interface CapabilitiesSnapshot {
  revision: number
  capabilities: CapabilityStatus[]
}

/** 设置页与会话资源快照里每项能力是否真的生效 */
export interface CapabilityAvailability {
  available: boolean
  /** capability_unavailable、engine_not_started、mcp_name_conflict、capability_unresponsive */
  reason?: string
  /** 引擎可见的服务名 */
  servers: string[]
  /** 装进每个会话；否则只在点名它的会话里 */
  auto: boolean
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const TOOL = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/
const PRELOAD = /^[A-Za-z0-9_.-]{1,256}$/
const HEADER = /^[A-Za-z0-9-]{1,64}$/
const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/])/
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

class ManifestError extends Error {
  readonly reason: string
  constructor(reason: string) {
    super(reason)
    this.reason = reason
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function strings(value: unknown, pattern: RegExp, reason: string, max = 512, min = 0): string[] {
  if (!Array.isArray(value) || value.length > max || value.length < min || value.some(item => typeof item !== 'string' || !pattern.test(item))) throw new ManifestError(reason)
  return [...value] as string[]
}

/** 工具白名单不能是空数组：引擎把空白名单当作"不限制"，和字面意思相反 */
const whitelist = (value: unknown, max = 512) => strings(value, TOOL, 'invalid_capability_profile', max, 1)

function profile(value: unknown, servers: Map<string, CapabilityMcpServer>): CapabilityProfile {
  if (!isRecord(value)) throw new ManifestError('invalid_capability_profile')
  const out: CapabilityProfile = {}
  if (value.expert !== undefined) {
    if (typeof value.expert !== 'string' || !value.expert) throw new ManifestError('invalid_capability_profile')
    out.expert = value.expert
  }
  if (value.rules !== undefined) {
    if (!Array.isArray(value.rules) || value.rules.length > 32) throw new ManifestError('invalid_capability_profile')
    out.rules = value.rules.map(rule => {
      if (!isRecord(rule) || typeof rule.id !== 'string' || !NAME.test(rule.id) || typeof rule.path !== 'string' || !rule.path || codePointLength(rule.path) > 4096) throw new ManifestError('invalid_capability_rule')
      return { id: rule.id, path: rule.path }
    })
  }
  if (value.mcp !== undefined) {
    if (!isRecord(value.mcp)) throw new ManifestError('invalid_capability_profile')
    out.mcp = {}
    for (const [name, entry] of Object.entries(value.mcp)) {
      const server = servers.get(name)
      if (!server || !server.agent || !isRecord(entry)) throw new ManifestError('invalid_capability_profile')
      const allowed = entry.whitelist === undefined ? undefined : whitelist(entry.whitelist)
      if (allowed?.some(tool => !server.tools.includes(tool))) throw new ManifestError('invalid_capability_profile')
      out.mcp[name] = allowed ? { whitelist: allowed } : {}
    }
  }
  if (value.preload_tools !== undefined) out.preload_tools = strings(value.preload_tools, PRELOAD, 'invalid_capability_profile', 128)
  if (value.builtin_tools !== undefined) {
    if (!isRecord(value.builtin_tools)) throw new ManifestError('invalid_capability_profile')
    out.builtin_tools = value.builtin_tools.whitelist === undefined ? {} : { whitelist: whitelist(value.builtin_tools.whitelist) }
  }
  if (value.restrict_servers !== undefined) {
    if (!Array.isArray(value.restrict_servers) || value.restrict_servers.length > 8) throw new ManifestError('invalid_capability_profile')
    out.restrict_servers = value.restrict_servers.map(rule => {
      if (!isRecord(rule)) throw new ManifestError('invalid_capability_profile')
      return { match: strings(rule.match, TOOL, 'invalid_capability_profile', 32, 1), whitelist: whitelist(rule.whitelist, 128) }
    })
  }
  if (value.variants !== undefined) {
    if (!Array.isArray(value.variants) || value.variants.length > 16) throw new ManifestError('invalid_capability_profile')
    out.variants = value.variants.map(variant => {
      if (!isRecord(variant) || !isRecord(variant.when) || Object.values(variant.when).some(v => !['string', 'number', 'boolean'].includes(typeof v))) throw new ManifestError('invalid_capability_profile')
      return { when: { ...variant.when } as Record<string, string | number | boolean>, ...(variant.preload_tools === undefined ? {} : { preload_tools: strings(variant.preload_tools, PRELOAD, 'invalid_capability_profile', 128) }) }
    })
  }
  return out
}

/** 校验并规范化一份清单；不合法时抛出带 reason 的错误，reason 形如 invalid_capability_* */
export function parseCapabilityManifest(value: unknown): CapabilityManifest {
  if (!isRecord(value) || value.schema_version !== 1 || value.kind !== 'capability') throw new ManifestError('invalid_capability_manifest')
  if (typeof value.id !== 'string' || !NAME.test(value.id)) throw new ManifestError('invalid_capability_id')
  if (typeof value.version !== 'string' || !value.version || codePointLength(value.version) > 64) throw new ManifestError('invalid_capability_version')
  if (!isRecord(value.provides)) throw new ManifestError('invalid_capability_manifest')
  const servers = new Map<string, CapabilityMcpServer>()
  if (value.provides.mcp !== undefined && !(Array.isArray(value.provides.mcp) && value.provides.mcp.length <= 16)) throw new ManifestError('invalid_capability_server')
  for (const item of (value.provides.mcp ?? []) as unknown[]) {
    if (!isRecord(item) || typeof item.name !== 'string' || !NAME.test(item.name) || servers.has(item.name)) throw new ManifestError('invalid_capability_server')
    let url: URL
    try { url = new URL(String(item.url)) } catch { throw new ManifestError('invalid_capability_server') }
    if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname) || url.username || url.password) throw new ManifestError('invalid_capability_server')
    let headers: Record<string, string> | undefined
    if (item.headers !== undefined) {
      if (!isRecord(item.headers) || Object.keys(item.headers).length > 16) throw new ManifestError('invalid_capability_server')
      headers = {}
      for (const [key, header] of Object.entries(item.headers)) {
        if (!HEADER.test(key) || typeof header !== 'string' || codePointLength(header) > 4096 || /[\r\n]/.test(header)) throw new ManifestError('invalid_capability_server')
        headers[key] = header
      }
    }
    if (item.agent !== undefined && typeof item.agent !== 'boolean') throw new ManifestError('invalid_capability_server')
    if (item.remote_read !== undefined && (typeof item.remote_read !== 'boolean' || item.remote_read && item.agent === true)) throw new ManifestError('invalid_capability_server')
    const remote = item.remote === undefined ? undefined : parseRemoteCapabilityPolicy(item.remote, strings(item.tools, TOOL, 'invalid_capability_server'))
    if (remote && (item.agent === true || item.remote_read === true)) throw new ManifestError('invalid_capability_policy')
    servers.set(item.name, { name: item.name, url: url.href, ...(headers ? { headers } : {}), agent: item.agent === true, ...(remote ? { remote } : {}), ...(item.remote_read ? { remote_read: true } : {}), tools: strings(item.tools, TOOL, 'invalid_capability_server') })
  }
  for (const server of servers.values()) {
    const command = server.remote?.operationServer ? servers.get(server.remote.operationServer) : undefined
    if (server.remote?.operationServer && (!command || command.agent || command.remote || command.remote_read || command === server || Object.entries(server.remote.tools).some(([name, policy]) => policy.mode === 'operation' && !command.tools.includes(name)))) throw new ManifestError('invalid_capability_policy')
  }
  const experts = value.provides.experts === undefined ? undefined : Array.isArray(value.provides.experts) && value.provides.experts.length <= 8
    ? value.provides.experts.map(expert => {
      // 本机目录的绝对路径：runtime 从这里读专家包
      if (!isRecord(expert) || typeof expert.id !== 'string' || !NAME.test(expert.id) || typeof expert.path !== 'string' || codePointLength(expert.path) > 4096 || !ABSOLUTE_PATH.test(expert.path)) throw new ManifestError('invalid_capability_expert')
      return { id: expert.id, path: expert.path }
    })
    : (() => { throw new ManifestError('invalid_capability_expert') })()
  let requires: CapabilityManifest['requires']
  if (value.requires !== undefined) {
    if (!isRecord(value.requires)) throw new ManifestError('invalid_capability_manifest')
    requires = value.requires.capabilities === undefined ? {} : { capabilities: strings(value.requires.capabilities, NAME, 'invalid_capability_manifest', 16) }
  }
  if (value.lifecycle !== undefined && typeof value.lifecycle !== 'boolean') throw new ManifestError('invalid_capability_manifest')
  let session: CapabilityManifest['session']
  if (value.session !== undefined) {
    if (!isRecord(value.session) || value.session.auto !== undefined && typeof value.session.auto !== 'boolean') throw new ManifestError('invalid_capability_manifest')
    let profiles: Record<string, CapabilityProfile> | undefined
    if (value.session.profiles !== undefined) {
      if (!isRecord(value.session.profiles) || Object.keys(value.session.profiles).length > 16) throw new ManifestError('invalid_capability_profile')
      profiles = {}
      for (const [name, entry] of Object.entries(value.session.profiles)) {
        if (!NAME.test(name)) throw new ManifestError('invalid_capability_profile')
        profiles[name] = profile(entry, servers)
      }
    }
    session = { auto: value.session.auto === true, ...(profiles ? { profiles } : {}) }
  }
  return {
    schema_version: 1,
    kind: 'capability',
    id: value.id,
    version: value.version,
    provides: { ...(servers.size ? { mcp: [...servers.values()] } : {}), ...(experts ? { experts } : {}) },
    ...(requires ? { requires } : {}),
    ...(value.lifecycle === true ? { lifecycle: true } : {}),
    ...(session ? { session } : {}),
  }
}

export function isManifestError(error: unknown): error is { reason: string } {
  return error instanceof ManifestError || typeof error === 'object' && error !== null && 'reason' in error && error.reason === 'invalid_capability_policy'
}

const names = { type: 'string', pattern: NAME.source } as const
const tools = (maxItems: number) => ({ type: 'array', maxItems, items: { type: 'string', pattern: TOOL.source } }) as const
const toolWhitelist = (maxItems: number) => ({ ...tools(maxItems), minItems: 1 }) as const
const preloads = { type: 'array', maxItems: 128, items: { type: 'string', pattern: PRELOAD.source } } as const

/**
 * 清单的 JSON Schema（draft-07），与 parseCapabilityManifest 同步维护，packages/contract 导出成 capability-manifest.schema.json。
 * 结构上的约束都在这里；跨字段的约束 schema 表达不了，由解析器另查（见 $comment）。长度上限按码点计，与 JSON Schema 的 maxLength 一致。
 */
export const CAPABILITY_MANIFEST_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'MonkeyAI capability manifest',
  $comment: '解析器另查：mcp 服务名不重复；url 按 WHATWG URL 解析后必须是 http、主机为 127.0.0.1 / localhost / [::1]、端口不超过 65535、不带用户名密码（schema 只认规范写法）；profiles.*.mcp 的键必须是 agent 为 true 的服务，whitelist 是该服务 tools 的子集',
  type: 'object',
  required: ['schema_version', 'kind', 'id', 'version', 'provides'],
  properties: {
    schema_version: { const: 1 },
    kind: { const: 'capability' },
    id: names,
    version: { type: 'string', minLength: 1, maxLength: 64 },
    provides: {
      type: 'object',
      properties: {
        mcp: { type: 'array', maxItems: 16, items: { $ref: '#/definitions/server' } },
        experts: {
          type: 'array',
          maxItems: 8,
          items: { type: 'object', required: ['id', 'path'], properties: { id: names, path: { type: 'string', maxLength: 4096, pattern: ABSOLUTE_PATH.source } } },
        },
      },
    },
    requires: { type: 'object', properties: { capabilities: { type: 'array', maxItems: 16, items: names } } },
    lifecycle: { type: 'boolean' },
    session: {
      type: 'object',
      properties: {
        auto: { type: 'boolean' },
        profiles: { type: 'object', maxProperties: 16, propertyNames: { pattern: NAME.source }, additionalProperties: { $ref: '#/definitions/profile' } },
      },
    },
  },
  definitions: {
    server: {
      type: 'object',
      required: ['name', 'url', 'tools'],
      properties: {
        name: names,
        url: { type: 'string', pattern: '^http://(?:127\\.0\\.0\\.1|localhost|\\[::1\\])(?::[0-9]{1,5})?(?:/[!-~]*)?$' },
        headers: { type: 'object', maxProperties: 16, propertyNames: { pattern: HEADER.source }, additionalProperties: { type: 'string', maxLength: 4096, pattern: '^[^\\r\\n]*$' } },
        agent: { type: 'boolean' },
        remote_read: { type: 'boolean' },
        remote: REMOTE_CAPABILITY_POLICY_SCHEMA,
        tools: tools(512),
      },
      not: { required: ['agent', 'remote_read'], properties: { agent: { const: true }, remote_read: { const: true } } },
    },
    profile: {
      type: 'object',
      properties: {
        expert: { type: 'string', minLength: 1 },
        rules: {
          type: 'array',
          maxItems: 32,
          items: { type: 'object', required: ['id', 'path'], properties: { id: names, path: { type: 'string', minLength: 1, maxLength: 4096 } } },
        },
        mcp: { type: 'object', additionalProperties: { type: 'object', properties: { whitelist: toolWhitelist(512) } } },
        preload_tools: preloads,
        builtin_tools: { type: 'object', properties: { whitelist: toolWhitelist(512) } },
        variants: {
          type: 'array',
          maxItems: 16,
          items: {
            type: 'object',
            required: ['when'],
            properties: { when: { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean'] } }, preload_tools: preloads },
          },
        },
        restrict_servers: {
          type: 'array',
          maxItems: 8,
          items: { type: 'object', required: ['match', 'whitelist'], properties: { match: { ...tools(32), minItems: 1 }, whitelist: toolWhitelist(128) } },
        },
      },
    },
  },
} as const

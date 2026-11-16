/**
 * [INPUT]: 依赖本机 HTTP 服务、测试资源目录和 OAuth 固定凭据。
 * [OUTPUT]: 提供默认 GPT 族模型、资源、网关与身份接口替身，并记录请求供断言。
 * [POS]: 契约测试的控制面；真实 runtime 通过 HTTP 调用，实例由场景回收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

// 控制面替身：runtime 是独立进程，没法替换它的 fetch，就在回环地址上起一个真的 HTTP 服务。
// 目录给一个模型（带网关）；规则、技能、专家、连接器由场景给（缺省为空），技能包、专家清单与资源详情按路径直接应答；
// 网关密钥能建、能轮换、能删；OAuth 能续期、能撤销。
// 每个请求都记下来（方法、路径、Authorization、正文），身份相关的场景按记录核对撤销顺序，资源场景核对解析与下载。

export const ACCESS_TOKEN = 'contract-access'
export const REFRESH_TOKEN = 'contract-refresh'
export const GATEWAY_KEY = 'contract-gateway-secret'
export const MODEL_ID = 'model'
export const IMAGE_MODEL_ID = 'image-model'

export interface RecordedRequest {
  method: string
  path: string
  query: string
  authorization: string | null
  body: string
}

export interface ServerFile {
  body: Buffer | string
  headers?: Record<string, string>
}

export interface ServerResources {
  rules: Record<string, unknown>[]
  skills: Record<string, unknown>[]
  experts: Record<string, unknown>[]
  connectors: Record<string, unknown>[]
  /** 按路径直接应答的文件：技能包（Buffer）、专家清单、资源详情（JSON 文本）、专家头像与连接器图标（按路径不含查询串） */
  files: Record<string, ServerFile>
  /** 技能、专家、连接器的标签目录；缺省为空目录 */
  tags?: Partial<Record<'skills' | 'experts' | 'connectors', { version: string; tags: { id: string; name: string }[] }>>
  /** POST /api/v1/resources/resolve 的答复；缺省按 connector_ids 与专家清单里的连接器回答 */
  resolve?: (input: Record<string, unknown>) => unknown
  share?: (input: Record<string, unknown>, remove: boolean) => void
}

// GPT 族默认启用代码模式，让工具剧本验证引擎真实默认值，而非强制覆盖模式。
const MODEL = { id: MODEL_ID, model: 'gpt-fixture', display_name: 'Model', protocol: 'anthropic', ownership_type: 'user', user: { id: 'owner', name: 'Owner' }, context_window_tokens: 2000, max_output_tokens: 1000, supports_vision: false, credit_multiplier: 1 }
/** 目录里可选的图片模型（kind=image）：能力进程经 _monkeyai/gateway/image-model 拿它和网关密钥 */
const IMAGE_MODEL = { id: IMAGE_MODEL_ID, model: 'image-router@image-model', display_name: 'Image Model', protocol: 'image_generation', kind: 'image', ownership_type: 'system', user: { id: 'owner', name: 'Owner' }, context_window_tokens: 0, max_output_tokens: 0, supports_vision: false, credit_multiplier: 1, image_config: { qualities: ['1K', '2K', '4K'], aspect_ratios: ['1:1', '16:9', '4:3', '3:4'], default_quality: '1K', default_aspect_ratio: '1:1', operations: ['generate', 'edit'] }, image_pricing: { base_credits_per_image: '1' } }

export interface ControlPlaneOptions {
  resources?: Partial<ServerResources>
  /** 目录里带图片模型 */
  imageModel?: boolean
  /** 文本模型收不收图片；缺省不收 */
  supportsVision?: boolean
  /** 模型网关地址与文本模型的协议、上下文窗口；实引擎场景把它指到回环地址上的模型替身（OpenAI chat completions），窗口要装得下真引擎的系统提示 */
  gateway?: { baseUrl: string; protocol?: string; contextWindow?: number; maxOutput?: number }
}

export interface ControlPlane {
  url: string
  requests: RecordedRequest[]
  /** 场景可以随时改目录；下一次 _monkeyai/config/sync 就会看到 */
  resources: ServerResources
  close(): Promise<void>
}

export function jsonFile(value: unknown, headers?: Record<string, string>): ServerFile {
  return { body: JSON.stringify(value), headers: { 'content-type': 'application/json', ...headers } }
}

export async function startControlPlane(options: ControlPlaneOptions = {}): Promise<ControlPlane> {
  const requests: RecordedRequest[] = []
  const resources: ServerResources = { rules: [], skills: [], experts: [], connectors: [], files: {}, ...options.resources }
  const models = [{ ...MODEL, protocol: options.gateway?.protocol ?? MODEL.protocol, context_window_tokens: options.gateway?.contextWindow ?? MODEL.context_window_tokens, max_output_tokens: options.gateway?.maxOutput ?? MODEL.max_output_tokens, supports_vision: options.supportsVision ?? MODEL.supports_vision }, ...(options.imageModel ? [IMAGE_MODEL] : [])]
  const gateway = { base_url: options.gateway?.baseUrl ?? 'https://gateway.invalid/v1', authentication: 'api_key' }
  let keys = 0
  let url = ''
  const json = (response: ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  }
  const catalog = (kind: 'rules' | 'skills' | 'experts' | 'connectors') => {
    const rows = resources[kind]
    return { version: 'v-' + createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 12), [kind]: rows }
  }
  const resolve = (input: Record<string, unknown>) => {
    if (resources.resolve) return resources.resolve(input)
    const ids = new Set(Array.isArray(input.connector_ids) ? (input.connector_ids as string[]) : [])
    const expert = resources.experts.find((row) => row.id === input.expert_id)
    const manifest = expert ? JSON.parse(String(resources.files[expert.manifest_path as string]?.body ?? '{}')) as { prompt?: string; connectors?: { id: string }[] } : null
    for (const connector of manifest?.connectors ?? []) ids.add(connector.id)
    return { ...(expert ? { expert_id: expert.id, prompt: manifest?.prompt ?? '', version: expert.version } : {}), available: true, rules: [], skills: [], connectors: resources.connectors.filter((row) => ids.has(row.id as string)), issues: [] }
  }
  const route = (request: IncomingMessage, response: ServerResponse, path: string, body: string) => {
    const method = request.method ?? 'GET'
    const file = method === 'GET' ? resources.files[path] : undefined
    if (file) return response.writeHead(200, file.headers ?? {}).end(file.body)
    if (path === '/.well-known/oauth-authorization-server') return json(response, 200, { issuer: url, token_endpoint: url + '/oauth/token', revocation_endpoint: url + '/oauth/revoke' })
    if (path === '/oauth/token' && method === 'POST') return json(response, 200, { access_token: ACCESS_TOKEN + '-refreshed', refresh_token: REFRESH_TOKEN + '-refreshed', expires_in: 3600, token_type: 'Bearer' })
    if (path === '/oauth/revoke' && method === 'POST') return json(response, 200, {})
    if (path === '/api/v1/models' && method === 'GET') return json(response, 200, { version: 'v1', model_gateway: gateway, models })
    if (path === '/api/v1/api-keys' && method === 'POST') return json(response, 200, { id: `device-key-${++keys}`, api_key: GATEWAY_KEY, key_prefix: 'mk', scopes: ['model:invoke', 'mcp:invoke'], expires_at: null })
    if (/^\/api\/v1\/api-keys\/[^/]+\/rotate$/.test(path) && method === 'POST') return json(response, 200, { id: `device-key-${++keys}`, api_key: GATEWAY_KEY, key_prefix: 'mk', scopes: ['model:invoke', 'mcp:invoke'], expires_at: null })
    if (/^\/api\/v1\/api-keys\/[^/]+$/.test(path) && method === 'DELETE') return response.writeHead(204).end()
    const tagKind = /^\/api\/v1\/(skills|experts|connectors)\/tags$/.exec(path)?.[1] as 'skills' | 'experts' | 'connectors' | undefined
    if (tagKind && method === 'GET') return json(response, 200, resources.tags?.[tagKind] ?? { version: 'v1', tags: [] })
    if (path === '/api/v1/resources/resolve' && method === 'POST') return json(response, 200, resolve(JSON.parse(body || '{}') as Record<string, unknown>))
    const kind = /^\/api\/v1\/(rules|skills|experts|connectors)$/.exec(path)?.[1] as 'rules' | 'skills' | 'experts' | 'connectors' | undefined
    if (kind && method === 'GET') return json(response, 200, catalog(kind))
    if (path === '/api/v1/resources/shares' && resources.share && (method === 'POST' || method === 'DELETE')) {
      resources.share(JSON.parse(body) as Record<string, unknown>, method === 'DELETE')
      return response.writeHead(204).end()
    }
    if (path === '/api/v1/users' && method === 'GET') return json(response, 200, { users: [] })
    return json(response, 404, { error: 'not_found' })
  }
  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const parsed = new URL(request.url ?? '/', 'http://control.invalid')
    requests.push({ method: request.method ?? 'GET', path: parsed.pathname, query: parsed.search, authorization: request.headers.authorization ?? null, body })
    route(request, response, parsed.pathname, body)
  }
  const server = createServer((request, response) => void handle(request, response).catch(() => response.destroy()))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return {
    url,
    requests,
    resources,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    }),
  }
}

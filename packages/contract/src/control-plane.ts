import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

// 控制面替身：runtime 是独立进程，没法替换它的 fetch，就在回环地址上起一个真的 HTTP 服务。
// 目录给一个模型（带网关），规则、技能、专家、连接器都为空；网关密钥能建、能轮换、能删；OAuth 能续期、能撤销。
// 每个请求都记下来（方法、路径、Authorization、正文），身份相关的场景按记录核对撤销顺序。

export const ACCESS_TOKEN = 'contract-access'
export const REFRESH_TOKEN = 'contract-refresh'
export const GATEWAY_KEY = 'contract-gateway-secret'
export const MODEL_ID = 'model'

export interface RecordedRequest {
  method: string
  path: string
  query: string
  authorization: string | null
  body: string
}

const MODEL = { id: MODEL_ID, model: 'wire-model', display_name: 'Model', protocol: 'anthropic', ownership_type: 'user', user: { id: 'owner', name: 'Owner' }, context_window_tokens: 2000, max_output_tokens: 1000, supports_vision: false, credit_multiplier: 1 }

export interface ControlPlane {
  url: string
  requests: RecordedRequest[]
  close(): Promise<void>
}

export async function startControlPlane(): Promise<ControlPlane> {
  const requests: RecordedRequest[] = []
  let keys = 0
  let url = ''
  const json = (response: ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  }
  const route = (request: IncomingMessage, response: ServerResponse, path: string) => {
    const method = request.method ?? 'GET'
    if (path === '/.well-known/oauth-authorization-server') return json(response, 200, { issuer: url, token_endpoint: url + '/oauth/token', revocation_endpoint: url + '/oauth/revoke' })
    if (path === '/oauth/token' && method === 'POST') return json(response, 200, { access_token: ACCESS_TOKEN + '-refreshed', refresh_token: REFRESH_TOKEN + '-refreshed', expires_in: 3600, token_type: 'Bearer' })
    if (path === '/oauth/revoke' && method === 'POST') return json(response, 200, {})
    if (path === '/api/v1/models' && method === 'GET') return json(response, 200, { version: 'v1', model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' }, models: [MODEL] })
    if (path === '/api/v1/api-keys' && method === 'POST') return json(response, 200, { id: `device-key-${++keys}`, api_key: GATEWAY_KEY, key_prefix: 'mk', scopes: ['model:invoke', 'mcp:invoke'], expires_at: null })
    if (/^\/api\/v1\/api-keys\/[^/]+\/rotate$/.test(path) && method === 'POST') return json(response, 200, { id: `device-key-${++keys}`, api_key: GATEWAY_KEY, key_prefix: 'mk', scopes: ['model:invoke', 'mcp:invoke'], expires_at: null })
    if (/^\/api\/v1\/api-keys\/[^/]+$/.test(path) && method === 'DELETE') return response.writeHead(204).end()
    if (path === '/api/v1/skills/tags' && method === 'GET') return json(response, 200, { version: 'v1', tags: [] })
    const kind = /^\/api\/v1\/(rules|skills|experts|connectors)$/.exec(path)?.[1]
    if (kind && method === 'GET') return json(response, 200, { version: 'v1', [kind]: [] })
    if (path === '/api/v1/users' && method === 'GET') return json(response, 200, { users: [] })
    return json(response, 404, { error: 'not_found' })
  }
  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const parsed = new URL(request.url ?? '/', 'http://control.invalid')
    requests.push({ method: request.method ?? 'GET', path: parsed.pathname, query: parsed.search, authorization: request.headers.authorization ?? null, body })
    route(request, response, parsed.pathname)
  }
  const server = createServer((request, response) => void handle(request, response).catch(() => response.destroy()))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return {
    url,
    requests,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    }),
  }
}

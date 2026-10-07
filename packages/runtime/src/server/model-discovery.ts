import { InvalidParams } from '@monkeyai/protocol/methods'
import { CHAT_PROTOCOLS } from '@monkeyai/protocol/models'
import { catalogCapabilities } from '@monkeyai/protocol/model-capabilities'
import { codePointLength, collapseWhitespace, truncateCodePoints, type DiscoverModelsInput, type DiscoveredModel, type ModelTestResult, type TestModelInput, type TextModelProtocol, type UpstreamReason } from '@monkeyai/protocol'
import { diagnosticUrl } from './api.ts'

// 新增模型时替前端直连服务商：列出可选型号，以及对某个型号发一次最小请求确认能调通。
// renderer 受 CSP 与 CORS 限制发不出这两个请求，由运行时代发；密钥只在当次请求里使用：
// 不落盘、不进日志，不跟随跳转带到别的主机，也不出现在返回的错误说明里。

/** 服务商那边的失败：reason 给界面翻译，message 只含脱敏地址与状态码 */
export class DiscoveryError extends Error {
  readonly reason: UpstreamReason
  readonly status: number | null
  constructor(reason: UpstreamReason, message: string, status: number | null = null) {
    super(message)
    this.name = 'DiscoveryError'
    this.reason = reason
    this.status = status
  }
}

const TIMEOUT_MS = 20_000
/** 服务商的列表通常几十 KB；上限只防误配到别的接口时把整页正文读进内存 */
const MAX_BODY_BYTES = 4 * 1024 * 1024
const MAX_MODELS = 2000
/** Anthropic 单页上限 1000，多翻几页足够覆盖任何服务商 */
const PAGE_SIZE = 1000
const MAX_PAGES = 10
const PROTOCOLS = new Set<string>(CHAT_PROTOCOLS)
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** 规则与个人模型的 base_url 相同：只接受 http(s)、不带用户名密码；返回去掉末尾斜杠的地址 */
export function validateDiscoverInput(value: DiscoverModelsInput): DiscoverModelsInput {
  if (!value || !PROTOCOLS.has(value.protocol)) throw new InvalidParams('invalid_protocol')
  let url: URL
  try {
    url = new URL(String(value.base_url))
  } catch {
    throw new InvalidParams('invalid_base_url')
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new InvalidParams('invalid_base_url')
  if (typeof value.api_key !== 'string' || !value.api_key.trim()) throw new InvalidParams('missing_api_key')
  return { protocol: value.protocol, base_url: String(value.base_url).trim().replace(/\/+$/, ''), api_key: value.api_key }
}

/** 列表地址：引擎给 OpenAI 两种协议直接在地址后拼路径，给 Anthropic 先补 /v1，这里与之一致 */
export function upstreamModelsUrl(protocol: TextModelProtocol, baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, '')
  return (protocol === 'anthropic' && !base.endsWith('/v1') ? base + '/v1' : base) + '/models'
}

function headersFor(input: DiscoverModelsInput): Record<string, string> {
  return input.protocol === 'anthropic'
    ? { accept: 'application/json', 'x-api-key': input.api_key, 'anthropic-version': '2023-06-01' }
    : { accept: 'application/json', authorization: `Bearer ${input.api_key}` }
}

const positive = (value: unknown): number | undefined => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined)

/** 一条型号：只认字符串 id。能力先看服务商自带的字段（OpenRouter、vLLM 等兼容实现常见的几种），再查引擎能力表 */
function parseModel(value: unknown, baseUrl: string): DiscoveredModel | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id.trim()) return null
  const id = value.id.trim()
  const model: DiscoveredModel = { id }
  const label = [value.display_name, value.name].find((item): item is string => typeof item === 'string' && item.trim() !== '' && item.trim() !== id)
  if (label) model.display_name = label.trim()
  const top = isRecord(value.top_provider) ? value.top_provider : {}
  const architecture = isRecord(value.architecture) ? value.architecture : {}
  const catalog = catalogCapabilities(id, baseUrl)
  const context = positive(value.context_length) ?? positive(value.context_window) ?? positive(value.max_model_len) ?? catalog.context_window_tokens
  const output = positive(value.max_output_tokens) ?? positive(value.max_completion_tokens) ?? positive(top.max_completion_tokens) ?? catalog.max_output_tokens
  const vision = typeof value.supports_vision === 'boolean'
    ? value.supports_vision
    : Array.isArray(architecture.input_modalities)
      ? architecture.input_modalities.includes('image')
      : catalog.supports_vision
  if (context !== undefined) model.context_window_tokens = context
  if (output !== undefined) model.max_output_tokens = output
  if (vision !== undefined) model.supports_vision = vision
  return model
}

async function readBody(response: Response, safeUrl: string): Promise<string> {
  const tooLarge = () => new DiscoveryError('upstream_invalid_response', `GET ${safeUrl}: response too large`)
  if (Number(response.headers.get('content-length')) > MAX_BODY_BYTES) throw tooLarge()
  if (!response.body) return response.text()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {})
        throw tooLarge()
      }
      chunks.push(value)
    }
  } catch (error) {
    if (error instanceof DiscoveryError) throw error
    throw new DiscoveryError('upstream_unreachable', `GET ${safeUrl}: network request failed`)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** 拉取服务商的型号列表；按 id 去重并保留服务商顺序，错误只带脱敏地址与状态码 */
export async function discoverModels(value: DiscoverModelsInput, fetchImpl: typeof globalThis.fetch = globalThis.fetch): Promise<DiscoveredModel[]> {
  const input = validateDiscoverInput(value)
  const endpoint = upstreamModelsUrl(input.protocol, input.base_url)
  const headers = headersFor(input)
  const models = new Map<string, DiscoveredModel>()
  let after: string | null = null
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(endpoint)
    if (input.protocol === 'anthropic') {
      url.searchParams.set('limit', String(PAGE_SIZE))
      if (after) url.searchParams.set('after_id', after)
    }
    const safe = diagnosticUrl(url.toString())
    let response: Response
    try {
      response = await fetchImpl(url.toString(), { headers, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) })
    } catch {
      throw new DiscoveryError('upstream_unreachable', `GET ${safe}: network request failed`)
    }
    if (response.status === 401 || response.status === 403) throw new DiscoveryError('upstream_unauthorized', `GET ${safe}: HTTP ${response.status}`, response.status)
    if (response.status === 404 || response.status === 405) throw new DiscoveryError('upstream_models_unsupported', `GET ${safe}: HTTP ${response.status}`, response.status)
    if (!response.ok) throw new DiscoveryError('upstream_error', `GET ${safe}: HTTP ${response.status}`, response.status)
    let body: unknown
    try {
      body = JSON.parse(await readBody(response, safe))
    } catch (error) {
      if (error instanceof DiscoveryError) throw error
      throw new DiscoveryError('upstream_invalid_response', `GET ${safe}: response is not JSON`)
    }
    const list = Array.isArray(body) ? body : isRecord(body) && Array.isArray(body.data) ? body.data : null
    if (!list) throw new DiscoveryError('upstream_invalid_response', `GET ${safe}: no model list in response`)
    for (const item of list) {
      const model = parseModel(item, input.base_url)
      if (model && !models.has(model.id)) models.set(model.id, model)
      if (models.size >= MAX_MODELS) return [...models.values()]
    }
    // 只有 Anthropic 分页；last_id 缺失或没变就停，防止服务端实现有误时原地打转
    const last = isRecord(body) && typeof body.last_id === 'string' ? body.last_id : null
    if (input.protocol !== 'anthropic' || !isRecord(body) || body.has_more !== true || !last || last === after) break
    after = last
  }
  return [...models.values()]
}

/** 试调用的超时比列型号宽：没有 token 上限时推理型号的首字节可能很慢 */
const TEST_TIMEOUT_MS = 30_000
/** 服务商错误说明的展示长度上限 */
const MAX_MESSAGE_CHARS = 200

/** 调用地址：与引擎各 Provider 的拼法一致 */
export function upstreamRequestUrl(protocol: TextModelProtocol, baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, '')
  if (protocol === 'anthropic') return (base.endsWith('/v1') ? base : base + '/v1') + '/messages'
  return base + (protocol === 'openai_responses' ? '/responses' : '/chat/completions')
}

/** 最小请求体：一个字的提示加尽量小的输出上限。`capped` 为 false 时去掉上限参数重试。 */
function testBody(protocol: TextModelProtocol, model: string, capped: boolean): Record<string, unknown> {
  if (protocol === 'anthropic') return { model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] }
  if (protocol === 'openai_responses') return { model, input: 'ping', ...(capped ? { max_output_tokens: 16 } : {}) }
  return { model, messages: [{ role: 'user', content: 'ping' }], ...(capped ? { max_tokens: 1 } : {}) }
}

/** 密钥绝不出现在回给界面的文字里；服务商偶尔会回显请求内容 */
function redact(text: string, apiKey: string): string {
  return apiKey ? text.split(apiKey).join('***') : text
}

/** 从服务商的错误体里取一句可读说明；取不到就用状态码那一行 */
function providerMessage(body: unknown, fallback: string, apiKey: string): string {
  const pick = (value: unknown): string | null => {
    if (typeof value === 'string' && value.trim()) return value
    if (!isRecord(value)) return null
    return pick(value.message) ?? pick(value.error) ?? pick(value.detail) ?? null
  }
  const found = pick(body) ?? fallback
  const text = collapseWhitespace(redact(found, apiKey))
  return codePointLength(text) > MAX_MESSAGE_CHARS ? truncateCodePoints(text, MAX_MESSAGE_CHARS) + '…' : text
}

const TEST_REASONS: Record<number, UpstreamReason> = { 400: 'upstream_request_rejected', 401: 'upstream_unauthorized', 403: 'upstream_unauthorized', 404: 'upstream_model_not_found', 422: 'upstream_request_rejected', 429: 'upstream_rate_limited' }

/**
 * 对一个型号发一次最小请求。调不通返回 `ok: false` 加分类原因，不抛异常；
 * 只有输入本身不合法才抛 InvalidParams。参数不被接受时（如推理型号不认 token 上限）去掉上限重试一次。
 */
export async function testModelRequest(value: TestModelInput, fetchImpl: typeof globalThis.fetch = globalThis.fetch): Promise<ModelTestResult> {
  const input = validateDiscoverInput(value)
  if (typeof value.model_id !== 'string' || !value.model_id.trim()) throw new InvalidParams('missing_model_id')
  const model = value.model_id.trim()
  const url = upstreamRequestUrl(input.protocol, input.base_url)
  const safe = diagnosticUrl(url)
  const headers = { ...headersFor(input), 'content-type': 'application/json' }
  const failure = (reason: UpstreamReason, message: string): ModelTestResult => ({ ok: false, reason, message })

  for (const capped of [true, false]) {
    let response: Response
    try {
      response = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(testBody(input.protocol, model, capped)), redirect: 'error', signal: AbortSignal.timeout(TEST_TIMEOUT_MS) })
    } catch {
      return failure('upstream_unreachable', `POST ${safe}: network request failed`)
    }
    let body: unknown = null
    try {
      const text = await readBody(response, safe)
      body = text.trim() ? JSON.parse(text) : null
    } catch {
      // 成功响应读不成 JSON 才算问题；错误响应的正文本来就可能是 HTML
      if (response.ok) return failure('upstream_invalid_response', `POST ${safe}: response is not JSON`)
    }
    if (response.ok) {
      const echoed = isRecord(body) && typeof body.model === 'string' ? body.model : undefined
      return { ok: true, ...(echoed ? { model: echoed } : {}) }
    }
    const status = `POST ${safe}: HTTP ${response.status}`
    // 上限参数不被接受时只重试一次，其余状态码直接返回
    if (capped && (response.status === 400 || response.status === 422) && input.protocol !== 'anthropic') continue
    const reason = TEST_REASONS[response.status] ?? (response.status >= 500 ? 'upstream_unavailable' : 'upstream_error')
    return failure(reason, providerMessage(body, status, input.api_key))
  }
  return failure('upstream_error', `POST ${safe}: request was not accepted`)
}

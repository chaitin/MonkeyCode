import { MONKEYAI_METHODS as M, parseFeedbackImage, type FeedbackAttachment, type FeedbackIssue, type FeedbackPlatform, type FeedbackResult, type FeedbackSubmission, type FeedbackSubmitRequest } from '@monkeyai/protocol'
import { AgentApi, ApiError } from './api.ts'

const PATH = '/api/v1/feedback'
/** 三张 5 MiB 的图片在慢网络下远超 AgentApi 默认的 20 秒 */
const UPLOAD_TIMEOUT = 120_000
/** 服务端 client_version 的字符上限 */
const VERSION_MAX = 64

export interface FeedbackClientOptions {
  /** 宿主应用版本；未打包为 dev，stdio 模式为 stdio */
  clientVersion: string
  platform: FeedbackPlatform
}

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid feedback response')
  return value as Record<string, unknown>
}
const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 128
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

function attachment(raw: unknown): FeedbackAttachment {
  const a = object(raw)
  if (!id(a.id) || typeof a.mime_type !== 'string' || !count(a.byte_size) || !count(a.width) || !count(a.height) || typeof a.downloadable !== 'boolean') throw new Error('Invalid feedback attachment')
  return { id: a.id, mime_type: a.mime_type, byte_size: a.byte_size, width: a.width, height: a.height, downloadable: a.downloadable }
}

/** 只公开文档里的字段；服务端以后加的字段不透传给前端。 */
function submission(value: unknown, created: boolean): FeedbackSubmission {
  const v = object(value)
  if (!id(v.id) || typeof v.created_at !== 'string' || Number.isNaN(Date.parse(v.created_at)) || !Array.isArray(v.attachments)) throw new Error('Invalid feedback submission')
  return { id: v.id, created_at: v.created_at, attachments: v.attachments.map(attachment), created }
}

function issue(error: unknown): FeedbackIssue {
  if (!(error instanceof ApiError)) {
    // 原因只进 runtime 日志，不带到前端；服务端返回的正文可能含内部字段。
    console.warn(`[feedback] invalid response from ${PATH}: ${error instanceof Error ? error.message : String(error)}`)
    return 'invalid_response'
  }
  switch (error.status) {
    case 400: case 413: case 415: return 'invalid'
    case 401: return 'unauthorized'
    // 旧服务端没有这个接口
    case 404: case 501: return 'unsupported'
    case 409: return 'conflict'
    default: return 'unavailable'
  }
}

/** 以当前 runtime 身份提交反馈。版本与平台由宿主启动时给定，调用方不能指定；凭据由既有 AgentApi 提供。 */
export class FeedbackClient {
  private readonly abort = new AbortController()
  private readonly api: AgentApi
  private readonly clientVersion: string
  private readonly platform: FeedbackPlatform
  constructor(api: AgentApi, options: FeedbackClientOptions) {
    this.api = api
    this.clientVersion = [...options.clientVersion].slice(0, VERSION_MAX).join('')
    this.platform = options.platform
  }

  stop(): void {
    this.abort.abort()
  }

  async submit(input: FeedbackSubmitRequest): Promise<FeedbackResult> {
    const request = M.feedbackSubmit.params(input)
    if (this.abort.signal.aborted) return { data: null, error: 'unavailable' }
    const body = new FormData()
    body.set('category', request.category)
    if (request.content !== undefined) body.set('content', request.content)
    if (request.rating !== undefined) body.set('rating', String(request.rating))
    body.set('platform', this.platform)
    body.set('client_version', this.clientVersion)
    // 服务端按同名字段 images 取全部文件；文件名不落库，只给个稳定的
    request.images?.forEach((image, index) => {
      const parsed = parseFeedbackImage(image)!
      const bytes = new Uint8Array(Buffer.from(parsed.base64, 'base64'))
      body.append('images', new Blob([bytes], { type: parsed.mimeType }), `feedback-${index + 1}.${parsed.mimeType.slice('image/'.length)}`)
    })
    try {
      const response = await this.api.fetch(PATH, {
        method: 'POST',
        body,
        headers: request.idempotencyKey ? { 'idempotency-key': request.idempotencyKey } : {},
        signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(UPLOAD_TIMEOUT)]),
      })
      // 201 新建，200 是幂等键命中已有反馈
      const data = submission(await response.json(), response.status === 201)
      return this.abort.signal.aborted ? { data: null, error: 'unavailable' } : { data, error: null }
    } catch (error) {
      return { data: null, error: issue(error) }
    }
  }
}

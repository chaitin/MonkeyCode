/**
 * [INPUT]: 作者管理查询绑定服务端地址和账号。 依赖共享协议类型与参数校验规则。
 * [OUTPUT]: 按服务器和用户登记成员资源策略查询。 登记计划写入来源与会话列表变更通知、本机引擎请求日志查询与开关、图片版本核对参数、交付通知与展示回执方法；登记账号知识库、图标、正文图片与文档方法；独立的摘要生成与展示开关契约，生成默认关闭；ACP 方法表和参数校验，包含账号归属的云电脑镜像等目录查询与幂等变更、设备改名与移除、文件引用预算和会话配置。 登记会话目标控制与默认预算设置的方法形状；工作区查询声明活动输入选区；登记默认凭证与设备资源默认值的逐项写入入口。 登记专家 ZIP 预检和导入的受限依赖参数，进度仅推送给发起连接。 配置同步可指定单类目录。设置写入可指定后台核对目录或等首份凭证提交。知识库账号方法区分原件读取与模型、上传、在途字节、转换和保存结果查询。
 * [POS]: 客户端和 runtime 方法契约的唯一来源；单段/多段引用互斥且限定同会话，历史支持稳定消息编号定位。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { GoalPreferences, SessionGoalRequest } from './goal'
import type { KnowledgeBaseInput, KnowledgeBaseQuery, KnowledgeDocumentInput, KnowledgeDocumentRename, KnowledgeImportInput, KnowledgeDocumentQuery, KnowledgeDocumentMove, KnowledgeDocumentBatch, KnowledgeGrantInput } from './knowledge-bases'
import type { CreateUserModelInput, DiscoverModelsInput, ModelTestRequest, ModelThinking, TestModelInput, UserModelInput } from './models'
import { isMessageQuote, isMessageQuotes, messageQuotes } from './message-quotes.ts'
import { MAX_SOURCE_SELECTIONS, isSourceSelection } from './file-selection.ts'
import { CHAT_PROTOCOLS } from './models.ts'
import { BILLING_CATEGORIES, BILLING_MODES, CREDIT_ENTRY_TYPES, isBillingTimestamp, type CreditEntriesQuery } from './billing.ts'
import { FEEDBACK_CATEGORIES, FEEDBACK_CONTENT_MAX, FEEDBACK_IDEMPOTENCY_KEY, FEEDBACK_IMAGE_BYTES_MAX, FEEDBACK_IMAGES_MAX, FEEDBACK_IMAGES_TOTAL_BYTES_MAX, FEEDBACK_RATING_MAX, FEEDBACK_RATING_MIN, parseFeedbackImage, type FeedbackSubmitRequest } from './feedback.ts'
import type { ProjectInput, ProjectMove, ProjectUpdate } from './projects'
import type { CredentialInput, CredentialPatch, ManagedResourceType, ResourceImageKind, ResourceInputs, ShareableResourceType, ExpertDependencyKind, ExpertImportProgress, SkillPackagesChanged } from './resources'
import type { LocalMcpServer } from './mcp'
import type { DefaultResourceChange, ResourcePreferenceChange, ResourcePreferences, SessionResourceState } from './runtime-resources'
import { isManifestError, parseCapabilityManifest, type CapabilitiesSnapshot, type CapabilityManifest, type CapabilityResetRequest, type CapabilitySessionRequest } from './capabilities.ts'
import type { ComposerDraft, DraftTarget, HistoryDirection, SessionMessageNotification, SessionQueueRequest, SessionsDeleteRequest, SessionStateNotification, SessionTaskRequest, SessionToolProgressNotification, SessionToolSummaryNotification, ToolOutputRequest, WorkspaceSearchRequest } from './sessions'
import { WORKSPACE_SEARCH_LIMIT_MAX, WORKSPACE_SEARCH_QUERY_MAX, WORKSPACE_REFERENCE_BATCH_MAX, WORKSPACE_REFERENCE_PATH_MAX, type WorkspaceResolveRequest } from './sessions.ts'
import { codePointLength } from './text.ts'
import { DEVICE_UUID_PATTERN, parseDeviceFileRef, type DeviceIdentity } from './devices.ts'
import type { UploadRequest, UploadIdentity, UploadCompleteRequest } from './uploads'
import type { FileLinkRequest } from './files'
import type { DirectoryCreateRequest, DirectoryRequest } from './directories'
import type { SessionHistoryChangedNotification } from './sessions'
import type { InteractionReference } from './interactions'
import { isTerminalOpen, type TerminalIdentity, type TerminalOpen } from './terminal.ts'
import { isEnvironmentMutation, type EnvironmentMutation, type EnvironmentScope } from './environments.ts'

// `_monkeyai/*` ACP 扩展方法表：运行时与客户端之间每个扩展方法的名字、方向、用途和参数校验。
// 运行时注册 handler 时只能从这张表取方法名与校验器；测试保证表与实际注册一致。
// 校验器手写、不引入依赖：只检查类型与必填，未知字段原样透传，返回原对象以保留"字段是否给出"的语义。

export type MethodDirection = 'client→runtime' | 'runtime→client'

export class InvalidParams extends Error {
  readonly reason: string
  constructor(reason: string) {
    super(reason)
    this.name = 'InvalidParams'
    this.reason = reason
  }
}

export interface MethodSpec<P = unknown> {
  name: `_monkeyai/${string}`
  direction: MethodDirection
  /** request 要应答，notification 不应答 */
  kind: 'request' | 'notification'
  summary: string
  /** 校验并返回参数；不合法时抛 InvalidParams */
  params: (value: unknown) => P
}

type Kind = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'string[]' | 'thinking'
/** `kind`、`kind?`（可省略）、`kind|null`（可为 null）、`kind?|null`，或枚举值列表 */
type Rule = Kind | `${Kind}?` | `${Kind}|null` | `${Kind}?|null` | readonly string[]

/** 参数校验器的可导出描述：逐字段规则，外加手写校验器在形状之外检查的东西 */
interface ParamsDescription {
  fields: Record<string, Rule>
  checks?: string
}
const descriptions = new WeakMap<(value: unknown) => unknown, ParamsDescription>()

/** 给手写的校验器挂上描述，导出方法表时用 */
function described<P>(fields: Record<string, Rule>, checks: string, params: (value: unknown) => P): (value: unknown) => P {
  descriptions.set(params, { fields, checks })
  return params
}

const MANAGED_RESOURCE_TYPES = ['rule', 'skill', 'connector', 'expert'] as const satisfies readonly ManagedResourceType[]
const RESOURCE_IMAGE_KINDS = ['expert', 'connector'] as const satisfies readonly ResourceImageKind[]

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function matches(kind: Kind, value: unknown): boolean {
  switch (kind) {
    case 'string': return typeof value === 'string'
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'boolean': return typeof value === 'boolean'
    case 'object': return isRecord(value)
    case 'array': return Array.isArray(value)
    case 'string[]': return Array.isArray(value) && value.every((item) => typeof item === 'string')
    case 'thinking': return isRecord(value) && typeof value.enabled === 'boolean' && (value.effort === undefined || typeof value.effort === 'string')
  }
}

function check(key: string, rule: Rule, value: unknown, present: boolean): void {
  if (Array.isArray(rule)) {
    if (!present || !rule.includes(value as string)) throw new InvalidParams(`invalid_${key}`)
    return
  }
  let text = rule as string
  const nullable = text.endsWith('|null')
  if (nullable) text = text.slice(0, -'|null'.length)
  const optional = text.endsWith('?')
  if (optional) text = text.slice(0, -1)
  if (!present || value === undefined) {
    if (optional) return
    throw new InvalidParams(`missing_${key}`)
  }
  if (value === null) {
    if (nullable) return
    throw new InvalidParams(`invalid_${key}`)
  }
  if (!matches(text as Kind, value)) throw new InvalidParams(`invalid_${key}`)
}

/** 对象参数：逐字段校验，未知字段透传。没有字段的方法允许省略参数。 */
function shape<P>(fields: Record<string, Rule>): (value: unknown) => P {
  const entries = Object.entries(fields)
  const params = (value: unknown) => {
    const input = value === undefined || value === null ? {} : value
    if (!isRecord(input)) throw new InvalidParams('params_object_required')
    for (const [key, rule] of entries) check(key, rule, input[key], Object.hasOwn(input, key))
    return input as P
  }
  descriptions.set(params, { fields })
  return params
}

const passthrough = <P>() => (value: unknown) => value as P

function method<P>(name: `_monkeyai/${string}`, direction: MethodDirection, kind: MethodSpec['kind'], summary: string, params: (value: unknown) => P): MethodSpec<P> {
  return { name, direction, kind, summary, params }
}
const request = <P>(name: `_monkeyai/${string}`, summary: string, params: (value: unknown) => P) => method(name, 'client→runtime', 'request', summary, params)
const notify = <P>(name: `_monkeyai/${string}`, summary: string) => method(name, 'runtime→client', 'notification', summary, passthrough<P>())
/** runtime 发给客户端、要应答的请求；参数由 runtime 生成，不校验 */
const ask = <P>(name: `_monkeyai/${string}`, summary: string) => method(name, 'runtime→client', 'request', summary, passthrough<P>())

const session = { sessionId: 'string' } as const
/** 写入已确认时可后台取目录。afterCredential 只用于紧随首份凭证写入的连接器定义。 */
type CatalogWriteMeta = { _meta?: { catalogRefresh?: 'background' | 'afterCredential'; operationId?: string } }
type ConfigurationMeta = { _meta?: { expectedRevision?: number } }
function configurationParams<P>(fields: Record<string, Rule>): (value: unknown) => P & ConfigurationMeta {
  const rules = { ...fields, _meta: 'object?' as const }
  return described(rules, '_meta.expectedRevision 为非负安全整数；远程配置写入必须提供，旧本机调用可省略；过期返回 configuration_conflict，不自动重放', value => {
    const input = shape<P & ConfigurationMeta>(rules)(value)
    if (input._meta && Object.hasOwn(input._meta, 'expectedRevision')) {
      const revision = input._meta.expectedRevision
      if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) throw new InvalidParams('invalid_expectedRevision')
    }
    return input
  })
}
const SESSION_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/
/** 一次批量删除的会话数上限 */
export const MAX_SESSIONS_DELETE = 200

/** 去重后返回新对象：重复的 id 只删一次，也只通知一次。`deleteWorkspace` 省略按 false */
const sessionsDeleteParams = described({ sessionIds: 'string[]', deleteWorkspace: 'boolean?', _meta: 'object?' }, `sessionIds 去重后 1–${MAX_SESSIONS_DELETE} 个，每个匹配 ${SESSION_ID.source}（missing_sessionIds、too_many_sessionIds、invalid_sessionIds）；_meta 可携带 operationId`, function (value: unknown): SessionsDeleteRequest {
  const input = shape<SessionsDeleteRequest>({ sessionIds: 'string[]', deleteWorkspace: 'boolean?', _meta: 'object?' })(value)
  const sessionIds = [...new Set(input.sessionIds)]
  if (!sessionIds.length) throw new InvalidParams('missing_sessionIds')
  if (sessionIds.length > MAX_SESSIONS_DELETE) throw new InvalidParams('too_many_sessionIds')
  if (sessionIds.some((id) => !SESSION_ID.test(id))) throw new InvalidParams('invalid_sessionIds')
  return { ...input, sessionIds }
})
const byId = { id: 'string' } as const

const terminalOpenParams = described({ sessionId: 'string', runtimeInstanceId: 'string', terminalId: 'string', expectedRevision: 'number', cols: 'number', rows: 'number', slot: 'number?' }, '固定 runtime 实例与终端 UUID；槽位为 0–7（默认 0），版本为安全整数；列数 2–500、行数 1–300', value => {
  if (!isTerminalOpen(value)) throw new InvalidParams('invalid_terminal_attachment')
  return value
})

/** 一次批量新建的模型数上限 */
export const MAX_MODELS_CREATE = 50

/** 试调用两种形态：给 id 测已保存的模型，给接入信息测还没保存的草稿 */
const modelTestParams = described({ id: 'string?', protocol: 'string?', base_url: 'string?', api_key: 'string?', model_id: 'string?' }, `给非空 id 时只取 id；否则 protocol（${CHAT_PROTOCOLS.join('、')}）、base_url、api_key、model_id 都必填`, function (value: unknown): ModelTestRequest {
  const input = value === undefined || value === null ? {} : value
  if (!isRecord(input)) throw new InvalidParams('params_object_required')
  if (typeof input.id === 'string' && input.id) return { id: input.id }
  return shape<TestModelInput>({ protocol: CHAT_PROTOCOLS, base_url: 'string', api_key: 'string', model_id: 'string' })(value)
})

/** 批量新建：这里只管条数与形状，每一条仍由运行时按单条规则校验 */
const modelsCreateManyParams = described({ inputs: 'array', _meta: 'object?' }, `inputs 1–${MAX_MODELS_CREATE} 条，每条是对象（missing_inputs、too_many_inputs、invalid_inputs）`, function (value: unknown): { inputs: CreateUserModelInput[] } {
  const input = shape<{ inputs: unknown[] } & CatalogWriteMeta>({ inputs: 'array', _meta: 'object?' })(value)
  if (!input.inputs.length) throw new InvalidParams('missing_inputs')
  if (input.inputs.length > MAX_MODELS_CREATE) throw new InvalidParams('too_many_inputs')
  if (!input.inputs.every(isRecord)) throw new InvalidParams('invalid_inputs')
  return input as { inputs: CreateUserModelInput[] }
})

/** 只挑选白名单字段：账务查询不能指定其他账号或任意服务端地址。 */
const ENVIRONMENT_CHANGE_FIELDS = {
  serverUrl: 'string', userId: 'string', action: ['create', 'start', 'stop', 'delete', 'upgrade'],
  specification_id: 'string?', specification_version: 'number?', host_id: 'string?', image_id: 'string?', version: 'string?',
  name: 'string?', id: 'string?', generation: 'number?', request_key: 'string',
} as const
const BILLING_ENTRIES_FIELDS = { page: 'number?', page_size: 'number?', content: 'string?', category: 'string?', mode: 'string?', entry_type: 'string?', from: 'string?', until: 'string?' } as const
const billingEntriesParams = described(BILLING_ENTRIES_FIELDS, '只保留这些字段；page 整数 1–100000、page_size 整数 1–100；content 不超过 200 个 UTF-8 字节；category、mode、entry_type 取计费枚举；from、until 是计费时间戳且 from 早于 until（invalid_time_range）', function (value: unknown): CreditEntriesQuery {
  const input = shape<CreditEntriesQuery>(BILLING_ENTRIES_FIELDS)(value)
  const out: CreditEntriesQuery = {}
  for (const [key, max] of [['page', 100_000], ['page_size', 100]] as const) {
    const n = input[key]
    if (n !== undefined) {
      if (!Number.isInteger(n) || n < 1 || n > max) throw new InvalidParams(`invalid_${key}`)
      out[key] = n
    }
  }
  if (input.content !== undefined) {
    if (new TextEncoder().encode(input.content).length > 200) throw new InvalidParams('invalid_content')
    out.content = input.content
  }
  for (const [key, values] of [['category', BILLING_CATEGORIES], ['mode', BILLING_MODES], ['entry_type', CREDIT_ENTRY_TYPES]] as const) {
    const v = input[key]
    if (v !== undefined) {
      if (!(values as readonly string[]).includes(v)) throw new InvalidParams(`invalid_${key}`)
      Object.assign(out, { [key]: v })
    }
  }
  for (const key of ['from', 'until'] as const) {
    if (input[key] !== undefined) {
      if (!isBillingTimestamp(input[key])) throw new InvalidParams(`invalid_${key}`)
      out[key] = input[key]
    }
  }
  if (out.from && out.until && Date.parse(out.from) >= Date.parse(out.until)) throw new InvalidParams('invalid_time_range')
  return out
})

/** 只挑选白名单字段，上限与服务端一致；正文和图片至少给一项。图片只查 dataUrl 形状和字节数，真实格式由运行时和服务端解码时验证。 */
const FEEDBACK_FIELDS = { category: FEEDBACK_CATEGORIES, content: 'string?', rating: 'number?', images: 'string[]?', idempotencyKey: 'string?' } as const
const feedbackSubmitParams = described(FEEDBACK_FIELDS, `只保留这些字段；content 不超过 ${FEEDBACK_CONTENT_MAX} 个码点；rating 整数 ${FEEDBACK_RATING_MIN}–${FEEDBACK_RATING_MAX}；images 至多 ${FEEDBACK_IMAGES_MAX} 张 data URL，单张 ${FEEDBACK_IMAGE_BYTES_MAX} 字节、合计 ${FEEDBACK_IMAGES_TOTAL_BYTES_MAX} 字节；正文去空白后与图片至少一项（empty_feedback）；idempotencyKey 匹配 ${FEEDBACK_IDEMPOTENCY_KEY.source}`, function (value: unknown): FeedbackSubmitRequest {
  const input = shape<FeedbackSubmitRequest>(FEEDBACK_FIELDS)(value)
  const out: FeedbackSubmitRequest = { category: input.category }
  if (input.content !== undefined) {
    if ([...input.content].length > FEEDBACK_CONTENT_MAX) throw new InvalidParams('invalid_content')
    out.content = input.content
  }
  if (input.rating !== undefined) {
    if (!Number.isInteger(input.rating) || input.rating < FEEDBACK_RATING_MIN || input.rating > FEEDBACK_RATING_MAX) throw new InvalidParams('invalid_rating')
    out.rating = input.rating
  }
  if (input.images !== undefined) {
    if (input.images.length > FEEDBACK_IMAGES_MAX) throw new InvalidParams('too_many_images')
    let total = 0
    for (const image of input.images) {
      const parsed = parseFeedbackImage(image)
      if (!parsed || parsed.byteSize > FEEDBACK_IMAGE_BYTES_MAX) throw new InvalidParams('invalid_images')
      total += parsed.byteSize
    }
    if (total > FEEDBACK_IMAGES_TOTAL_BYTES_MAX) throw new InvalidParams('invalid_images')
    out.images = input.images
  }
  if (!out.content?.trim() && !out.images?.length) throw new InvalidParams('empty_feedback')
  if (input.idempotencyKey !== undefined) {
    if (!FEEDBACK_IDEMPOTENCY_KEY.test(input.idempotencyKey)) throw new InvalidParams('invalid_idempotencyKey')
    out.idempotencyKey = input.idempotencyKey
  }
  return out
})

/** 会话 id 与文件夹二选一；查询去空后有长度上限，条数范围 1–200 */
const WORKSPACE_SEARCH_FIELDS = { sessionId: 'string?', cwd: 'string?', query: 'string', limit: 'number?' } as const
const workspaceSearchParams = described(WORKSPACE_SEARCH_FIELDS, `sessionId 与 cwd 恰好给一个（invalid_scope）；query 去首尾空白后不超过 ${WORKSPACE_SEARCH_QUERY_MAX} 个码点且不含 NUL；limit 整数 1–${WORKSPACE_SEARCH_LIMIT_MAX}`, function (value: unknown): WorkspaceSearchRequest {
  const input = shape<WorkspaceSearchRequest>(WORKSPACE_SEARCH_FIELDS)(value)
  if ((input.sessionId === undefined) === (input.cwd === undefined)) throw new InvalidParams('invalid_scope')
  if (codePointLength(input.query.trim()) > WORKSPACE_SEARCH_QUERY_MAX || input.query.includes('\0')) throw new InvalidParams('invalid_query')
  if (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > WORKSPACE_SEARCH_LIMIT_MAX)) throw new InvalidParams('invalid_limit')
  return input
})

const WORKSPACE_RESOLVE_FIELDS = { ...session, paths: 'string[]' } as const
const workspaceResolveParams = described(WORKSPACE_RESOLVE_FIELDS, `paths 为 1–${WORKSPACE_REFERENCE_BATCH_MAX} 个非空路径，每项 UTF-8 不超过 ${WORKSPACE_REFERENCE_PATH_MAX} 字节且不含 NUL/换行（invalid_paths）`, function (value: unknown): WorkspaceResolveRequest {
  const input = shape<WorkspaceResolveRequest>(WORKSPACE_RESOLVE_FIELDS)(value)
  if (!input.paths.length || input.paths.length > WORKSPACE_REFERENCE_BATCH_MAX || input.paths.some(path => !path || new TextEncoder().encode(path).length > WORKSPACE_REFERENCE_PATH_MAX || /[\0\r\n]/.test(path))) throw new InvalidParams('invalid_paths')
  return input
})
const QUEUE_ACTIONS = ['get', 'add', 'update', 'move', 'remove', 'resume', 'sendNow', 'beginEdit', 'endEdit'] as const
const OPERATION_ID = new RegExp(DEVICE_UUID_PATTERN)
function validateOperationMeta(meta: SessionQueueRequest['_meta']): void {
  if (meta && Object.hasOwn(meta, 'operationId') && (typeof meta.operationId !== 'string' || !OPERATION_ID.test(meta.operationId))) throw new InvalidParams('invalid_operationId')
}
const queueParams = described({ ...session, action: QUEUE_ACTIONS, id: 'string?', beforeId: 'string?|null', sendIfIdle: 'boolean?', editId: 'string?', text: 'string?', fileSelections: 'array?', attachments: 'array?', keepAttachments: 'string[]?', quote: 'object?|null', quotes: 'array?', _meta: 'object?' }, 'get、resume 之外都要 id（匹配 ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$）；move 要 beforeId（null 表示末尾）；beginEdit、endEdit 要 editId；add、update 要 text，attachments 每项带 name，uri、uploadId、fileRef 三选一；fileRef 按设备文件引用校验，复用范围限同设备同会话；editId 同 id 的格式；_meta.operationId 提供时必须是 UUID，支持的动作由 initialize.operations.queueActions 声明', function (value: unknown): SessionQueueRequest {
  const input = shape<SessionQueueRequest>({ ...session, action: QUEUE_ACTIONS, _meta: 'object?' })(value)
  if (input.action === 'get' || input.action === 'resume') { validateOperationMeta(input._meta); return input }
  shape({ id: 'string' })(input)
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(input.id)) throw new InvalidParams('invalid_id')
  if (input.action === 'move') shape({ beforeId: 'string|null' })(input)
  if (input.action === 'add') shape({ sendIfIdle: 'boolean?' })(input)
  if (input.action === 'beginEdit' || input.action === 'endEdit') shape({ editId: 'string' })(input)
  if (input.action === 'add' || input.action === 'update') {
    if ('fileSelections' in input && (input.action !== 'add' || !Array.isArray(input.fileSelections) || input.fileSelections.length > MAX_SOURCE_SELECTIONS || !input.fileSelections.every(isSourceSelection))) throw new InvalidParams('invalid_file_selection')
    shape({ text: 'string', attachments: 'array?', keepAttachments: 'string[]?', editId: 'string?' })(input)
    if (input.quote !== undefined && input.quote !== null && (!isMessageQuote(input.quote) || input.quote.sessionId !== input.sessionId)) throw new InvalidParams('invalid_message_quote')
    if (input.action === 'add' && input.quote === null) throw new InvalidParams('invalid_message_quote')
    if (input.quote !== undefined && input.quotes !== undefined) throw new InvalidParams('invalid_message_quote')
    if (input.quotes !== undefined && (!isMessageQuotes(input.quotes) || input.quotes.some(quote => quote.sessionId !== input.sessionId))) throw new InvalidParams('invalid_message_quote')
    if (messageQuotes(input).length && !input.text.trim()) throw new InvalidParams('empty_prompt')
    for (const attachment of input.attachments ?? []) {
      const item = shape<{ uri?: string; uploadId?: string; fileRef?: unknown; name: string }>({ uri: 'string?', uploadId: 'string?', name: 'string' })(attachment)
      if (item.fileRef !== undefined) {
        try { parseDeviceFileRef(item.fileRef) } catch { throw new InvalidParams('invalid_device_file_ref') }
      }
      if ([item.uri, item.uploadId, item.fileRef].filter(value => value !== undefined).length !== 1) throw new InvalidParams('invalid_attachment')
    }
  }
  if ('editId' in input && input.editId !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(input.editId)) throw new InvalidParams('invalid_editId')
  validateOperationMeta(input._meta)
  return input
})

const capabilityRegisterParams = described({ manifest: 'object' }, 'manifest 按 capability-manifest.schema.json 与 parseCapabilityManifest 校验，不合法时以 invalid_capability_* 为原因', function (value: unknown): { manifest: CapabilityManifest } {
  const input = shape<{ manifest: unknown }>({ manifest: 'object' })(value)
  try {
    return { manifest: parseCapabilityManifest(input.manifest) }
  } catch (error) {
    if (isManifestError(error)) throw new InvalidParams(error.reason)
    throw error
  }
})

export const MONKEYAI_METHODS = {
  // ---------- 账号知识库；不经过执行设备的远程通道 ----------
  knowledgeBasesList: request<EnvironmentScope & KnowledgeBaseQuery>('_monkeyai/kb/list', '分页查询账号可访问的知识库', shape({ serverUrl: 'string', userId: 'string', owner: ['all', 'team', 'mine', 'shared'], page: 'number', page_size: 'number', q: 'string?', tag_ids: 'string[]?' })),
  knowledgeBasesGet: request<EnvironmentScope & { id: string; forEdit?: boolean }>('_monkeyai/kb/get', '读取知识库详情和 ETag', shape({ serverUrl: 'string', userId: 'string', id: 'string', forEdit: 'boolean?' })),
  knowledgeBasesImage: request<EnvironmentScope & { id: string }>('_monkeyai/kb/image', '按当前账号读取知识库图标，返回 data URL 和实际路径', shape({ serverUrl: 'string', userId: 'string', id: 'string' })),
  knowledgeAssetsGet: request<EnvironmentScope & { id: string; name: string }>('_monkeyai/kb/assets/get', '按当前账号读取知识库正文图片，返回 data URL 和原始路径', shape({ serverUrl: 'string', userId: 'string', id: 'string', name: 'string' })),
  knowledgeOriginal: request<EnvironmentScope & { id: string; documentId: string; url: string }>('_monkeyai/kb/documents/original', '按当前账号和文档资源路径读取原件', shape({ serverUrl: 'string', userId: 'string', id: 'string', documentId: 'string', url: 'string' })),
  knowledgeImportModels: request<EnvironmentScope & { id: string }>('_monkeyai/kb/imports/models', '列出知识库可用视觉模型', shape({ serverUrl: 'string', userId: 'string', id: 'string' })),
  knowledgeImportUpload: request<EnvironmentScope & { id: string; input: KnowledgeImportInput }>('_monkeyai/kb/imports/upload', '上传原件或使用原上下文继续导入', shape({ serverUrl: 'string', userId: 'string', id: 'string', input: 'object' })),
  knowledgeImportQuery: request<EnvironmentScope & { id: string; kind: 'task' | 'result' | 'progress'; context: string }>('_monkeyai/kb/imports/query', '按上传键读取发送进度，或按上下文查询转换和保存结果', shape({ serverUrl: 'string', userId: 'string', id: 'string', kind: ['task', 'result', 'progress'], context: 'string' })),
  knowledgeBasesSave: request<EnvironmentScope & { id?: string; etag?: string; draftApprovalId?: string; input: KnowledgeBaseInput }>('_monkeyai/kb/save', '创建或修改个人知识库；修改携带原 ETag', shape({ serverUrl: 'string', userId: 'string', id: 'string?', etag: 'string?', draftApprovalId: 'string?', input: 'object' })),
  knowledgeBasesDelete: request<EnvironmentScope & { id: string; etag: string }>('_monkeyai/kb/delete', '按原 ETag 删除个人知识库及文档', shape({ serverUrl: 'string', userId: 'string', id: 'string', etag: 'string' })),
  knowledgePermissionsGet: request<EnvironmentScope & { id: string }>('_monkeyai/kb/permissions/list', '读取个人知识库授权与原 ETag', shape({ serverUrl: 'string', userId: 'string', id: 'string' })),
  knowledgePermissionsSet: request<EnvironmentScope & { id: string; etag: string; grants: KnowledgeGrantInput[] }>('_monkeyai/kb/permissions/update', '按原 ETag 整体保存知识库读写授权', shape({ serverUrl: 'string', userId: 'string', id: 'string', etag: 'string', grants: 'array' })),
  knowledgeDocumentsRestudy: request<EnvironmentScope & { id: string; documentId: string }>('_monkeyai/kb/documents/restudy', '将有内容写入权限的文档重新入队学习', shape({ serverUrl: 'string', userId: 'string', id: 'string', documentId: 'string' })),
  knowledgeDocumentsList: request<EnvironmentScope & KnowledgeDocumentQuery>('_monkeyai/kb/documents/list', '分页查询文档学习状态，不读取正文', shape({ serverUrl: 'string', userId: 'string', id: 'string', page: 'number', page_size: 'number', q: 'string?', status: 'string?' })),
  knowledgeDocumentsGet: request<EnvironmentScope & { id: string; documentId: string }>('_monkeyai/kb/documents/get', '读取指定知识库中的文档正文', shape({ serverUrl: 'string', userId: 'string', id: 'string', documentId: 'string' })),
  knowledgeDocumentsSave: request<EnvironmentScope & { id: string; documentId?: string; input: KnowledgeDocumentInput | KnowledgeDocumentRename }>('_monkeyai/kb/documents/save', '按内容写权限新增文档、修改正文或仅更新标题，已有文档携带读取版本', shape({ serverUrl: 'string', userId: 'string', id: 'string', documentId: 'string?', input: 'object' })),
  knowledgeDocumentsMove: request<EnvironmentScope & { id: string; documentId: string; input: KnowledgeDocumentMove }>('_monkeyai/kb/documents/move', '按原版本移动可写知识库节点并调整同级顺序', shape({ serverUrl: 'string', userId: 'string', id: 'string', documentId: 'string', input: 'object' })),
  knowledgeDocumentsBatch: request<EnvironmentScope & { id: string; input: KnowledgeDocumentBatch }>('_monkeyai/kb/documents/batch', '按节点原版本批量移动或递归删除，返回逐项结果', shape({ serverUrl: 'string', userId: 'string', id: 'string', input: 'object' })),
  knowledgeDocumentsDelete: request<EnvironmentScope & { id: string; documentId: string; expectedRevision?: number }>('_monkeyai/kb/documents/delete', '按原版本删除有内容写入权限的文档', shape({ serverUrl: 'string', userId: 'string', id: 'string', documentId: 'string', expectedRevision: 'number?' })),
  directories: { name: '_monkeyai/directories/list', direction: 'client→runtime', kind: 'request', summary: '浏览执行设备目录，供新会话或项目选择工作区', params: shape<DirectoryRequest>({ path: 'string?', offset: 'number?', revision: 'string?' }) },
  directoryCreate: request<DirectoryCreateRequest>('_monkeyai/directories/create', '在执行设备的已有目录下新建一个文件夹，不覆盖已有路径', shape({ path: 'string', name: 'string' })),
  // ---------- 能力 ----------
  capabilitiesRegister: request<{ manifest: CapabilityManifest }>('_monkeyai/capabilities/register', '注册或更新一项能力：同 id 再注册即更新，注册它的连接断开即注销', capabilityRegisterParams),
  capabilitiesUnregister: request<{ id: string }>('_monkeyai/capabilities/unregister', '注销本连接注册的一项能力', shape(byId)),
  capabilitiesList: request<Record<string, never>>('_monkeyai/capabilities/list', '在线能力与注册表 revision', shape({})),
  // ---------- 当前账号积分（只读） ----------
  billingAccount: request<{ refresh?: boolean }>('_monkeyai/billing/account', '当前用户的积分与计费状态', shape({ refresh: 'boolean?' })),
  environmentsList: request<EnvironmentScope & { page: number; page_size: number }>('_monkeyai/environments/list', '当前账号的云电脑分页；不缓存', shape({ serverUrl: 'string', userId: 'string', page: 'number', page_size: 'number' })),
  environmentsGet: request<EnvironmentScope & { id: string }>('_monkeyai/environments/get', '云电脑目标、观察代次与连接就绪状态', shape({ serverUrl: 'string', userId: 'string', id: 'string' })),
  environmentsOperations: request<EnvironmentScope & { id: string; page: number; page_size: number }>('_monkeyai/environments/operations', '云电脑操作记录分页', shape({ serverUrl: 'string', userId: 'string', id: 'string', page: 'number', page_size: 'number' })),
  environmentsSpecifications: request<EnvironmentScope>('_monkeyai/environments/specifications', '全局云电脑规格目录', shape({ serverUrl: 'string', userId: 'string' })),
  environmentsImages: request<EnvironmentScope>('_monkeyai/environments/images', '账号可选系统镜像与默认项；旧服务端返回 null', shape({ serverUrl: 'string', userId: 'string' })),
  environmentsHosts: request<EnvironmentScope & { page: number; page_size: number }>('_monkeyai/environments/hosts', '当前账号已授权的宿主与计价', shape({ serverUrl: 'string', userId: 'string', page: 'number', page_size: 'number' })),
  environmentsRuntime: request<EnvironmentScope & { id: string }>('_monkeyai/environments/runtime', '云电脑 runtime 版本与更新条件', shape({ serverUrl: 'string', userId: 'string', id: 'string' })),
  environmentsChange: request<EnvironmentScope & EnvironmentMutation>('_monkeyai/environments/change', '提交原始幂等键和目标代次；创建绑定规格版本，更新绑定 runtime 版本', described(
    ENVIRONMENT_CHANGE_FIELDS,
    '创建名称不超过 128 UTF-8 字节，绑定规格 ID 与正整数版本、可选宿主和镜像 ID；旧创建可按原键重放。变更绑定环境 ID 和正整数代次，升级另绑定三段版本号。',
    value => {
      const input = shape<EnvironmentScope & EnvironmentMutation>(ENVIRONMENT_CHANGE_FIELDS)(value)
      if (!isEnvironmentMutation(input)) throw new InvalidParams('invalid_environment_input')
      return input
    },
  )),
  billingEntries: request<CreditEntriesQuery>('_monkeyai/billing/entries', '当前用户的积分消费与退款记录', billingEntriesParams),
  // ---------- 用户反馈 ----------
  feedbackSubmit: request<FeedbackSubmitRequest>('_monkeyai/feedback/submit', '以当前账号提交一条反馈：分类、正文、评分和最多 3 张截图；运行时补上客户端版本与平台后经 OAuth 上传', feedbackSubmitParams),
  // ---------- 项目与会话 ----------
  terminalGet: request<{ sessionId: string; slot?: number }>('_monkeyai/terminal/get', '读取会话指定槽位终端，不创建进程', described({ ...session, slot: 'number?' }, '槽位为 0–7，省略使用默认槽位 0', value => {
    const input = shape<{ sessionId: string; slot?: number }>({ ...session, slot: 'number?' })(value)
    if (input.slot !== undefined && (!Number.isInteger(input.slot) || input.slot < 0 || input.slot >= 8)) throw new InvalidParams('invalid_terminal_attachment')
    return input
  })),
  terminalList: request<Record<string, never>>('_monkeyai/terminal/list', '列出执行设备占用活动名额的终端', shape({})),
  terminalOpen: request<TerminalOpen>('_monkeyai/terminal/open', '按明确用户意图与槽位版本创建终端', terminalOpenParams),
  terminalClose: request<TerminalIdentity>('_monkeyai/terminal/close', '只结束指定 runtime 实例中的指定终端', shape({ ...session, runtimeInstanceId: 'string', terminalId: 'string' })),
  schedulesList: request<Record<string, never>>('_monkeyai/schedules/list', '列出本机长期计划', shape({})),
  schedulesAttachmentPreviews: request<{id:string}>('_monkeyai/schedules/attachmentPreviews', '读取计划详情的附件预览', shape(byId)),
  schedulesReview: request<{id:string}>('_monkeyai/schedules/review', '确认已核查的轮次停止，不重发', shape(byId)),
  schedulesRemoveRun: request<{id:string;run:string}>('_monkeyai/schedules/removeRun', '只删除指定计划的一条已结束运行记录', shape({id:'string',run:'string'})),
  schedulesPreview: request<{rule:string;clock:string;endClock?:string;zone:string;startDate?:string;endDate?:string}>('_monkeyai/schedules/preview', '按执行设备日历预览下次时间', shape({rule:'string',clock:'string',endClock:'string?',zone:'string',startDate:'string?',endDate:'string?'})),
  schedulesChanged: notify<{sessionListChanged?:boolean;fromWriter?:boolean}>('_monkeyai/schedules/changed','已提交任务修改，刷新当前任务视图'),
  schedulesSessionReady: notify<{id:string;plan:string;session:string}>('_monkeyai/schedules/sessionReady','手动执行的会话已可打开'),
  schedulesFinished: notify<{id:string;plan?:string;name:string;status:string;session?:string;body?:string}>('_monkeyai/schedules/finished','按计划偏好通知本机页面'),
  schedulesCalendar: request<{start:number;end:number}>('_monkeyai/schedules/calendar','读取所选周的计划安排',shape({start:'number',end:'number'})),
  schedulesRuns: request<{id?:string;run?:string;historyOnly?:boolean}>('_monkeyai/schedules/runs', '待核查记录、最近一百条其他记录及指定轮次', shape({id:'string?',run:'string?',historyOnly:'boolean?'})),
  schedulesTakeRecoveredNotices: request<Record<string, never>>('_monkeyai/schedules/takeRecoveredNotices', '由已订阅的工作台领取恢复时确认的自动跟进停止提醒', shape({})),
  schedulesSave: request<{id:string;revision:number;enabled:boolean;spec:object;copyFrom?:{id:string;revision:number}}>('_monkeyai/schedules/save', '按修订保存计划，复制附件时核对源修订', shape({id:'string',revision:'number',enabled:'boolean',spec:'object',copyFrom:'object?'})),
  schedulesRemove: request<{id:string;revision:number}>('_monkeyai/schedules/remove', '删除指定修订的计划', shape({id:'string',revision:'number'})),
  schedulesRun: request<{id:string;requestId:string}>('_monkeyai/schedules/run', '手动运行一次', shape({id:'string',requestId:'string'})),
  projectsList: request<Record<string, never>>('_monkeyai/projects/list', '列出本机项目', shape({})),
  projectsCreate: request<ProjectInput>('_monkeyai/projects/create', '新建本机项目', shape({ name: 'string', cwd: 'string' })),
  projectsUpdate: request<ProjectUpdate>('_monkeyai/projects/update', '改名、换文件夹，或记住本机项目在侧栏是否展开、任务怎么排', shape({ ...byId, name: 'string?', cwd: 'string?', expanded: 'boolean?', sort: 'string?' })),
  projectsRemove: request<{ id: string }>('_monkeyai/projects/remove', '移除本机项目；只删这条书签，它下面的会话保留并回到主列表', shape({ ...byId })),
  projectsMove: request<ProjectMove>('_monkeyai/projects/move', '调整项目顺序：插到 beforeId 前面，null 表示末尾；返回完整列表', shape({ ...byId, beforeId: 'string|null' })),
  sessionDeliveryResult: request<{ sessionId: string; deliveryId: string; status: 'dispatched' | 'skipped' | 'failed'; reason?: string }>('_monkeyai/session/delivery/result', '确认原始发起连接的一次性展示结果，不重放打开动作', shape({ ...session, deliveryId: 'string', status: ['dispatched', 'skipped', 'failed'], reason: 'string?' })),
  sessionMessages: request<{ sessionId: string; limit?: number; cursor?: string; messageId?: string; direction?: HistoryDirection }>('_monkeyai/session/messages', '按记录边界游标读一页会话历史，可向前或向后', shape({ ...session, limit: 'number?', cursor: 'string?', messageId: 'string?', direction: 'string?' })),
  sessionQueue: request<SessionQueueRequest>('_monkeyai/session/queue', '读取和操作会话待发送列表', queueParams),
  sessionQuoteFileCheck: request('_monkeyai/session/quote-files/check', '检查引用原附件的版本，不接受客户端路径', shape({ ...session, quotes: 'array' })),
  sessionOutline: request<{ sessionId: string }>('_monkeyai/session/outline', '整个会话的用户轮次，供对话大纲列出并定位到某一轮', shape(session)),
  sessionStateGet: request<{ sessionId: string }>('_monkeyai/session/state/get', '读取文件、任务、计划及资源选择的大状态字段', shape(session)),
  sessionToolOutput: request<ToolOutputRequest>('_monkeyai/session/tool_output', '读取某次工具调用的完整输出', shape({ ...session, toolCallId: 'string' })),
  sessionFilesPreview: request<{ sessionId: string; path: string; toolCallId?: string; messageId?: string; metadataOnly?: boolean }>('_monkeyai/session/files/preview', '预览会话改动过的文件；metadataOnly 只返回改动元数据，文件正文另走授权链接', shape({ ...session, path: 'string', toolCallId: 'string?', messageId: 'string?', metadataOnly: 'boolean?' })),
  sessionRename: request<{ sessionId: string; title?: string }>('_monkeyai/session/rename', '手动命名会话，优先于自动标题', shape({ ...session, title: 'string?' })),
  sessionGenerateTitle: request<{ sessionId: string; prompt: string; contentOnly?: boolean }>('_monkeyai/session/generate-title', '复用标题生成且不提交对话；contentOnly 独立总结本次输入并返回容器标题', shape({ ...session, prompt: 'string', contentOnly: 'boolean?' })),
  sessionsDelete: request<SessionsDeleteRequest>('_monkeyai/sessions/delete', '批量删除会话：逐个收尾、删本机记录并释放宿主资源，返回成功与失败清单；不存在的会话按已删除处理。deleteWorkspace 为真时连普通对话的工作区一起删，默认保留', sessionsDeleteParams),
  sessionGoal: request<SessionGoalRequest>('_monkeyai/session/goal', '读取、创建、编辑、暂停、恢复或清除当前会话的持续目标', shape({ ...session, action: ['get', 'create', 'edit', 'pause', 'resume', 'clear'], requestId: 'string?', expectedGoalId: 'string?', expectedGeneration: 'number?', objective: 'string?' })),
  sessionCompact: request<{ sessionId: string }>('_monkeyai/session/compact', '手动压缩会话上下文；会话运行中拒绝，低于压缩目标时跳过', shape(session)),
  sessionFlags: request<{ sessionId: string; pinned?: boolean; archived?: boolean; read?: boolean }>('_monkeyai/session/flags', '置顶、归档或标记已读，只改给出的字段；归档同时取消置顶；read 只向前推进服务端记录的已读时刻', shape({ ...session, pinned: 'boolean?', archived: 'boolean?', read: 'boolean?' })),
  sessionSubscribe: request<{ sessionId: string }>('_monkeyai/session/subscribe', '只登记会话观察者以便接收审批投递，不加载或激活会话；列表页据此给运行中的任务订阅', shape(session)),
  sessionTask: request<SessionTaskRequest>('_monkeyai/session/task', '会话的后台命令：get 读引擎里的实时输出，cancel 停止它；子代理用标准 session/cancel 停止', shape({ ...session, taskId: 'string', action: ['get', 'cancel'] })),
  sessionResources: request<{ sessionId: string }>('_monkeyai/session/resources', '会话的资源状态', shape(session)),
  sessionResourcesSet: request<{ sessionId: string; change: ResourcePreferenceChange } & ConfigurationMeta>('_monkeyai/session/resources/set', '修改本会话的资源选择', configurationParams({ ...session, change: 'object' })),
  sessionExpertSet: request<{ sessionId: string; expertId: string } & ConfigurationMeta>('_monkeyai/session/expert/set', '在同一任务内切换执行专家', configurationParams({ ...session, expertId: 'string' })),
  sessionModelSet: request<{ sessionId: string; model: string; thinking?: ModelThinking | null } & ConfigurationMeta>('_monkeyai/session/model/set', '给会话换模型', configurationParams({ ...session, model: 'string', thinking: 'thinking?|null' })),
  sessionMediaModelsSet: request<{ sessionId: string; image?: string | null; video?: string | null } & ConfigurationMeta>('_monkeyai/session/media-models/set', '设置本会话选用的生图、生视频模型；给 null 清除该类型的选择，回到目录第一个', configurationParams({ ...session, image: 'string?|null', video: 'string?|null' })),
  sessionThinkingSet: request<{ sessionId: string; thinking: ModelThinking | null } & ConfigurationMeta>('_monkeyai/session/thinking/set', '修改会话的思考深度', configurationParams({ ...session, thinking: 'thinking|null' })),
  workspaceList: request<{ sessionId: string; path?: string; offset?: number }>('_monkeyai/workspace/list', '列出工作区目录', shape({ ...session, path: 'string?', offset: 'number?' })),
  workspaceRead: request<{ sessionId: string; path: string }>('_monkeyai/workspace/read', '读取工作区文件', shape({ ...session, path: 'string' })),
  workspaceStat: request<{ sessionId: string; path: string }>('_monkeyai/workspace/stat', '读取工作区文件指纹（大小与修改时间）', shape({ ...session, path: 'string' })),
  workspaceResolve: request<WorkspaceResolveRequest>('_monkeyai/workspace/resolve', '批量确认聊天文件引用，保留工作区边界与不可用原因', workspaceResolveParams),
  workspaceChanges: request<{ sessionId: string }>('_monkeyai/workspace/changes', '工作区改动列表', shape(session)),
  workspaceDiff: request<{ sessionId: string; path: string }>('_monkeyai/workspace/diff', '工作区文件差异', shape({ ...session, path: 'string' })),
  workspaceLink: request<{ sessionId: string; path: string; ttl?: number; purpose?: 'resource' | 'download' }>('_monkeyai/workspace/link', '会话文件链接；本机 ttl 毫秒、默认 12 小时、最多 24 小时，远程使用精确文件签名且最多五分钟', shape({ ...session, path: 'string', ttl: 'number?', purpose: 'string?' })),
  fileLink: request<FileLinkRequest>('_monkeyai/files/link', '按完整设备文件引用签发远程链接；精确文件范围，最多五分钟', shape({ fileRef: 'object', purpose: 'string?' })),
  workspacePublish: request<{ sessionId: string; path: string; content: string }>('_monkeyai/workspace/publish', '把一页 HTML 挂到会话下的这个路径上，返回限时地址供内置浏览器打开；同目录的资源从工作区读', shape({ ...session, path: 'string', content: 'string' })),
  sessionWorkspace: request<{ sessionId: string }>('_monkeyai/session/workspace', '会话上下文 { cwd, model?, capabilities?, inputSelection? }；inputSelection 来自活动轮次最近已消费的用户消息，nodeIds 为空表示无引用，无活动轮次时省略；宿主据此开终端与预览，能力每次查询输入引用以支持插话及重启恢复', shape(session)),
  workspaceSearch: request<WorkspaceSearchRequest>('_monkeyai/workspace/search', '按模糊查询搜索工作区里的文件和目录；给会话 id，或首页选好的文件夹', workspaceSearchParams),

  // ---------- 运行时与设置 ----------
  reportingStatus: request<Record<string, never>>('_monkeyai/reporting/status', '当前账号的会话统计上报策略与同步状态，不含会话正文', shape({})),
  authLogoutPrepare: request<Record<string, never>>('_monkeyai/auth/logout/prepare', '宿主退出前暂停设备、停止接收凭据与新输入，收尾会话并尝试排空统计。未确认报告留在当前账号', shape({})),
  runtimeStatus: request<Record<string, never>>('_monkeyai/runtime/status', '运行时诊断信息', shape({})),
  operationGet: request<{ operationId: string }>('_monkeyai/operations/get', '查询当前执行设备的持久操作受理结果；未知结果不自动重放', shape({ operationId: 'string' })),
  uploadCreate: request<UploadRequest>('_monkeyai/uploads/create', '创建绑定设备、会话和摘要的上传槽位；uploadId 重试参数必须相同', shape({ sessionId: 'string', uploadId: 'string', name: 'string', size: 'number', sha256: 'string', purpose: 'string?' })),
  uploadStatus: request<UploadIdentity>('_monkeyai/uploads/status', '查询已落盘偏移和文件引用', shape({ sessionId: 'string', uploadId: 'string' })),
  uploadCancel: request<UploadIdentity>('_monkeyai/uploads/cancel', '取消上传槽位并回收源文件；保留消息附件副本', shape({ sessionId: 'string', uploadId: 'string' })),
  uploadComplete: request<UploadCompleteRequest>('_monkeyai/uploads/complete', '按 operationId 持久受理上传完成；校验摘要后原子发布', shape({ sessionId: 'string', uploadId: 'string', _meta: 'object' })),
  interactionAnswer: request<{ sessionId: string; requestId: string; interactionVersion: string; answerId: string; response: Record<string, unknown>; _meta: { operationId: string } }>('_monkeyai/session/interaction/answer', '按交互版本持久受理唯一答案；operationId 与 answerId 相同，落选回答返回 already_resolved', shape({ sessionId: 'string', requestId: 'string', interactionVersion: 'string', answerId: 'string', response: 'object', _meta: 'object' })),
  runtimeGetRequestLogging: request<{ sessionId?: string }>('_monkeyai/runtime/request-logging/get', '读取本机请求日志开关；提供会话 ID 时返回该会话已生成的日志文件路径', shape({ sessionId: 'string?' })),
  runtimeSetRequestLogging: request<{ enabled: boolean }>('_monkeyai/runtime/request-logging/set', '切换本机当前账号的模型请求日志并保存启动偏好', shape({ enabled: 'boolean' })),
  runtimeRestart: request<Record<string, never>>('_monkeyai/runtime/restart', '重启引擎', shape({})),
  deviceRemoteStatus: request<{ refresh?: boolean }>('_monkeyai/device/remote/status', '宿主能力连接读取本机远程访问状态。refresh 可重试待校验的凭据、唤醒当前重连或刷新服务发现。响应不含凭据', shape({ refresh: 'boolean?' })),
  devicesList: request<Record<string, never>>('_monkeyai/devices/list', '当前账号的设备目录；只给宿主能力连接，服务端身份来自可信发现', shape({})),
  devicesRename: request<{ serverId: string; userId: string; machineId: string; alias: string }>('_monkeyai/devices/rename', '修改设备别名；只给宿主能力连接，核对服务端和账号，不要求目标在线', shape({ serverId: 'string', userId: 'string', machineId: 'string', alias: 'string' })),
  devicesRemove: request<DeviceIdentity>('_monkeyai/devices/remove', '从当前账号的设备列表移除远程设备，仅限宿主能力连接', shape({ serverId: 'string', userId: 'string', machineId: 'string' })),
  devicesConnect: request<{ serverId: string; machineId: string; connectionId?: string }>('_monkeyai/devices/connect', '申请或续期选定设备的访问票据；只给宿主能力连接，不提供 OAuth', shape({ serverId: 'string', machineId: 'string', connectionId: 'string?' })),
  deviceRemoteSet: request<{ enabled: boolean }>('_monkeyai/device/remote/set', '本机用户开启或关闭远程访问；只给宿主能力连接，关闭先断连再同步撤销', shape({ enabled: 'boolean' })),
  deviceRemotePower: request<{ state: 'suspend' | 'resume' }>('_monkeyai/device/remote/power', '宿主休眠前关闭远程连接，恢复后重建授权与隧道；只给能力连接', shape({ state: ['suspend', 'resume'] })),
  pairingCreate: request<Record<string, never>>('_monkeyai/pairing/create', '创建一次性手机配对，返回二维码内容与 60 秒有效期；只给宿主能力连接，secret 不落日志', shape({})),
  pairingStatus: request<{ pairingId: string }>('_monkeyai/pairing/status', '读取配对状态与已加入的设备摘要；只返回脱敏字段，不含任何凭据', shape({ pairingId: 'string' })),
  pairingApprove: request<{ pairingId: string; userCode: string }>('_monkeyai/pairing/approve', '提交用户在手机上看到的 8 位配对码；错 5 次整条配对作废', shape({ pairingId: 'string', userCode: 'string' })),
  pairingCancel: request<{ pairingId: string }>('_monkeyai/pairing/cancel', '丢弃本地配对会话；服务端记录随 TTL 过期', shape({ pairingId: 'string' })),
  gatewayImageModel: request<{ sessionId?: string; modelId?: string }>('_monkeyai/gateway/image-model', '指定或默认图片模型与网关调用凭据，给 sessionId 时附加统计归属请求头；只给能力进程', shape({ sessionId: 'string?', modelId: 'string?' })),
  gatewayVideoModel: request<{ sessionId?: string; modelId?: string }>('_monkeyai/gateway/video-model', '指定或默认视频模型与网关调用凭据，给 sessionId 时附加统计归属请求头；只给能力进程', shape({ sessionId: 'string?', modelId: 'string?' })),
  authLogout: request<Record<string, never>>('_monkeyai/auth/logout', '退出登录：撤销这台设备的网关密钥与 OAuth token，删除凭据文件；宿主随后更新账号索引', shape({})),
  authCredentials: request<{ server: string; tokens?: Record<string, unknown>; gatewayKey?: Record<string, unknown> }>('_monkeyai/auth/credentials', '宿主能力连接向当前服务器交接登录凭据。只给 server 时重读 login 子命令已保存的凭据。校验后按本机开关恢复设备、恢复上报并在后台刷新目录。退出期间拒绝交接', shape({ server: 'string', tokens: 'object?', gatewayKey: 'object?' })),
  configGet: request<Record<string, never>>('_monkeyai/config/get', '设置页视图；mcp[] 的 headers/env 值一律为空串，maskedKeys 列出磁盘上有值的键', shape({})),
  configSync: request<{ kind?: ManagedResourceType | 'model' }>('_monkeyai/config/sync', '刷新指定类别；省略类别时刷新全部服务端目录', shape({ kind: 'string?' })),
  preferencesModelThinkingSet: request<{ model: string; thinking: ModelThinking | null }>('_monkeyai/preferences/model-thinking/set', '记住某模型下次的思考深度', shape({ model: 'string', thinking: 'thinking|null' })),
  preferencesConnectorCredentialSet: request<{ connectorId: string; credentialId: string }>('_monkeyai/preferences/connector-credential/set', '记住明确选择的连接器凭证；改账号默认绑定并清除旧凭证的工具选择，不启用连接器或修改已有会话', shape({ connectorId: 'string', credentialId: 'string' })),
  drafts: request<Record<string, never>>('_monkeyai/drafts', '本机所有未发送的输入草稿，客户端连上后读一次', shape({})),
  draftSet: request<{ target: DraftTarget; draft: ComposerDraft | null }>('_monkeyai/draft/set', '保存或清除一个输入框的草稿；draft 为 null 表示清除', shape({ target: 'object', draft: 'object|null' })),
  resourcesPreferencesChange: request<{ change: DefaultResourceChange }>('_monkeyai/resources/preferences/change', '按单项修改设备的新会话资源默认值', shape({ change: 'object' })),
  resourcesPreferencesSet: request<ResourcePreferences>('_monkeyai/resources/preferences/set', '新会话的资源默认选择', shape({ enabled: 'object', tool_states: 'object', builtin_tools: 'object?', connector_bindings: 'object', knowledge_base_ids: 'string[]?' })),
  configModelsGet: request<{ id: string }>('_monkeyai/config/models/get', '读取个人模型', shape(byId)),
  configModelsRecipients: request<{ id: string }>('_monkeyai/config/models/recipients', '模型的共享对象', shape(byId)),
  configModelsShare: request<{ id: string; user_ids: string[] }>('_monkeyai/config/models/share', '共享模型', shape({ ...byId, user_ids: 'string[]' })),
  configModelsUnshare: request<{ id: string; user_ids: string[] }>('_monkeyai/config/models/unshare', '撤销模型共享', shape({ ...byId, user_ids: 'string[]' })),
  configModelsSave: request<CatalogWriteMeta & { id?: string; draftApprovalId?: string; input: UserModelInput }>('_monkeyai/config/models/save', '新建或修改个人模型', shape({ id: 'string?', draftApprovalId: 'string?', input: 'object', _meta: 'object?' })),
  configModelsDiscover: request<DiscoverModelsInput>('_monkeyai/config/models/discover', '新增模型前用填写的接口地址和密钥向服务商拉取可选型号；运行时代发请求，密钥只用于本次', shape({ protocol: CHAT_PROTOCOLS, base_url: 'string', api_key: 'string' })),
  configModelsCreateMany: request<CatalogWriteMeta & { inputs: CreateUserModelInput[] }>('_monkeyai/config/models/create-many', '批量新建个人模型：先全部校验再逐条创建并汇报每条结果，目录只刷新一次', modelsCreateManyParams),
  configModelsTest: request<ModelTestRequest>('_monkeyai/config/models/test', '发一次最小请求确认模型能调通：给 id 测已保存的模型（经网关），给接入信息测还没保存的草稿（直连服务商）；调不通是正常结果，带分类原因返回', modelTestParams),
  configModelsDelete: request<CatalogWriteMeta & { id: string }>('_monkeyai/config/models/delete', '删除个人模型', shape({ ...byId, _meta: 'object?' })),
  configModelsDefault: request<{ id: string }>('_monkeyai/config/models/default', '设置默认模型', shape(byId)),
  configMcpSet: request<CatalogWriteMeta & { servers?: unknown[] }>('_monkeyai/config/mcp/set', '保存本机 MCP 配置；同名服务器里值为空串的 header/env 键保留已保存的值，非空覆盖，缺失即删除', shape({ servers: 'array?', _meta: 'object?' })),
  configMcpTest: request<{ server: LocalMcpServer }>('_monkeyai/config/mcp/test', '测试一条本机 MCP 配置：值为空串的 header/env 键用同名服务器已保存的值补齐，握手并列出工具；不保存，结果不含凭据', shape({ server: 'object' })),
  configRulesSet: request<{ content?: string }>('_monkeyai/config/rules/set', '保存本机规则', shape({ content: 'string?' })),
  configWorkspaceSet: request<{ additional_directories?: string[] }>('_monkeyai/config/workspace/set', '保存额外工作目录；引擎只在启动时读取它，返回值的 requiresRestart 为 true 时需重启引擎才生效', shape({ additional_directories: 'string[]?' })),
  configDisplaySet: request<{ tool_summaries?: boolean; tool_use_summaries?: boolean }>('_monkeyai/config/display/set', '保存摘要偏好；tool_summaries 为旧展示偏好，tool_use_summaries 仅控制当前和后续会话的执行中进度摘要生成，默认关闭；执行后批次小结不再生成', shape({ tool_summaries: 'boolean?', tool_use_summaries: 'boolean?' })),
  configGoalsSet: request<GoalPreferences>('_monkeyai/config/goals/set', '保存新建持续目标的默认 Token 预算；正安全整数，null 恢复系统默认的 200000000 Token，不改变已有目标', shape({ default_token_budget: 'number|null' })),
  configExpertsSet: request<CatalogWriteMeta & { experts?: unknown[] }>('_monkeyai/config/experts/set', '保存本机专家', shape({ experts: 'array?', _meta: 'object?' })),
  configSkillsImport: request<{ path: string }>('_monkeyai/config/skills/import', '导入本机技能', shape({ path: 'string' })),
  configSkillsRemove: request<{ name: string }>('_monkeyai/config/skills/remove', '移除本机技能', shape({ name: 'string' })),
  groupsSearch: request<{ q: string; limit?: number }>('_monkeyai/groups/search', 'q 为空时列出全部共享候选分组，按名称搜索时最多返回 limit 个', shape({ q: 'string', limit: 'number?' })),
  usersSearch: request<{ q: string; limit?: number }>('_monkeyai/users/search', '搜索用户（共享对象）', shape({ q: 'string', limit: 'number?' })),

  // ---------- 服务端资源 ----------
  resourcesGet: request<{ kind: ManagedResourceType; id: string; forEdit?: boolean }>('_monkeyai/resources/get', '读取资源详情', shape({ kind: MANAGED_RESOURCE_TYPES, ...byId, forEdit: 'boolean?' })),
  resourcesExpertsDetails: request<{ id: string }>('_monkeyai/resources/experts/details', '按需读取专家指令与依赖，不准备技能包', shape(byId)),
  resourcesExpertsDiscover: request<{ path: string; reuseOnly?: ExpertDependencyKind[] }>('_monkeyai/resources/experts/discover', '只读预检专家 ZIP，核对指定类型的个人依赖能否复用', shape({ path: 'string', reuseOnly: 'string[]?' })),
  resourcesExpertsImport: request<{ path: string; sha256: string; connectors: Record<string, string>; knowledgeBases?: Record<string,string>; progressId?: string; reuseOnly?: ExpertDependencyKind[] }>('_monkeyai/resources/experts/import', '核对 ZIP 摘要，首次写入前核对只能复用的依赖，再按顺序导入；携带 progressId 时上报步骤', shape({ path: 'string', sha256: 'string', connectors: 'object', knowledgeBases: 'object?', progressId: 'string?', reuseOnly: 'string[]?' })),
  resourcesSave: request<CatalogWriteMeta & { kind: ManagedResourceType; id?: string; etag?: string; draftApprovalId?: string; input: ResourceInputs[ManagedResourceType] }>('_monkeyai/resources/save', '新建或修改资源', shape({ kind: MANAGED_RESOURCE_TYPES, id: 'string?', etag: 'string?', draftApprovalId: 'string?', input: 'object', _meta: 'object?' })),
  resourcesDelete: request<CatalogWriteMeta & { kind: ManagedResourceType; id: string; etag: string }>('_monkeyai/resources/delete', '删除资源', shape({ kind: MANAGED_RESOURCE_TYPES, ...byId, etag: 'string', _meta: 'object?' })),
  // 不可共享的类型由资源客户端给出明确原因，这里只要求是字符串
  resourcesMine: request<EnvironmentScope & { kind: ShareableResourceType; page: number }>('_monkeyai/resources/mine', '分页读取本人的正式资源和草稿摘要', shape({ serverUrl: 'string', userId: 'string', kind: ['model', 'rule', 'skill', 'expert', 'connector', 'kb'], page: 'number' })),
  resourcesShareHistory: request<EnvironmentScope & { kind: ShareableResourceType; id: string }>('_monkeyai/resources/share-history', '读取本人指定资源的分享审核记录', shape({ serverUrl: 'string', userId: 'string', kind: ['model', 'rule', 'skill', 'expert', 'connector', 'kb'], id: 'string' })),
  resourcesMemberPolicy: request<EnvironmentScope>('_monkeyai/resources/member-policy', '查询当前账号六类资源的写入与分享策略', shape({ serverUrl: 'string', userId: 'string' })),
  resourcesRecipients: request<{ kind: ShareableResourceType; id: string }>('_monkeyai/resources/recipients', '资源的直接共享对象 { users, groups }', shape({ kind: 'string', ...byId })),
  resourcesShare: request<{ kind: ShareableResourceType; id: string; user_ids?: string[]; group_ids?: string[]; remove?: boolean }>('_monkeyai/resources/share', '共享或撤销共享资源', shape({ kind: 'string', ...byId, user_ids: 'string[]?', group_ids: 'string[]?', remove: 'boolean?' })),
  resourcesSkillsContent: request<{ id: string }>('_monkeyai/resources/skills/content', '读取技能包的 SKILL.md', shape(byId)),
  resourcesSkillTags: request<Record<string, never>>('_monkeyai/resources/skills/tags', '读取技能标签目录', shape({})),
  resourcesExpertTags: request<Record<string, never>>('_monkeyai/resources/experts/tags', '读取专家标签目录', shape({})),
  resourcesConnectorTags: request<Record<string, never>>('_monkeyai/resources/connectors/tags', '读取连接器标签目录', shape({})),
  // 只按目录里的 id 找路径，界面不能让 runtime 带凭证去读任意地址
  resourcesImage: request<{ kind: ResourceImageKind; id: string; expectedPath?: string }>('_monkeyai/resources/image', '读取专家头像或连接器图标，返回 data URL', shape({ kind: RESOURCE_IMAGE_KINDS, ...byId, expectedPath: 'string?' })),
  resourcesSkillPrepare: request<{ id: string }>('_monkeyai/resources/skills/prepare', '按明确选择准备技能，不修改默认值', shape(byId)),
  resourcesSkillPackages: request<{ ids: string[] }>('_monkeyai/resources/skills/packages', '技能包准备状态', shape({ ids: 'string[]' })),
  resourcesSkillRetry: request<{ id: string }>('_monkeyai/resources/skills/retry', '重试一个技能包', shape(byId)),
  resourcesSkillsManifest: request<{ id: string }>('_monkeyai/resources/skills/manifest', '读取技能清单', shape(byId)),
  resourcesSkillsDiscover: request<{ paths: string[] }>('_monkeyai/resources/skills/discover', '解析待导入的技能路径', shape({ paths: 'string[]' })),
  resourcesSkillsImport: request<CatalogWriteMeta & { path: string; id?: string; etag?: string }>('_monkeyai/resources/skills/import', '导入或替换技能包', shape({ path: 'string', id: 'string?', etag: 'string?', _meta: 'object?' })),
  resourcesSkillsCreate: request<CatalogWriteMeta & { name: string; description: string; content: string }>('_monkeyai/resources/skills/create', '新建 Markdown 技能', shape({ name: 'string', description: 'string', content: 'string', _meta: 'object?' })),
  resourcesConnectorsCredentials: request<{ id: string }>('_monkeyai/resources/connectors/credentials', '连接器的凭证列表', shape(byId)),
  resourcesConnectorsCredentialsGet: request<{ id: string; credentialId: string }>('_monkeyai/resources/connectors/credentials/get', '读取凭证', shape({ ...byId, credentialId: 'string' })),
  resourcesConnectorsCredentialsCreate: request<CatalogWriteMeta & { id: string; input: CredentialInput }>('_monkeyai/resources/connectors/credentials/create', '新建凭证', shape({ ...byId, input: 'object', _meta: 'object?' })),
  resourcesConnectorsCredentialsUpdate: request<{ id: string; credentialId: string; input: CredentialPatch; etag: string }>('_monkeyai/resources/connectors/credentials/update', '修改凭证', shape({ ...byId, credentialId: 'string', input: 'object', etag: 'string' })),
  resourcesConnectorsCredentialsRevoke: request<{ id: string; credentialId: string; etag: string }>('_monkeyai/resources/connectors/credentials/revoke', '撤销凭证', shape({ ...byId, credentialId: 'string', etag: 'string' })),
  resourcesConnectorsTest: request<{ id: string; credentialId?: string }>('_monkeyai/resources/connectors/test', '测试连接器', shape({ ...byId, credentialId: 'string?' })),
  resourcesConnectorsTools: request<{ id: string; credentialId?: string }>('_monkeyai/resources/connectors/tools', '连接器的工具目录', shape({ ...byId, credentialId: 'string?' })),
  resourcesConnectorsAuthorize: request<{ id: string; name: string; credentialId?: string; etag?: string }>('_monkeyai/resources/connectors/authorize', '发起连接器授权', shape({ ...byId, name: 'string', credentialId: 'string?', etag: 'string?' })),
  resourcesConnectorsAuthorization: request<{ id: string }>('_monkeyai/resources/connectors/authorization', '连接器授权状态', shape(byId)),

  // ---------- 设计资源 ----------
  // config 是唯一用固定路径拼的控制面请求；服务端默认返回的 base 即 {monkeyaiServer}/api/v1/design-resources
  designResourcesConfig: request<Record<string, never>>('_monkeyai/design/resources/config', '读取设计资源来源配置：respub base、本地 base 与当前快照；不含任何 secret', shape({})),
  designResourcesToken: request<{ target: 'respub' | 'monkeyai-media' }>('_monkeyai/design/resources/token', '按目标申请短期设计资源 token：respub 用于 hub，monkeyai-media 仅用于本地媒体；machine_id 由 runtime 自行填充，token 只留在内存', shape({ target: ['respub', 'monkeyai-media'], refresh: 'boolean?' })),

  // ---------- 运行时 → 客户端 ----------
  expertImportProgress: notify<{ progressId: string; progress: ExpertImportProgress }>('_monkeyai/resources/experts/import_progress', '本机专家导入的当前步骤与已完成数量，仅通知发起连接'),
  skillPackagesChanged: notify<SkillPackagesChanged>('_monkeyai/resources/skills/packages/changed', '技能包状态增量'),
  sessionState: notify<SessionStateNotification>('_monkeyai/session/state', '会话元信息变化（状态、标题、模型等）'),
  sessionInteractionRequest: ask<InteractionReference>('_monkeyai/session/interaction/request', '按投递引用读取交互正文；回答仍走持久受理入口'),
  sessionDelivery: notify<import('./deliverables').SessionDeliveryNotification>('_monkeyai/session/delivery', '明确交付事实与仅面向发起连接的一次性展示意图'),
  sessionMessage: notify<SessionMessageNotification>('_monkeyai/session/message', '按 ID 更新完整消息，与实时增量分开处理'),
  sessionHistoryChanged: notify<SessionHistoryChangedNotification>('_monkeyai/session/history_changed', '超大实时正文已持久保存，按修订通过 HTTP 刷新历史'),
  sessionDeleted: notify<{ sessionId: string }>('_monkeyai/session/deleted', '会话已从本机删除；单删与批删都逐个通知所有在线客户端'),
  sessionResourcesChanged: notify<SessionResourceState>('_monkeyai/session/resources/changed', '会话资源状态变化'),
  sessionRequestCancelled: notify<{ sessionId: string; requestId: string; toolCallId?: string; interactionVersion?: string; reason?: string }>('_monkeyai/session/request_cancelled', '审批或提问已结束：首答、引擎撤回或切换免审批；版本化客户端按 interactionVersion 关闭对应提示'),
  sessionToolProgress: notify<SessionToolProgressNotification>('_monkeyai/session/tool_progress', '本轮工具执行的进度快照：按更大的 sequence 原地替换进度条，轮次结束即清除；瞬态，不持久化也不回放'),
  sessionToolSummary: notify<SessionToolSummaryNotification>('_monkeyai/session/tool_summary', '一批工具完成后的展示小结，按 toolCallIds 补到已发出的工具卡上；历史随工具记录一起回放'),
  capabilitiesChanged: notify<CapabilitiesSnapshot>('_monkeyai/capabilities/changed', '在线能力变化'),
  capabilitySession: ask<CapabilitySessionRequest>('_monkeyai/capability/session', '会话状态变化，发给声明了 lifecycle 的能力；启用过的会话必须得到应答'),
  capabilityReset: ask<CapabilityResetRequest>('_monkeyai/capability/reset', '引擎重启：能力作废旧凭据、重新注册后应答'),
  sessionQuestion: ask<{ sessionId: string; requestId: string; questions: unknown[] }>('_monkeyai/session/question', '引擎向用户提问（请求，需要回答）'),
  configChanged: notify<Record<string, never>>('_monkeyai/config/changed', '设置页数据需要重新读取'),
  deviceRemoteChanged: notify<Record<string, never>>('_monkeyai/device/remote/changed', '本机远程访问状态变化，宿主重新读取状态'),
  authChanged: notify<Record<string, never>>('_monkeyai/auth/changed', '账号或凭据已切换：按旧身份派生的缓存（设计资源 token、config、快照）全部作废，下次请求用新身份重新获取'),
} as const

export type MonkeyaiMethodKey = keyof typeof MONKEYAI_METHODS

/** 表里所有方法名，供测试与文档使用 */
export function monkeyaiMethodNames(direction?: MethodDirection): string[] {
  return Object.values(MONKEYAI_METHODS).filter((spec) => !direction || spec.direction === direction).map((spec) => spec.name)
}

export type FieldContract = { type: Kind; optional?: true; nullable?: true } | { enum: string[] }

export interface MethodContract {
  name: string
  direction: MethodDirection
  kind: MethodSpec['kind']
  summary: string
  /** 客户端发来的请求才有：参数逐字段的规则；未列出的字段原样透传。checks 是形状之外的检查 */
  params?: { fields: Record<string, FieldContract>; checks?: string }
}

function fieldContract(rule: Rule): FieldContract {
  if (Array.isArray(rule)) return { enum: [...rule] }
  let text = rule as string
  const nullable = text.endsWith('|null')
  if (nullable) text = text.slice(0, -'|null'.length)
  const optional = text.endsWith('?')
  if (optional) text = text.slice(0, -1)
  return { type: text as Kind, ...(optional ? { optional: true as const } : {}), ...(nullable ? { nullable: true as const } : {}) }
}

/** 整张方法表的可导出形式（packages/contract 写成 methods.json，供其它语言的内核对照） */
export function methodContract(): MethodContract[] {
  return Object.values(MONKEYAI_METHODS).map((spec: MethodSpec) => {
    const described = spec.direction === 'client→runtime' ? descriptions.get(spec.params) : undefined
    if (spec.direction === 'client→runtime' && !described) throw new Error(`method ${spec.name} has an undescribed params validator`)
    return {
      name: spec.name,
      direction: spec.direction,
      kind: spec.kind,
      summary: spec.summary,
      ...(described ? { params: { fields: Object.fromEntries(Object.entries(described.fields).map(([key, rule]) => [key, fieldContract(rule)])), ...(described.checks ? { checks: described.checks } : {}) } } : {}),
    }
  })
}

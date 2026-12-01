/**
 * [INPUT]: 依赖服务端本人资源分页、审核申请摘要与逐项分享对象。
 * [OUTPUT]: 提供作者清单、审核单和按接收人返回的当前分享状态。有效授权独立解析。
 * [POS]: 桌面账号代理和手机账号 HTTP 共用同一套审核展示契约。 编辑投影保留顶层身份，按字段回填草稿并屏蔽脱敏值。 详情供表单读取当前审核意见；知识库返回当前直接授权。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ROOT_GROUP_ID, type ResourceRecipients, type ShareableResourceType } from './resources.ts'

export type EditDetail<T> = { resource: T; etag?: string }
export type EditVersion = string | { draftApprovalId: string }
export function resourceEditVersion(detail?: { etag?: string; resource: { approval_id?: string } } | null): EditVersion | undefined {
  return detail?.etag || (detail?.resource.approval_id ? { draftApprovalId: detail.resource.approval_id } : undefined)
}

/** 编辑详情保留顶层身份与版本。草稿中的空值是显式修改，脱敏地址不得从正式版回填。 */
export function resourceForEditing<T extends object>(resource: T): T & { url_redacted?: boolean; base_url_redacted?: boolean; oauth_config_redacted?: boolean } {
  if (!('draft' in resource) || resource.draft == null) return resource
  const draft = object(resource.draft)
  const fields = ['name', 'description', 'content', 'prompt', 'default_model_id', 'rule_ids', 'skill_ids', 'knowledge_base_ids', 'connectors', 'tag_ids',
    'display_name', 'model_id', 'protocol', 'kind', 'provider', 'advanced_config', 'image_config', 'video_config', 'api_key_configured',
    'url', 'base_url', 'skip_tls_verify', 'authorization_mode', 'authorization_method', 'oauth_config', 'oauth_client_secret_configured']
  const edit = { ...resource, ...Object.fromEntries(fields.filter(key => key in draft).map(key => [key, draft[key]])) }
  for (const key of ['url', 'base_url', 'oauth_config']) {
    if (draft[key + '_redacted'] === true) Object.assign(edit, { [key]: key === 'oauth_config' ? undefined : '', [key + '_redacted']: true })
  }
  return edit
}

export interface MemberResourceItem {
  id: string
  name: string
  status: 'pending' | 'rejected' | null
  approvalId: string | null
  reason: string
  effective: boolean
}

export interface EditReview {
  status: 'pending' | 'rejected'
  reason: string
  ticket: string
  effective: boolean
}

/** 编辑器与表单使用同一份资源详情，避免展示上一张审核单的意见。 */
export function readEditReview(value: unknown): EditReview | undefined {
  if (!value || typeof value !== 'object') return undefined
  const row = value as Record<string, unknown>
  if ((row.review_status !== 'pending' && row.review_status !== 'rejected') ||
      typeof row.approval_id !== 'string' || !row.approval_id || typeof row.has_effective_content !== 'boolean') return undefined
  return { status: row.review_status, reason: string(row.reason ?? ''), ticket: row.approval_id, effective: row.has_effective_content }
}

export interface ReviewTarget {
  type: ShareableResourceType
  id: string
  subject_type: 'user' | 'group'
  subject_id: string
  access_level: 'read_only' | 'read_write'
  withdrawn: boolean
}

export interface MemberReview {
  id: string
  status: 'pending' | 'approved' | 'rejected'
  action: 'create' | 'update' | 'share' | 'permissions'
  kind: ShareableResourceType
  resourceId: string
  name: string
  reason: string
  waiting: boolean
  targets: ReviewTarget[]
}

export interface ResourceShareState {
  recipients: ResourceRecipients
  directAccess?: ReadonlyMap<string, ReviewTarget['access_level'] | undefined>
  reviews: MemberReview[]
  pending?: PendingShare[]
}

export interface PendingShare {
  subject_type: ReviewTarget['subject_type']
  subject_id: string
  name: string
  approval_id: string
  status: 'pending' | 'waiting_for_content'
  requested_access_level: ReviewTarget['access_level']
  effective_access_level: ReviewTarget['access_level'] | null
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('invalid_resource_review_response')
  return value as Record<string, unknown>
}

function string(value: unknown): string {
  if (typeof value !== 'string') throw Error('invalid_resource_review_response')
  return value
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) throw Error('invalid_resource_review_response')
  return value as T
}

const kinds = ['model', 'kb', 'expert', 'skill', 'rule', 'connector'] as const

export async function readResourceInventory(pageAt: (page: number) => Promise<unknown>, signal?: AbortSignal): Promise<MemberResourceItem[]> {
  const inventory = new Map<string, MemberResourceItem>()
  let lastPage = Infinity
  for (let page = 1; ; page++) {
    if (signal?.aborted) throw Error('aborted')
    const result = await pageAt(page)
    if (result === null) return []
    const { items, total } = object(result)
    if (!Array.isArray(items) || typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) throw Error('invalid_resource_review_response')
    lastPage = Math.min(lastPage, Math.ceil(total / 100))
    for (const item of items) {
      const row = object(item)
      if (typeof row.has_effective_content !== 'boolean') throw Error('invalid_resource_review_response')
      if (row.review_status === null && !row.has_effective_content) throw Error('invalid_resource_review_response')
      const id = string(row.id)
      inventory.set(id, { id, name: string(row.name), status: row.review_status === null ? null : oneOf(row.review_status, ['pending', 'rejected'] as const),
        approvalId: row.review_status === null ? null : string(row.approval_id), reason: string(row.reason ?? ''), effective: row.has_effective_content })
    }
    if (items.length < 100 || page >= lastPage) return [...inventory.values()]
  }
}

export function memberReview(value: unknown, userId: string): MemberReview {
  const row = object(value), summary = object(row.summary)
  if (row.requester_id !== userId || typeof row.waiting_for_content !== 'boolean') throw Error('invalid_resource_review_response')
  const action = oneOf(row.action, ['create', 'update', 'share', 'permissions'] as const)
  const targets: ReviewTarget[] = []
  if (action === 'share' || action === 'permissions') {
    if (!Array.isArray(summary.items)) throw Error('invalid_resource_review_response')
    for (const raw of summary.items) {
      const item = object(raw)
      if (typeof item.withdrawn !== 'boolean') throw Error('invalid_resource_review_response')
      targets.push({ type: oneOf(item.type, kinds), id: string(item.id), subject_id: string(item.subject_id),
        access_level: oneOf(item.access_level, ['read_only', 'read_write'] as const),
        subject_type: oneOf(item.subject_type, ['user', 'group'] as const), withdrawn: item.withdrawn })
    }
  }
  return { id: string(row.id), kind: oneOf(row.resource_type, kinds), resourceId: string(row.resource_id), targets,
    status: oneOf(row.status, ['pending', 'approved', 'rejected'] as const), action, reason: string(row.reason ?? ''),
    name: string(summary.display_name ?? summary.name ?? row.resource_id), waiting: row.waiting_for_content }
}

export function readPendingShares(pending_shares: unknown): PendingShare[] | undefined {
  if (pending_shares !== undefined && !Array.isArray(pending_shares)) throw Error('invalid_resource_review_response')
  const levels = ['read_only', 'read_write'] as const
  return pending_shares?.map((raw: unknown): PendingShare => {
    const row = object(raw)
    return {
      subject_type: oneOf(row.subject_type, ['user', 'group'] as const), subject_id: string(row.subject_id),
      name: string(row.name), approval_id: string(row.approval_id), status: oneOf(row.status, ['pending', 'waiting_for_content'] as const),
      requested_access_level: oneOf(row.requested_access_level, levels),
      effective_access_level: row.effective_access_level === null ? null : oneOf(row.effective_access_level, levels),
    }
  })
}

export function resourceShareState(response: unknown, userId: string, kind: ShareableResourceType, id: string, unpublished = false): ResourceShareState | null {
  if (response === null) return null
  const { grants, requests, pending_shares } = object(response)
  if (!Array.isArray(grants) || !Array.isArray(requests)) throw Error('invalid_resource_review_response')
  const pending = readPendingShares(pending_shares)
  const recipients: ResourceRecipients = { users: [], groups: [] }
  const directAccess = kind === 'kb' ? new Map<string, ReviewTarget['access_level'] | undefined>() : undefined
  for (const raw of grants) {
    const grant = object(raw)
    const group = grant.all_users === true ? ROOT_GROUP_ID : grant.group_id
    if (Boolean(grant.user_id) === Boolean(group)) throw Error('invalid_resource_review_response')
    const subjectId = string(group || grant.user_id)
    if (directAccess) directAccess.set((group ? 'group/' : 'user/') + subjectId,
      grant.access_level == null ? undefined : oneOf(grant.access_level, ['read_only', 'read_write'] as const))
    const summary = group ? grant.group : grant.user
    const detail = summary == null ? {} : object(summary)
    if (detail.id !== undefined && detail.id !== subjectId) throw Error('invalid_resource_review_response')
    const name = string(detail.name ?? subjectId) || subjectId
    if (group) recipients.groups.push({ id: subjectId, name, ...(detail.parent_id != null && { parent_id: string(detail.parent_id) }) })
    else if (subjectId !== userId) recipients.users.push({ id: subjectId, name, ...(detail.email != null && { email: string(detail.email) }) })
  }
  const reviews = requests.flatMap(raw => {
    const review = memberReview(raw, userId)
    const targets = review.targets.filter(item => item.type === kind && item.id === id)
    if (!targets.length) return []
    const onlyThisResource = review.targets.every(item => item.withdrawn || item.type === kind && item.id === id)
    return [{ ...review, targets, waiting: pending === undefined
      ? review.waiting && targets.some(item => !item.withdrawn) && (unpublished || onlyThisResource)
      : pending.some(item => item.approval_id === review.id && item.status === 'waiting_for_content') }]
  })
  return { recipients, reviews, pending, directAccess }
}

/**
 * [INPUT]: 依赖资源归属、标签与带版本详情契约。列表也接收仅供作者查看的首版占位行。
 * [OUTPUT]: 提供知识库图标读取与上传草稿、权限、带版本授权与文档写入契约、目录分页及内置连接器标识。原件格式与正文可编辑性分别建模，正文上限为 16 MiB，替换草稿文件上限为 1 MiB，原件导入上限为 100 MiB。阅读器和聊天取图共用位图 MIME 映射。文档标题独立于原件名称，可按版本单独修改。
 * [POS]: 独立账号资源契约；会话按库选择，runtime 收窄服务端 MCP 的访问范围。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { GroupSummary, ResourceOwnership, ResourceTag } from './resources'
import type { UserSummary } from './models'
import type { PendingShare } from './resource-reviews'

export const KNOWLEDGE_BASE_CONNECTOR_ID = 'c7b5d0e2-4a1f-4f3e-9b2a-0d6e8c5f1a73'
/** 与服务端 kb_search 的单次检索库数上限保持一致。 */
export const KNOWLEDGE_SELECTION_LIMIT = 50
export const KNOWLEDGE_DRAFT_FILE_MAX_BYTES = 1024 * 1024
export const KNOWLEDGE_DOCUMENT_MAX_BYTES = 16 * 1024 * 1024
export const KNOWLEDGE_ORIGINAL_MAX_BYTES = 100 * 1024 * 1024
export const KNOWLEDGE_IMPORT_ACCEPT = '.txt,.md,.markdown,.html,.htm,.svg,.csv,.docx,.xls,.xlsx,.pptx,.pdf,.jpg,.jpeg,.png,.webp'

export function knowledgeImageMime(format: unknown) {
  switch (format) {
    case 'jpg': return 'image/jpeg'
    case 'png': return 'image/png'
    case 'webp': return 'image/webp'
  }
}

export type KnowledgeImportInput = { parent_id?: string; model_id?: string; title?: string } & (
  | { file_name: string; data_base64: string; upload_key: string; import_context?: never }
  | { import_context: string; file_name?: never; data_base64?: never; upload_key?: never }
)
export interface KnowledgeImportResult {
  status: 'pending' | 'completed' | 'failed'
  task_context?: string
  import_context?: string
  poll_after_seconds?: number
  document_id?: string
  error?: string
  retryable?: boolean
  restart_required?: boolean
}
export const KNOWLEDGE_PAGE_SIZE = 20
export const KNOWLEDGE_DIRECTORY_PAGE_SIZE = 100
export const KNOWLEDGE_DOCUMENT_STATUSES = ['pending', 'learning', 'learned', 'failed'] as const
export type KnowledgeDocumentStatus = typeof KNOWLEDGE_DOCUMENT_STATUSES[number]
export type KnowledgeAccessLevel = 'read_only' | 'read_write'
export interface KnowledgePermissions {
  effective_access_level: KnowledgeAccessLevel | ''
  can_read: boolean
  can_write_content: boolean
  can_manage_permissions: boolean
  can_manage_knowledge_base: boolean
  can_delete_knowledge_base: boolean
}
export interface KnowledgeGrantInput {
  user_id?: string
  group_id?: string
  all_users?: boolean
  access_level: KnowledgeAccessLevel
}
export interface KnowledgeGrant {
  id: string
  user_id?: string | null
  group_id?: string | null
  all_users?: boolean
  access_level: KnowledgeAccessLevel
  user?: UserSummary | null
  group?: GroupSummary | null
}
export interface KnowledgeGrantsDetail { grants: KnowledgeGrant[]; revision?: number; etag?: string; pending_shares?: PendingShare[] }
export interface KnowledgeBase extends ResourceOwnership {
  draft?: { name: string; description?: string }
  has_effective_content?: true
  review_status?: 'pending' | 'rejected'
  approval_id?: string
  reason?: string
  id: string
  name: string
  /** 当前账号可读取的版本化图标路径；缺省或 null 使用默认图标。 */
  avatar_path?: string | null
  description: string
  enabled: boolean
  /** 缺省表示旧服务端；显式权限始终优先于创建者推断。 */
  permissions?: KnowledgePermissions
  revision: number
  embedding_configured: boolean
  document_count: number
  learned_count: number
  tags: ResourceTag[]
  index_job_summary: { pending: number; running: number; failed: number }
}
export interface KnowledgeBaseInput {
  name: string
  description: string
  /** PNG/JPEG/WebP data URL，最多 256 KiB、512×512；随元信息上传，省略保留，不支持 null 删除。 */
  avatar?: string
}
export interface KnowledgeBaseDetail { resource: KnowledgeBase; etag: string }
export interface KnowledgePageQuery { page: number; page_size: number; q?: string }
export interface KnowledgeBaseQuery extends KnowledgePageQuery { owner: 'all' | 'team' | 'mine' | 'shared'; tag_ids?: string[] }
export interface KnowledgeDocumentQuery extends KnowledgePageQuery { id: string; status?: KnowledgeDocumentStatus }
export interface UnpublishedKnowledgeBase {
  id: string
  name: string
  has_effective_content: false
  enabled: false
  review_status: 'pending' | 'rejected'
  approval_id: string
  reason?: string
}
export interface KnowledgeBasePage { knowledge_bases: (KnowledgeBase | UnpublishedKnowledgeBase)[]; total_count: number; page: number; page_size: number; version?: string }
export interface KnowledgeDocumentSummary {
  id: string
  kb_id: string
  parent_id?: string | null
  node_type?: 'folder' | 'document'
  position?: number
  title: string
  source_type: 'text' | 'file' | 'url'
  file_type?: string | null
  content_editable?: boolean
  has_original?: boolean
  url?: string
  file_name?: string | null
  mime_type?: string | null
  size_bytes: number
  status: KnowledgeDocumentStatus
  error_message?: string | null
  chunk_count: number
  revision: number
  updated_at: string
  updated_by_user_id?: string | null
  content_updated_at?: string | null
}
export interface KnowledgeDocument extends KnowledgeDocumentSummary { content: string }
export interface KnowledgeDocumentPage { items: KnowledgeDocumentSummary[]; total_count: number; page: number; page_size: number }
export interface KnowledgeDocumentInput {
  parent_id?: string | null
  node_type?: 'folder' | 'document'
  title: string
  content: string
  source_type: 'text' | 'file' | 'url'
  file_name?: string
  mime_type?: string
  size_bytes?: number
  expected_revision?: number
}

export type KnowledgeDocumentRename = Pick<KnowledgeDocumentInput, 'title' | 'expected_revision'>

/** 服务端单次批量操作上限；文件夹删除包含全部后代。 */
export const KNOWLEDGE_BATCH_LIMIT = 200
export interface KnowledgeDocumentMove { parent_id: string | null; prev_id?: string; next_id?: string; expected_revision?: number }
export interface KnowledgeDocumentBatch { action: 'move' | 'delete'; ids: string[]; parent_id?: string | null; expected_revisions?: Record<string, number> }
export interface KnowledgeDocumentBatchResult { succeeded: string[]; failed: { id: string; reason: string }[] }

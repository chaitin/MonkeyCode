/**
 * [INPUT]: 依赖资源归属、标签与带版本详情契约。
 * [OUTPUT]: 提供知识库、目录节点、文档、分页查询、移动、批量回执和写入类型，以及内置连接器标识。
 * [POS]: 独立账号资源契约；会话按库选择，runtime 收窄服务端 MCP 的访问范围。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ResourceOwnership, ResourceTag } from './resources'

export const KNOWLEDGE_BASE_CONNECTOR_ID = 'c7b5d0e2-4a1f-4f3e-9b2a-0d6e8c5f1a73'
/** 与服务端 kb_search 的单次检索库数上限保持一致。 */
export const KNOWLEDGE_SELECTION_LIMIT = 50
export const KNOWLEDGE_DOCUMENT_MAX_BYTES = 1024 * 1024
export const KNOWLEDGE_PAGE_SIZE = 20
export const KNOWLEDGE_DIRECTORY_PAGE_SIZE = 100
export const KNOWLEDGE_DOCUMENT_STATUSES = ['pending', 'learning', 'learned', 'failed'] as const
export type KnowledgeDocumentStatus = typeof KNOWLEDGE_DOCUMENT_STATUSES[number]
export interface KnowledgeBase extends ResourceOwnership {
  id: string
  name: string
  description: string
  enabled: boolean
  revision: number
  embedding_configured: boolean
  document_count: number
  learned_count: number
  tags: ResourceTag[]
  index_job_summary: { pending: number; running: number; failed: number }
}
export interface KnowledgeBaseInput { name: string; description: string }
export interface KnowledgeBaseDetail { resource: KnowledgeBase; etag: string }
export interface KnowledgePageQuery { page: number; page_size: number; q?: string }
export interface KnowledgeBaseQuery extends KnowledgePageQuery { owner: 'all' | 'team' | 'mine' | 'shared'; tag_ids?: string[] }
export interface KnowledgeDocumentQuery extends KnowledgePageQuery { id: string; status?: KnowledgeDocumentStatus }
export interface KnowledgeBasePage { knowledge_bases: KnowledgeBase[]; total_count: number; page: number; page_size: number; version: string }
export interface KnowledgeDocumentSummary {
  id: string
  kb_id: string
  parent_id?: string | null
  node_type?: 'folder' | 'document'
  position?: number
  title: string
  source_type: 'text' | 'file' | 'url'
  file_name?: string | null
  mime_type?: string | null
  size_bytes: number
  status: KnowledgeDocumentStatus
  error_message?: string | null
  chunk_count: number
  revision: number
  updated_at: string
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
}

/** 服务端单次批量操作上限；文件夹删除包含全部后代。 */
export const KNOWLEDGE_BATCH_LIMIT = 200
export interface KnowledgeDocumentMove { parent_id: string | null; prev_id?: string; next_id?: string }
export interface KnowledgeDocumentBatch { action: 'move' | 'delete'; ids: string[]; parent_id?: string | null }
export interface KnowledgeDocumentBatchResult { succeeded: string[]; failed: { id: string; reason: string }[] }

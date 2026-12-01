/**
 * [INPUT]: 依赖账号请求代理、调用方注入的身份守卫和知识库协议。
 * [OUTPUT]: 提供绑定账号的知识库、图标、正文图片与文档客户端。目录分页可中止，文本导入按后缀、字节上限、正文和编码报告具体原因。整库保存和授权更新可返回审核单。按账号上传原件、查询传输进度和转换结果；文档可按读取版本单独改名。
 * [POS]: 设置页到账号控制面的接缝。请求前后核对身份，读取授权时校验逐接收人待审状态。 作者编辑请求携带 forEdit，首版重提携带审核单。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { KNOWLEDGE_DIRECTORY_PAGE_SIZE, KNOWLEDGE_DRAFT_FILE_MAX_BYTES } from '@monkeyai/protocol'
import type { KnowledgeImportResult, KnowledgeImportInput, EnvironmentScope, KnowledgeBase, KnowledgeBaseDetail, KnowledgeBaseInput, KnowledgeBasePage, KnowledgeBaseQuery, KnowledgeDocument, KnowledgeDocumentInput, KnowledgeDocumentPage, KnowledgeDocumentQuery, KnowledgeDocumentSummary, KnowledgeDocumentMove, KnowledgeDocumentBatch, KnowledgeDocumentBatchResult, KnowledgeGrantInput, KnowledgeGrantsDetail, ResourceApprovalReceipt, ResourceShareResult, ResourceImage } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { readPendingShares, type EditDetail, type EditVersion } from '@monkeyai/protocol/resource-reviews'
import { requestAccount } from './account'

export function knowledgeClient(scope: EnvironmentScope, isCurrent: () => boolean) {
  const owner = Object.freeze({ ...scope })
  function assertAccount() {
    if (!isCurrent()) throw new Error('account_changed')
  }
  async function request<T>(method: string, params: object): Promise<T> {
    assertAccount()
    const result = await requestAccount<T>(method, { ...params, ...owner })
    assertAccount()
    return result
  }
  return {
    scope: owner,
    original: async (id: string, documentId: string, url: string) => {
      const result = await request<{ data_base64: string }>(M.knowledgeOriginal.name, { id, documentId, url })
      const binary = atob(result.data_base64)
      const bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
      return bytes
    },
    importModels: (id: string) => request<{ items: { id: string; display_name: string }[] }>(M.knowledgeImportModels.name, { id }),
    importFile: (id: string, input: KnowledgeImportInput) => request<KnowledgeImportResult>(M.knowledgeImportUpload.name, { id, input }),
    importProgress: (id: string, key: string) => request<{ sent: number; total: number }>(M.knowledgeImportQuery.name, { id, kind: 'progress', context: key }),
    importStatus: (id: string, task_context: string) => request<KnowledgeImportResult>(M.knowledgeImportQuery.name, { id, kind: 'task', context: task_context }),
    importResult: (id: string, import_context: string) => request<{ exists: boolean; document_id?: string }>(M.knowledgeImportQuery.name, { id, kind: 'result', context: import_context }),
    list: (query: KnowledgeBaseQuery) => request<KnowledgeBasePage>(M.knowledgeBasesList.name, query),
    get: (id: string, forEdit = false) => request<EditDetail<KnowledgeBase>>(M.knowledgeBasesGet.name, { id, ...(forEdit && { forEdit }) }),
    image: (id: string) => request<ResourceImage>(M.knowledgeBasesImage.name, { id }),
    asset: (id: string, name: string) => request<ResourceImage>(M.knowledgeAssetsGet.name, { id, name }),
    save: (input: KnowledgeBaseInput, id?: string, version?: EditVersion) => request<KnowledgeBaseDetail | ResourceApprovalReceipt>(M.knowledgeBasesSave.name, { input, id, ...(typeof version === 'object' ? version : { etag: version }) }),
    remove: (id: string, etag: string) => request(M.knowledgeBasesDelete.name, { id, etag }),
    permissions: async (id: string) => {
      const snapshot = await request<KnowledgeGrantsDetail>(M.knowledgePermissionsGet.name, { id })
      return { ...snapshot, pending_shares: readPendingShares(snapshot.pending_shares) }
    },
    savePermissions: (id: string, grants: KnowledgeGrantInput[], etag: string) => request<(KnowledgeGrantsDetail | ResourceApprovalReceipt) & ResourceShareResult>(M.knowledgePermissionsSet.name, { id, grants, etag }),
    restudyDocument: (id: string, documentId: string) => request<KnowledgeDocumentBatchResult>(M.knowledgeDocumentsRestudy.name, { id, documentId }),
    documents: (query: KnowledgeDocumentQuery) => request<KnowledgeDocumentPage>(M.knowledgeDocumentsList.name, query),
    directory: async (id: string, signal?: AbortSignal) => {
      const nodes = new Map<string, KnowledgeDocumentSummary>()
      for (let page = 1; ; page++) {
        signal?.throwIfAborted()
        const result = await request<KnowledgeDocumentPage>(M.knowledgeDocumentsList.name, { id, page, page_size: KNOWLEDGE_DIRECTORY_PAGE_SIZE })
        signal?.throwIfAborted()
        for (const node of result.items) nodes.set(node.id, node)
        if (page * KNOWLEDGE_DIRECTORY_PAGE_SIZE >= result.total_count) return [...nodes.values()]
        if (!result.items.length) throw new Error('invalid_knowledge_response')
      }
    },
    document: (id: string, documentId: string) => request<KnowledgeDocument>(M.knowledgeDocumentsGet.name, { id, documentId }),
    saveDocument: (id: string, input: KnowledgeDocumentInput, documentId?: string) => request<KnowledgeDocument>(M.knowledgeDocumentsSave.name, { id, input, documentId }),
    renameDocument: (id: string, documentId: string, title: string, revision?: number) => request<KnowledgeDocument>(M.knowledgeDocumentsSave.name, { id, documentId, input: { title, ...(revision !== undefined ? { expected_revision: revision } : {}) } }),
    moveDocument: (id: string, documentId: string, input: KnowledgeDocumentMove) => request<KnowledgeDocumentBatchResult>(M.knowledgeDocumentsMove.name, { id, documentId, input }),
    batchDocuments: (id: string, input: KnowledgeDocumentBatch) => request<KnowledgeDocumentBatchResult>(M.knowledgeDocumentsBatch.name, { id, input }),
    removeDocument: (id: string, documentId: string, expectedRevision?: number) => request<KnowledgeDocumentBatchResult>(M.knowledgeDocumentsDelete.name, { id, documentId, ...(expectedRevision !== undefined ? { expectedRevision } : {}) }),
  }
}
export type KnowledgeClient = ReturnType<typeof knowledgeClient>

export class KnowledgeFileError extends Error {
  constructor(readonly reason: 'extension' | 'size' | 'text' | 'empty' | 'unreadable') {
    super('knowledge_file_invalid')
  }
}

export async function readKnowledgeFile(file: File): Promise<KnowledgeDocumentInput> {
  if (!/\.(md|markdown|txt)$/i.test(file.name)) throw new KnowledgeFileError('extension')
  if (file.size > KNOWLEDGE_DRAFT_FILE_MAX_BYTES) throw new KnowledgeFileError('size')
  const buffer = await file.arrayBuffer().catch(() => { throw new KnowledgeFileError('unreadable') })
  let content: string
  try { content = new TextDecoder('utf-8', { fatal: true }).decode(buffer) }
  catch { throw new KnowledgeFileError('text') }
  if (content.includes('\0')) throw new KnowledgeFileError('text')
  if (!content.trim()) throw new KnowledgeFileError('empty')
  const mimeType = /\.txt$/i.test(file.name) ? 'text/plain' : 'text/markdown'
  return { title: file.name.slice(0, 200), content, source_type: 'file', file_name: file.name, mime_type: mimeType, size_bytes: file.size }
}

/**
 * [INPUT]: 依赖账号请求代理、调用方注入的身份守卫和知识库协议。
 * [OUTPUT]: 提供绑定账号的知识库、图标、正文图片与文档客户端；移动、删除和重新学习返回逐项回执，单篇失败由 runtime 拒绝；目录分页可中止，导入接受有界 UTF-8 文本。
 * [POS]: 设置页到账号控制面的接缝；请求前后核对身份，不重放写操作。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { KNOWLEDGE_DIRECTORY_PAGE_SIZE, KNOWLEDGE_DOCUMENT_MAX_BYTES } from '@monkeyai/protocol'
import type { EnvironmentScope, KnowledgeBaseDetail, KnowledgeBaseInput, KnowledgeBasePage, KnowledgeBaseQuery, KnowledgeDocument, KnowledgeDocumentInput, KnowledgeDocumentPage, KnowledgeDocumentQuery, KnowledgeDocumentSummary, KnowledgeDocumentMove, KnowledgeDocumentBatch, KnowledgeDocumentBatchResult, KnowledgeGrantInput, KnowledgeGrantsDetail, ResourceImage } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { requestAccount } from './account'

export function knowledgeClient(scope: EnvironmentScope, isCurrent: () => boolean) {
  const owner = { ...scope }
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
    list: (query: KnowledgeBaseQuery) => request<KnowledgeBasePage>(M.knowledgeBasesList.name, query),
    get: (id: string) => request<KnowledgeBaseDetail>(M.knowledgeBasesGet.name, { id }),
    image: (id: string) => request<ResourceImage>(M.knowledgeBasesImage.name, { id }),
    asset: (id: string, name: string) => request<ResourceImage>(M.knowledgeAssetsGet.name, { id, name }),
    save: (input: KnowledgeBaseInput, id?: string, etag?: string) => request<KnowledgeBaseDetail>(M.knowledgeBasesSave.name, { input, id, etag }),
    remove: (id: string, etag: string) => request(M.knowledgeBasesDelete.name, { id, etag }),
    permissions: (id: string) => request<KnowledgeGrantsDetail>(M.knowledgePermissionsGet.name, { id }),
    savePermissions: (id: string, grants: KnowledgeGrantInput[], etag: string) => request<KnowledgeGrantsDetail>(M.knowledgePermissionsSet.name, { id, grants, etag }),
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
    moveDocument: (id: string, documentId: string, input: KnowledgeDocumentMove) => request<KnowledgeDocumentBatchResult>(M.knowledgeDocumentsMove.name, { id, documentId, input }),
    batchDocuments: (id: string, input: KnowledgeDocumentBatch) => request<KnowledgeDocumentBatchResult>(M.knowledgeDocumentsBatch.name, { id, input }),
    removeDocument: (id: string, documentId: string, expectedRevision?: number) => request<KnowledgeDocumentBatchResult>(M.knowledgeDocumentsDelete.name, { id, documentId, ...(expectedRevision !== undefined ? { expectedRevision } : {}) }),
  }
}
export type KnowledgeClient = ReturnType<typeof knowledgeClient>

export async function readKnowledgeFile(file: File): Promise<KnowledgeDocumentInput> {
  if (!/\.(md|markdown|txt)$/i.test(file.name) || file.size > KNOWLEDGE_DOCUMENT_MAX_BYTES) throw new Error('knowledge_file_invalid')
  let content: string
  try { content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()) }
  catch { throw new Error('knowledge_file_invalid') }
  if (!content.trim() || content.includes('\0')) throw new Error('knowledge_file_invalid')
  const mimeType = /\.txt$/i.test(file.name) ? 'text/plain' : 'text/markdown'
  return { title: file.name.slice(0, 200), content, source_type: 'file', file_name: file.name, mime_type: mimeType, size_bytes: file.size }
}

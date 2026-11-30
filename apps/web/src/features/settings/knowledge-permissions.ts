/**
 * [INPUT]: 依赖知识库权限、授权主体及账号错误信封。
 * [OUTPUT]: 投影有效权限、规范授权主体，按显示语言翻译写入错误。写入失败时通知调用方并传回原始原因。
 * [POS]: 知识库列表、详情和授权表单共用的规则；服务端仍执行最终授权和版本校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ROOT_GROUP_ID, type KnowledgeBase, type KnowledgeGrant, type KnowledgeGrantInput, type KnowledgePermissions } from '@monkeyai/protocol'
import type { TFunction } from 'i18next'
import { errorMessage, friendlyError } from '@/shared/errors'

export function knowledgePermissions(kb: KnowledgeBase, userId: string): KnowledgePermissions {
  const owner = kb.ownership_type === 'user' && kb.user?.id === userId
  const enabled = kb.enabled !== false
  if (kb.permissions === undefined) return {
    effective_access_level: enabled ? owner ? 'read_write' : 'read_only' : '',
    can_read: enabled, can_write_content: enabled && owner,
    can_manage_permissions: owner, can_manage_knowledge_base: owner, can_delete_knowledge_base: owner,
  }
  const permissions = kb.permissions
  return {
    effective_access_level: permissions?.effective_access_level ?? '',
    can_read: enabled && permissions?.can_read === true,
    can_write_content: enabled && permissions?.can_read === true && permissions?.can_write_content === true,
    can_manage_permissions: permissions?.can_manage_permissions === true,
    can_manage_knowledge_base: permissions?.can_manage_knowledge_base === true,
    can_delete_knowledge_base: permissions?.can_delete_knowledge_base === true,
  }
}

export function knowledgeGrantInput(grant: KnowledgeGrant): KnowledgeGrantInput {
  if (grant.all_users || grant.group_id === ROOT_GROUP_ID) return { all_users: true, access_level: grant.access_level }
  if (grant.user_id) return { user_id: grant.user_id, access_level: grant.access_level }
  if (grant.group_id) return { group_id: grant.group_id, access_level: grant.access_level }
  throw new Error('invalid_knowledge_response')
}

export function knowledgeGrantKey(grant: KnowledgeGrantInput | KnowledgeGrant) {
  if (grant.all_users || grant.group_id === ROOT_GROUP_ID) return 'all'
  return grant.user_id ? `user:${grant.user_id}` : `group:${grant.group_id}`
}

export function knowledgeWriteError(error: unknown, t: TFunction, scope: 'document' | 'operation' = 'operation'): string {
  const message = errorMessage(error)
  const key: Record<string, string> = {
    kb_write_forbidden: scope === 'document' ? 'writeForbidden' : 'editPermissionRequired',
    document_revision_conflict: scope === 'document' ? 'versionConflict' : 'operationConflict',
    kb_permissions_conflict: 'permissionsConflict', precondition_required: 'versionRequired',
  }
  return key[message] ? t('settings.knowledgeBases.' + key[message]) : friendlyError(error, t)
}

/** 失败只刷新权限视图，不重试提交，也不刷新正在编辑的文档快照。 */
export async function knowledgeWrite<T>(write: () => Promise<T>, onFailure?: () => void): Promise<T> {
  try { return await write() }
  catch (error) { onFailure?.(); throw error }
}

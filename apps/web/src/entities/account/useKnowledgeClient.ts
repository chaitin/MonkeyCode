/**
 * [INPUT]: 依赖知识库账号客户端、当前账号投影及 React memo。
 * [OUTPUT]: 提供绑定账号的 useKnowledgeClient，供设置页、资料选择器与聊天原图共用身份守卫。
 * [POS]: 账号实体绑定知识库请求的接缝；账号变化后旧页面不能读写新账号资料。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useMemo } from 'react'
import { useAuth } from '@/entities/account/store'
import { knowledgeClient } from '@/services/knowledge-bases'

export function useKnowledgeClient(userId: string, serverUrl: string) {
  return useMemo(() => knowledgeClient({ userId, serverUrl }, () => {
    const account = useAuth.getState().account
    return account?.user.id === userId && account.server.url === serverUrl
  }), [userId, serverUrl])
}

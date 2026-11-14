/**
 * [INPUT]: 依赖路由库 ID、当前账号、绑定账号的知识库客户端和完整详情视图。
 * [OUTPUT]: 提供原生窗口的知识库整页，按 ID 读取详情、获焦刷新权限、加载失败重试和窗口标题同步；离开路由确认未保存草稿。
 * [POS]: 位于工作台壳层之外；不创建会话执行连接，目录和正文占满标题栏下方空间。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useBlocker, useNavigate, useParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { useAuth } from '@/entities/account/store'
import { useKnowledgeClient } from '@/features/settings/useKnowledgeClient'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import { host } from '@/services/host'
import type { KnowledgeDocumentEditorHandle } from './settings/sections/KnowledgeDocumentEditor'
import { KnowledgeBaseDetails } from './settings/sections/KnowledgeBaseDetails'
import { KnowledgeError, KnowledgeLoading } from './settings/sections/KnowledgeBaseListControls'
import './settings/settings.css'
import './settings/sections/knowledge-bases.css'

export function KnowledgeBasePage() {
  const { id = '' } = useParams()
  const account = useAuth(state => state.account)
  if (!account) return null
  return <KnowledgeBase key={`${account.server.url}:${account.user.id}:${id}`} id={id} userId={account.user.id} serverUrl={account.server.url} />
}

function KnowledgeBase({ id, userId, serverUrl }: { id: string; userId: string; serverUrl: string }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const editorRef = useRef<KnowledgeDocumentEditorHandle>(null)
  const [protectedDraft, setProtectedDraft] = useState(false)
  const blocker = useBlocker(protectedDraft)
  useEffect(() => {
    if (blocker.state !== 'blocked') return
    if (!editorRef.current) blocker.proceed()
    else if (!editorRef.current.requestLeave(blocker.proceed, blocker.reset)) blocker.reset()
  }, [blocker])
  const client = useKnowledgeClient(userId, serverUrl)
  const load = useCallback(() => client.get(id), [client, id])
  const state = useKnowledgeQuery(load)
  const title = state.data?.resource.name ?? t('settings.sections.knowledgeBases')
  useEffect(() => { document.title = title }, [title])
  useEffect(() => {
    window.addEventListener('focus', state.refresh)
    return () => window.removeEventListener('focus', state.refresh)
  }, [state.refresh])
  return <main className="settings-dialog knowledge-window">
    {host.kind !== 'electron' && <Button className="self-start m-3" variant="ghost" size="sm" onClick={() => { void navigate('/?settings=knowledgeBases') }}>{t('settings.knowledgeBases.back')}</Button>}
    {state.data ? <KnowledgeBaseDetails editorRef={editorRef} onProtectedChange={setProtectedDraft} client={client} kb={state.data.resource} userId={userId} onRefresh={state.refresh} accessError={state.error} /> : <div className="knowledge-page knowledge-window-state">
      <h1>{title}</h1>
      {state.loading && <KnowledgeLoading documents />}
      {Boolean(state.error) && <KnowledgeError error={state.error} onRetry={state.refresh} />}
    </div>}
  </main>
}

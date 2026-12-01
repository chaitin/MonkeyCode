/**
 * [INPUT]: 依赖知识库取图工具回执、按需会话详情、协议位图 MIME 和绑定账号的原件客户端。
 * [OUTPUT]: 为成功的取图调用提供查看、收起和重试。点击后核对库、文档和格式，再读取图片。
 * [POS]: 会话消息的原图入口。使用当前授权的原件地址，关闭或切换账号时释放图片。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { useAuth } from '@/entities/account/store'
import { fetchToolDetail } from '@/entities/tool-call/output'
import type { ToolCallView } from '@/entities/tool-call/types'
import { useKnowledgeClient } from '@/entities/account/useKnowledgeClient'
import { knowledgeImageMime } from '@monkeyai/protocol'
import type { KnowledgeClient } from '@/services/knowledge-bases'

export function isKnowledgeImageCall(call?: ToolCallView): call is ToolCallView {
  return call?.status === 'completed' && Boolean(call.name?.startsWith('mcp__') && call.name.endsWith('__kb_get_document_image'))
}

export function KnowledgeResultImage({ call, sessionId }: { call: ToolCallView; sessionId: string }) {
  const account = useAuth(state => state.account)
  if (!account) return null
  return <AccountImage key={JSON.stringify([account.server.url, account.user.id, sessionId, call.id])}
    userId={account.user.id} serverUrl={account.server.url} call={call} sessionId={sessionId} />
}

function AccountImage({ userId, serverUrl, call, sessionId }: { userId: string; serverUrl: string; call: ToolCallView; sessionId: string }) {
  const { t } = useTranslation()
  const client = useKnowledgeClient(userId, serverUrl)
  const [selected, setSelected] = useState<ToolCallView | null>(null)
  return <div>
    <Button size="sm" variant="outline" aria-expanded={Boolean(selected)} onClick={() => setSelected(selected ? null : call)}>
      {t(selected ? 'settings.knowledgeBases.closePreview' : 'image.open')}
    </Button>
    {selected && <OriginalImage client={client} call={selected} sessionId={sessionId} />}
  </div>
}

function OriginalImage({ client, call, sessionId }: { client: KnowledgeClient; call: ToolCallView; sessionId: string }) {
  const { t } = useTranslation()
  const [image, setImage] = useState<{ url: string; title: string }>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true, url: string | undefined
    async function read() {
      const detail = call.deferredDetail || call.outputTruncated ? await fetchToolDetail(sessionId, call.id) : call
      if (!active) return
      const result = JSON.parse(detail.output ?? '')
      const mime = knowledgeImageMime(result?.file_type)
      const input = detail.input as Record<string, unknown> | undefined
      if (!result || result.read_tool !== 'kb_get_document_image' || !input ||
        typeof input.kb_id !== 'string' || typeof input.document_id !== 'string' ||
        input.kb_id !== result.kb_id || input.document_id !== result.document_id ||
        !mime) throw new Error('invalid_knowledge_image')
      const doc = await client.document(input.kb_id, input.document_id)
      if (!active) return
      if (doc.kb_id !== input.kb_id || doc.id !== input.document_id || doc.file_type !== result.file_type ||
        !doc.has_original || !doc.url) throw new Error('invalid_knowledge_image')
      const bytes = await client.original(doc.kb_id, doc.id, doc.url)
      if (!active) return
      url = URL.createObjectURL(new Blob([bytes], { type: mime }))
      setImage({ url, title: doc.title })
    }
    void read().catch(() => { if (active) setFailed(true) })
    return () => { active = false; if (url) URL.revokeObjectURL(url) }
  }, [client, call, sessionId, attempt])
  if (failed) return <div role="status">{t('image.unavailable')} <Button size="xs" variant="link" onClick={() => {
    setImage(undefined); setFailed(false); setAttempt(value => value + 1)
  }}>{t('settings.resources.retry')}</Button></div>
  if (!image) return <div role="status">{t('settings.common.loading')}</div>
  return <img className="mt-2 block max-h-96 max-w-full rounded-md object-contain" alt={image.title} src={image.url} onError={() => setFailed(true)} />
}

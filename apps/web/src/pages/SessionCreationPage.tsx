/**
 * [INPUT]: 创建交接状态、真实会话标识、用户原稿与当前设备的本地化连接器目录。
 * [OUTPUT]: 创建前沿用正式会话的导航占位、日期分隔与阅读列留白，展示对话气泡与禁用的共享输入框，目标输入保留气泡上方标签；首条气泡立即播放一次入场，挂载清理不冒充完成，落定后原位替换真实路由，创建请求不等待动效，交接状态保留到会话页实际挂载，上传和提交由会话页继续展示。
 * [POS]: 页面组合层。就地展示失败原因与原稿入口，挂载后签收对应的已确认失败。必需连接器失败时可打开设置，关闭后仍可编辑原稿。账号通知已说明原因时只展示草稿去向。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { HugeiconsIcon } from '@hugeicons/react'
import { AlertCircleIcon } from '@hugeicons/core-free-icons'
import { acknowledgeOperation } from '@/services/acp/operations'
import { useSessionCreations, forgetSessionCreation } from '@/features/sessions/creation'
import { useLocalizedConfig } from '@/features/settings/useLocalized'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { UserMessage } from '@/features/sessions/TranscriptView'
import { animateMessageArrival } from '@/features/sessions/message-arrival'
import { ConversationComposer } from '@/features/sessions/ConversationComposer'
import { MessageDateSeparator } from '@/features/sessions/MessageMetadata'
import '@/features/sessions/conversation-outline.css'
import { PageHeader } from '@/shared/layout/PageHeader'
import { errorMessage, expertConnectorFailure, friendlyError } from '@/shared/errors'

export function SessionCreationPage() {
  const { id = '' } = useParams()
  const creation = useSessionCreations(state => state.entries[id])
  const navigate = useNavigate()
  const { t } = useTranslation()
  const connectors = useLocalizedConfig()?.server?.connectors
  const settings = useSettingsDialog()
  const sessionId = creation?.sessionId
  const scroller = useRef<HTMLDivElement>(null)
  const [arrivedId, setArrivedId] = useState<string>()
  const present = Boolean(creation)
  const failure = creation?.error
  const connector = failure && !creation?.accountErrorReported ? expertConnectorFailure(errorMessage(failure), t, connectors) : undefined
  useEffect(() => {
    if (failure instanceof Error) void acknowledgeOperation(failure)
  }, [failure])
  useLayoutEffect(() => {
    if (!present || arrivedId === id) return
    const row = scroller.current?.querySelector<HTMLElement>('[data-message-arrival]')
    if (!row) { setArrivedId(id); return }
    let active = true
    const cancel = animateMessageArrival(row, {
      first: true,
      originTop: scroller.current?.getBoundingClientRect().bottom,
      onComplete: () => { if (active) setArrivedId(id) },
    })
    return () => {
      // StrictMode 会重放挂载清理；取消旧快照不等于气泡已经落定。
      active = false
      cancel()
    }
  }, [id, present, arrivedId])
  useEffect(() => {
    // 创建请求照常并行，只让页面交接等当前气泡落定，避免换页打断或补播入场。
    if (!sessionId || arrivedId !== id) return
    void navigate(`/sessions/${encodeURIComponent(sessionId)}`, { replace: true })
  }, [id, sessionId, arrivedId, navigate])

  if (!creation) return <Navigate to="/" replace />
  return <div className="chat-page flex h-full flex-col" data-composer-region>
    <PageHeader title={t('nav.newSession')} />
    <div className="chat-body">
      {/* 正式会话即使没有大纲也保留导航列，创建中同步占位才能保持消息与输入框原位。 */}
      <div className="conversation-outline" aria-hidden="true" />
      <div className="chat-main"><div ref={scroller} className="chat-scroll min-h-0 flex-1 overflow-y-auto"><div className="chat-column flex flex-col gap-4 py-6">
      <div className="chat-sentinel" aria-hidden="true" />
      <MessageDateSeparator at={creation.createdAt} />
      <UserMessage sessionId={id} id={id} arrivalId={arrivedId === id ? undefined : id} local goal={creation.goal} parts={[
        ...(creation.text ? [{ type: 'text' as const, text: creation.text }] : []),
        ...creation.attachments.map(file => ({ type: 'file' as const, name: file.name, uri: file.uri, ...(file.fileRef ? { fileRef: file.fileRef } : {}) })),
      ]}>
        {!creation.error && <div className="message-footer" data-role="user" role="status">{t('composer.activity.creating')}</div>}
      </UserMessage>
      {failure && <div role={creation.accountErrorReported ? 'status' : 'alert'} className="flex max-w-full items-start gap-2.5 self-end text-sm">
        <HugeiconsIcon icon={AlertCircleIcon} size={16} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0">
          <p className="break-words leading-5">{creation.accountErrorReported ? t('session.creationDraftKept') : connector?.message ?? friendlyError(failure, t)}</p>
          <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
            {!creation.accountErrorReported && <span>{t('session.creationFailedHint')}</span>}
            {connector && <Button variant="link" size="sm" className="h-auto px-0 py-1 text-xs" onClick={() => settings.show(connector.section)}>{connector.action}</Button>}
            <Button variant="link" size="sm" className="h-auto px-0 py-1 text-xs" onClick={() => { void navigate(creation.returnTo, { replace: true, flushSync: true }); forgetSessionCreation(id) }}>{t('session.returnToDraft')}</Button>
          </div>
        </div>
      </div>}
      <div className="chat-sentinel" aria-hidden="true" />
    </div></div>
      <fieldset disabled className="chat-column pointer-events-none shrink-0 border-0 pb-4 pt-2" aria-label={t('session.composer')}>
        <ConversationComposer
          draftKey={`creation:${id}`}
          disabled
          mode={creation.mode ?? 'default'}
          modelControl={creation.modelName ? <span className="text-sm">{creation.modelName}</span> : null}
          onModeChange={() => {}}
          onSubmit={async () => {}}
        />
      </fieldset>
    </div></div>
  </div>
}

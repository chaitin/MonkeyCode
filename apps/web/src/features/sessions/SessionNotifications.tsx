/**
 * [INPUT]: 依赖当前窗口的会话提醒、账号、路由与宿主通知桥。
 * [OUTPUT]: 前台会话不重复提醒待回答请求，进入或返回会话时撤下已有提醒但保留待处理状态；同一请求只提醒一次，离开尚未提醒的会话时补发；设置期间保留未读，只延后展示新到的完成提醒，不重播已展示提醒；已读或失效时回收系统通知。
 * [POS]: 窗口内的通知消费。错误卡片展示任务状态与原因，底部的会话名和查看按钮指向同一会话。原生窗口归属由 Desktop main 校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { SessionNotificationTarget } from '@monkeyai/host-bridge'
import { host } from '@/services/host'
import { useAuth } from '@/entities/account/store'
import { useSessions, type SessionNotice } from './store'
import { sessionErrorSummary } from '@/shared/errors'

function currentScope(target: { accountId: string; serverUrl: string }) {
  const account = useAuth.getState().account
  return account?.id === target.accountId && account.server.url === target.serverUrl
}

function viewingSession(pathname: string, sessionId: string) {
  return pathname === `/sessions/${encodeURIComponent(sessionId)}` && document.visibilityState === 'visible' && document.hasFocus()
}

export function SessionNotifications() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  const settingsOpen = new URLSearchParams(search).has('settings')
  const notifications = useSessions(state => state.notifications)
  const attention = useSessions(state => state.attention)
  const shown = useRef(new Map<string, { notice: SessionNotice; nativeDismissed?: boolean }>())
  // 只保存设置期间新到、尚未展示界面提示的完成提醒。
  const held = useRef(new Map<string, SessionNotice>())
  const targetOf = (notice: SessionNotice): SessionNotificationTarget | null => notice.scope && { ...notice.scope, id: notice.id, sessionId: notice.sessionId }
  const open = (target: SessionNotificationTarget) => {
    const state = useSessions.getState()
    if (!currentScope(target) || (!state.views[target.sessionId] && !state.sessions.some(session => session.id === target.sessionId))) return
    void navigate(`/sessions/${encodeURIComponent(target.sessionId)}`, { flushSync: true })
    state.acknowledge(target.sessionId)
    toast.dismiss(target.id)
  }
  const announce = (notice: SessionNotice, target: SessionNotificationTarget, viewing: boolean, channel: 'all' | 'toast' | 'native' = 'all') => {
    // 中断不显示侧栏提醒，也不进通知队列；这里守一下让类型收窄。
    if (notice.kind === 'interrupted') return
    const state = useSessions.getState()
    const session = state.sessions.find(item => item.id === notice.sessionId) ?? state.views[notice.sessionId]
    const title = t(`notifications.${notice.kind === 'request' ? notice.request === 'approval' ? 'approval' : 'input' : notice.kind}`)
    const body = session?.title || t('nav.newSession')
    if (channel !== 'native') {
      shown.current.set(notice.sessionId, { notice })
      const show = notice.kind === 'error' ? toast.error : notice.kind === 'request' ? toast.warning : toast.success
      const reason = notice.kind === 'error' && notice.message ? sessionErrorSummary(notice.message, t) : undefined
      show(title, {
        id: notice.id,
        className: 'session-toast',
        description: notice.kind === 'error' ? <>
          {reason && <span className="session-toast-reason" title={reason}>{reason}</span>}
          {!viewing && <span className="session-toast-session" title={body}>{body}</span>}
        </> : body,
        duration: notice.kind === 'request' ? Infinity : notice.kind === 'error' ? 8000 : 4000,
        closeButton: true,
        action: viewing ? undefined : { label: t(notice.kind === 'request' && notice.request === 'input' ? 'notifications.answer' : 'notifications.open'), onClick: () => open(target) },
      })
    }
    if (channel !== 'toast') void host.showSessionNotification?.({ ...target, kind: notice.kind, title, body }).catch(() => {})
  }

  useEffect(() => {
    // Drain synchronously: React StrictMode and prompt/state duplicate events must
    // not create a second toast or native notification for the same completion.
    for (const notice of useSessions.getState().takeNotifications()) {
      const target = targetOf(notice)
      if (!target || !currentScope(target)) continue
      if (useSessions.getState().attention[notice.sessionId]?.id !== notice.id) continue
      const previous = shown.current.get(notice.sessionId)
      if (previous?.notice.id === notice.id) continue
      if (previous) {
        toast.dismiss(previous.notice.id)
        const oldTarget = targetOf(previous.notice)
        if (oldTarget && !previous.nativeDismissed) void host.dismissSessionNotification?.(oldTarget).catch(() => {})
      }
      const viewing = !settingsOpen && viewingSession(pathname, notice.sessionId)
      // The visible conversation already shows completion inline and requests as
      // a card plus the header status, so only errors still toast there.
      if (viewing && notice.kind !== 'error') {
        shown.current.delete(notice.sessionId)
        held.current.delete(notice.sessionId)
        if (notice.kind === 'success') useSessions.getState().acknowledge(notice.sessionId)
        continue
      }
      // 完成提醒会压在设置标题上。系统通知照发，界面提示等设置关掉再出现。
      if (settingsOpen && notice.kind === 'success') {
        shown.current.delete(notice.sessionId)
        const oldHeld = held.current.get(notice.sessionId)
        if (oldHeld && oldHeld.id !== notice.id) {
          const oldTarget = targetOf(oldHeld)
          if (oldTarget) void host.dismissSessionNotification?.(oldTarget).catch(() => {})
        }
        held.current.set(notice.sessionId, notice)
        announce(notice, target, viewing, 'native')
        continue
      }
      announce(notice, target, viewing)
    }
  }, [notifications, t, navigate, pathname, settingsOpen])

  useEffect(() => {
    // 尚未提醒的请求在切走会话、打开设置或窗口转入后台后补发；已收起的提醒仍留在 shown 去重。
    const hidden = () => {
      for (const notice of Object.values(useSessions.getState().attention)) {
        if (notice.kind !== 'request' || shown.current.has(notice.sessionId)) continue
        if (!settingsOpen && viewingSession(pathname, notice.sessionId)) continue
        const target = targetOf(notice)
        if (target && currentScope(target)) announce(notice, target, false)
      }
    }
    hidden()
    window.addEventListener('blur', hidden)
    document.addEventListener('visibilitychange', hidden)
    return () => { window.removeEventListener('blur', hidden); document.removeEventListener('visibilitychange', hidden) }
  }, [pathname, attention, settingsOpen])

  useEffect(() => {
    if (settingsOpen) {
      // 收起已展示的提示，保留记录供系统通知回收；不能重新放入待展示队列。
      for (const entry of shown.current.values()) {
        if (entry.notice.kind !== 'success') continue
        toast.dismiss(entry.notice.id)
      }
      return
    }
    for (const notice of [...held.current.values()]) {
      held.current.delete(notice.sessionId)
      const target = targetOf(notice)
      if (!target) continue
      const unread = currentScope(target) && useSessions.getState().attention[notice.sessionId]?.id === notice.id
      if (!unread || viewingSession(pathname, notice.sessionId)) {
        // 已从待展示队列移除，必须在这里回收系统通知，不能等待后续清理。
        void host.dismissSessionNotification?.(target).catch(() => {})
        if (unread) useSessions.getState().acknowledge(notice.sessionId)
        continue
      }
      announce(notice, target, false, 'toast')
    }
  }, [settingsOpen, pathname, t, navigate])

  useEffect(() => {
    for (const [id, notice] of held.current) {
      if (attention[id]?.id === notice.id) continue
      const target = targetOf(notice)
      if (target) void host.dismissSessionNotification?.(target).catch(() => {})
      held.current.delete(id)
    }
    for (const [id, entry] of shown.current) {
      if (attention[id]?.id === entry.notice.id) continue
      const target = targetOf(entry.notice)
      if (target && !entry.nativeDismissed) void host.dismissSessionNotification?.(target).catch(() => {})
      entry.nativeDismissed = true
      // A resolved request must disappear immediately. Completed/error toasts
      // can finish their display duration when the active conversation is read.
      if (entry.notice.kind === 'request' || attention[id]) { toast.dismiss(entry.notice.id); shown.current.delete(id) }
    }
  }, [attention])

  useEffect(() => {
    const read = () => {
      if (settingsOpen || document.visibilityState !== 'visible' || !document.hasFocus()) return
      const match = /^\/sessions\/([^/]+)$/.exec(pathname)
      const id = match ? decodeURIComponent(match[1]!) : null
      const notice = id ? useSessions.getState().attention[id] : undefined
      if (id && notice?.kind === 'request') {
        const entry = shown.current.get(id)
        if (entry && !entry.nativeDismissed) {
          toast.dismiss(entry.notice.id)
          const target = targetOf(entry.notice)
          if (target) void host.dismissSessionNotification?.(target).catch(() => {})
          entry.nativeDismissed = true
        }
      } else if (id && notice) {
        if (notice.kind === 'success') toast.dismiss(notice.id)
        useSessions.getState().acknowledge(id)
      }
    }
    read()
    window.addEventListener('focus', read)
    document.addEventListener('visibilitychange', read)
    return () => { window.removeEventListener('focus', read); document.removeEventListener('visibilitychange', read) }
  }, [pathname, attention, settingsOpen])

  useEffect(() => host.onSessionNotificationClick?.(open), [navigate])
  useEffect(() => {
    const entries = shown.current
    const pending = held.current
    return () => {
      for (const { notice } of entries.values()) {
        toast.dismiss(notice.id)
        const target = targetOf(notice)
        if (target) void host.dismissSessionNotification?.(target).catch(() => {})
      }
      for (const notice of pending.values()) {
        const target = targetOf(notice)
        if (target) void host.dismissSessionNotification?.(target).catch(() => {})
      }
      entries.clear()
      pending.clear()
    }
  }, [])
  return null
}

/**
 * [INPUT]: 页面实时展示回调、前台状态、工作区选择与现有文件和原生预览服务。
 * [OUTPUT]: 预检主产物后复用内置预览；离开、关闭、手动导航或异步准备失效时跳过。
 * [POS]: 页面组合两个 feature，不把打开动作放进历史或挂载回放。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect } from 'react'
import { deliveryPresentations } from '@/features/sessions/delivery-presentation'
import { useSessions } from '@/features/sessions/store'
import { useWorkspacePanel } from '@/features/workspace/store'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { host, windowTarget } from '@/services/host'
import { htmlRequiresServer } from '@/shared/file-preview'
import type { OpenWorkspaceFile } from '@/shared/workspace-reference'

export function useDeliverablePresentation(sessionId: string, accountId: string | undefined, openFile: OpenWorkspaceFile, openBrowser: (url: string) => void) {
  useEffect(() => {
    if (!sessionId || !accountId) return
    const scope = { accountId, sessionId }, key = accountId + ':' + sessionId
    let interaction = 0
    const blocked = new Set<string>()
    const cancel = () => { interaction++ }
    const unsubscribe = useWorkspacePanel.subscribe((next, previous) => {
      if (next.views[key] === previous.views[key] && next.visible === previous.visible) return
      cancel()
      const view = useSessions.getState().views[sessionId]
      const last = view?.messages.at(-1)
      if (last?.turnId) blocked.add(last.turnId)
      if (view?.submission?.id) blocked.add(view.submission.id)
      if (view?.queue?.submittingId) blocked.add(view.queue.submittingId)
      const user = view?.messages.filter(message => message.role === 'user' && !message.origin).at(-1)
      if (user?.queueMessageId) blocked.add(user.queueMessageId)
      if (blocked.size > 128) blocked.delete(blocked.values().next().value!)
    })
    const unregister = deliveryPresentations.register(sessionId, async (notification, current) => {
      const { delivery } = notification, primary = delivery.items[0], revision = interaction
      const eligible = () => {
        const state = useSessions.getState(), view = state.views[sessionId]
        return current() && revision === interaction && document.visibilityState === 'visible' && document.hasFocus() &&
          !document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]') &&
          state.ready && !state.subagent && view && !view.parent && view.newerCursor === null && !view.loading &&
          view.messages.at(-1)?.turnId === delivery.turnId &&
          (!delivery.inputId || view.messages.filter(message => message.role === 'user' && !message.origin).at(-1)?.queueMessageId === delivery.inputId) &&
          (!view.submission || view.submission.id === delivery.inputId) &&
          (!view.queue?.submittingId || view.queue.submittingId === delivery.inputId) &&
          !blocked.has(delivery.turnId) && !(delivery.inputId && blocked.has(delivery.inputId))
      }
      if (!eligible() || !primary || primary.index !== 0 || !['html', 'web', 'ppt', 'pdf', 'word', 'excel'].includes(primary.preview ?? '')) return { status: 'skipped', reason: '当前页面或主产物不符合首次展示条件' }
      if (primary.kind === 'url' && primary.loopback && windowTarget()?.transport === 'relay') return { status: 'skipped', reason: '远程设备的回环地址没有映射' }
      const agent = await connect()
      if (!eligible()) return { status: 'skipped', reason: '准备期间页面状态已经改变' }
      if (primary.kind === 'url') {
        if (host.kind !== 'electron') return { status: 'skipped', reason: '当前宿主没有可用的内置浏览器' }
        await host.browser.restore(scope)
      } else if (primary.preview === 'html') {
        const file = await clientFiles.preview(agent, { sessionId, path: primary.target, fileRef: primary.fileRef })
        if (file.kind !== 'html' || !file.content || htmlRequiresServer(file.content)) return { status: 'skipped', reason: '网页文件尚未具备可直接预览的入口' }
        if (host.kind === 'electron' && !host.htmlPreview) return { status: 'skipped', reason: '当前宿主没有可用的网页预览' }
      } else {
        if (host.kind !== 'electron' || host.features?.officePreview === false) return { status: 'skipped', reason: '当前宿主没有可用的文档预览' }
        const prepared = await clientFiles.office(agent, scope, primary.target, host.officePreview, primary.fileRef)
        await host.officePreview.revoke(prepared.url)
      }
      if (!eligible()) return { status: 'skipped', reason: '准备期间用户离开或更改了预览' }
      if (primary.kind === 'url') openBrowser(primary.target)
      else openFile(primary.target, { label: primary.title, fileRef: primary.fileRef, origin: { sessionId, cwd: useSessions.getState().views[sessionId]!.cwd }, mode: 'preview' })
      return { status: 'dispatched' }
    })
    window.addEventListener('blur', cancel)
    document.addEventListener('visibilitychange', cancel)
    return () => {
      unregister(); unsubscribe(); cancel()
      window.removeEventListener('blur', cancel)
      document.removeEventListener('visibilitychange', cancel)
    }
  }, [sessionId, accountId, openFile, openBrowser])
}

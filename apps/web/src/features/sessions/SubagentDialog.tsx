/**
 * [INPUT]: 子会话状态与页面注入的文件、浏览器打开回调、反馈回调和摘要开关。
 * [OUTPUT]: 子会话转录弹窗，打开文件时保留来源会话；打开文件或浏览器时收起弹窗。
 * [POS]: 主会话内的子任务查看入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowLeft01Icon, Cancel01Icon, StopIcon } from '@hugeicons/core-free-icons'
import type { SessionFileChange } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Spinner } from '@monkeyai/ui/components/spinner'
import type { FileOpenMode } from '@/entities/session-file/ChangedFileList'
import type { OpenWorkspaceFile } from '@/shared/workspace-reference'
import { notifyError } from '@/shared/notify-error'
import { useSessions } from './store'
import { TranscriptView } from './TranscriptView'
import { SessionStatusBadge } from './SessionStatus'
import { sessionDisplayStatus } from './session-status'
import './subagent.css'

// 子会话的完整记录：不换页面，在父会话上方弹窗显示，转录视图和主会话完全一样，只是没有输入框。
// 子代理再派子代理时在弹窗内切换，给一个返回上一级的按钮，不叠弹窗。

export function SubagentDialog({ onOpenFile, onOpenWorkspaceFile, onOpenBrowser, onOpenFeedback, summariesEnabled = true }: { onOpenFile: (file: SessionFileChange, mode: FileOpenMode) => void; onOpenWorkspaceFile?: OpenWorkspaceFile; onOpenBrowser?: (url: string) => void; onOpenFeedback?: () => void; summariesEnabled?: boolean }) {
  const { t } = useTranslation()
  const id = useSessions((s) => s.subagent)
  const view = useSessions((s) => (id ? s.views[id] : undefined))
  const summary = useSessions((s) => (id ? s.sessions.find((item) => item.id === id) : undefined))
  const loaded = Boolean(view)
  const open = useSessions((s) => s.open)
  const showSubagent = useSessions((s) => s.showSubagent)
  const openReference = useCallback<OpenWorkspaceFile>((path, options) => {
    onOpenWorkspaceFile?.(path, { ...options, origin: options?.origin ?? (id && view ? { sessionId: id, cwd: view.cwd } : undefined) })
    showSubagent(null)
  }, [onOpenWorkspaceFile, showSubagent, id, view?.cwd])
  const openBrowser = useCallback((url: string) => {
    onOpenBrowser?.(url)
    showSubagent(null)
  }, [onOpenBrowser, showSubagent])
  const cancel = useSessions((s) => s.cancel)
  const parentId = view?.parent?.sessionId ?? summary?.parent?.sessionId
  const parentView = useSessions((s) => (parentId ? s.views[parentId] : undefined))
  const task = parentView?.tasks.find((item) => item.sessionId === id)
  useEffect(() => {
    if (!id || loaded) return
    void open(id).catch((error: unknown) => notifyError(error, t('tasks.loadFailed')))
  }, [id, loaded, open, t])
  const agent = view?.agent ?? summary?.agent
  const title = agent?.description || view?.title || summary?.title || t('tasks.dialog.title')
  const status = view ? sessionDisplayStatus(view.status, false, false) : null
  return (
    <Dialog open={Boolean(id)} onOpenChange={(next) => { if (!next) showSubagent(null) }}>
      <DialogContent className="subagent-dialog" showCloseButton={false} aria-describedby={undefined}>
        <div className="subagent-dialog-toolbar">
          {parentView?.parent && (
            <Button variant="ghost" size="icon-sm" aria-label={t('tasks.dialog.back')} title={t('tasks.dialog.back')} onClick={() => showSubagent(parentId ?? null)}>
              <HugeiconsIcon icon={ArrowLeft01Icon} />
            </Button>
          )}
          <div className="subagent-dialog-heading">
            <DialogTitle className="subagent-dialog-title">{title}</DialogTitle>
            <div className="subagent-dialog-meta">
              {agent?.type && <span className="subagent-dialog-type">{agent.name && agent.name !== agent.type ? `${agent.name} · ${agent.type}` : agent.type}</span>}
              {status && <SessionStatusBadge status={status} compact />}
            </div>
          </div>
          <div className="ml-auto flex items-center gap-1">
            {task?.background && task.status === 'running' && id && (
              <Button variant="outline" size="sm" onClick={() => void cancel(id).catch((error: unknown) => notifyError(error, t('tasks.stopFailed')))}>
                <HugeiconsIcon icon={StopIcon} size={14} aria-hidden="true" />
                {t('tasks.stop')}
              </Button>
            )}
            <DialogClose render={<Button variant="ghost" size="icon-sm" aria-label={t('tasks.dialog.close')} />}>
              <HugeiconsIcon icon={Cancel01Icon} />
            </DialogClose>
          </div>
        </div>
        <div className="subagent-dialog-body">
          {view ? (
            <TranscriptView view={view} summariesEnabled={summariesEnabled} onOpenFile={onOpenFile} onOpenWorkspaceFile={onOpenWorkspaceFile ? openReference : undefined} onOpenBrowser={onOpenBrowser ? openBrowser : undefined} onOpenFeedback={onOpenFeedback} />
          ) : (
            <div className="subagent-dialog-loading">
              <Spinner />
            </div>
          )}
        </div>
        <DialogDescription className="subagent-dialog-hint">{t('tasks.dialog.readOnly')}</DialogDescription>
      </DialogContent>
    </Dialog>
  )
}
